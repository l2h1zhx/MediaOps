#!/usr/bin/env node
/**
 * 叠字工序 CLI（路线 B 后半段）：把文字叠到 AI 底图上
 *
 * 用法：
 *   node scripts/overlay.mjs --content <内容ID> --bg <底图路径>
 *   node scripts/overlay.mjs --content <内容ID> --bg <底图> --title "自定义标题"
 *   node scripts/overlay.mjs --content <内容ID> --bg <底图> --platform douyin
 *   node scripts/overlay.mjs --content <内容ID> --bg <底图> --kicker "副业" --sub "0基础可抄"
 *   node scripts/overlay.mjs --content <内容ID> --bg <底图> --structure list
 *
 * 流程：底图 + 遮罩 + 模板文字 → SVG → PNG → 上传飞书「MediaOps 配图」→ 写回 contents
 *
 * 为什么要单独一道工序：
 *   AI 只出纯净底图（模型画中文必乱码），文字全部在这里用 SVG 叠 ——
 *   100% 可控、能改、能换字体、不会出别字。这是社区主流做法。
 *
 * 结构（不指定则按标题语义自动选）：
 *   statement 陈述型（一句大字结论，兜底）
 *   list      清单型（超大数字当焦点，承诺信息量）
 *   contrast  对比型（以前→现在，一秒给结果承诺）
 *   result    结果型（主体在上，文字条压中下部）
 *
 * 画幅：默认按内容所属平台取（xhs 1056×1408 / douyin 1008×1792 / square 1080×1080）。
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { renderOverlayCover } from '../services/card/overlay.mjs';
import { toPng } from '../services/card/png.mjs';
import { uploadSet } from '../services/card/preview.mjs';
import { list, update, F, where, encDatetime } from '../adapters/feishu/records.mjs';
import { CANVAS } from '../services/image-service/sizes.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'local', 'overlay');

const args = process.argv.slice(2);
const val = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const has = (k) => args.includes(k);

/**
 * 画幅：直接复用 services/image-service/sizes.mjs 的 CANVAS ——
 * 底图是那个尺寸出的，叠字画布就必须是同一个尺寸，两处各写一份迟早对不上
 * （对不上时 preserveAspectRatio 会自己裁切填满，看着能出图，但标题位置全偏，很难查）。
 */
const CANVAS_MAP = CANVAS;

/** 内容表的 platform（可能中文/数组）→ 画布键 */
const CANVAS_ALIAS = {
  小红书: 'xhs', xhs: 'xhs',
  抖音: 'douyin', douyin: 'douyin',
  视频号: 'channels', channels: 'channels',
  快手: 'kuaishou', kuaishou: 'kuaishou',
  B站: 'bilibili', bilibili: 'bilibili',
  公众号: 'xhs', 'wechat-mp': 'xhs',
  square: 'square',
};

/**
 * 底图留白分析（静默失败）。
 *
 * 为什么必须做（2026-12-09，连续改 4 轮封面的根因）：
 *   文字位置一直是写死的 0.19~0.84 居中，结果白字正好压在笔记本机身上，
 *   而下方那一大片干净桌面完全空着。用户叫停：「不要自己钻牛角尖，
 *   去 GitHub 看看热门项目怎么解决的」。
 *   参考 guizang-social-card-skill 的 references/image-overlay.md：
 *   满铺图要先做 quiet-zone 与主体映射，文字避开人脸、产品和关键动作。
 *
 * 顺带解决配色：底图整张偏亮时，白字从来就不是对的选择（加多重遮罩都救不回来，
 * 只会把图压灰）。quiet_zone 同时给出 theme，亮底就走深字。
 *
 * ⚠️ 分析失败不能让叠字失败 —— 拿不到就用旧行为（白字 + 0.19~0.84），
 *    总比整个人卡在封面这一步好。
 */
function analyzeBg(bg, w, h) {
  const py = path.join(ROOT, 'services', 'image-service', 'quiet_zone.py');
  if (!fs.existsSync(py)) return null;
  try {
    const out = execFileSync('python3', [py, bg], { encoding: 'utf8', timeout: 30000 });
    const d = JSON.parse(out);
    if (!d.ok || !d.best) return null;
    // 分析用的是底图真实尺寸；画布可能不同（很少见），按比例换算
    const sy = h / (d.h || h);
    const sx = w / (d.w || w);
    return {
      theme: d.theme === 'light' ? 'light' : 'dark',
      needScrim: d.needScrim !== false,
      usable: d.usable !== false,
      score: d.best.score,
      mean: d.best.mean,
      // 优先用扩展后的连续留白区；老版本没有这字段就退回窗口边界
      zoneTop: Math.round((d.best.zoneTop != null ? d.best.zoneTop : d.best.top) * sy),
      zoneBot: Math.round((d.best.zoneBottom != null ? d.best.zoneBottom : d.best.bottom) * sy),
      _sx: sx,
    };
  } catch (e) {
    return null;
  }
}

async function main() {
  const contentId = val('--content') || args.find((a) => !a.startsWith('-') && args.indexOf(a) === 0);
  const bg = val('--bg');

  if (!contentId) {
    console.log('用法: node scripts/overlay.mjs --content <内容ID> [--bg <底图路径>] [--platform xhs]');
    console.log('        [--title 标题] [--kicker 小标签] [--sub 补充行] [--foot @账号]');
    console.log('        [--structure statement|list|contrast|result]');
    console.log('        [--before 以前] [--after 现在]   # 仅对比型');
    console.log('        [--bg-color #F4ECE8] [--theme dark|light]  # 不给底图时出纯色大字卡');
    console.log('画幅: ' + Object.keys(CANVAS).join(' '));
    console.log('结构: 不指定则按标题语义自动判定');
    return;
  }
  if (bg && !fs.existsSync(bg)) throw new Error(`底图不存在：${bg}`);

  // 取内容：标题默认用内容标题
  const rows = await list('contents', { filter: where(F.eq('content_id', contentId)), limit: 1 });
  const content = rows[0] || null;

  // 画幅：显式 --platform 优先；没给就按内容所属平台自动取（别默认 xhs ——
  // 抖音 9:16 的底图叠在 3:4 画布上会被裁掉两侧，标题就压到主体上了）
  const platformArg = val('--platform');
  let platform = platformArg;
  if (!platform) {
    const rawP = Array.isArray(content?.platform) ? content.platform[0] : content?.platform;
    platform = CANVAS_ALIAS[String(rawP || '').trim()] || 'xhs';
  }
  const dim = CANVAS_MAP[platform];
  if (!dim) throw new Error(`未知画幅平台「${platform}」，可用：${Object.keys(CANVAS_MAP).join('/')}`);

  // 封面大字来源（2026-12-14 统一）：和 card-set 走**同一个**取数函数，
  // 保证「文字卡」和「底图叠字」两条路的封面文案完全一致。
  // 优先级由 resolveCoverText 内部决定：人工指定 > cover_hook > 正文摘取 > 标题兜底。
  //
  // 为什么不能直接用 platform_title 当封面大字（实测踩的坑）：
  //   平台标题是给「搜索 + 详情页」看的，可达 20 字；
  //   封面大字是给「滑动 1.5~2 条/秒的人」看的，超过 12 字就读不完，
  //   而且会在画布上被截断（实测 14 字标题触发「有一行 8 字超画布可容 6 字」告警）。
  const { resolveCoverText } = await import('../services/card/cover-text.mjs');
  const coverText = resolveCoverText({
    content,
    override: val('--title') || '',
    body: content && content.platform_body,
    title: content && (content.platform_title || content.content_title),
  });
  const title = coverText.text || '自媒体封面';
  console.log(`  封面文案：${title}（${title.length} 字，${coverText.sourceLabel}）`);
  if (coverText.warning) console.log(`  ⚠️ ${coverText.warning}`);
  const kicker = val('--kicker') || '';
  const foot = val('--foot') || '';
  const sub = val('--sub') || '';
  const before = val('--before') || '';
  const after = val('--after') || '';
  const structure = val('--structure') || '';

  const safeId = contentId.replace(/[^\w-]/g, '-');
  const d = new Date();
  const date = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const base = `${safeId}_${platform}_${dim.w}×${dim.h}_overlay_${date}`;
  const svgPath = path.join(OUT_DIR, base + '.svg');
  const pngPath = path.join(OUT_DIR, base + '.png');

  console.log(`叠字：${dim.w}×${dim.h}（${platform}）`);
  console.log(`  标题：${title}`);
  console.log(`  结构：${structure || '自动'}（自动判定结果见下）`);
  if (kicker) console.log(`  标签：${kicker}`);
  if (sub) console.log(`  补充：${sub}`);

  // 底图留白 + 亮度分析：决定文字放哪一段、用什么颜色
  let zone = null;
  if (bg && !has('--no-zone')) {
    zone = analyzeBg(bg, dim.w, dim.h);
    if (zone) {
      console.log(`  底图分析：留白区 ${zone.zoneTop}~${zone.zoneBot}px` +
        `（评分 ${zone.score}，均亮 ${zone.mean}）→ ${zone.theme === 'light' ? '亮底深字' : '暗底白字'}`);
      if (!zone.usable) {
        console.log(`  ⚠️ 这张底图没有干净留白（最高评分 ${zone.score} < 0.30）：` +
          '\n     去掉 --bg 改走纯色大字卡，比继续调排版有效得多');
      }
    } else {
      console.log('  底图分析失败，退回默认位置与白字（不影响出图）');
    }
  }
  if (!bg) console.log('  底图：无（纯色大字卡）');

  // 视觉预设（2026-12-14）：和 card-set 同一套规则 ——
  // 显式 --preset > 内容所属账号的 visual_preset > 默认。
  // 不传的话标签还是旧的绿色圆角、字重还是旧的，和纯文字卡不是同一套视觉。
  let preset = val('--preset') || '';
  if (!preset && contentId) {
    try {
      const { list: listRec, F, where } = await import('../adapters/feishu/records.mjs');
      const rows = await listRec('contents', { filter: where(F.eq('content_id', contentId)), all: true });
      const accId = rows[0] && (Array.isArray(rows[0].account_id) ? rows[0].account_id[0] : rows[0].account_id);
      if (accId) {
        const styles = await listRec('account_styles', { all: true });
        const mine = styles.find((s) => {
          const a = Array.isArray(s.account_id) ? s.account_id[0] : s.account_id;
          return a === accId;
        });
        const v = mine && (Array.isArray(mine.visual_preset) ? mine.visual_preset[0] : mine.visual_preset);
        if (v) preset = String(v);
      }
    } catch { /* 读不到就用默认，不影响出图 */ }
  }
  if (preset) console.log(`  视觉预设：${preset}`);

  const r = renderOverlayCover({
    imageFile: bg,
    outSvg: svgPath,
    w: dim.w, h: dim.h,
    title, structure, kicker, sub, before, after,
    foot,
    preset: preset || undefined,
    accent: val('--accent') || '',
    bgColor: val('--bg-color') || '',
    // 纯色卡没有底图可分析，默认走亮底深字（浅底深字在信息流里最稳）
    theme: val('--theme') || (zone ? zone.theme : (bg ? 'dark' : 'light')),
    zoneTop: val('--zone-top') != null ? Number(val('--zone-top')) : (zone ? zone.zoneTop : null),
    zoneBot: val('--zone-bot') != null ? Number(val('--zone-bot')) : (zone ? zone.zoneBot : null),
    scrim: zone ? zone.needScrim : true,
  });

  console.log(`  采用结构：${r.structure}`);
  console.log(`  配色：${r.theme === 'light' ? '亮底深字' : '暗底白字'}`);
  console.log(`  主标题：${r.size}px（画高 ${(r.size / dim.h * 100).toFixed(1)}%）` +
    ` / ${r.lines.length} 行：${r.lines.join(' ｜ ')}`);

  // 自检问题如实报出，但不拦出图（挡住会让人交不了货）
  if (r.issues.length) {
    console.log('  ⚠️ 规格自检：');
    r.issues.forEach((s) => console.log('    - ' + s));
  } else {
    console.log('  ✓ 规格自检通过（字数/行数/字高/安全区）');
  }

  toPng(r.svgPath, pngPath, { w: dim.w, h: dim.h });
  console.log(`  已出图：${pngPath}`);

  if (has('--open')) {
    try { (await import('node:child_process')).execFileSync('open', ['-R', pngPath], { stdio: 'ignore' }); } catch (e) { /* 打开失败不影响 */ }
  }

  if (has('--dry-run')) {
    console.log('未上传（--dry-run）。加 --write 才上传飞书并写回 contents。');
    return;
  }
  if (has('--write')) {
    if (!content || !content._record_id) {
      console.log('内容不存在或离线，跳过 --write（只出图）');
      return;
    }
    // 上传时**保留本地文件**：发布环节要直接读这份 PNG。
    // 之前用默认 deleteLocal=true，上传完本地文件就没了，只剩飞书的 file token，
    // 发布时再从飞书链接下载 —— 而那个链接是浏览器页面（要登录态），
    // fetch 回来是一坨 HTML，却照样存成 cover-3x4.png 传给了平台。
    const up = await uploadSet([pngPath], { deleteLocal: false });
    const fileToken = up.tokens[0] || '';
    // ⚠️ 存 file_token，不存 url。
    //   url 是「组织内可阅读」的页面链接，机器 fetch 会拿到登录页 HTML；
    //   file_token 才是能用 API 取到真实图片字节的凭据。
    //   同时把本地路径也记下来（local: 前缀），发布时优先用本地，最稳。
    const ref = fileToken ? fileToken : ('local:' + pngPath);
    const patch = { cover_file_token: ref, updated_at: encDatetime(new Date()) };
    await update('contents', content._record_id, patch);
    console.log(`已上传飞书「MediaOps 配图」并写回 cover_file_token：`);
    console.log(`  file_token = ${fileToken || '(空)'}`);
    console.log(`  本地文件保留在 ${pngPath}`);
    console.log(`  分享链接（人工查看用）= ${up.urls[0] || ''}`);
  }
}

main().catch((e) => {
  console.error('叠字失败:', e.message);
  process.exit(1);
});
