/** 整页组装：外壳 + 页眉页脚 + 该页内容 → 完整 SVG 字符串 */

import { SIZES, THEMES } from './index.mjs';
import { shell, chrome } from './_page.mjs';
import { renderCover } from './_cover.mjs';
import { renderBody } from './_body.mjs';
import { renderClosing } from './_closing.mjs';
import { resolvePreset, themeFromPreset } from './presets.mjs';

/**
 * 解析渲染用的 theme。
 *
 * 三种来源，优先级从高到低：
 *   ① opts.preset  （预设 id，如 'swiss-ikb'）—— 新路径，账号矩阵用这个
 *   ② opts.theme   （旧 theme 名 fresh/warm/clean）—— 兼容旧调用
 *   ③ 默认 'fresh'
 *
 * 都解析成 _page/_body 认得的 {bg,accent,title,body,tag,muted} 形状。
 */
function resolveTheme(opts) {
  if (opts.preset) {
    var r = resolvePreset(opts.preset);
    var th = themeFromPreset(r.preset);
    th.presetId = r.id;
    th.presetFallback = r.fallback;
    return th;
  }
  var key = opts.theme || 'fresh';
  return THEMES[key] || THEMES.fresh;
}

export function renderPage(page, opts) {
  opts = opts || {};
  var size = SIZES[opts.size || 'xhs'] || SIZES.xhs;
  var th = resolveTheme(opts);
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
