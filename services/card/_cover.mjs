/** 封面卡：kicker + 大标题 + 钩子 + 底部信息行 */
import { wrapText, wrapBalanced, esc } from './text.mjs';
import { tx, shell } from './_page.mjs';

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
  var out = shell(page, size, th, scale);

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
  var byHeight = Math.round(size.h * 0.105);
  var byWidth = Math.round(contentW / 5);
  var maxSize = Math.min(byHeight, byWidth);
  var minSize = Math.round(size.h * 0.08);
  if (minSize > maxSize) minSize = maxSize;
  var tSize = maxSize;
  var tLines = wrapBalanced(page.title, Math.max(5, Math.floor(contentW / tSize)));
  while (tLines.length > 3 && tSize > minSize) {
    tSize -= Math.round(size.h * 0.006);
    tLines = wrapBalanced(page.title, Math.max(5, Math.floor(contentW / tSize)));
  }
  // 3 行仍放不下：允许到 4 行，仍不截断语义（截断=标题意思变了）
  if (tLines.length > 4) {
    var cap4 = Math.max(5, Math.floor(contentW / tSize));
    tLines = wrapBalanced(page.title, cap4);
  }

  var tLh = Math.round(tSize * 1.16);
  // hook 同样按画高取（原 34*scale 在 9:16 上只有 1.9% 画高，几乎看不见）
  var hookSize = page.hook ? Math.round(size.h * 0.034) : 0;
  var hookLh = page.hook ? Math.round(hookSize * 1.55) : 0;
  var hAll = page.hook ? wrapText(page.hook, Math.max(6, Math.floor(contentW / hookSize))) : [];
  // 超过 3 行不硬切，先退回完整小句再折行，避免封面留一句没说完的话
  var hLines = hAll.length > 3
    ? wrapText(trimToClause(hAll.slice(0, 3)), Math.max(6, Math.floor(contentW / hookSize))).slice(0, 3)
    : hAll;

  // 标题 + 短线 + 钩子作为一个整体，在留白区内垂直居中。
  //
  // 区间由画高比例决定（不写死 0.20~0.78）：9:16 的 1792px 画布上，
  // 0.20~0.78 是 1039px 高，文字块只有 300px，居中后上下各空 370px，
  // 看着像「内容忘了填」。改为按画高 0.16~0.72 —— 略偏上、下方留呼吸位，
  // 抖音图文的实际显示区也在上方（底部是标题/音乐信息条）。
  var blockH = tLines.length * tLh + Math.round(size.h * 0.05) + Math.round(size.h * 0.03) +
    (hLines.length ? Math.round(size.h * 0.05) + hLines.length * hookLh : 0);
  var zoneTop = Math.round(size.h * 0.16);
  var zoneBot = Math.round(size.h * 0.72);
  var topY = zoneTop + Math.max(0, Math.round((zoneBot - zoneTop - blockH) / 2));
  topY = Math.max(Math.round(size.h * 0.14), topY - Math.round(tLh * 0.26));
  for (var i = 0; i < tLines.length; i++) {
    out.push(tx(pad, topY + (i + 1) * tLh - Math.round(tLh * 0.26), tSize, th.title, 300, tLines[i]));
  }
  var cursor = topY + tLines.length * tLh + Math.round(size.h * 0.03);
  out.push('<line x1="' + pad + '" y1="' + cursor + '" x2="' + (pad + Math.round(size.w * 0.11)) +
    '" y2="' + cursor + '" stroke="' + th.accent + '" stroke-width="' + Math.max(3, Math.round(size.w * 0.005)) + '"/>');
  cursor += Math.round(size.h * 0.05);

  if (page.hook) {
    for (var h = 0; h < hLines.length; h++) {
      out.push(tx(pad, cursor + (h + 1) * hookLh - Math.round(hookLh * 0.28), hookSize, th.body, 400, hLines[h]));
    }
  }
  return out;
}
