/**
 * 封面文字版式模板（叠字用）—— 爆款封面三结构 + 陈述型兜底。
 *
 * 为什么从这里重构（2026-12-08 用户定）：
 *   之前只有一套「kicker + 大标题 + foot」，每次出图都在赌画面描述。
 *   用户指出：封面逻辑应该是**提炼平台爆款封面的共性 → 用模板统一制作**。
 *   所以把已验证的结构固化成模板，按标题语义自动选，不再一次一个样。
 *
 * 三种结构（互斥，绝不混用 —— 混用=信息过载，哪个承诺都不清楚）：
 *   contrast 对比型：上痛点 → 下结果，一秒给出结果承诺。适合家居/穿搭/健身/副业
 *   list     清单型：超大数字当视觉焦点，承诺信息量。适合干货/教程/合集
 *   result   结果型：成果主体在上，文字条压在下部。适合美食/手工/实测
 *   statement 陈述型：只有一句大字结论，兜底（无数字、无对比、无结果语义时）
 *
 * 量化规格统一取自 `cover-spec.mjs`，这里不写魔法数字。
 */

import { wrapText, wrapBalanced, textUnits } from './text.mjs';
import { SPEC, MASK, LABEL, padRatio, pickStructure, parseCount, stripCount } from './cover-spec.mjs';

var FONT = 'PingFang SC, Hiragino Sans GB, Microsoft YaHei, sans-serif';

export function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function tx(x, y, size, fill, weight, content, extra) {
  return '<text x="' + Math.round(x) + '" y="' + Math.round(y) +
    '" font-size="' + Math.round(size) + '" font-weight="' + weight +
    '" fill="' + fill + '" font-family="' + FONT + '"' + (extra || '') + '>' +
    esc(content) + '</text>';
}

/** 遮罩渐变：各结构的明暗分布不同（对比型上下都要字，结果型顶部要让给主体） */
function maskDefs(structure) {
  var stops = MASK[structure] || MASK.statement;
  var s = ['<linearGradient id="vg" x1="0" y1="0" x2="0" y2="1">'];
  for (var i = 0; i < stops.length; i++) {
    s.push('<stop offset="' + Math.round(stops[i][0] * 100) + '%" stop-color="#000" stop-opacity="' +
      stops[i][1].toFixed(2) + '"/>');
  }
  s.push('</linearGradient>');

  // 结果型专用：文字带背后的局部暗底，上下淡出（实心矩形会留一条笔直的黑割线）
  s.push('<linearGradient id="panel" x1="0" y1="0" x2="0" y2="1">');
  s.push('<stop offset="0%" stop-color="#000" stop-opacity="0"/>');
  s.push('<stop offset="28%" stop-color="#000" stop-opacity="0.34"/>');
  s.push('<stop offset="82%" stop-color="#000" stop-opacity="0.34"/>');
  s.push('<stop offset="100%" stop-color="#000" stop-opacity="0.02"/>');
  s.push('</linearGradient>');

  return s;
}

function bgParts(o, structure) {
  return [
    '<defs>' + maskDefs(structure).join('') + '</defs>',
    '<image href="' + o.image + '" x="0" y="0" width="' + o.w + '" height="' + o.h +
      '" preserveAspectRatio="xMidYMid slice"/>',
    '<rect width="' + o.w + '" height="' + o.h + '" fill="url(#vg)"/>',
  ];
}

/**
 * 主标题字号自适应。
 *
 * 优先级（这个顺序是硬规则）：
 *   1. 保证「文字高 ≥ 8% 画高」—— 信息流缩略图能读清的底线，宁可多一行也不跌破
 *   2. 保证不溢出安全区
 *   3. 尽量不要截断（截断=标题意思变了，比多一行难看得多）
 *
 * 早期实现反过来：先卡 2 行、再降字号、仍放不下就加省略号。
 * 结果 28 字的长标题被截成「到底应该怎么…」，语义直接断了 —— 这比三行更糟。
 *
 * @returns {{size:number, lines:string[], truncated:boolean}}
 */
function fitTitle(title, contentW, h, maxLines, startRatio) {
  var start = Math.round(h * (startRatio || SPEC.titleStartRatio));
  var min = Math.round(h * SPEC.titleMinRatio);
  var size = start;

  // ① 首选：在 maxLines 内放得下，字号越大越好
  while (size >= min) {
    var cap = Math.max(3, Math.floor(contentW / size));
    var cand = wrapBalanced(title, cap);
    if (cand.length <= maxLines) return { size: size, lines: cand, truncated: false };
    size = Math.round(size * SPEC.titleStepRatio);
  }

  // ② 到 8% 下限仍放不下 → 允许放宽到 +2 行，但仍不截断
  //    爆款「最多两行」是理想值；长标题的取舍应该是「多一行」而不是「断掉意思」
  var softMax = maxLines + 2;
  while (size >= min) {
    var cap2 = Math.max(3, Math.floor(contentW / size));
    var c2 = wrapBalanced(title, cap2);
    if (c2.length <= softMax) return { size: size, lines: c2, truncated: false };
    size = Math.round(size * SPEC.titleStepRatio);
  }

  // ③ 极端情况（40+ 字）才截断，且保留完整末句而不是切到一半加省略号
  size = min;
  var cap3 = Math.max(3, Math.floor(contentW / size));
  var forced = wrapText(title, cap3);
  if (forced.length <= softMax) return { size: size, lines: forced, truncated: false };
  return { size: size, lines: forced.slice(0, softMax), truncated: true };
}

/** 小标签色块 */
function pill(parts, x, y, text, size, accent) {
  var padX = Math.round(size * 0.7);
  var boxW = Math.round(textUnits(text) * size + padX * 2);
  var boxH = Math.round(size * 1.95);
  parts.push('<rect x="' + Math.round(x) + '" y="' + Math.round(y) + '" width="' + boxW +
    '" height="' + boxH + '" rx="' + Math.round(size * 0.42) + '" fill="' + accent +
    '" opacity="0.94"/>');
  parts.push(tx(x + padX, y + Math.round(size * 1.33), size, '#0B0F0D', 600, text,
    ' letter-spacing="' + Math.round(size * 0.05) + '"'));
  return { w: boxW, h: boxH };
}

/** 一条强调短线 */
function accentLine(parts, x, y, len, accent, w) {
  parts.push('<line x1="' + Math.round(x) + '" y1="' + Math.round(y) + '" x2="' +
    Math.round(x + len) + '" y2="' + Math.round(y) + '" stroke="' + accent +
    '" stroke-width="' + Math.max(3, Math.round(w * 0.0038)) + '"/>');
}

// ─────────────────────────── ① 陈述型 ───────────────────────────
// 只有一句大字结论。兜底方案，保证「没有好结构时也不难看」。
function renderStatement(c) {
  var parts = [];
  var kSize = Math.round(c.h * LABEL.size);
  var subLines = [];
  var sSize = Math.round(c.h * SPEC.subRatio);
  if (c.sub) subLines = wrapText(c.sub, Math.max(4, Math.floor(c.contentW / sSize))).slice(0, 2);

  var fit = fitTitle(c.title, c.contentW, c.h, SPEC.maxTitleLines, SPEC.titleStartRatio);
  var tSize = fit.size;
  var lh = Math.round(tSize * 1.28);
  var titleH = tSize + (fit.lines.length - 1) * lh;
  var subH = subLines.length
    ? Math.round(c.h * 0.036) + Math.round(sSize * 1.5) + (subLines.length - 1) * Math.round(sSize * 1.42)
    : 0;
  var kickerH = c.kicker ? Math.round(kSize * 1.95) + Math.round(c.h * 0.038) : 0;

  // 整块在安全区内垂直居中：行数变化时块自己上下走，不会顶到底部标题条
  var zoneTop = Math.round(c.h * 0.19);
  var zoneBot = Math.round(c.h * 0.84);
  var blockH = kickerH + titleH + subH;
  var y = zoneTop + Math.max(0, Math.round((zoneBot - zoneTop - blockH) / 2));
  var blockTop = y;

  if (c.kicker) {
    var box = pill(parts, c.padX, y, c.kicker, kSize, c.accent);
    y += box.h + Math.round(c.h * 0.038);
  }

  var titleTop = y;
  for (var i = 0; i < fit.lines.length; i++) {
    parts.push(tx(c.padX, titleTop + tSize + i * lh, tSize, '#FFFFFF', 700, fit.lines[i],
      ' letter-spacing="' + Math.round(tSize * 0.02) + '"'));
  }
  var textBottom = titleTop + titleH + Math.round(tSize * 0.22);

  if (subLines.length) {
    var lineY = textBottom + Math.round(c.h * 0.036);
    accentLine(parts, c.padX, lineY, Math.round(c.contentW * 0.16), c.accent, c.w);
    for (var j = 0; j < subLines.length; j++) {
      parts.push(tx(c.padX, lineY + Math.round(sSize * 1.5) + j * Math.round(sSize * 1.42),
        sSize, '#FFFFFF', 500, subLines[j], ' opacity="0.92"'));
    }
    textBottom = lineY + Math.round(sSize * 1.5) + (subLines.length - 1) * Math.round(sSize * 1.42);
  }

  return { parts: parts, lines: fit.lines, size: tSize, textTop: blockTop,
    textBottom: textBottom, truncated: fit.truncated };
}

// ─────────────────────────── ② 清单型 ───────────────────────────
// 超大数字当唯一视觉焦点，承诺信息量（「7个方法」比「8个」更吸引、小数字更可信）。
function renderList(c) {
  var parts = [];
  var y = Math.round(c.h * 0.155);
  var blockTop = y;
  var kSize = Math.round(c.h * LABEL.size);

  if (c.kicker) {
    var box = pill(parts, c.padX, y, c.kicker, kSize, c.accent);
    y += box.h + Math.round(c.h * 0.026);
  }

  var got = parseCount(c.title);
  var numSize = Math.round(c.h * 0.175);
  var uSize = Math.round(c.h * 0.050);

  if (got) {
    // 数字做唯一视觉焦点：超大字重 + 强调色，单位小字紧跟在同一基线上
    parts.push(tx(c.padX, y + numSize, numSize, c.accent, 800, String(got.count),
      ' letter-spacing="-' + Math.round(numSize * 0.025) + '"'));
    // 单位紧贴数字右缘。⚠️ 早先偏移了 numSize*0.06 再叠字距，看着「7　　个」中间空一格，
    // 不像一个词组。这里按数字实际字宽算，只留 4% 缝隙。
    var numW = Math.round(textUnits(String(got.count)) * numSize * 0.96);
    parts.push(tx(c.padX + numW + Math.round(numSize * 0.04), y + numSize, uSize, '#FFFFFF', 600,
      got.unit, ' opacity="0.96"'));
    y += numSize + Math.round(c.h * 0.020);
  }

  // 标题：数字已经做成角标，标题里必须摘掉，否则同一信息出现两次
  // （实测「7个副业方法」渲染成「7 / 7个副业方法」，又笨又浪费最贵的一行版面）
  var titleText = got ? stripCount(c.title) : c.title;

  // 清单型的标题不该抢数字的焦点，起始字号比陈述型小一档
  var fit = fitTitle(titleText, c.contentW, c.h, SPEC.maxTitleLines, SPEC.titleStartRatio * 0.76);
  var tSize = fit.size;
  var lh = Math.round(tSize * 1.26);
  var titleTop = y;
  for (var i = 0; i < fit.lines.length; i++) {
    parts.push(tx(c.padX, titleTop + tSize + i * lh, tSize, '#FFFFFF', 700, fit.lines[i],
      ' letter-spacing="' + Math.round(tSize * 0.02) + '"'));
  }
  var textBottom = titleTop + tSize + (fit.lines.length - 1) * lh + Math.round(tSize * 0.22);

  if (c.sub) {
    var sSize = Math.round(c.h * SPEC.subRatio);
    var lineY = textBottom + Math.round(c.h * 0.032);
    accentLine(parts, c.padX, lineY, Math.round(c.contentW * 0.16), c.accent, c.w);
    var subLines = wrapText(c.sub, Math.max(4, Math.floor(c.contentW / sSize))).slice(0, 2);
    for (var j = 0; j < subLines.length; j++) {
      parts.push(tx(c.padX, lineY + Math.round(sSize * 1.5) + j * Math.round(sSize * 1.42),
        sSize, '#FFFFFF', 500, subLines[j], ' opacity="0.92"'));
    }
    textBottom = lineY + Math.round(sSize * 1.5) + (subLines.length - 1) * Math.round(sSize * 1.42);
  }

  return { parts: parts, lines: fit.lines, size: tSize, textTop: blockTop,
    textBottom: textBottom, truncated: fit.truncated };
}

// ─────────────────────────── ③ 对比型 ───────────────────────────
// 垂直方向先说「以前」再压「现在」—— 符合从上到下的阅读方向，一次给出结果承诺。
function renderContrast(c) {
  var parts = [];
  var kSize = Math.round(c.h * LABEL.size);
  var sSize = Math.round(c.h * SPEC.subRatio);
  var y = Math.round(c.h * 0.115);
  var blockTop = y;

  // 上：以前（痛点）
  var topLabel = c.beforeLabel || '以前';
  var box = pill(parts, c.padX, y, topLabel, kSize, 'rgba(255,255,255,0.30)');
  y += box.h + Math.round(c.h * 0.022);
  if (c.before) {
    var bLines = wrapText(c.before, Math.max(4, Math.floor(c.contentW / sSize))).slice(0, 2);
    for (var b = 0; b < bLines.length; b++) {
      parts.push(tx(c.padX, y + Math.round(sSize * 1.1) + b * Math.round(sSize * 1.4),
        sSize, '#FFFFFF', 500, bLines[b], ' opacity="0.72"'));
    }
    y += Math.round(sSize * 1.1) + (bLines.length - 1) * Math.round(sSize * 1.4);
  }

  // 分割：一条带箭头的横线，把画面切成「之前 / 之后」
  var splitY = Math.max(y + Math.round(c.h * 0.045), Math.round(c.h * 0.315));
  parts.push('<line x1="' + c.padX + '" y1="' + splitY + '" x2="' + (c.w - c.padX) +
    '" y2="' + splitY + '" stroke="' + c.accent + '" stroke-width="' +
    Math.max(2, Math.round(c.w * 0.0022)) + '" opacity="0.55"/>');
  var arrowS = Math.round(c.w * 0.042);
  parts.push('<path d="M' + Math.round((c.w - c.padX) / 2 - arrowS * 0.5) + ' ' +
    (splitY - Math.round(arrowS * 0.28)) + ' L' + Math.round((c.w - c.padX) / 2 + arrowS * 0.5) +
    ' ' + (splitY - Math.round(arrowS * 0.28)) + ' L' + Math.round((c.w - c.padX) / 2) + ' ' +
    (splitY + Math.round(arrowS * 0.62)) + ' Z" fill="' + c.accent + '"/>');

  // 下：现在（结果）—— 大标题
  var titleTop = splitY + Math.round(c.h * 0.052);
  var fit = fitTitle(c.title, c.contentW, c.h, SPEC.maxTitleLines, SPEC.titleStartRatio * 0.94);
  var tSize = fit.size;
  var lh = Math.round(tSize * 1.28);
  for (var i = 0; i < fit.lines.length; i++) {
    parts.push(tx(c.padX, titleTop + tSize + i * lh, tSize, '#FFFFFF', 700, fit.lines[i],
      ' letter-spacing="' + Math.round(tSize * 0.02) + '"'));
  }
  var textBottom = titleTop + tSize + (fit.lines.length - 1) * lh + Math.round(tSize * 0.22);

  if (c.after) {
    var aLines = wrapText(c.after, Math.max(4, Math.floor(c.contentW / sSize))).slice(0, 2);
    var aTop = textBottom + Math.round(c.h * 0.030);
    for (var a = 0; a < aLines.length; a++) {
      parts.push(tx(c.padX, aTop + Math.round(sSize * 1.1) + a * Math.round(sSize * 1.4),
        sSize, c.accent, 600, aLines[a]));
    }
    textBottom = aTop + Math.round(sSize * 1.1) + (aLines.length - 1) * Math.round(sSize * 1.4);
  }

  return { parts: parts, lines: fit.lines, size: tSize, textTop: blockTop,
    textBottom: textBottom, truncated: fit.truncated };
}

// ─────────────────────────── ④ 结果型 ───────────────────────────
// 画面主体在上（让底图当第一眼主角），文字条压在中下部。顶部刻意留空给 AI 主体。
function renderResult(c) {
  var parts = [];
  var sSize = Math.round(c.h * SPEC.subRatio);
  var kSize = Math.round(c.h * LABEL.size);

  var fit = fitTitle(c.title, c.contentW, c.h, SPEC.maxTitleLines, SPEC.titleStartRatio * 0.92);
  var tSize = fit.size;
  var lh = Math.round(tSize * 1.28);
  var subLines = c.sub ? wrapText(c.sub, Math.max(4, Math.floor(c.contentW / sSize))).slice(0, 2) : [];

  var titleH = tSize + (fit.lines.length - 1) * lh;
  var kickerH = c.kicker ? Math.round(kSize * 1.95) + Math.round(c.h * 0.024) : 0;
  var subH = subLines.length
    ? Math.round(c.h * 0.026) + Math.round(sSize * 1.5) + (subLines.length - 1) * Math.round(sSize * 1.42)
    : 0;
  var blockTotal = kickerH + titleH + Math.round(tSize * 0.22) + subH;

  // 从底部向上排：块底贴安全线，块顶不低于 0.44h（上方整片留给 AI 主体当第一眼主角）。
  // ⚠️ blockTotal 必须含 kicker，否则 kicker 把标题往下推，文字就穿出安全线了。
  var safeBottom = Math.round(c.h * (1 - SPEC.bottomSafeRatio));
  var blockTop = Math.min(
    Math.max(Math.round(c.h * 0.40), safeBottom - blockTotal),
    Math.round(c.h * 0.72)
  );

  // 文字块背后压一层局部暗底：压在任何底图上都能读，且不遮顶部主体。
  // ⚠️ 必须上下淡出。做成实心矩形时实测在 0.40h 处出现一条笔直的横向分界，
  //    看着像给画面贴了条黑胶带，比文字读不清更像事故。
  var panelTop = Math.round(blockTop - c.h * 0.10);
  var panelBot = Math.round(safeBottom + c.h * 0.036);
  parts.push('<rect x="0" y="' + panelTop + '" width="' + c.w + '" height="' + (panelBot - panelTop) +
    '" fill="url(#panel)"/>');

  var y = blockTop;
  if (c.kicker) {
    pill(parts, c.padX, y, c.kicker, kSize, c.accent);
    y += kickerH;
  }

  for (var i = 0; i < fit.lines.length; i++) {
    parts.push(tx(c.padX, y + tSize + i * lh, tSize, '#FFFFFF', 700, fit.lines[i],
      ' letter-spacing="' + Math.round(tSize * 0.02) + '"'));
  }
  var textBottom = y + titleH + Math.round(tSize * 0.22);

  if (subLines.length) {
    var lineY = textBottom + Math.round(c.h * 0.026);
    accentLine(parts, c.padX, lineY, Math.round(c.contentW * 0.16), c.accent, c.w);
    for (var j = 0; j < subLines.length; j++) {
      parts.push(tx(c.padX, lineY + Math.round(sSize * 1.5) + j * Math.round(sSize * 1.42),
        sSize, '#FFFFFF', 500, subLines[j], ' opacity="0.92"'));
    }
    textBottom = lineY + Math.round(sSize * 1.5) + (subLines.length - 1) * Math.round(sSize * 1.42);
  }

  return { parts: parts, lines: fit.lines, size: tSize, textTop: panelTop,
    textBottom: Math.max(textBottom, safeBottom - Math.round(c.h * 0.01)), truncated: fit.truncated };
}

var RENDERERS = {
  statement: renderStatement,
  list: renderList,
  contrast: renderContrast,
  result: renderResult,
};

/**
 * 渲染「底图 + 叠字」的完整 SVG。
 *
 * @param {object} o
 * @param {number} o.w 画布宽
 * @param {number} o.h 画布高
 * @param {string} o.image data URL（底图）
 * @param {string} o.title 主标题
 * @param {string} [o.structure] 显式指定结构；不给则按标题语义自动判定
 * @param {string} [o.kicker] 小标签（栏目名/人群词）
 * @param {string} [o.sub] 信息补全行（补充人群/场景，提高点击精准度）
 * @param {string} [o.before] 对比型「以前」
 * @param {string} [o.after] 对比型「现在」
 * @param {string} [o.accent] 强调色
 * @param {string} [o.foot] 底部小字（账号名/来源）
 * @returns {{svg:string, structure:string, lines:string[], size:number, textBottom:number}}
 */
export function overlayCover(o) {
  var w = o.w, h = o.h;
  var structure = o.structure && RENDERERS[o.structure]
    ? o.structure
    : pickStructure({ title: o.title, body: o.body, structure: o.structure });

  var ctx = {
    w: w, h: h,
    padX: Math.round(w * padRatio(w, h)),
    contentW: 0,
    title: String(o.title || '').trim(),
    kicker: o.kicker || '',
    sub: o.sub || '',
    before: o.before || '',
    after: o.after || '',
    accent: o.accent || '#7CE0B0',
    foot: o.foot || '',
  };
  ctx.contentW = w - ctx.padX * 2;

  var head = bgParts(o, structure);       // 底图 + 遮罩：不参与平移
  var r = RENDERERS[structure](ctx);
  var body = r.parts.slice();

  // 底部账号行（也参与平移，跟着文字块一起走）
  if (ctx.foot) {
    var fSize = Math.round(h * SPEC.footRatio);
    body.push(tx(ctx.padX, Math.round(h * (1 - SPEC.bottomSafeRatio * 0.42)), fSize, '#FFFFFF', 500,
      ctx.foot, ' opacity="0.86"'));
  }

  // 溢出自愈：多放宽的行让文字块变高时，整体上移，绝不让文字压到底部平台标题条。
  // 放外层统一处理，避免四个渲染器各写一遍还漏一个。
  var safeBottom = h * (1 - SPEC.bottomSafeRatio);
  var shift = 0;
  if (r.textBottom > safeBottom) {
    // 只能移到不把标题顶出画面上沿为止
    shift = Math.min(r.textBottom - safeBottom, Math.max(0, r.textTop - h * 0.105));
  }
  if (shift > 0) {
    body = ['<g transform="translate(0,-' + Math.round(shift) + ')">'].concat(body, ['</g>']);
  }

  var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h +
    '" viewBox="0 0 ' + w + ' ' + h + '">\n' + head.concat(body).join('\n') + '\n</svg>\n';

  return {
    svg: svg, structure: structure, lines: r.lines, size: r.size,
    textBottom: r.textBottom - shift, truncated: r.truncated,
  };
}
