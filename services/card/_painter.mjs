/** 各版式的 SVG 绘制器：返回 function(y) → svgString */

import { esc } from './text.mjs';

var FONT_DEFAULT = 'PingFang SC, Hiragino Sans GB, Microsoft YaHei, sans-serif';

/** 当前字体族，由 createPainter 按主题写进来（Editorial→衬线 / Swiss→无衬线） */
var CUR_FONT = FONT_DEFAULT;

function tx(x, y, size, fill, weight, content, extra) {
  return '<text x="' + x + '" y="' + y + '" font-size="' + size + '" font-weight="' + weight +
    '" fill="' + fill + '" font-family="' + CUR_FONT + '"' + (extra || '') + '>' + esc(content) + '</text>';
}

export function createPainter(ctx) {
  var x = ctx.x;
  var th = ctx.theme;
  if (th && th.font) CUR_FONT = th.font;

  function para(lh, size, lines) {
    return function (y) {
      var out = [];
      for (var k = 0; k < lines.length; k++) {
        out.push(tx(x, y + (k + 1) * lh - Math.round(lh * 0.28), size, th.body, 400, lines[k]));
      }
      return out.join('');
    };
  }

  function ledger(badge, ind, lh, size, lines, num) {
    return function (y) {
      var cy = y + Math.round(badge / 2);
      var out = [];
      out.push('<circle cx="' + (x + badge / 2) + '" cy="' + cy + '" r="' + (badge / 2) +
        '" fill="none" stroke="' + th.accent + '" stroke-width="2" opacity="0.38"/>');
      out.push(tx(x + badge / 2, cy + Math.round(size * 0.2), Math.round(size * 0.52), th.accent, 600, num, ' text-anchor="middle"'));
      for (var k = 0; k < lines.length; k++) {
        out.push(tx(x + ind, y + (k + 1) * lh - Math.round(lh * 0.3), size, th.body, 400, lines[k]));
      }
      return out.join('');
    };
  }

  function pipeline(r, ind, lh, size, lines, num, isLast) {
    return function (y) {
      var cy = y + r;
      var out = [];
      out.push('<circle cx="' + (x + r) + '" cy="' + cy + '" r="' + r + '" fill="' + th.accent + '"/>');
      out.push(tx(x + r, cy + Math.round(size * 0.19), Math.round(size * 0.46), th.bg, 700, num, ' text-anchor="middle"'));
      for (var k = 0; k < lines.length; k++) {
        out.push(tx(x + ind, y + (k + 1) * lh - Math.round(lh * 0.3), size, th.body, 400, lines[k]));
      }
      return out.join('');
    };
  }

  function compare(colW, colGap, lh, size, L, R, h) {
    return function (y) {
      var mid = x + colW + colGap / 2;
      var out = [];
      out.push('<line x1="' + mid + '" y1="' + (y + 4) + '" x2="' + mid + '" y2="' + (y + h - 8) +
        '" stroke="' + th.accent + '" stroke-width="2" opacity="0.18"/>');
      for (var k = 0; k < L.length; k++) out.push(tx(x, y + (k + 1) * lh - Math.round(lh * 0.28), size, th.title, 600, L[k]));
      for (var m = 0; m < R.length; m++) out.push(tx(x + colW + colGap, y + (m + 1) * lh - Math.round(lh * 0.28), size, th.body, 400, R[m]));
      return out.join('');
    };
  }

  function matrix(cellW, gap, padIn, tLh, nLh, size, noteSize, cells, cellH) {
    return function (y) {
      var out = [];
      var barW = Math.max(3, Math.round(size * 0.14));
      var inner = padIn + barW + Math.round(size * 0.42);
      for (var c = 0; c < cells.length; c++) {
        var cx = x + c * (cellW + gap);
        out.push('<rect x="' + cx + '" y="' + y + '" width="' + cellW + '" height="' + cellH +
          '" rx="' + Math.round(size * 0.45) + '" fill="' + th.tag + '"/>');
        out.push('<rect x="' + (cx + padIn) + '" y="' + (y + padIn) + '" width="' + barW +
          '" height="' + Math.max(2, cellH - padIn * 2) + '" rx="' + Math.round(barW / 2) +
          '" fill="' + th.accent + '" opacity="0.6"/>');
        var tt = cells[c].title;
        for (var k = 0; k < tt.length; k++) {
          out.push(tx(cx + inner, y + padIn + (k + 0.8) * tLh, size, th.title, 600, tt[k]));
        }
        var nBase = y + padIn + tt.length * tLh + Math.round(size * 0.14);
        var nn = cells[c].note;
        for (var m = 0; m < nn.length; m++) {
          out.push(tx(cx + inner, nBase + (m + 0.86) * nLh, noteSize, th.muted, 400, nn[m]));
        }
      }
      return out.join('');
    };
  }

  function data(numSize, numLh, labelSize, labelLh, labels, num, size) {
    return function (y) {
      var out = [tx(x, y + numSize, numSize, th.accent, 300, num)];
      for (var k = 0; k < labels.length; k++) {
        out.push(tx(x, y + numLh + (k + 1) * labelLh - Math.round(labelLh * 0.26), labelSize, th.body, 400, labels[k]));
      }
      return out.join('');
    };
  }

  function quote(barW, inset, lh, size, lines) {
    return function (y) {
      var h = lines.length * lh;
      var out = ['<rect x="' + x + '" y="' + (y + 4) + '" width="' + barW + '" height="' + (h - 8) + '" fill="' + th.accent + '" opacity="0.65"/>'];
      for (var k = 0; k < lines.length; k++) {
        out.push(tx(x + inset, y + (k + 1) * lh - Math.round(lh * 0.3), size, th.title, 300, lines[k]));
      }
      return out.join('');
    };
  }

  return { para: para, ledger: ledger, pipeline: pipeline, compare: compare, matrix: matrix, data: data, quote: quote };
}

export { tx };
