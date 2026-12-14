/** 单页 SVG：封面卡 / 正文卡 / 收尾卡，按画幅宽度等比缩放 */

import { wrapText, esc } from './text.mjs';
import { SIZES, THEMES, makeCtx, fitBlock } from './index.mjs';

var FONT_SANS = 'PingFang SC, Hiragino Sans GB, Microsoft YaHei, sans-serif';

/**
 * 当前页的字体族。由 shell() 在渲染每页时按主题写进来。
 *
 * 为什么用模块级变量而不是给 tx() 加参数：
 *   tx() 被 _cover/_body/_closing/_page 里几十处直接调用，加参数要全改一遍
 *   （漏一处就是一处字体不一致）。渲染是同步串行的，一页一页过，
 *   模块级「当前字体」不会串页。
 */
var CUR_FONT = FONT_SANS;

export function tx(x, y, size, fill, weight, content, extra) {
  return '<text x="' + x + '" y="' + y + '" font-size="' + size + '" font-weight="' + weight +
    '" fill="' + fill + '" font-family="' + CUR_FONT + '"' + (extra || '') + '>' + esc(content) + '</text>';
}

export function shell(page, size, th, scale, opts) {
  // 按主题切换字体族：Editorial 预设用衬线，Swiss 用无衬线。
  // th.font 由 presets.themeFromPreset 注入；没传就保持无衬线（旧行为）。
  if (th && th.font) CUR_FONT = th.font;
  var out = ['<rect width="' + size.w + '" height="' + size.h + '" fill="' + th.bg + '"/>'];
  // 左侧通高色条是「极简文字卡」的锚点。色块型自己有大色块了，
  // 再叠一条竖线会打架（实测两条强调面并排会显得乱），所以可关掉。
  if (!(opts && opts.noAccentBar)) {
    out.push('<rect x="0" y="0" width="' + Math.max(6, Math.round(size.w * 0.012)) + '" height="' + size.h + '" fill="' + th.accent + '"/>');
  }
  return out;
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
