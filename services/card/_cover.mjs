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

  var maxSize = Math.round(88 * scale);
  var minSize = Math.round(44 * scale);
  var tSize = maxSize;
  var tLines = wrapBalanced(page.title, Math.max(6, Math.floor(contentW / tSize)));
  while (tLines.length > 4 && tSize > minSize) {
    tSize -= Math.round(4 * scale);
    tLines = wrapBalanced(page.title, Math.max(6, Math.floor(contentW / tSize)));
  }
  if (tLines.length > 4) tLines = tLines.slice(0, 3).concat([tLines.slice(0, 3).join('').slice(0, Math.floor(contentW / tSize) - 1) + '…']);

  var tLh = Math.round(tSize * 1.16);
  var hookSize = page.hook ? Math.round(34 * scale) : 0;
  var hookLh = page.hook ? Math.round(hookSize * 1.55) : 0;
  var hAll = page.hook ? wrapText(page.hook, Math.max(6, Math.floor(contentW / hookSize))) : [];
  // 超过 3 行不硬切，先退回完整小句再折行，避免封面留一句没说完的话
  var hLines = hAll.length > 3
    ? wrapText(trimToClause(hAll.slice(0, 3)), Math.max(6, Math.floor(contentW / hookSize))).slice(0, 3)
    : hAll;

  // 标题 + 短线 + 钩子作为一个整体，在 0.20h~0.78h 之间垂直居中；
  // 封面允许留白，但留白不能全压在底下，重心会掉
  var blockH = tLines.length * tLh + Math.round(size.h * 0.05) + Math.round(size.h * 0.03) +
    (hLines.length ? Math.round(size.h * 0.05) + hLines.length * hookLh : 0);
  var zoneTop = Math.round(size.h * 0.20);
  var zoneBot = Math.round(size.h * 0.78);
  var topY = zoneTop + Math.max(0, Math.round((zoneBot - zoneTop - blockH) / 2));
  topY = Math.max(Math.round(size.h * 0.17), topY - Math.round(tLh * 0.26));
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
