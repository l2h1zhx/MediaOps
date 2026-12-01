/**
 * 图文卡组文档解析
 *
 * 正文里「独占一行」的 ::指令 控制分页与版式，其余行都是内容。
 * 运营在飞书里直接写正文就能控版，不用另存结构化数据。
 *
 *   ::kicker 职场干货        顶部小字（栏目名），整套共用
 *   ::hook 一句话钩子         封面卡副标题
 *   ::watermark @某号         每张角落水印
 *   ::cta 收藏+照做           收尾卡行动号召
 *   ::recap A|B|C            收尾卡要点回顾（竖线分隔）
 *   ::h 小标题                下一段的小标题，同时另起一张卡
 *   ::ledger ::pipeline ::compare ::matrix ::data ::quote ::para
 *                            切换接下来段落的版式（auto = 自动判）
 *   ::break  或  ---          强制另起一张卡
 */

import { packUnits, stripMarker, isItemLine, textUnits } from './text.mjs';

export var LAYOUTS = ['para', 'ledger', 'pipeline', 'compare', 'matrix', 'data', 'quote'];

function isDirective(line) {
  return /^\s*::[\w-]+(\s|$)/.test(line);
}

export function parseDeck(raw) {
  var meta = { kicker: '', hook: '', cta: '', recap: [], watermark: '' };
  var segments = [];
  var layout = 'auto';
  var heading = '';
  var buf = [];

  function flush() {
    var lines = [];
    for (var i = 0; i < buf.length; i++) if (buf[i].trim()) lines.push(buf[i]);
    buf = [];
    if (lines.length) {
      segments.push({ layout: layout, heading: heading, lines: lines });
      heading = '';
    }
  }

  var rows = String(raw == null ? '' : raw).split(/\r?\n/);
  for (var r = 0; r < rows.length; r++) {
    var line = rows[r];
    if (isDirective(line)) {
      var body = line.replace(/^\s*::/, '');
      var sp = body.search(/\s/);
      var key = (sp < 0 ? body : body.slice(0, sp)).toLowerCase();
      var rest = sp < 0 ? '' : body.slice(sp + 1).trim();

      if (key === 'h') {
        flush();
        heading = rest;
        layout = 'auto';
      } else if (key === 'break') {
        flush();
        layout = 'auto';
      } else if (key === 'kicker') {
        meta.kicker = rest;
      } else if (key === 'hook') {
        meta.hook = rest;
      } else if (key === 'cta') {
        meta.cta = rest;
      } else if (key === 'watermark') {
        meta.watermark = rest;
      } else if (key === 'recap') {
        var parts = rest.split(/[|｜]/);
        var list = [];
        for (var p = 0; p < parts.length; p++) if (parts[p].trim()) list.push(parts[p].trim());
        meta.recap = list;
      } else if (LAYOUTS.indexOf(key) >= 0) {
        flush();
        layout = key;
      }
      continue;
    }
    if (/^---+\s*$/.test(line)) {
      flush();
      layout = 'auto';
      continue;
    }
    buf.push(line);
  }
  flush();

  return { meta: meta, segments: segments };
}

/** 自动判版式：≥3 条列表行=账本行；单句短句=金句；否则段落 */
export function autoLayout(seg) {
  var items = 0;
  var all = 0;
  for (var i = 0; i < seg.lines.length; i++) {
    if (!seg.lines[i].trim()) continue;
    all++;
    if (isItemLine(seg.lines[i])) items++;
  }
  if (!all) return 'para';
  if (all >= 3 && items >= Math.ceil(all * 0.6)) return 'ledger';
  if (all === 1 && textUnits(seg.lines.join('')) <= 30) return 'quote';
  return 'para';
}
