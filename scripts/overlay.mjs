#!/usr/bin/env node
/**
 * 叠字工序 CLI（路线 B 后半段）：把文字叠到 AI 底图上
 *
 * 用法：
 *   node scripts/overlay.mjs --content <内容ID> --bg <底图路径>
 *   node scripts/overlay.mjs --content <内容ID> --bg <底图> --title "自定义标题"
 *   node scripts/overlay.mjs --content <内容ID> --bg <底图> --platform douyin
 *   node scripts/overlay.mjs --content <内容ID> --bg <底图> --kicker "副业" --foot "@账号名"
 *
 * 流程：底图 + 遮罩 + 标题 → SVG → PNG → 上传飞书「MediaOps 配图」→ 写回 contents
 *
 * 为什么要单独一道工序：
 *   AI 只出纯净底图（模型画中文必乱码），文字全部在这里用 SVG 叠 ——
 *   100% 可控、能改、能换字体、不会出别字。这是社区主流做法。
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

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'local', 'overlay');

const args = process.argv.slice(2);
const val = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const has = (k) => args.includes(k);

// 画幅：与 AI 底图、发布通道保持一致的精确比例
const CANVAS = {
  xhs: { w: 1056, h: 1408 },
  douyin: { w: 1008, h: 1792 },
  square: { w: 1080, h: 1080 },
  bilibili: { w: 1920, h: 1080 },
  cover4x3: { w: 1440, h: 1080 },
  channels: { w: 1056, h: 1408 },
  kuaishou: { w: 1008, h: 1792 },
};

async function main() {
  const contentId = val('--content') || args.find((a) => !a.startsWith('-') && args.indexOf(a) === 0);
  const bg = val('--bg');

  if (!contentId || !bg) {
    console.log('用法: node scripts/overlay.mjs --content <内容ID> --bg <底图路径> [--platform xhs] [--title 标题] [--kicker 小标签] [--foot @账号]');
    console.log('画幅: ' + Object.keys(CANVAS).join(' '));
    return;
  }
  if (!fs.existsSync(bg)) throw new Error(`底图不存在：${bg}`);

  // 取内容：标题默认用内容标题
  const rows = await list('contents', { filter: where(F.eq('content_id', contentId)), limit: 1 });
  const content = rows[0] || null;

  const platform = val('--platform') || 'xhs';
  const dim = CANVAS[platform];
  if (!dim) throw new Error(`未知画幅平台「${platform}」，可用：${Object.keys(CANVAS).join('/')}`);

  const title = val('--title') || (content && (content.platform_title || content.content_title)) || '自媒体封面';
  const kicker = val('--kicker') || '';
  const foot = val('--foot') || '';

  const safeId = contentId.replace(/[^\w-]/g, '-');
  const d = new Date();
  const date = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const base = `${safeId}_${platform}_${dim.w}×${dim.h}_overlay_${date}`;
  const svgPath = path.join(OUT_DIR, base + '.svg');
  const pngPath = path.join(OUT_DIR, base + '.png');

  console.log(`叠字：${dim.w}×${dim.h}（${platform}）`);
  console.log(`  标题：${title}`);
  if (kicker) console.log(`  标签：${kicker}`);

  const r = renderOverlayCover({
    imageFile: bg,
    outSvg: svgPath,
    w: dim.w, h: dim.h,
    title, kicker, foot,
    accent: val('--accent') || '#7CE0B0',
    darken: val('--darken') ? Number(val('--darken')) : 0.42,
  });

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
