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

  const input = {
    title: String(content.platform_title || content.content_title || ''),
    body: String(content.platform_body || ''),
    watermark: watermark,
    contentId: slug,
  };

  // 先规划，让人能看分页再决定渲不渲
  const planned = plan(input, {});
  console.log(summarize(planned).join('\n'));
  planned.warnings.forEach((w) => console.log('⚠️  ' + w));
  if (planOnly) return;

  const result = renderSet(input, { size, theme, contentId: slug, outDir });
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
  }

  // 三比例封面：先出图，--write 才能把三张都写进 cover_file_token
  let coverSet = null;
  if (has('--covers')) {
    const { renderCovers } = await import('../services/card/set.mjs');
    coverSet = renderCovers(input, { theme, contentId: slug, outDir });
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
