/**
 * 叠字工序：把 AI 底图当背景，文字用 SVG 叠上去（路线 B 的后半段）。
 *
 * 为什么要有这道工序（2026-12-08 用户定）：
 *   AI 只出**纯净底图**（不许有任何文字/字母），文字一律后期叠。
 *   理由：模型画中文必乱码，而且标题要能改、要能换字体、要保证不出错别字。
 *   这是社区主流做法，也是唯一能让中文 100% 准确的路线。
 *
 * 和路线 A（纯文字卡）的区别：
 *   A：纯色/纸纹背景 + 文字 → services/card/render.mjs
 *   B：AI 底图 + 遮罩 + 文字 → 本文件
 *
 * 关键设计：
 *   1. 底图用 base64 内嵌（不依赖外链，Chrome 截图时不会因为跨域/网络失败而空图）
 *   2. **必须加遮罩**：AI 底图明暗不可控，不加遮罩白字压在亮处会看不清
 *      （实测风险：柔光/天空类底图上半部接近白色，白字直接消失）
 *   3. 遮罩用「上深下浅」的线性渐变 —— 标题在偏上，正文在偏下，各自都有对比度
 *   4. 标题自动缩字号：字多就降级，绝不溢出画面
 */

import fs from 'node:fs';
import path from 'node:path';
import { wrapText, wrapBalanced, textUnits } from './text.mjs';

var FONT = 'PingFang SC, Hiragino Sans GB, Microsoft YaHei, sans-serif';

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function tx(x, y, size, fill, weight, content, extra) {
  return '<text x="' + Math.round(x) + '" y="' + Math.round(y) +
    '" font-size="' + Math.round(size) + '" font-weight="' + weight +
    '" fill="' + fill + '" font-family="' + FONT + '"' + (extra || '') + '>' +
    esc(content) + '</text>';
}

/**
 * 读图片文件转 data URL。
 * ⚠️ 别信后缀看魔数：智谱返回 JPEG 但后缀常写成 .png。
 */
export function fileToDataUrl(file) {
  var buf = fs.readFileSync(file);
  var mime = 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8) mime = 'image/jpeg';
  else if (buf.slice(0, 4).toString('ascii') === 'RIFF') mime = 'image/webp';
  return 'data:' + mime + ';base64,' + buf.toString('base64');
}

/** 把长标题按语义折行，最多 maxLines 行，放不下返回 null */
function fitTitle(title, maxUnits, maxLines) {
  // 用 wrapBalanced 而不是 wrapText：让各行长度均衡。
  // 实测（2026-12-08）wrapText 会把「副业怎么跑」拆成「副业怎 / 么跑」——
  // 画面看着像断错了词，很难看。wrapBalanced 会把 12 字均分成 6+6。
  var lines = wrapBalanced(title, maxUnits);
  if (lines.length <= maxLines) return lines;
  return null;
}

/**
 * 渲染「底图 + 叠字」的封面 SVG。
 *
 * @param {object} o
 * @param {number} o.w 画布宽
 * @param {number} o.h 画布高
 * @param {string} o.image data URL（底图）
 * @param {string} o.title 主标题（叠在偏上）
 * @param {string} [o.kicker] 小标签（标题上方）
 * @param {string} [o.foot] 底部小字（来源/账号）
 * @param {string} [o.accent] 强调色（标签块/分隔线）
 * @param {number} [o.darken] 遮罩强度 0~1，默认 0.42
 * @returns {string} SVG
 */
export function overlayCoverSvg(o) {
  var w = o.w, h = o.h;
  var accent = o.accent || '#FFFFFF';
  var darken = typeof o.darken === 'number' ? o.darken : 0.42;
  var pad = Math.round(w * 0.088);
  var contentW = w - pad * 2;

  var parts = [];
  parts.push('<defs>');
  // 上深下浅的遮罩：标题在偏上，需要更强对比；底部保留画面透气感
  parts.push('<linearGradient id="vg" x1="0" y1="0" x2="0" y2="1">');
  parts.push('<stop offset="0%" stop-color="#000" stop-opacity="' + darken.toFixed(2) + '"/>');
  parts.push('<stop offset="42%" stop-color="#000" stop-opacity="' + (darken * 0.55).toFixed(2) + '"/>');
  parts.push('<stop offset="72%" stop-color="#000" stop-opacity="' + (darken * 0.8).toFixed(2) + '"/>');
  parts.push('<stop offset="100%" stop-color="#000" stop-opacity="' + (darken * 0.9).toFixed(2) + '"/>');
  parts.push('</linearGradient>');
  parts.push('</defs>');

  // 1. 底图铺满（object-fit: cover 的手写等价：preserveAspectRatio 裁切填满）
  parts.push('<image href="' + o.image + '" x="0" y="0" width="' + w + '" height="' + h +
    '" preserveAspectRatio="xMidYMid slice"/>');
  // 2. 遮罩
  parts.push('<rect width="' + w + '" height="' + h + '" fill="url(#vg)"/>');

  var y = Math.round(h * 0.30); // 标题区起点：偏上 1/3

  // 3. 小标签
  if (o.kicker) {
    var kSize = Math.round(w * 0.030);
    var kPadX = Math.round(w * 0.022);
    var kPadY = Math.round(kSize * 0.62);
    var kUnits = textUnits(o.kicker);
    var kBoxW = Math.round(kUnits * kSize + kPadX * 2);
    parts.push('<rect x="' + pad + '" y="' + (y - Math.round(kSize * 1.15)) +
      '" width="' + kBoxW + '" height="' + Math.round(kSize * 2) +
      '" rx="' + Math.round(kSize * 0.35) + '" fill="' + accent + '" opacity="0.92"/>');
    parts.push(tx(pad + kPadX, y + Math.round(kSize * 0.28), kSize, '#0B0F0D', 600, o.kicker,
      ' letter-spacing="' + Math.round(w * 0.0012) + '"'));
    y += Math.round(kSize * 2.2);
  }

  // 4. 主标题：自动缩字号，先降行数上限再降字号
  var maxLines = o.maxLines || 3;
  var tSize = Math.round(w * 0.088);
  var minSize = Math.round(w * 0.050);
  var lines = null;
  while (tSize >= minSize) {
    var units = Math.floor(contentW / tSize);
    lines = fitTitle(o.title, units, maxLines);
    if (lines) break;
    tSize = Math.round(tSize * 0.94);
  }
  if (!lines) {
    // 极端长的标题：截到 maxLines 行，最后一行加省略号（宁可截也不溢出）
    var unitsF = Math.floor(contentW / minSize);
    lines = wrapText(o.title, unitsF).slice(0, maxLines);
    var last = lines[lines.length - 1] || '';
    if (last.length > 1) lines[lines.length - 1] = last.slice(0, -1) + '…';
    tSize = minSize;
  }

  var lh = 1.28;
  for (var i = 0; i < lines.length; i++) {
    parts.push(tx(pad, y + tSize * (i === 0 ? 1 : 1 + lh * i), tSize, '#FFFFFF', 700,
      lines[i], ' letter-spacing="' + Math.round(w * 0.0016) + '"'));
  }

  // 5. 底部小字 + 强调线
  if (o.foot) {
    var fSize = Math.round(w * 0.026);
    var fy = h - Math.round(h * 0.088);
    parts.push('<line x1="' + pad + '" y1="' + (fy - Math.round(fSize * 2.1)) +
      '" x2="' + (pad + Math.round(contentW * 0.18)) + '" y2="' + (fy - Math.round(fSize * 2.1)) +
      '" stroke="' + accent + '" stroke-width="' + Math.max(3, Math.round(w * 0.0035)) + '"/>');
    parts.push(tx(pad, fy, fSize, '#FFFFFF', 500, o.foot, ' opacity="0.88"'));
  }

  return '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h +
    '" viewBox="0 0 ' + w + ' ' + h + '">\n' + parts.join('\n') + '\n</svg>\n';
}

/**
 * 一张图走完全流程：底图 + 叠字 → SVG 落盘。
 *
 * @param {object} o { imageFile, outSvg, w, h, title, kicker, foot, accent, darken }
 * @returns {{svgPath:string,w:number,h:number}}
 */
export function renderOverlayCover(o) {
  var svg = overlayCoverSvg({
    w: o.w, h: o.h,
    image: fileToDataUrl(o.imageFile),
    title: o.title, kicker: o.kicker, foot: o.foot,
    accent: o.accent, darken: o.darken,
  });
  fs.mkdirSync(path.dirname(o.outSvg), { recursive: true });
  fs.writeFileSync(o.outSvg, svg, 'utf8');
  return { svgPath: o.outSvg, w: o.w, h: o.h };
}
