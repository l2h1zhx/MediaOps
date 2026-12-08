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

async function main() {
  const contentId = val('--content') || args.find((a) => !a.startsWith('-') && args.indexOf(a) === 0);
  const bg = val('--bg');

  if (!contentId || !bg) {
    console.log('用法: node scripts/overlay.mjs --content <内容ID> --bg <底图路径> [--platform xhs]');
    console.log('        [--title 标题] [--kicker 小标签] [--sub 补充行] [--foot @账号]');
    console.log('        [--structure statement|list|contrast|result]');
    console.log('        [--before 以前] [--after 现在]   # 仅对比型');
    console.log('画幅: ' + Object.keys(CANVAS).join(' '));
    console.log('结构: 不指定则按标题语义自动判定');
    return;
  }
  if (!fs.existsSync(bg)) throw new Error(`底图不存在：${bg}`);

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

  const title = val('--title') || (content && (content.platform_title || content.content_title)) || '自媒体封面';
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

  const r = renderOverlayCover({
    imageFile: bg,
    outSvg: svgPath,
    w: dim.w, h: dim.h,
    title, structure, kicker, sub, before, after,
    foot,
    accent: val('--accent') || '#7CE0B0',
  });

  console.log(`  采用结构：${r.structure}`);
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
    const up = await uploadSet([pngPath]);
    const patch = { cover_file_token: up.urls[0] || '', updated_at: encDatetime(new Date()) };
    await update('contents', content._record_id, patch);
    console.log(`已上传飞书「MediaOps 配图」并写回 cover_file_token：`);
    console.log(`  ${up.urls[0]}`);
  }
}

main().catch((e) => {
  console.error('叠字失败:', e.message);
  process.exit(1);
});
