/**
 * 叠字工序：把 AI 底图当背景，文字用模板叠上去（路线 B 的后半段）。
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
 * 版式为什么从「一套」变成「四种结构」：
 *   原实现只有 kicker + 大标题 + foot，每张封面长一个样，本质上是在赌画面描述。
 *   用户指出封面逻辑应该是**提炼平台爆款封面共性 → 用模板统一制作**。
 *   于是拆出 `cover-spec.mjs`（量化规格 + 结构判定）与 `overlay-templates.mjs`（四套版式）。
 *   本文件只剩「读图 → 选结构 → 渲染 → 自检」的编排。
 *
 * 关键设计：
 *   1. 底图用 base64 内嵌（不依赖外链，Chrome 截图时不会因跨域/网络失败变空图）
 *   2. **必须加遮罩**：AI 底图明暗不可控，白字压在亮处会看不清
 *   3. 标题字号自适应，但**不跌破画高 8%** —— 那是缩略图可读的硬底线
 *   4. 位置避开底部平台标题条与右侧角标区（爆款位置雷区）
 */

import fs from 'node:fs';
import path from 'node:path';
import { overlayCover } from './overlay-templates.mjs';
import { auditCover, pickStructure } from './cover-spec.mjs';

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

/**
 * 渲染「底图 + 叠字」的封面 SVG（兼容旧签名）。
 *
 * @param {object} o
 * @param {number} o.w 画布宽
 * @param {number} o.h 画布高
 * @param {string} o.image data URL（底图）
 * @param {string} o.title 主标题
 * @param {string} [o.structure] 结构：statement/list/contrast/result，不给则自动判定
 * @param {string} [o.kicker] 小标签（栏目名/人群词）
 * @param {string} [o.sub] 信息补全行（补人群/场景）
 * @param {string} [o.before] 对比型「以前」
 * @param {string} [o.after] 对比型「现在」
 * @param {string} [o.accent] 强调色
 * @param {string} [o.foot] 底部小字（账号名）
 * @returns {string} SVG
 */
export function overlayCoverSvg(o) {
  return overlayCover(o).svg;
}

/**
 * 一张图走完全流程：底图 + 叠字 → SVG 落盘 → 自检。
 *
 * @param {object} o { imageFile, outSvg, w, h, title, structure, kicker, sub, before, after, accent, foot, theme, zoneTop, zoneBot, scrim }
 * @returns {{svgPath:string,w:number,h:number,structure:string,lines:string[],size:number,theme:string,issues:string[]}}
 */
export function renderOverlayCover(o) {
  var r = overlayCover({
    w: o.w, h: o.h,
    // 不传底图 = 纯色大字卡（抖音 9:16 生图失败后的正路，见 overlay-templates.mjs）
    image: o.imageFile ? fileToDataUrl(o.imageFile) : null,
    bgColor: o.bgColor || '',
    title: o.title,
    structure: o.structure,
    kicker: o.kicker, sub: o.sub,
    before: o.before, after: o.after,
    accent: o.accent || undefined, foot: o.foot,
    // 配色与可用区：由 scripts/overlay.mjs 分析底图后传入；不传 = 旧行为
    theme: o.theme,
    // 预设：字体族 + 字重纪律 + 强调色（账号矩阵按号选预设）
    preset: o.preset,
    font: o.font, weights: o.weights, family: o.family,
    zoneTop: o.zoneTop, zoneBot: o.zoneBot,
    scrim: o.scrim,
  });
  fs.mkdirSync(path.dirname(o.outSvg), { recursive: true });
  fs.writeFileSync(o.outSvg, r.svg, 'utf8');

  // 自检不拦出图（挡住会让人交不了货），但必须如实报出来
  var issues = auditCover({
    w: o.w, h: o.h,
    structure: r.structure,
    title: o.title,
    titleSize: r.size,
    lines: r.lines,
    textBottom: r.textBottom,
    theme: r.theme,
    zoneTop: o.zoneTop, zoneBot: o.zoneBot,
  });

  return {
    svgPath: o.outSvg, w: o.w, h: o.h,
    structure: r.structure, lines: r.lines, size: r.size,
    textBottom: r.textBottom, truncated: r.truncated, theme: r.theme,
    issues: issues,
  };
}

export { pickStructure };
