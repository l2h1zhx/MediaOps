/** 整页组装：外壳 + 页眉页脚 + 该页内容 → 完整 SVG 字符串 */

import { SIZES, THEMES } from './index.mjs';
import { shell, chrome } from './_page.mjs';
import { renderCover } from './_cover.mjs';
import { renderBody } from './_body.mjs';
import { renderClosing } from './_closing.mjs';

export function renderPage(page, opts) {
  opts = opts || {};
  var size = SIZES[opts.size || 'xhs'] || SIZES.xhs;
  var th = THEMES[opts.theme || 'fresh'] || THEMES.fresh;
  var scale = size.w / 1080;

  var parts = shell(page, size, th, scale);

  var inner;
  if (page.role === 'cover') inner = renderCover(page, size, th, scale);
  else if (page.role === 'closing') inner = renderClosing(page, size, th, scale);
  else inner = renderBody(page, size, th, scale);

  parts = parts.concat(inner);
  // 封面交给平台当缩略图时不能带翻页编号/分隔线（那是内部页码，不该露出来）
  if (opts.chrome !== false) parts = parts.concat(chrome(page, size, th, scale));

  return '<svg xmlns="http://www.w3.org/2000/svg" width="' + size.w + '" height="' + size.h +
    '" viewBox="0 0 ' + size.w + ' ' + size.h + '">\n' + parts.join('\n') + '\n</svg>\n';
}
