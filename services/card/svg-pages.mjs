/** 页面渲染：封面卡（原 _cover）+ 正文卡 & 收尾卡（原 _body/_closing） */

import { wrapText, wrapBalanced, esc, textUnits } from './text.mjs';
import { tx, shell, createPainter, buildRows } from './svg-parts.mjs';
import { makeCtx, fitBlock } from './index.mjs';
import { isLightColor } from './cover-spec.mjs';

/** 正文卡：小标题 + 一行内容块（块按版式铺开，多余留白上下均分） */
export function renderBody(page, size, th, scale) {
  var pad = Math.round(size.w * 0.088);
  var contentW = size.w - pad * 2;
  var out = [];

  var headSize = Math.round(46 * scale);
  var headLh = Math.round(headSize * 1.32);
  var hasHead = Boolean(page.heading);
  var bodyTop = Math.round(size.h * (hasHead ? 0.345 : 0.285));
  var bodyBottom = Math.round(size.h * 0.855);
  var avail = bodyBottom - bodyTop;

  if (hasHead) {
    var hLines = wrapText(page.heading, Math.max(6, Math.floor(contentW / headSize))).slice(0, 2);
    for (var i = 0; i < hLines.length; i++) {
      out.push(tx(pad, Math.round(size.h * 0.245) + (i + 1) * headLh - Math.round(headLh * 0.26), headSize, th.title, 500, hLines[i]));
    }
  }

  var ctx = makeCtx(size, th, scale);
  var fit = fitBlock(page.layout, page.units, ctx, avail);
  if (!fit) {
    // 兜底：最小字号直接铺，宁可密不溢出
    var rowsMax = buildRows(page.layout, page.units, Math.round(28 * scale), ctx, page.baseIndex);
    var yy = bodyTop;
    for (var r = 0; r < rowsMax.length; r++) {
      out.push(rowsMax[r].draw(yy));
      yy += rowsMax[r].h + Math.round(8 * scale);
    }
    return out;
  }

  // 垂直居中：剩余空间上下均分，避免内容缩在顶部留大片死白
  var slack = avail - fit.height;
  var y = bodyTop + (slack > 0 ? Math.round(slack / 2) : 0);
  for (var k = 0; k < fit.rows.length; k++) {
    out.push(fit.rows[k].draw(y));
    y += fit.rows[k].h;
    if (k < fit.rows.length - 1) y += Math.round(fit.gap * fit.rows[k].w);
  }
  return out;
}

export function renderClosing(page, size, th, scale) {
  var pad = Math.round(size.w * 0.088);
  var contentW = size.w - pad * 2;
  var out = [];

  var headSize = Math.round(44 * scale);
  out.push(tx(pad, Math.round(size.h * 0.215), headSize, th.title, 500, page.heading || '要点回顾'));

  var ctaSize = Math.round(29 * scale);
  var ctaH = Math.round(size.h * 0.072);
  var listTop = Math.round(size.h * 0.29);
  // 胶囊底边要离 0.895h 的分隔线留出气口（>= 0.035h），否则两者粘在一起像压线条
  var ctaTop = Math.round(size.h * 0.895) - Math.round(size.h * 0.035) - ctaH;
  var avail = ctaTop - Math.round(size.h * 0.03) - listTop;

  var units = [];
  for (var i = 0; i < page.recap.length; i++) units.push({ text: page.recap[i] });
  var ctx = makeCtx(size, th, scale);
  var fit = fitBlock('ledger', units, ctx, avail);
  var y = listTop;
  if (fit) {
    for (var k = 0; k < fit.rows.length; k++) {
      out.push(fit.rows[k].draw(y));
      y += fit.rows[k].h;
      if (k < fit.rows.length - 1) y += Math.round(fit.gap * fit.rows[k].w);
    }
  } else {
    var rows = buildRows('ledger', units, Math.round(26 * scale), ctx, 0, createPainter(ctx));
    for (var m = 0; m < rows.length; m++) {
      out.push(rows[m].draw(y));
      y += rows[m].h + Math.round(6 * scale);
    }
  }

  out.push('<rect x="' + pad + '" y="' + ctaTop + '" width="' + contentW + '" height="' + ctaH +
    '" rx="' + Math.round(ctaH / 2) + '" fill="' + th.tag + '"/>');
  out.push(tx(pad + Math.round(contentW * 0.04), ctaTop + Math.round(ctaH * 0.63), ctaSize, th.accent, 600, page.cta));
  return out;
}

/**
 * 钩子被行数上限截断时，退回到最后一个完整小句，不让图上留半句话。
 * 找不到边界就原样返回（极短钩子不会走到这里）。
 */
function trimToClause(lines) {
  var MARKS = '。！？；：，、…,.;:!?';
  var all = lines.join('');
  for (var i = all.length - 1; i >= 0; i--) {
    if (MARKS.indexOf(all[i]) >= 0) {
      var keep = all.slice(0, i + 1);
      // 保留字符太少（不到全文一半）说明第一小句就超长，不如原样截断
      if (keep.length >= Math.floor(all.length * 0.4)) return keep;
      break;
    }
  }
  return all;
}

export function renderCover(page, size, th, scale) {
  var pad = Math.round(size.w * 0.088);
  var contentW = size.w - pad * 2;

  // ── 通用安全区（2026-12-14）──
  // 一份设计兼顾抖音 9:16 和小红书 3:4：内容全压在中间 3:4 安全区，
  // 抖音直接用满幅 9:16，小红书裁掉上下 240px 即得完整 3:4。
  // 不这样做就得为两个平台各排一次版，改一处忘另一处 —— 那是维护噩梦。
  var safe = size.safe || null;
  var areaTop = safe ? safe.top : 0;
  var areaBot = safe ? safe.bottom : size.h;
  var areaH = areaBot - areaTop;
  var areaX = safe ? safe.left : pad;
  var areaW = safe ? (safe.right - safe.left) : contentW;

  // ── 色块型（2026-12-14）──
  // 大字型内容（无数字/无实测/无强场景）的视觉锚点解法。
  // 纯文字卡只有字，信息流里没有「让眼睛停住的位置」；一个大色块补上这个缺。
  var blockMode = page.structure === 'block';
  var blockH = 0, blockY = 0, onBlock = th.title;
  if (blockMode) {
    // 色块高度按**内容区高度**算（不是画高）——安全区模式下画高 1920，
    // 按画高算会让色块在 3:4 裁切后只占 34%，比单独排 3:4 版更瘪。
    // 顶边按内容区算（决定 3:4 裁切后的占比），底边一律延伸到画布底 ——
    // 这样 9:16 不会在底部留一块突兀的空白，而 3:4 裁切后色块占比几乎不变
    // （实测：9:16 上 46%，裁成 3:4 后 45%，差 1% 看不出）。
    var designH = Math.round((safe ? areaH : size.h) * 0.46);
    blockY = areaBot - designH;
    blockH = size.h - blockY;
    onBlock = isLightColor(th.accent) ? '#12120E' : '#FFFFFF';
  }

  // 色块模式下不画左侧通高色条：色块本身已经是强调面，再来一条竖线会打架
  var out = shell(page, size, th, scale, { noAccentBar: blockMode });
  if (blockMode) {
    out.push('<rect x="0" y="' + blockY + '" width="' + size.w + '" height="' + blockH +
      '" fill="' + th.accent + '"/>');
  }

  // kicker 小标签（2026-12-14 移到 renderCover 内部）。
  // 原来画在 chrome() 里，但封面不该带页码，所以 chrome 被关掉了 ——
  // 顺手把 kicker 也一起关没了（实测出图才发现「AI 提效」不见了）。
  // 现在封面自己画：
  //   色块型 → 画在色块**上方**的留白区（深色压在浅底），上半就不再空着，
  //            同时形成「上标签 + 下色块」的层级；
  //   普通型 → 沿用原来 0.078h 的位置和 muted 色。
  if (page.kicker) {
    var kSize = Math.round(size.h * 0.026);
    // 安全区模式下 kicker 贴内容区顶（不是画高比例），否则 9:16 上会飘到裁切区外
    var kY = safe ? (areaTop + Math.round(size.h * 0.03)) : Math.round(size.h * 0.078);
    if (blockMode) {
      var kTop = safe ? areaTop : Math.round(size.h * 0.13);
      out.push(tx(areaX, kTop + kSize, kSize, th.accent, 600, page.kicker,
        ' letter-spacing="' + Math.round(kSize * 0.14) + '"'));
      out.push('<line x1="' + areaX + '" y1="' + Math.round(kTop + kSize * 1.9) + '" x2="' +
        (areaX + Math.round(areaW * 0.09)) + '" y2="' + Math.round(kTop + kSize * 1.9) +
        '" stroke="' + th.accent + '" stroke-width="' + Math.max(2, Math.round(size.w * 0.0028)) + '"/>');
    } else {
      out.push(tx(safe ? areaX : pad, kY, kSize, th.muted, 500, page.kicker,
        ' letter-spacing="' + Math.round(2 * scale) + '"'));
    }
  }

  // 标题字号必须**按画高**取，不能按画宽取。
  //
  // 踩过的坑（2026-12-09）：原实现是 `88 * scale`，scale = w/1080 ——
  // 这是「以 1080 宽为基准的绝对像素」，跟画高毫无关系。
  // 在 3:4（1440 高）上 88px 还算能看；补上抖音 9:16（1792 高）后同一字号
  // 只占 4.9% 画高，缩略图里标题直接读不清，下方还空着 45% 的画面。
  //
  // 改成与 services/card/cover-spec.mjs 同一口径：以画高 8% 为下限、
  // 11% 为起点 —— 两种画幅都能落在爆款规格内，缩略图可读。
  // 唯一额外约束是**每行至少放得下 5 个字**，否则 9:16 窄画布上
  // 标题会被顶成一行一个字，比小字号更糟。
  // 安全区模式下字号按**内容区高度**算（内容区 1152 ≈ 3:4 画布的 1440×0.8），
  // 否则 9:16 上按 1920 算出来的字号会让标题溢出 3:4 裁切区。
  var sizeBase = safe ? areaH : size.h;
  var byHeight = Math.round(sizeBase * 0.105);
  // ⚠️ 2026-12-14 改：原来 `contentW/5` 写死「一行最多 5 个字」，
  //    结果「用AI做APP，多久能做完？」被切成 3 行、且断在「APP」中间。
  //    按标题长度动态给字宽：短标题敢用大字（一行 6-7 字），长标题收小（一行 9-11 字）。
  //    这不是精确排版，是给 wrapBalanced 一个合理的搜索起点。
  var titleLen = textUnits(String(page.title || ''));
  var perLine = titleLen <= 10 ? 6 : titleLen <= 16 ? 8 : titleLen <= 24 ? 10 : 12;
  var byWidth = Math.round(areaW / perLine);
  var maxSize = Math.min(byHeight, byWidth);
  var minSize = Math.round(size.h * 0.08);
  if (minSize > maxSize) minSize = maxSize;
  var tSize = maxSize;
  var tLines = wrapBalanced(page.title, Math.max(5, Math.floor(areaW / tSize)));
  while (tLines.length > 3 && tSize > minSize) {
    tSize -= Math.round(size.h * 0.006);
    tLines = wrapBalanced(page.title, Math.max(5, Math.floor(areaW / tSize)));
  }
  // 3 行仍放不下：允许到 4 行，仍不截断语义（截断=标题意思变了）
  if (tLines.length > 4) {
    var cap4 = Math.max(5, Math.floor(areaW / tSize));
    tLines = wrapBalanced(page.title, cap4);
  }

  var tLh = Math.round(tSize * 1.16);
  // hook 同样按画高取（原 34*scale 在 9:16 上只有 1.9% 画高，几乎看不见）
  var hookSize = page.hook ? Math.round(size.h * 0.034) : 0;
  var hookLh = page.hook ? Math.round(hookSize * 1.55) : 0;
  var hAll = page.hook ? wrapText(page.hook, Math.max(6, Math.floor(areaW / hookSize))) : [];
  // 超过 3 行不硬切，先退回完整小句再折行，避免封面留一句没说完的话
  var hLines = hAll.length > 3
    ? wrapText(trimToClause(hAll.slice(0, 3)), Math.max(6, Math.floor(areaW / hookSize))).slice(0, 3)
    : hAll;

  // 标题 + 短线 + 钩子作为一个整体，在留白区内垂直居中。
  //
  // 区间由画高比例决定（不写死 0.20~0.78）：9:16 的 1792px 画布上，
  // 0.20~0.78 是 1039px 高，文字块只有 300px，居中后上下各空 370px，
  // 看着像「内容忘了填」。改为按画高 0.16~0.72 —— 略偏上、下方留呼吸位，
  // 抖音图文的实际显示区也在上方（底部是标题/音乐信息条）。
  var blockHText = tLines.length * tLh + Math.round(size.h * 0.05) + Math.round(size.h * 0.03) +
    (hLines.length ? Math.round(size.h * 0.05) + hLines.length * hookLh : 0);
  // 色块模式：文字整块垂直居中于色块内部（色块内偏上偏下都会让色块看着「没装满」）；
  // 普通模式：沿用原来的 0.16~0.72 留白区居中。
  var zoneTop, zoneBot;
  if (blockMode) {
    // ⚠️ 上界必须夹在安全区底边内：原来用 size.h - 0.07h（=1786），
    //    超出 areaBot(1565) 135px，结果副文案掉到色块下面、白字压在米白底上看不见。
    zoneTop = blockY + Math.round(size.h * 0.07);
    zoneBot = (safe ? areaBot : size.h) - Math.round(size.h * 0.07);
  } else if (safe) {
    // 安全区模式：文字在内容区内居中（kicker 已贴顶，这里留出它的高度）
    zoneTop = areaTop + Math.round(size.h * 0.055);
    zoneBot = areaBot - Math.round(size.h * 0.03);
  } else {
    zoneTop = Math.round(size.h * 0.16);
    zoneBot = Math.round(size.h * 0.72);
  }
  var topY = zoneTop + Math.max(0, Math.round((zoneBot - zoneTop - blockHText) / 2));
  if (!blockMode) topY = Math.max(Math.round(size.h * 0.14), topY - Math.round(tLh * 0.26));
  var textX = safe ? areaX : pad;
  var titleColor = blockMode ? onBlock : th.title;
  var bodyColor = blockMode ? onBlock : th.body;
  var lineColor = blockMode ? onBlock : th.accent;

  for (var i = 0; i < tLines.length; i++) {
    out.push(tx(textX, topY + (i + 1) * tLh - Math.round(tLh * 0.26), tSize, titleColor, 300, tLines[i]));
  }
  var cursor = topY + tLines.length * tLh + Math.round(size.h * 0.03);
  out.push('<line x1="' + textX + '" y1="' + cursor + '" x2="' + (textX + Math.round(size.w * 0.11)) +
    '" y2="' + cursor + '" stroke="' + lineColor + '" stroke-width="' + Math.max(3, Math.round(size.w * 0.005)) +
    '"' + (blockMode ? ' opacity="0.7"' : '') + '/>');
  cursor += Math.round(size.h * 0.05);

  if (page.hook) {
    for (var h = 0; h < hLines.length; h++) {
      out.push(tx(textX, cursor + (h + 1) * hookLh - Math.round(hookLh * 0.28), hookSize, bodyColor, 400, hLines[h],
        blockMode ? ' opacity="0.82"' : ''));
    }
  }
  return out;
}
