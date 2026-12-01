/** 单页 SVG：封面卡 / 正文卡 / 收尾卡，按画幅宽度等比缩放 */

import { wrapText, esc } from './text.mjs';
import { SIZES, THEMES, makeCtx, fitBlock } from './index.mjs';

var FONT = 'PingFang SC, Hiragino Sans GB, Microsoft YaHei, sans-serif';

export function tx(x, y, size, fill, weight, content, extra) {
  return '<text x="' + x + '" y="' + y + '" font-size="' + size + '" font-weight="' + weight +
    '" fill="' + fill + '" font-family="' + FONT + '"' + (extra || '') + '>' + esc(content) + '</text>';
}

export function shell(page, size, th, scale) {
  return [
    '<rect width="' + size.w + '" height="' + size.h + '" fill="' + th.bg + '"/>',
    '<rect x="0" y="0" width="' + Math.max(6, Math.round(size.w * 0.012)) + '" height="' + size.h + '" fill="' + th.accent + '"/>',
  ];
}

export function chrome(page, size, th, scale) {
  var pad = Math.round(size.w * 0.088);
  var small = Math.round(21 * scale);
  var out = [];
  out.push(tx(pad, Math.round(size.h * 0.078), small, th.muted, 500, page.kicker || '', ' letter-spacing="' + Math.round(2 * scale) + '"'));
  out.push('<line x1="' + pad + '" y1="' + Math.round(size.h * 0.895) + '" x2="' + (size.w - pad) + '" y2="' + Math.round(size.h * 0.895) + '" stroke="' + th.accent + '" stroke-width="2" opacity="0.18"/>');
  out.push(tx(pad, Math.round(size.h * 0.94), small, th.muted, 400, page.watermark || '', ''));
  out.push(tx(size.w - pad, Math.round(size.h * 0.94), small, th.muted, 500, page.number, ' text-anchor="end"'));
  return out;
}
