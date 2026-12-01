/**
 * 分页规划：封面卡 + 正文卡 N 张 + 收尾卡。纯数据，不落盘、不查库。
 */

import { textUnits, packUnits, stripMarker } from './text.mjs';
import { parseDeck, autoLayout, LAYOUTS } from './deck.mjs';

var CAP = { para: 7, ledger: 6, pipeline: 5, compare: 4, matrix: 4, data: 3, quote: 2 };
var BUDGET = { para: 210, ledger: 260, pipeline: 220, compare: 220, matrix: 200, data: 130, quote: 60 };

function paraUnits(lines) {
  var blocks = [];
  var cur = [];
  for (var i = 0; i < lines.length; i++) {
    if (lines[i].trim()) cur.push(lines[i].trim());
    else if (cur.length) { blocks.push(cur.join('')); cur = []; }
  }
  if (cur.length) blocks.push(cur.join(''));
  var units = [];
  for (var b = 0; b < blocks.length; b++) {
    var parts = packUnits(blocks[b], 110);
    for (var k = 0; k < parts.length; k++) units.push({ text: parts[k] });
  }
  return units;
}

function listUnits(lines) {
  var out = [];
  for (var i = 0; i < lines.length; i++) {
    var v = stripMarker(lines[i]);
    if (v) out.push({ text: v });
  }
  return out;
}

function compareUnits(lines) {
  var out = [];
  for (var i = 0; i < lines.length; i++) {
    var raw = stripMarker(lines[i]);
    if (!raw) continue;
    var parts = raw.split(/\s*(?:vs\.?|VS|→|\||｜)\s*/);
    if (parts.length >= 2) {
      out.push({ text: raw, left: parts[0].trim(), right: parts.slice(1).join(' ').trim() });
    } else {
      out.push({ text: raw, left: raw, right: '' });
    }
  }
  return out;
}

function matrixUnits(lines) {
  // 一行 = 一格；格内用 | 分「标签 | 说明」，不把一行拆成两格
  var cells = [];
  for (var i = 0; i < lines.length; i++) {
    var raw = stripMarker(lines[i]);
    if (!raw) continue;
    var parts = raw.split(/\s*[|｜]\s*/);
    cells.push({ text: raw, title: parts[0].trim(), note: parts.slice(1).join(' ').trim() });
  }
  return cells;
}

function dataUnits(lines) {
  var out = [];
  for (var i = 0; i < lines.length; i++) {
    var raw = stripMarker(lines[i]);
    if (!raw) continue;
    var m = /^(.+?)\s*[|｜:：]\s*(.+)$/.exec(raw) || /^(\S+)\s+(.+)$/.exec(raw);
    if (m) out.push({ text: raw, num: m[1].trim(), label: m[2].trim() });
  }
  return out;
}
/** 单段 → 单位数组（按版式的语义切） */
export function unitsForSegment(seg, layout) {
  if (layout === 'para') return paraUnits(seg.lines);
  if (layout === 'ledger' || layout === 'pipeline') return listUnits(seg.lines);
  if (layout === 'compare') return compareUnits(seg.lines);
  if (layout === 'matrix') return matrixUnits(seg.lines);
  if (layout === 'data') return dataUnits(seg.lines);
  if (layout === 'quote') {
    var all = seg.lines.join('').trim();
    if (!all) return [];
    return [{ text: packUnits(all, 46)[0] || all }];
  }
  return [];
}

function pickLayout(seg, forced) {
  if (forced && LAYOUTS.indexOf(forced) >= 0) return forced;
  if (seg.layout && seg.layout !== 'auto') return seg.layout;
  return autoLayout(seg);
}

function widthOf(list) {
  var w = 0;
  for (var i = 0; i < list.length; i++) w += textUnits(list[i].text || '');
  return w;
}

/** 把单位均分成 n 张（余数给前面），切不出来返回 null */
function evenSplit(units, n) {
  if (n < 1) return null;
  var base = Math.floor(units.length / n);
  var rem = units.length % n;
  if (base < 1) return null;
  var out = [];
  var p = 0;
  for (var i = 0; i < n; i++) {
    var take = base + (i < rem ? 1 : 0);
    out.push(units.slice(p, p + take));
    p += take;
  }
  return p === units.length ? out : null;
}

function fits(cards, cap, budget) {
  for (var i = 0; i < cards.length; i++) {
    if (cards[i].length > cap || widthOf(cards[i]) > budget) return false;
  }
  return true;
}

/**
 * 消除孤儿卡：末张只剩一两行是最明显的「没排完」。
 * 先试同张数均分，再试并成更少张（张数变少但每张更满，视觉上更像一页）。
 */
function balance(cards, all, cap, budget) {
  if (cards.length < 2) return cards;
  var min = cap;
  for (var i = 0; i < cards.length; i++) if (cards[i].length < min) min = cards[i].length;
  if (min > 2) return cards;

  for (var n = cards.length; n >= 2; n--) {
    var cut = evenSplit(all, n);
    if (cut && fits(cut, cap, budget)) return cut;
  }
  for (var m = cards.length; m >= 2; m--) {
    var wide = evenSplit(all, m);
    if (wide && fits(wide, cap + 1, Math.round(budget * 1.15))) return wide;
  }
  return cards;
}

/** 按容量把单位切成若干张卡 */
function pack(units, layout) {
  var cap = CAP[layout] || 6;
  var budget = BUDGET[layout] || 200;
  var cards = [];
  var buf = [];
  var sum = 0;
  for (var i = 0; i < units.length; i++) {
    var uu = textUnits(units[i].text || '');
    if (!buf.length) { buf = [units[i]]; sum = uu; continue; }
    if (buf.length + 1 > cap || sum + uu > budget) {
      cards.push(buf);
      buf = [units[i]];
      sum = uu;
    } else {
      buf.push(units[i]);
      sum += uu;
    }
  }
  if (buf.length) cards.push(buf);
  return balance(cards, units, cap, budget);
}

function shortTitle(t, max) {
  var s = String(t || '').trim();
  var head = s.split(/[？?！!。，,：:｜|]/)[0] || s;
  var w = packUnits(head, max || 12);
  return w[0] || s.slice(0, max || 12);
}

function autoHook(segments) {
  for (var i = 0; i < segments.length; i++) {
    var t = segments[i].lines.join('').trim();
    if (t) return packUnits(t, 26).slice(0, 2).join('');
  }
  return '';
}

function pad2(n) {
  return n < 10 ? '0' + n : String(n);
}
/** 规划整套图的分页。返回纯数据，可先审后渲。 */
export function plan(input, opts) {
  input = input || {};
  opts = opts || {};
  var deck = parseDeck(input.body || '');
  var title = String(input.title || '').trim() || '未命名内容';
  var kicker = String(opts.kicker || input.kicker || deck.meta.kicker || '').trim();
  var hook = String(opts.hook || input.hook || deck.meta.hook || '').trim();
  var watermark = String(opts.watermark || input.watermark || deck.meta.watermark || '').trim();
  var cta = String(opts.cta || deck.meta.cta || '').trim();

  if (!hook) hook = autoHook(deck.segments);
  if (!cta) cta = '收藏这篇，要用的时候照着做一遍';

  var body = [];
  for (var i = 0; i < deck.segments.length; i++) {
    var seg = deck.segments[i];
    var layout = pickLayout(seg, opts.layout);
    var units = unitsForSegment(seg, layout);
    if (!units.length) continue;
    var cards = pack(units, layout);
    for (var c = 0; c < cards.length; c++) {
      body.push({
        role: 'body',
        layout: layout,
        heading: seg.heading ? (c === 0 ? seg.heading : seg.heading + '（续）') : '',
        units: cards[c],
        baseIndex: 0,
      });
    }
  }

  var pages = [{ role: 'cover', kicker: kicker, title: title, hook: hook }];
  for (var b = 0; b < body.length; b++) pages.push(body[b]);

  var recap = Array.isArray(opts.recap) ? opts.recap : (deck.meta.recap || []);
  if (!recap.length) {
    for (var r = 0; r < body.length; r++) {
      var u0 = body[r].units[0];
      if (!u0 || !u0.text) continue;
      var t0 = String(u0.text).trim();
      // 数据卡取「数字 + 标签」，比只截数字有信息量
      if (body[r].layout === 'data' && u0.num && u0.label) t0 = u0.num + ' ' + u0.label;
      recap.push(shortTitle(t0, 16));
    }
  }
  pages.push({ role: 'closing', heading: '要点回顾', recap: recap.slice(0, 4), cta: cta });

  var total = pages.length;
  for (var n = 0; n < total; n++) {
    pages[n].index = n + 1;
    pages[n].total = total;
    pages[n].number = pad2(n + 1) + '/' + pad2(total);
    pages[n].watermark = watermark;
  }

  var warnings = [];
  var bodyCount = total - 2;
  if (bodyCount < 1) warnings.push('正文为空：只剩封面和收尾，检查 platform_body');
  if (total < 3) warnings.push('整套 ' + total + ' 张不足 3 张，建议补内容');
  if (total > 9) warnings.push('共 ' + total + ' 张，超过 9 张最佳区间（平台上限 18）');
  if (total > 18) warnings.push('共 ' + total + ' 张，超平台上限 18 张，必须拆系列');

  return { pages: pages, warnings: warnings, total: total };
}

export function summarize(planResult) {
  var lines = [];
  var pages = planResult.pages;
  for (var i = 0; i < pages.length; i++) {
    var p = pages[i];
    if (p.role === 'cover') lines.push(p.number + '  封面卡  「' + p.title + '」');
    else if (p.role === 'closing') lines.push(p.number + '  收尾卡  要点 ' + p.recap.length + ' 条 + CTA');
    else lines.push(p.number + '  正文卡  ' + p.layout + (p.heading ? '  「' + p.heading + '」' : '') + '  ' + p.units.length + ' 单位');
  }
  return lines;
}
