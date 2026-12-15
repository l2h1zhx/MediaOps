/** 单页 SVG 底座：文字/外壳/页眉页脚（原 _page）+ 版式绘制器（原 _painter）+ 行排版（原 _rows） */

import { esc } from './text.mjs';

var FONT_SANS = 'PingFang SC, Hiragino Sans GB, Microsoft YaHei, sans-serif';

/**
 * 当前页的字体族。由 shell() 在渲染每页时按主题写进来。
 *
 * 为什么用模块级变量而不是给 tx() 加参数：tx() 被封面/正文/收尾里几十处直接调用，
 * 加参数要全改一遍（漏一处就是一处字体不一致）。渲染是同步串行的，一页一页过，
 * 模块级「当前字体」不会串页。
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

// ---------- 绘制器（原 _painter，字体状态独立于上面）----------

var CUR_FONT_PAINT = FONT_SANS;

function ptx(x, y, size, fill, weight, content, extra) {
  return '<text x="' + x + '" y="' + y + '" font-size="' + size + '" font-weight="' + weight +
    '" fill="' + fill + '" font-family="' + CUR_FONT_PAINT + '"' + (extra || '') + '>' + esc(content) + '</text>';
}

/** 各版式的 SVG 绘制器：返回 function(y) → svgString */
export function createPainter(ctx) {
  var x = ctx.x;
  var th = ctx.theme;
  if (th && th.font) CUR_FONT_PAINT = th.font;

  function para(lh, size, lines) {
    return function (y) {
      var out = [];
      for (var k = 0; k < lines.length; k++) {
        out.push(ptx(x, y + (k + 1) * lh - Math.round(lh * 0.28), size, th.body, 400, lines[k]));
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
      out.push(ptx(x + badge / 2, cy + Math.round(size * 0.2), Math.round(size * 0.52), th.accent, 600, num, ' text-anchor="middle"'));
      for (var k = 0; k < lines.length; k++) {
        out.push(ptx(x + ind, y + (k + 1) * lh - Math.round(lh * 0.3), size, th.body, 400, lines[k]));
      }
      return out.join('');
    };
  }

  function pipeline(r, ind, lh, size, lines, num, isLast) {
    return function (y) {
      var cy = y + r;
      var out = [];
      out.push('<circle cx="' + (x + r) + '" cy="' + cy + '" r="' + r + '" fill="' + th.accent + '"/>');
      out.push(ptx(x + r, cy + Math.round(size * 0.19), Math.round(size * 0.46), th.bg, 700, num, ' text-anchor="middle"'));
      for (var k = 0; k < lines.length; k++) {
        out.push(ptx(x + ind, y + (k + 1) * lh - Math.round(lh * 0.3), size, th.body, 400, lines[k]));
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
      for (var k = 0; k < L.length; k++) out.push(ptx(x, y + (k + 1) * lh - Math.round(lh * 0.28), size, th.title, 600, L[k]));
      for (var m = 0; m < R.length; m++) out.push(ptx(x + colW + colGap, y + (m + 1) * lh - Math.round(lh * 0.28), size, th.body, 400, R[m]));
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
          out.push(ptx(cx + inner, y + padIn + (k + 0.8) * tLh, size, th.title, 600, tt[k]));
        }
        var nBase = y + padIn + tt.length * tLh + Math.round(size * 0.14);
        var nn = cells[c].note;
        for (var m = 0; m < nn.length; m++) {
          out.push(ptx(cx + inner, nBase + (m + 0.86) * nLh, noteSize, th.muted, 400, nn[m]));
        }
      }
      return out.join('');
    };
  }

  function data(numSize, numLh, labelSize, labelLh, labels, num, size) {
    return function (y) {
      var out = [ptx(x, y + numSize, numSize, th.accent, 300, num)];
      for (var k = 0; k < labels.length; k++) {
        out.push(ptx(x, y + numLh + (k + 1) * labelLh - Math.round(labelLh * 0.26), labelSize, th.body, 400, labels[k]));
      }
      return out.join('');
    };
  }

  function quote(barW, inset, lh, size, lines) {
    return function (y) {
      var h = lines.length * lh;
      var out = ['<rect x="' + x + '" y="' + (y + 4) + '" width="' + barW + '" height="' + (h - 8) + '" fill="' + th.accent + '" opacity="0.65"/>'];
      for (var k = 0; k < lines.length; k++) {
        out.push(ptx(x + inset, y + (k + 1) * lh - Math.round(lh * 0.3), size, th.title, 300, lines[k]));
      }
      return out.join('');
    };
  }

  return { para: para, ledger: ledger, pipeline: pipeline, compare: compare, matrix: matrix, data: data, quote: quote };
}

// ---------- 行排版（原 _rows）----------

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
