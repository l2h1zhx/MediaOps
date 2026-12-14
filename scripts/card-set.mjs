/**
 * 多图卡组 CLI（一套图 = 封面 + 正文若干 + 收尾）
 *
 * 用法：
 *   node scripts/card-set.mjs <content_id>                  规划 + 渲染整套 + 预览清单（不写回）
 *   node scripts/card-set.mjs <content_id> --write           同时写回 cover_file_token / image_file_tokens
 *   node scripts/card-set.mjs <content_id> --png             逐页转 PNG
 *   node scripts/card-set.mjs <content_id> --size bilibili   16:9
 *   node scripts/card-set.mjs <content_id> --theme warm       换配色
 *   node scripts/card-set.mjs <content_id> --plan            只看分页规划，不落盘
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { list, where, F, update, encDatetime } from '../adapters/feishu/records.mjs';
import { plan, summarize } from '../services/card/plan.mjs';
import { renderSet, localPngOf, CARD_DIR } from '../services/card/set.mjs';
import { SIZES, THEMES } from '../services/card/index.mjs';
import { toPng } from '../services/card/png.mjs';

const args = process.argv.slice(2);
const id = args[0];
const val = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const has = (k) => args.includes(k);

function usage() {
  console.log('画幅:');
  for (const [k, v] of Object.entries(SIZES)) console.log('  ' + k.padEnd(10) + v.w + 'x' + v.h + '  ' + v.name);
  console.log('主题: ' + Object.keys(THEMES).join(' '));
  console.log('用法: node scripts/card-set.mjs <content_id> [--size xhs|bilibili|square] [--theme fresh|warm|clean]');
  console.log('      [--write] [--png] [--plan] [--out <dir>]');
}

async function main() {
  // --file <json|md> 走离线：不查飞书，直接拿标题/正文出图（排版调试用）
  // 离线模式下 args[0] 是 --file 本身，此时不要求 content_id
  const srcFile = val('--file');
  if (!srcFile && (!id || id.startsWith('--'))) return usage();

  const size = val('--size') || 'xhs';
  const theme = val('--theme') || 'fresh';
  // 视觉预设（2026-12-14）：账号矩阵按号选风格。
  // 优先级：--preset > 账号风格库的 visual_preset > ink（默认）
  // 传了 preset 就用预设配色/字体/字重，忽略 --theme（旧参数仍然可用）。
  let preset = val('--preset') || '';
  if (!preset && !srcFile && id) {
    // 在线模式：从账号风格库读该内容所属账号的预设。
    // ⚠️ 用 list+filter 而不是 get —— records.mjs 没有 get 单条方法，
    //    之前调 get 会抛错被 catch 吞掉，看起来像「账号没配预设」。
    try {
      const { list: listRec, F, where } = await import('../adapters/feishu/records.mjs');
      const rows = await listRec('contents', { filter: where(F.eq('content_id', id)), all: true });
      const content = rows[0];
      const accId = content && (Array.isArray(content.account_id) ? content.account_id[0] : content.account_id);
      if (accId) {
        const styles = await listRec('account_styles', { all: true });
        const mine = styles.find((s) => {
          const a = Array.isArray(s.account_id) ? s.account_id[0] : s.account_id;
          return a === accId;
        });
        const v = mine && (Array.isArray(mine.visual_preset) ? mine.visual_preset[0] : mine.visual_preset);
        if (v) preset = String(v);
      }
    } catch { /* 读不到账号预设就用默认，不影响出图 */ }
  }
  if (preset) console.log(`视觉预设：${preset}`);
  const outDir = val('--out') || path.join(CARD_DIR, id);
  const planOnly = has('--plan');

  // 命名用：在线模式是 content_id；离线模式取文件名（去掉扩展名），
  // 免得产物叫「--file_xhs_1080x1440...」这种一看就是参数泄漏的名字
  const slug = srcFile
    ? path.basename(srcFile).replace(/\.[^.]+$/, '').replace(/[^\w\u4e00-\u9fa5-]/g, '_')
    : String(id || '').trim();

  let content;
  if (srcFile) {
    const raw = fs.readFileSync(srcFile, 'utf8');
    if (/\.json$/i.test(srcFile)) {
      const j = JSON.parse(raw);
      content = { platform_title: j.title, platform_body: j.body, account_id: '', _record_id: null };
    } else {
      const ls = raw.split(/\r?\n/);
      const t = ls.find((l) => l.indexOf('# ') === 0);
      content = { platform_title: t ? t.slice(2) : ls[0], platform_body: raw, account_id: '', _record_id: null };
    }
    if (!val('--out')) outDir = path.join(CARD_DIR, 'offline');
  } else {
    const rows = await list('contents', { filter: where(F.eq('content_id', id)), limit: 1 });
    content = rows[0];
    if (!content) throw new Error('内容不存在：' + id);
  }

  // 水印默认关闭（日常发图文不需要）。要开就显式给 --watermark：
  //   --watermark @我的号   写死一个名字
  //   --watermark auto      按 account_id 回查「账号管理」里的账号名
  let watermark = '';
  const wmArg = val('--watermark');
  if (wmArg === 'auto') {
    if (content.account_id) {
      try {
        const acc = await list('accounts', { filter: where(F.eq('account_id', content.account_id)), limit: 1 });
        if (acc[0] && acc[0].account_name) watermark = '@' + String(acc[0].account_name).replace(/^@/, '');
      } catch (e) { /* accounts 查不到不影响出图 */ }
    }
    if (!watermark) console.log('提示：--watermark auto 没在「账号管理」里找到对应账号名，水印留空');
  } else if (wmArg) {
    watermark = wmArg;
  }

  // kicker 小标签（2026-12-14）：原来 card-set 完全不支持 --kicker，
  // 只有 overlay 能传 —— 两条路的封面能力不一致。现在补齐：
  // 显式 --kicker > 平台名（从 content_id 尾缀提取，如 c_xxx__xhs → 小红书）。
  // ⚠️ 审核修正：原来兜底是三段空串 `(content.account_id ? '' : '') || ...`，
  //    恒等于 ''，写了等于没写。现在真兜底。
  const PLATFORM_CN = { xhs: '小红书', douyin: '抖音', bilibili: 'B站', channels: '视频号', kuaishou: '快手' };
  const idPlatform = /_(xhs|douyin|bilibili|channels|kuaishou)$/i.exec(String(slug || id || '')) || [];
  const kicker = String(
    val('--kicker')
    || (idPlatform[1] ? PLATFORM_CN[idPlatform[1].toLowerCase()] || '' : '')
    || ''
  ).trim();

  const input = {
    title: String(content.platform_title || content.content_title || ''),
    body: String(content.platform_body || ''),
    watermark: watermark,
    kicker: kicker || undefined,
    contentId: slug,
  };
  // 封面模板决策（2026-12-14）：先判这条内容该走哪种封面，再决定渲什么。
  // 不判的话默认永远是纯文字卡 —— 但实测 14 条内容里 12 条本来就不该生图，
  // 而「流浪地球3」这种最该出画面的题材反而被当成文字卡。
  let coverStructure;
  try {
    const { pickCoverTemplate, describeTemplate, applyArbitration } = await import('../services/card/cover-template.mjs');
    let decision = pickCoverTemplate({ title: input.title, body: input.body });
    // 灰区仲裁结果（autoproduce 写进 contents.cover_template）：
    // 只升不降 —— 正则强信号（数字/截图等）AI 不许碰，只有 statement 兜底可被升级。
    const arb = String(content.cover_template || '').trim();
    if (arb) {
      const upgraded = applyArbitration(decision, arb);
      if (upgraded !== decision) {
        console.log(`  ↗ 灰区仲裁：${decision.template.name} → ${upgraded.template.name}`);
        decision = upgraded;
      }
    }
    console.log(describeTemplate({ title: input.title, body: input.body }));
    // 大字型 → 色块版式（大色块当视觉锚点，解决「纯字卡太素」）；
    // 其余模板沿用原来的极简版式，不要为了「有设计感」给所有内容套色块。
    if (decision.template.id === 'statement') coverStructure = 'block';
  } catch { /* 决策层失败不影响出图 */ }

  // 封面文案（2026-12-14 统一）：和 overlay 走**同一个**取数函数。
  // 原来这里自己读 cover_hook、overlay 自己读 platform_title，两条路文案可能不一致。
  // 现在文案是一份数据，只是渲染样式（文字卡 / 底图叠字）不同。
  const { resolveCoverText } = await import('../services/card/cover-text.mjs');
  const coverText = resolveCoverText({
    content,
    body: input.body,
    title: input.title,
  });
  if (coverText.text) {
    input.hook = coverText.text;
    console.log(`封面文案：${coverText.text}（${coverText.text.length} 字，${coverText.sourceLabel}）`);
    if (coverText.warning) console.log(`  ⚠️ ${coverText.warning}`);
  }

  // 先规划，让人能看分页再决定渲不渲
  const planned = plan(input, { structure: coverStructure });
  console.log(summarize(planned).join('\n'));
  planned.warnings.forEach((w) => console.log('⚠️  ' + w));
  if (planOnly) return;

  const result = renderSet(input, { size, theme, preset: preset || undefined, structure: coverStructure, contentId: slug, outDir });
  console.log('\n落盘 ' + result.files.length + ' 张 → ' + result.outDir);

  if (has('--png')) {
    const pngDir = path.join(result.outDir, 'png');
    fs.mkdirSync(pngDir, { recursive: true });
    for (const f of result.files) {
      const png = path.join(pngDir, path.basename(f).replace(/\.svg$/, '.png'));
      try {
        toPng(f, png);
        console.log('  png ' + path.basename(png));
      } catch (e) {
        console.log('  png 失败 ' + path.basename(png) + '：' + e.message.split('\n')[0]);
      }
    }

    // 通用画布自动裁 3:4（2026-12-14）：一份设计两用。
    // 9:16 给抖音，居中裁掉上下各 240px（共 480）即得小红书 3:4 —— 不用排两遍版。
    // 裁切用 sips（macOS 自带，零依赖，和 toPng 同一条路）。
    if (size === 'universal') {
      // ⚠️ 裁切版必须放**独立子目录**，不能和 9:16 混在 png/ 下：
      //    发布端会把 image_file_tokens 里的图全部发出去，两套尺寸混在一起
      //    等于同一个封面发两遍（9:16 一张 + 3:4 一张）。
      const dir34 = path.join(pngDir, '3x4');
      fs.mkdirSync(dir34, { recursive: true });
      for (const f of result.files) {
        const png = path.join(pngDir, path.basename(f).replace(/\.svg$/, '.png'));
        if (!fs.existsSync(png)) continue;
        const out34 = path.join(dir34, path.basename(png));
        try {
          // sips -c 高 宽 → 居中裁切
          execFileSync('sips', ['-c', '1440', '1080', png, '--out', out34], { stdio: 'pipe' });
          console.log('  裁切 3:4 → 3x4/' + path.basename(out34));
        } catch (e) {
          console.log('  裁切失败 ' + path.basename(out34) + '：' + String(e.message).split('\n')[0]);
        }
      }
    }
  }

  // 三比例封面：先出图，--write 才能把三张都写进 cover_file_token
  let coverSet = null;
  if (has('--covers')) {
    const { renderCovers } = await import('../services/card/set.mjs');
    coverSet = renderCovers(input, { theme, preset: preset || undefined, structure: coverStructure, contentId: slug, outDir });
    console.log('\n三比例封面 -> ' + coverSet.dir);
    for (const c of coverSet.covers) {
      const tmpPng = path.join(coverSet.dir, '_tmp-' + c.ratio + '.png');
      toPng(c.svgPath, tmpPng, { w: c.w, h: c.h });
      if (/\.jpg$/i.test(c.name)) {
        execFileSync('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '92', tmpPng, '--out', c.pngPath], { stdio: 'pipe' });
        fs.unlinkSync(tmpPng);
      } else {
        fs.renameSync(tmpPng, c.pngPath);
      }
      try { fs.unlinkSync(c.svgPath); } catch (e) { /* 中间 SVG 删不掉不影响 */ }
      const info = execFileSync('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', c.pngPath], { encoding: 'utf8' });
      const w = (/pixelWidth:\s*(\d+)/.exec(info) || [])[1];
      const h = (/pixelHeight:\s*(\d+)/.exec(info) || [])[1];
      const ok = String(w) === String(c.w) && String(h) === String(c.h);
      console.log('  ' + c.name.padEnd(18) + w + 'x' + h + (ok ? '  ' : '  ! 期望 ' + c.w + 'x' + c.h + '  ') + c.use);
    }
  }

  if (has('--write')) {
    if (!content._record_id) {
      console.log('离线模式没有 _record_id，跳过 --write（只出图不写回）');
    } else {
      // 既定规则：图上传到云空间「MediaOps 配图」，表里存**飞书链接**（点开可预览/下载，团队可见）。
      // 不写本地路径 —— 本地路径只有本机打得开，同事看不到也下不了。
      const { uploadSet } = await import('../services/card/preview.mjs');
      const local = localPngOf(result);
      const patch = { updated_at: encDatetime(new Date()) };
      let up = { urls: [] };

      if (local.images.length) {
        try {
          up = await uploadSet(local.images);
          patch.image_file_tokens = up.urls.join(',');
          patch.cover_file_token = up.urls[0] || '';
          console.log('已上传云空间「MediaOps 配图」' + up.urls.length + ' 张（组织内可读）');
          console.log('  cover_file_token = 第 1 张 ' + up.urls[0]);
        } catch (e) {
          console.log('上传飞书失败：' + e.message.split('\n')[0]);
          console.log('  回退为本地引用（仅本机可用，团队看不到）');
          patch.image_file_tokens = local.images.join(',');
          patch.cover_file_token = local.cover;
        }
      }

      if (coverSet) {
        // 三比例封面同样是上传拿链接，顺序固定 3x4 / 4x3 / 16x9
        const covLocal = coverSet.covers.map((c) => c.pngPath).filter((p) => fs.existsSync(p));
        if (covLocal.length) {
          try {
            const cu = await uploadSet(covLocal);
            patch.cover_file_token = coverSet.covers
              .map((c, i) => c.ratio + ':' + (cu.urls[i] || '')).filter((s) => !s.endsWith(':')).join(',');
            console.log('已上传三比例封面：' + cu.urls.length + ' 张');
          } catch (e) {
            console.log('三比例封面上传失败：' + e.message.split('\n')[0]);
            patch.cover_file_token = coverSet.covers.map((c) => c.ratio + ':local:' + c.pngPath).join(',');
          }
        }
      }

      await update('contents', content._record_id, patch);
    }
  } else {
    console.log('未写回（加 --write 才会上传飞书并写 cover_file_token / image_file_tokens）');
  }

  if (has('--open')) {
    let dir = coverSet ? coverSet.dir : result.outDir;
    let first = coverSet ? '' : (result.files[0] || '');
    if (!coverSet && has('--png')) {
      const pngDir = path.join(result.outDir, 'png');
      if (fs.existsSync(pngDir)) dir = pngDir;
      first = '';
    }
    try {
      if (first && fs.existsSync(first)) execFileSync('open', ['-R', first], { stdio: 'ignore' });
      else execFileSync('open', [dir], { stdio: 'ignore' });
      console.log('已在访达打开：' + dir + (coverSet ? '（三张封面已就位，交麦田发布）' : '（按文件名顺序即阅读顺序）'));
    } catch (e) {
      console.log('打开目录失败：' + e.message.split('\n')[0]);
    }
  }
}

main().catch((e) => { console.error('失败:', e.message); process.exit(1); });
