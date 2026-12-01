/** 收尾卡：要点回顾小账本 + CTA 按钮 */
import { wrapText } from './text.mjs';
import { tx } from './_page.mjs';
import { fitBlock, makeCtx } from './index.mjs';
import { buildRows } from './_rows.mjs';
import { createPainter } from './_painter.mjs';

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
