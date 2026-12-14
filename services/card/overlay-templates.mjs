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
import { SPEC, MASK, MASK_LIGHT, THEME, LABEL, padRatio, pickStructure, parseCount, stripCount } from './cover-spec.mjs';
import { FONTS, WEIGHTS, resolvePreset, coverThemeFromPreset } from './presets.mjs';

/**
 * 封面叠字的字体族：**跟随预设**，不再写死无衬线。
 *
 * ⚠️ 2026-12-14 修正：原来这里写死 `PingFang SC`（无衬线），
 *    所有封面都是无衬线粗字，所以「太素、太丑」。
 *    Editorial 预设要用衬线（Songti），Swiss 用无衬线（PingFang/Inter）。
 *    字体族由 theme.font 传进来，没传就兜底无衬线。
 */
function fontOf(t) {
  return (t && t.font) || FONTS.sans;
}

/**
 * 字重：**越大越细**。
 *
 * ⚠️ 2026-12-14 修正（这是「封面像微商海报」的直接原因）：
 *    原来大标题写死 700、大数字 800。90px 的字用 700，瞬间从
 *    「瑞士国际主义/杂志感」掉到「微商海报」。
 *    guizang-social-card-skill 把「越大越细」列为不可协商的硬规则：
 *      大字号 → 细字重（300 上下）；小标签 → 粗（600）；
 *    Swiss 的大字甚至要 ≤300。
 *    这里按角色取：display(大字)=300 / hero=320 / sub=500 / label=600。
 */
function weightOf(t, role) {
  var w = (t && t.weights) || WEIGHTS;
  return w[role] != null ? w[role] : WEIGHTS[role] != null ? WEIGHTS[role] : 400;
}

export function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function tx(x, y, size, fill, weight, content, extra, font) {
  return '<text x="' + Math.round(x) + '" y="' + Math.round(y) +
    '" font-size="' + Math.round(size) + '" font-weight="' + weight +
    '" fill="' + fill + '" font-family="' + (font || FONTS.sans) + '"' + (extra || '') + '>' +
    esc(content) + '</text>';
}

/** 遮罩渐变：各结构的明暗分布不同（对比型上下都要字，结果型顶部要让给主体） */
function maskDefs(structure, t) {
  var theme = t || THEME.dark;
  var table = theme.mask || MASK;
  var stops = table[structure] || table.statement;
  // 亮底用白遮罩提亮、暗底用黑遮罩压暗 —— 同一个渐变定义，换个色就换方案
  var tone = theme.fg === '#14181A' ? '#FFF' : '#000';
  var s = ['<linearGradient id="vg" x1="0" y1="0" x2="0" y2="1">'];
  for (var i = 0; i < stops.length; i++) {
    s.push('<stop offset="' + Math.round(stops[i][0] * 100) + '%" stop-color="' + tone +
      '" stop-opacity="' + stops[i][1].toFixed(2) + '"/>');
  }
  s.push('</linearGradient>');

  // 结果型专用：文字带背后的局部底色，上下淡出（实心矩形会留一条笔直的割线）
  s.push('<linearGradient id="panel" x1="0" y1="0" x2="0" y2="1">');
  s.push('<stop offset="0%" stop-color="' + tone + '" stop-opacity="0"/>');
  s.push('<stop offset="28%" stop-color="' + tone + '" stop-opacity="' +
    (theme.fg === '#14181A' ? '0.30' : '0.34') + '"/>');
  s.push('<stop offset="82%" stop-color="' + tone + '" stop-opacity="' +
    (theme.fg === '#14181A' ? '0.30' : '0.34') + '"/>');
  s.push('<stop offset="100%" stop-color="' + tone + '" stop-opacity="0.02"/>');
  s.push('</linearGradient>');

  // 文字带专用（statement/contrast/list 用）：比 panel 更宽、更柔。
  //
  // 为什么需要（2026-12-09 实测）：全图统一渐变遮罩是「压全屏」，
  // 压不出文字与背景的**局部**对比 —— 白字压在笔记本这种中灰主体上，
  // 遮罩加到能看清字时，整张图已经发灰；加得轻，字又读不清。
  // 参考 guizang-social-card-skill / baoyu-skills 的做法：文字必须有自己的
  // 「底色带」（scrim），只在文字块所处的高度区间加深，其余区域保持干净。
  // 上下淡出到 0，不留直线割线。
  //
  // ⚠️ 亮底深字时这个 scrim 是**白色**（提亮背景 → 深字更清楚），
  //    且强度低于黑版：白遮罩加过头，浅木桌面会变成一片死白、失去质感。
  var scrimDark = ['0', '0.50', '0.56', '0.44', '0'];
  var scrimLight = ['0', '0.26', '0.30', '0.22', '0'];
  var scrim = theme.fg === '#14181A' ? scrimLight : scrimDark;
  s.push('<linearGradient id="scrim" x1="0" y1="0" x2="0" y2="1">');
  s.push('<stop offset="0%" stop-color="' + tone + '" stop-opacity="0"/>');
  s.push('<stop offset="18%" stop-color="' + tone + '" stop-opacity="' + scrim[1] + '"/>');
  s.push('<stop offset="55%" stop-color="' + tone + '" stop-opacity="' + scrim[2] + '"/>');
  s.push('<stop offset="86%" stop-color="' + tone + '" stop-opacity="' + scrim[3] + '"/>');
  s.push('<stop offset="100%" stop-color="' + tone + '" stop-opacity="0"/>');
  s.push('</linearGradient>');

  return s;
}

function bgParts(o, structure, theme) {
  var head = ['<defs>' + maskDefs(structure, theme).join('') + '</defs>'];

  if (o.image) {
    head.push('<image href="' + o.image + '" x="0" y="0" width="' + o.w + '" height="' + o.h +
      '" preserveAspectRatio="xMidYMid slice"/>');
    // 有底图才需要压遮罩 —— 纯色底不存在「亮暗不可控」的问题
    head.push('<rect width="' + o.w + '" height="' + o.h + '" fill="url(#vg)"/>');
  } else {
    // 无底图 = 纯色大字卡（路线「无图」）。
    //
    // 为什么要支持这条路（2026-12-09 实测得出）：
    //   抖音 9:16 的 AI 生图连续 3 次只出空白墙面/桌面纹理，sips 扩边又出灰带，
    //   硬凑一张照片封面是死路。guizang 的能力边界表里写得很清楚：
    //   满铺照片拿不到干净底图时，就该走纯色大字卡，而不是反复重生成。
    //
    // 复用它而不是另写一个模板，是为了共用同一套已验证的东西：
    //   Intl.Segmenter 按词折行、断词自检、字号下限、留白区避让。
    // ⚠️ 2026-12-14：原来纯色卡底色写死 #12211B（深绿）或 #F4ECE8，
    //    完全没用预设的 bg —— 结果 10 套预设渲染出来的纯色卡底全一样，
    //    swiss-ikb 的白底变成深绿，「两套视觉系统」在纯色卡上完全失效。
    //    改成优先用预设底色（theme.tag 是 safe 的浅色底，优先用它），
    //    其次 o.bgColor（调用方显式指定），最后才回落旧写死值。
    var pureBg = o.bgColor || theme.bg || (theme.fg === '#14181A' ? '#F4ECE8' : '#12211B');
    head.push('<rect width="' + o.w + '" height="' + o.h + '" fill="' + pureBg + '"/>');
  }
  return head;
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
 * @param {number} [availH] 可用高度（px）。底图分析出留白区时传入，
 *   让字号适配**留白区**而不是全画布 —— 否则字比留白区还高，必然压到主体上。
 *   这是「位置对了但高度不匹配」的解，2026-12-09 实测得出。
 * @param {number} [maxLinesOverride] 行数上限覆盖。
 *   9:16 画布比 3:4 窄得多（同字号每行少放 2~3 个字），沿用「最多 2 行」
 *   会把正常长度的标题逼成 3 行、字号跌破 8% 下限。窄画布按比例多给一行
 *   才是「在缩略图里读得清」的解 —— 少一行但字小到看不清，毫无意义。
 * @param {number} [minPerLine] 每行最少字数。
 *   这是「别为了字号牺牲可读性」的下限。实测：10 字标题在 1008 宽画布上，
 *   230px 字号能塞进 3 行（每行 3~4 字）但读起来像竖排标语；
 *   「每行至少 4 字」会自动把字号降到 160 左右、变成 2 行，反而正常。
 * @returns {{size:number, lines:string[], truncated:boolean}}
 */
function fitTitle(title, contentW, h, maxLines, startRatio, availH, maxLinesOverride, minPerLine) {
  var start = Math.round(h * (startRatio || SPEC.titleStartRatio));
  var min = Math.round(h * SPEC.titleMinRatio);
  var size = start;
  if (maxLinesOverride) maxLines = maxLinesOverride;

  // 有高度预算时：字号必须满足「行数 × 行高 ≤ 预算」。
  // 行数随字号变小而变多，所以不能一次算完 —— 逐步试，取第一个同时满足
  // 行数上限与高度预算的字号；都不满足则保 8% 下限（可读性优先于不溢出）。
  function fits(sz, lineCap) {
    var cap = Math.max(3, Math.floor(contentW / sz));
    var cand = wrapBalanced(title, cap);
    if (cand.length > lineCap) return null;
    // 每行至少 minPerLine 个字（最后一个词很短时允许少一档，否则「AI」这种会永远不合格）
    if (minPerLine) {
      var short = 0;
      for (var q = 0; q < cand.length; q++) {
        if (textUnits(cand[q]) < minPerLine) short += 1;
      }
      if (short > 0 && cand.length > 1) return null;
    }
    if (availH != null) {
      var lh = Math.round(sz * 1.28);
      var need = sz + (cand.length - 1) * lh + Math.round(sz * 0.22);
      if (need > availH) return null;
    }
    return cand;
  }

  // ① 首选：在 maxLines 内放得下，字号越大越好
  while (size >= min) {
    var cand = fits(size, maxLines);
    if (cand) return { size: size, lines: cand, truncated: false };
    size = Math.round(size * SPEC.titleStepRatio);
  }

  // ② 到 8% 下限仍放不下 → 允许放宽到 +2 行，但仍不截断
  //    爆款「最多两行」是理想值；长标题的取舍应该是「多一行」而不是「断掉意思」
  var softMax = maxLines + 2;
  while (size >= min) {
    var c2 = fits(size, softMax);
    if (c2) return { size: size, lines: c2, truncated: false };
    size = Math.round(size * SPEC.titleStepRatio);
  }

  // ③ 到下限 + softMax 仍放不下：**继续加行，不截断**。
  //
  // 改这里的原因（2026-12-09 实测）：28 字标题在 8% 字号下每行只能放 7~8 单位，
  // 需要 5 行，而 softMax 是 4 —— 于是走 ④ 把末尾「这件事」直接截掉，
  // 标题变成「……副业跑起来」+ 省略号，意思变了。而图上看，5 行照样排得下安全区，
  // 只是不好看而已。「不好看」可以接受，「意思变了」不可以。
  //
  // 所以：截断只在**真的排不下安全区**时才发生（由调用方按 textBottom 判断），
  // 不在这里按行数先斩后奏。自检会把「行数过多」报出来，提示该拆副标题。
  size = min;
  var cap3 = Math.max(3, Math.floor(contentW / size));
  return { size: size, lines: wrapBalanced(title, cap3), truncated: false };
}

/** 小标签色块 */
/**
 * 标签胶囊。
 *
 * ⚠️ 2026-12-14 按视觉系统分语汇（这是两套系统最直观的差别）：
 *   Editorial → 圆角软胶囊 + 强调色填充（杂志里的栏目标签感）
 *   Swiss     → **直角矩形 + 只描边不填充**（瑞士国际主义明确禁止圆角卡片，
 *                guizang 的 bad smell 里写着「no rounded cards, no shadows」）
 * 原来一律圆角填充，所以所有预设看起来都是同一套「粉彩卡片」气质，
 * 换成 Swiss 预设时会和整体硬朗网格对不上。
 */
function pill(parts, x, y, text, size, accent, fgColor, family) {
  var padX = Math.round(size * 0.7);
  var boxW = Math.round(textUnits(text) * size + padX * 2);
  var boxH = Math.round(size * 1.95);
  var isSwiss = family === 'swiss';
  if (isSwiss) {
    // 直角细框：只留 1.5px 边线，内部透明
    parts.push('<rect x="' + Math.round(x) + '" y="' + Math.round(y) + '" width="' + boxW +
      '" height="' + boxH + '" fill="none" stroke="' + accent +
      '" stroke-width="' + Math.max(2, Math.round(size * 0.06)) + '"/>');
    parts.push(tx(x + padX, y + Math.round(size * 1.33), size, accent, WEIGHTS.label, text,
      ' letter-spacing="' + Math.round(size * 0.12) + '"', null));
  } else {
    parts.push('<rect x="' + Math.round(x) + '" y="' + Math.round(y) + '" width="' + boxW +
      '" height="' + boxH + '" rx="' + Math.round(size * 0.42) + '" fill="' + accent +
      '" opacity="0.94"/>');
    parts.push(tx(x + padX, y + Math.round(size * 1.33), size, fgColor || '#0B0F0D', 600, text,
      ' letter-spacing="' + Math.round(size * 0.05) + '"'));
  }
  return { w: boxW, h: boxH };
}

/**
 * 一条强调短线。
 *
 * ⚠️ 2026-12-14 按视觉系统分语汇：
 *   Swiss    → 发丝线（1-2px 细，长，克制）—— 瑞士风的「直线 + 网格」标志
 *   Editorial → 稍粗、稍短的一道（像杂志里的短分隔/重点线）
 */
function accentLine(parts, x, y, len, accent, w, family) {
  var isSwiss = family === 'swiss';
  var strokeW = isSwiss
    ? Math.max(1, Math.round(w * 0.0016))    // 发丝线
    : Math.max(3, Math.round(w * 0.0038));   // 杂志短重点线
  var lineLen = isSwiss ? Math.round(len * 1.7) : len;   // Swiss 线更长更克制
  parts.push('<line x1="' + Math.round(x) + '" y1="' + Math.round(y) + '" x2="' +
    Math.round(x + lineLen) + '" y2="' + Math.round(y) + '" stroke="' + accent +
    '" stroke-width="' + strokeW + '"/>');
}

// ─────────────────────────── ① 陈述型 ───────────────────────────
// 只有一句大字结论。兜底方案，保证「没有好结构时也不难看」。
function renderStatement(c) {
  var parts = [];
  var kSize = Math.round(c.h * LABEL.size);
  var subLines = [];
  var sSize = Math.round(c.h * SPEC.subRatio);
  if (c.sub) subLines = wrapText(c.sub, Math.max(4, Math.floor(c.contentW / sSize))).slice(0, 2);

  var kickerH = c.kicker ? Math.round(kSize * 1.95) + Math.round(c.h * 0.038) : 0;
  var subH = subLines.length
    ? Math.round(c.h * 0.036) + Math.round(sSize * 1.5) + (subLines.length - 1) * Math.round(sSize * 1.42)
    : 0;

  // 可用高度预算：有留白区就按留白区算，减去标签与补充行占位。
  // 没有（旧调用方）就传 null，行为与改之前完全一致。
  var availH = null;
  if (c.zoneTop != null && c.zoneBot != null) {
    availH = Math.max(Math.round(c.h * SPEC.titleMinRatio * 1.3),
      Math.round(c.zoneBot - c.zoneTop - kickerH - subH));
  }

  // 纯色卡（无底图）：没有主体要避让，标题可以更大更靠上。
  //
  // 为什么单独一套参数（2026-12-09 实测）：沿用 0.105 起始字号在 9:16 上
  // 每行只放得下 7 字，标题被切成 3 行、字号还降到 8.0% 下限裸奔。
  // 纯色卡本来就是「用大字占据整屏」的版式，起始字号该给到 0.13。
  var startRatio = c.pureCard ? SPEC.titleStartRatio * 1.22 : SPEC.titleStartRatio;

  // 窄画布多给一行：aspect = w/h，9:16 是 0.5625、3:4 是 0.75。
  // 每行可容字数 ≈ contentW/size，而 size 与 h 成比例 → 窄画布天然少放字。
  // 按 0.66 划线：比它窄（9:16 系列）给 3 行，否则按规格 2 行。
  var aspect = c.w / c.h;
  var maxLines = aspect < 0.66 ? SPEC.maxTitleLines + 1 : SPEC.maxTitleLines;

  var fit = fitTitle(c.title, c.contentW, c.h, maxLines, startRatio, availH,
    null, c.pureCard ? 4 : 0);
  var tSize = fit.size;
  var lh = Math.round(tSize * 1.28);
  var titleH = tSize + (fit.lines.length - 1) * lh;

  // 整块在安全区内垂直居中：行数变化时块自己上下走，不会顶到底部标题条
  //
  // zoneTop/zoneBot 可以被外部覆盖（quiet_zone.py 分析底图留白后传入）。
  // 写死 0.19~0.84 的后果实测过：白字正好压在笔记本中灰机身上，
  // 而画面下方那一大片干净桌面被完全浪费。
  //
  // 纯色卡没有主体可避让，区间收紧到 0.26~0.70。
  //
  // 实测（2026-12-09）：0.19~0.84 在 9:16 上让块居中于 913px，块高 550，
  // 于是上方空 638px、下方空 611px —— 上下各空掉 1/3 画高，看着像内容没填满。
  // 纯色大字卡的正确比例是「块占画高 30% 左右、重心在 1/3 高度上」，
  // 所以区间上移到 0.26~0.70，块自然落在视觉中心偏上。
  var zoneTop = c.zoneTop != null ? Math.round(c.zoneTop)
    : Math.round(c.h * (c.pureCard ? 0.26 : 0.19));
  var zoneBot = c.zoneBot != null ? Math.round(c.zoneBot)
    : Math.round(c.h * (c.pureCard ? 0.70 : 0.84));
  var blockH = kickerH + titleH + subH;

  // 覆盖时仍守住上/下安全线，防止外部传入的区间把字顶出画外
  var safeBot = Math.round(c.h * (1 - SPEC.bottomSafeRatio));
  var safeTop = Math.round(c.h * 0.09);
  zoneTop = Math.max(zoneTop, safeTop);
  zoneBot = Math.min(zoneBot, safeBot);

  // 块高 vs 留白区高，分两种情况：
  //
  // ① 块放得下 → 在留白区内居中（字正好落在干净背景上，最理想）
  //
  // ② 块放不下（实测常见：留白区 904~1256 只 352px，标题块 480px）
  //    → **以留白区中心为基准上下对称扩展**，而不是从 zoneTop 往下堆。
  //
  //    之前的写法是 `y = zoneTop + max(0, (区高-块高)/2)`：块一超高，
  //    括号里变负数取 0，于是永远从 zoneTop 开始往下排 —— 结果标题整个
  //    掉到画面最底部贴着安全线，上面空一大片、下面挤成一团，看着像排版塌了。
  //    对称扩展能让上方空白和下方压力分摊开，视觉重心回到留白区中心。
  var y;
  if (blockH <= zoneBot - zoneTop) {
    y = zoneTop + Math.round((zoneBot - zoneTop - blockH) / 2);
  } else {
    var center = (zoneTop + zoneBot) / 2;
    y = Math.round(center - blockH / 2);
    // 对称扩展后仍不能越过上下安全线：先上、再下（顶部留给主体更划算）
    if (y < safeTop) y = safeTop;
    if (y + blockH > safeBot) y = Math.max(safeTop, safeBot - blockH);
  }
  var blockTop = y;

  if (c.kicker) {
    var box = pill(parts, c.padX, y, c.kicker, kSize, c.accent, c.pillFg, c.family);
    y += box.h + Math.round(c.h * 0.038);
  }

  var titleTop = y;
  for (var i = 0; i < fit.lines.length; i++) {
    parts.push(tx(c.padX, titleTop + tSize + i * lh, tSize, c.fg, weightOf(c, 'display'), fit.lines[i],
      ' letter-spacing="' + Math.round(tSize * 0.02) + '"', fontOf(c)));
  }
  var textBottom = titleTop + titleH + Math.round(tSize * 0.22);

  if (subLines.length) {
    var lineY = textBottom + Math.round(c.h * 0.036);
    accentLine(parts, c.padX, lineY, Math.round(c.contentW * 0.16), c.accent, c.w, c.family);
    for (var j = 0; j < subLines.length; j++) {
      parts.push(tx(c.padX, lineY + Math.round(sSize * 1.5) + j * Math.round(sSize * 1.42),
        sSize, c.subFg, 500, subLines[j], ' opacity="' + c.subOpacity + '"', fontOf(c)));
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
    var box = pill(parts, c.padX, y, c.kicker, kSize, c.accent, c.pillFg, c.family);
    y += box.h + Math.round(c.h * 0.026);
  }

  var got = parseCount(c.title);
  var numSize = Math.round(c.h * 0.175);
  var uSize = Math.round(c.h * 0.050);

  if (got) {
    // 数字做唯一视觉焦点：超大字重 + 强调色，单位小字紧跟在同一基线上
    parts.push(tx(c.padX, y + numSize, numSize, c.accent, weightOf(c, 'display'), String(got.count),
      ' letter-spacing="-' + Math.round(numSize * 0.025) + '"', fontOf(c)));
    // 单位紧贴数字右缘。⚠️ 早先偏移了 numSize*0.06 再叠字距，看着「7　　个」中间空一格，
    // 不像一个词组。这里按数字实际字宽算，只留 4% 缝隙。
    var numW = Math.round(textUnits(String(got.count)) * numSize * 0.96);
    parts.push(tx(c.padX + numW + Math.round(numSize * 0.04), y + numSize, uSize, c.fg, weightOf(c, 'label'),
      got.unit, ' opacity="0.96"', fontOf(c)));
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
    parts.push(tx(c.padX, titleTop + tSize + i * lh, tSize, c.fg, weightOf(c, 'display'), fit.lines[i],
      ' letter-spacing="' + Math.round(tSize * 0.02) + '"', fontOf(c)));
  }
  var textBottom = titleTop + tSize + (fit.lines.length - 1) * lh + Math.round(tSize * 0.22);

  if (c.sub) {
    var sSize = Math.round(c.h * SPEC.subRatio);
    var lineY = textBottom + Math.round(c.h * 0.032);
    accentLine(parts, c.padX, lineY, Math.round(c.contentW * 0.16), c.accent, c.w, c.family);
    var subLines = wrapText(c.sub, Math.max(4, Math.floor(c.contentW / sSize))).slice(0, 2);
    for (var j = 0; j < subLines.length; j++) {
      parts.push(tx(c.padX, lineY + Math.round(sSize * 1.5) + j * Math.round(sSize * 1.42),
        sSize, c.subFg, 500, subLines[j], ' opacity="' + c.subOpacity + '"', fontOf(c)));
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
  // 「以前」标签是弱化的：暗底用半透明白，亮底要换成半透明黑，否则在浅色桌面上看不见
  var beforeTone = c.theme === 'light' ? 'rgba(0,0,0,0.16)' : 'rgba(255,255,255,0.30)';
  var box = pill(parts, c.padX, y, topLabel, kSize, beforeTone, c.theme === 'light' ? '#14181A' : '#FFFFFF', c.family);
  y += box.h + Math.round(c.h * 0.022);
  if (c.before) {
    var bLines = wrapText(c.before, Math.max(4, Math.floor(c.contentW / sSize))).slice(0, 2);
    for (var b = 0; b < bLines.length; b++) {
      parts.push(tx(c.padX, y + Math.round(sSize * 1.1) + b * Math.round(sSize * 1.4),
        sSize, c.subFg, 500, bLines[b], ' opacity="' + (c.subOpacity * 0.78).toFixed(2) + '"', fontOf(c)));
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
    parts.push(tx(c.padX, titleTop + tSize + i * lh, tSize, c.fg, weightOf(c, 'display'), fit.lines[i],
      ' letter-spacing="' + Math.round(tSize * 0.02) + '"', fontOf(c)));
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
    pill(parts, c.padX, y, c.kicker, kSize, c.accent, c.pillFg, c.family);
    y += kickerH;
  }

  for (var i = 0; i < fit.lines.length; i++) {
    parts.push(tx(c.padX, y + tSize + i * lh, tSize, c.fg, weightOf(c, 'display'), fit.lines[i],
      ' letter-spacing="' + Math.round(tSize * 0.02) + '"', fontOf(c)));
  }
  var textBottom = y + titleH + Math.round(tSize * 0.22);

  if (subLines.length) {
    var lineY = textBottom + Math.round(c.h * 0.026);
    accentLine(parts, c.padX, lineY, Math.round(c.contentW * 0.16), c.accent, c.w, c.family);
    for (var j = 0; j < subLines.length; j++) {
      parts.push(tx(c.padX, lineY + Math.round(sSize * 1.5) + j * Math.round(sSize * 1.42),
        sSize, c.subFg, 500, subLines[j], ' opacity="' + c.subOpacity + '"', fontOf(c)));
    }
    textBottom = lineY + Math.round(sSize * 1.5) + (subLines.length - 1) * Math.round(sSize * 1.42);
  }

  return { parts: parts, lines: fit.lines, size: tSize, textTop: panelTop,
    textBottom: Math.max(textBottom, safeBottom - Math.round(c.h * 0.01)), truncated: fit.truncated };
}

// ─────────────────────────── ⑤ 色块型 ───────────────────────────
// 大字型内容的「视觉锚点」解法：一个大色块占据画面下半，标题压在色块上。
//
// 为什么需要这个（2026-12-14）：
//   纯文字卡只有字，在信息流里没有「让眼睛停住的位置」——这正是用户说
//   「像文字卡片」的根因。而这类内容（无数字、无实测、无强场景）又不该硬生图。
//   依据 ponyo-cover-anchor-system 的数字型公式：**大号锚点 × 色块分割 × 悬念副标题**，
//   色块本身就是那个锚点：它是画面里唯一的「大面积高饱和区」，一眼就撞进来。
//
// 和 statement 的区别：
//   statement 是「文字压渐变底」，视觉重心全在字重上，靠字号撑；
//   block 是「几何分割」，色块边界给画面一条硬线，极简但不空。
function renderBlock(c) {
  var parts = [];
  var sSize = Math.round(c.h * SPEC.subRatio);
  var kSize = Math.round(c.h * LABEL.size);

  // 色块占画面下半 BLOCK_RATIO（455%），上方留白或留给照片主体。
  // 比例不是随便定的：低于 0.42 色块压不住画面下半，文字会显得悬空；
  // 高于 0.58 上半留白太窄，3:4 裁切后色块会贴到顶部。
  var BLOCK_RATIO = 0.52;
  var blockH = Math.round(c.h * BLOCK_RATIO);
  var blockY = c.h - blockH;
  // 色块上的文字用反差色：亮底配深字、深底配白字
  var onBlock = isLightColor(c.accent) ? '#12120E' : '#FFFFFF';

  parts.push('<rect x="0" y="' + blockY + '" width="' + c.w + '" height="' + blockH +
    '" fill="' + c.accent + '"/>');

  // 色块内边距：左右沿用 padX 保持全图一条竖线，
  // 上下各留 7% 画高，避免文字贴到色块边界上显脏。
  var innerPadY = Math.round(c.h * 0.07);
  var innerTop = blockY + innerPadY;
  var innerBot = c.h - innerPadY;
  var innerH = innerBot - innerTop;

  var kickerH = c.kicker ? Math.round(kSize * 1.95) + Math.round(c.h * 0.024) : 0;
  var subLines = c.sub ? wrapText(c.sub, Math.max(4, Math.floor(c.contentW / sSize))).slice(0, 2) : [];
  var subH = subLines.length
    ? Math.round(c.h * 0.024) + Math.round(sSize * 1.5) + (subLines.length - 1) * Math.round(sSize * 1.42)
    : 0;

  var fit = fitTitle(c.title, c.contentW, Math.max(Math.round(innerH * 0.72), Math.round(c.h * 0.2)),
    SPEC.maxTitleLines, SPEC.titleStartRatio * 0.96);
  var tSize = fit.size;
  var lh = Math.round(tSize * 1.24);
  var titleH = tSize + (fit.lines.length - 1) * lh;

  // 垂直居中于色块：kicker + 标题 + 副文案作为一整块居中，
  // 不靠上也不靠下 —— 色块内偏上偏下都会让色块看起来「没装满」。
  var groupH = kickerH + titleH + Math.round(tSize * 0.18) + subH;
  var y = innerTop + Math.max(0, Math.round((innerH - groupH) / 2));

  if (c.kicker) {
    // 色块内的标签用「描边」而非填充：色块已经是高饱和面，再叠一块实色会糊成一片
    var padX2 = Math.round(kSize * 0.7);
    var boxW = Math.round(textUnits(c.kicker) * kSize + padX2 * 2);
    var boxH = Math.round(kSize * 1.95);
    parts.push('<rect x="' + Math.round(c.padX) + '" y="' + Math.round(y) + '" width="' + boxW +
      '" height="' + boxH + '" fill="none" stroke="' + onBlock +
      '" stroke-width="' + Math.max(2, Math.round(kSize * 0.07)) + '" opacity="0.75"/>');
    parts.push(tx(c.padX + padX2, y + Math.round(kSize * 1.33), kSize, onBlock, weightOf(c, 'label'),
      c.kicker, ' letter-spacing="' + Math.round(kSize * 0.1) + '"', fontOf(c)));
    y += kickerH;
  }

  for (var i = 0; i < fit.lines.length; i++) {
    parts.push(tx(c.padX, y + tSize + i * lh, tSize, onBlock, weightOf(c, 'display'), fit.lines[i],
      ' letter-spacing="' + Math.round(tSize * 0.02) + '"', fontOf(c)));
  }
  var textBottom = y + titleH + Math.round(tSize * 0.18);

  if (subLines.length) {
    for (var j = 0; j < subLines.length; j++) {
      parts.push(tx(c.padX, textBottom + Math.round(sSize * 1.2) + j * Math.round(sSize * 1.42),
        sSize, onBlock, 500, subLines[j], ' opacity="0.82"', fontOf(c)));
    }
    textBottom = textBottom + Math.round(sSize * 1.2) + (subLines.length - 1) * Math.round(sSize * 1.42);
  }

  return { parts: parts, lines: fit.lines, size: tSize, textTop: blockY,
    textBottom: Math.max(textBottom, innerBot), truncated: fit.truncated };
}

/** 颜色够不够亮（决定色块上用深字还是白字）。按 WCAG 相对亮度算。 */
function isLightColor(hex) {
  var m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
  if (!m) return false;
  var n = parseInt(m[1], 16);
  var c = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(function (v) {
    v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  });
  var lum = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  return lum > 0.42;   // 0.42 是实测出来的分界：再低一点白字会在中灰上糊
}

var RENDERERS = {
  statement: renderStatement,
  list: renderList,
  contrast: renderContrast,
  result: renderResult,
  // 色块型（2026-12-14）：大字型内容的视觉锚点解法，纯文字卡用
  block: renderBlock,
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
 * @param {string} [o.accent] 强调色，不给则按 theme 取
 * @param {string} [o.theme] 配色：'dark'（暗底白字，默认）/ 'light'（亮底深字）
 * @param {number} [o.zoneTop] 文字块可用区上沿（px），由底图留白分析给出
 * @param {number} [o.zoneBot] 文字块可用区下沿（px）
 * @param {boolean} [o.scrim=true] 是否加文字专属底色带（亮底深字建议关掉）
 * @returns {{svg:string, structure:string, lines:string[], size:number, textBottom:number, theme:string}}
 */
export function overlayCover(o) {
  var w = o.w, h = o.h;
  var structure = o.structure && RENDERERS[o.structure]
    ? o.structure
    : pickStructure({ title: o.title, body: o.body, structure: o.structure });

  var themeName = o.theme === 'light' ? 'light' : 'dark';
  var t = THEME[themeName];

  // 预设优先：传了 preset 就用预设的配色/字体/字重。
  // 这是账号矩阵的核心 —— 同一个渲染器，按号换预设就换风格。
  //
  // ⚠️ 2026-12-14 重要修正：**有底图时，文字明暗必须看照片，不能看预设 bg**。
  //    踩过的坑：ink 预设 bg 是米白（浅底），但那张底图是深色晨光照片（均亮 53），
  //    预设一盖就判成「亮底深字」→ 深色照片上压深色字，直接看不清。
  //    预设的 bg 只该给**纯色卡**用（没有照片时才有意义）。
  //    有照片时：只从预设取 font/weights/family/accent（风格），文字明暗沿用照片分析结果。
  if (o.preset) {
    var rp = resolvePreset(o.preset);
    var pt = coverThemeFromPreset(rp.preset);
    var hasPhoto = !!o.image;
    // 照片场景：沿用调用方按明暗算好的 themeName（zone 分析给的），不采纳 pt.light
    var effectiveLight = hasPhoto ? (o.theme === 'light') : pt.light;
    if (!hasPhoto) themeName = pt.light ? 'light' : 'dark';
    var baseLight = effectiveLight ? THEME.light : THEME.dark;
    t = {
      fg: baseLight.fg, subFg: baseLight.subFg, subOpacity: baseLight.subOpacity,
      accent: pt.accent,
      pillFg: baseLight.pillFg,
      mask: effectiveLight ? MASK_LIGHT : MASK,
      font: pt.font, weights: pt.weights, family: pt.family,
      bg: pt.bg,
    };
  }

  var ctx = {
    w: w, h: h,
    padX: Math.round(w * padRatio(w, h)),
    contentW: 0,
    title: String(o.title || '').trim(),
    kicker: o.kicker || '',
    sub: o.sub || '',
    before: o.before || '',
    after: o.after || '',
    accent: o.accent || t.accent,
    foot: o.foot || '',
    // 配色与可用区：不传就是旧行为（白字 + 0.19~0.84），传了才生效
    fg: t.fg, subFg: t.subFg, subOpacity: t.subOpacity, pillFg: t.pillFg,
    theme: themeName,
    // 字体族与字重纪律：跟随预设（Editorial→衬线 / Swiss→无衬线；越大越细）
    font: o.font || t.font || FONTS.sans,
    weights: o.weights || t.weights || WEIGHTS,
    family: o.family || t.family || 'editorial',
    // 纯色大字卡：无底图，可放开排版（更大字号、更宽的可用区）
    pureCard: !o.image,
    zoneTop: o.zoneTop != null ? o.zoneTop : null,
    zoneBot: o.zoneBot != null ? o.zoneBot : null,
  };
  ctx.contentW = w - ctx.padX * 2;

  var head = bgParts(o, structure, t);    // 底图 + 遮罩：不参与平移
  var r = RENDERERS[structure](ctx);
  var body = r.parts.slice();
  // 文字专属底色带（scrim）：只覆盖文字块所在的高度区间，上下各留一段柔和过渡。
  //
  // 为什么放在这一层统一插：四个渲染器布局不同，但「文字在哪一段高度」它们都已经
  // 算好了（textTop / textBottom）。放在这里加一次，比每个渲染器各画一条更不容易漏，
  // 也不会出现某一种结构忘了加、白字压在浅色主体上读不清。
  //
  // 为什么必须有：2026-12-09 实测这张封面，白字正好压在笔记本中灰机身上，
  // 全图渐变遮罩加到能读清字时整张图已经发灰；减到不发灰，字就读不清。
  // 参考 guizang-social-card-skill / baoyu-skills：文字要有自己的底色带，不与主体抢对比度。
  //
  // 亮底深字时这条带子是白的，且可以整条关掉（o.scrim === false）——
  // 底图本来就够亮够干净时，再加一层白只会把画面洗白。
  var wantScrim = o.scrim !== false && !!o.image;
  if (wantScrim && r.textTop != null && r.textBottom != null) {
    var pad = Math.round(h * 0.045);
    var top = Math.max(0, Math.round(r.textTop) - pad);
    var bot = Math.min(h, Math.round(r.textBottom) + pad);
    body = ['<rect x="0" y="' + top + '" width="' + w + '" height="' + (bot - top) +
      '" fill="url(#scrim)"/>'].concat(body);
  }

  // 底部账号行（也参与平移，跟着文字块一起走）
  if (ctx.foot) {
    var fSize = Math.round(h * SPEC.footRatio);
    body.push(tx(ctx.padX, Math.round(h * (1 - SPEC.bottomSafeRatio * 0.42)), fSize, ctx.fg, 500,
      ctx.foot, ' opacity="0.78"'));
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
    textBottom: r.textBottom - shift, truncated: r.truncated, theme: themeName,
  };
}
