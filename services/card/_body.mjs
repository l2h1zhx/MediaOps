/** 正文卡与收尾卡 */
import { wrapText } from './text.mjs';
import { tx } from './_page.mjs';
import { fitBlock, makeCtx } from './index.mjs';
import { buildRows } from './_rows.mjs';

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
