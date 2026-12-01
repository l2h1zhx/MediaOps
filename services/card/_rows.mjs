/**
 * 按版式把单位排成「行」。每行自带 h(行高)、w(弹性权重) 与已绑定的绘制片段，
 * 这样测量与绘制必然一致，不会出现量得下却画出去。
 */

export function buildRows(layout, units, size, ctx, base, painter) {
  var rows = [];
  var contentW = ctx.contentW;
  var i;
  var ls;
  var per;
  var lh;
  var u;

  if (layout === 'ledger') {
    var badge = Math.round(size * 1.25);
    var ind = badge + Math.round(size * 0.75);
    lh = Math.round(size * 1.5);
    per = Math.max(4, Math.floor((contentW - ind) / size));
    for (i = 0; i < units.length; i++) {
      ls = ctx.wrap(units[i].text, per);
      rows.push({
        h: Math.max(badge, ls.length * lh),
        w: 1,
        draw: painter.ledger(badge, ind, lh, size, ls, String(base + i + 1)),
      });
    }
    return rows;
  }

  if (layout === 'pipeline') {
    var r = Math.round(size * 0.45);
    var indp = Math.round(r * 2 + size);
    lh = Math.round(size * 1.5);
    per = Math.max(4, Math.floor((contentW - indp) / size));
    for (i = 0; i < units.length; i++) {
      ls = ctx.wrap(units[i].text, per);
      rows.push({
        h: Math.max(r * 2, ls.length * lh),
        w: 1,
        draw: painter.pipeline(r, indp, lh, size, ls, String(base + i + 1), i === units.length - 1),
      });
    }
    return rows;
  }

  if (layout === 'compare') {
    var colGap = Math.round(size * 1.3);
    var colW = Math.floor((contentW - colGap) / 2);
    lh = Math.round(size * 1.45);
    per = Math.max(3, Math.floor(colW / size));
    for (i = 0; i < units.length; i++) {
      var L = ctx.wrap(units[i].left || '', per);
      var R = ctx.wrap(units[i].right || '', per);
      var hh = Math.max(L.length, R.length, 1) * lh + Math.round(size * 0.55);
      rows.push({
        h: hh,
        w: (hh - lh) / lh,
        draw: painter.compare(colW, colGap, lh, size, L, R, hh),
      });
    }
    return rows;
  }

  if (layout === 'matrix') {
    var gap = Math.round(size * 0.7);
    var cellW = Math.floor((contentW - gap) / 2);
    var padIn = Math.round(size * 0.65);
    var barW = Math.max(3, Math.round(size * 0.14));
    var railIn = padIn + barW + Math.round(size * 0.42);
    // 说明行不得小于 28px（1080 基准），否则违反正文最小字号门禁
    var noteSize = Math.max(Math.round(size * 0.62), Math.round(28 * (ctx.scale || 1)));
    var nLh = Math.round(noteSize * 1.62);
    var tLh = Math.round(size * 1.42);
    var innerW = cellW - railIn - padIn;
    var tPer = Math.max(3, Math.floor(innerW / size));
    var nPer = Math.max(4, Math.floor(innerW / noteSize));
    var count = Math.ceil(units.length / 2);
    for (var c = 0; c < count; c++) {
      var pair = units.slice(c * 2, c * 2 + 2);
      var cells = [];
      var lines = 1;
      for (var p = 0; p < pair.length; p++) {
        var tt = ctx.wrap(pair[p].title || pair[p].text || '', tPer);
        var nn = pair[p].note ? ctx.wrap(pair[p].note, nPer) : [];
        cells.push({ title: tt, note: nn });
        var tot = tt.length + (nn.length ? nn.length + 0.35 : 0);
        if (tot > lines) lines = tot;
      }
      var cellH = Math.round(lines * tLh + padIn * 2 + size * 0.35);
      rows.push({
        h: cellH,
        w: 1,
        draw: painter.matrix(cellW, gap, padIn, tLh, nLh, size, noteSize, cells, cellH),
      });
    }
    return rows;
  }

  if (layout === 'data') {
    var numSize = Math.round(size * 1.3);
    var labelSize = Math.round(size * 0.56);
    var numLh = Math.round(numSize * 1.06);
    var labelLh = Math.round(labelSize * 1.6);
    per = Math.max(6, Math.floor(contentW / labelSize));
    for (i = 0; i < units.length; i++) {
      var labels = ctx.wrap(units[i].label || '', per);
      rows.push({
        h: numLh + labels.length * labelLh + Math.round(size * 0.35),
        w: 1,
        draw: painter.data(numSize, numLh, labelSize, labelLh, labels, units[i].num || '', size),
      });
    }
    return rows;
  }

  if (layout === 'quote') {
    lh = Math.round(size * 1.5);
    var barW = Math.max(3, Math.round(size * 0.07));
    var inset = Math.round(size * 0.9);
    per = Math.max(4, Math.floor((contentW - inset) / size));
    for (i = 0; i < units.length; i++) {
      ls = ctx.wrap(units[i].text, per);
      rows.push({
        h: ls.length * lh,
        w: 1,
        draw: painter.quote(barW, inset, lh, size, ls),
      });
    }
    return rows;
  }

  lh = Math.round(size * 1.62);
  per = Math.max(4, Math.floor(contentW / size));
  for (i = 0; i < units.length; i++) {
    ls = ctx.wrap(units[i].text, per);
    rows.push({
      h: ls.length * lh,
      w: 1,
      draw: painter.para(lh, size, ls),
    });
  }
  return rows;
}
