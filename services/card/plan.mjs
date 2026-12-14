/**
 * 分页规划：封面卡 + 正文卡 N 张 + 收尾卡。纯数据，不落盘、不查库。
 */

import { textUnits, packUnits, stripMarker } from './text.mjs';
import { parseDeck, autoLayout, LAYOUTS } from './deck.mjs';

var CAP = { para: 7, ledger: 6, pipeline: 5, compare: 4, matrix: 4, data: 3, quote: 2 };
var BUDGET = { para: 210, ledger: 260, pipeline: 220, compare: 220, matrix: 200, data: 130, quote: 60 };

/** 整行都是话题标签（#副业 #时间管理）或「标签：」引导行 —— 这类不该印在图上 */
function isTagLine(line) {
  var s = String(line || '').trim();
  if (!s) return false;
  if (/^标签\s*[：:]/.test(s)) return true;
  var toks = s.split(/[\s,，、]+/).filter(Boolean);
  if (!toks.length) return false;
  return toks.every(function (t) { return /^#[^\s#]+$/.test(t); });
}

function paraUnits(lines) {
  var blocks = [];
  var cur = [];
  for (var i = 0; i < lines.length; i++) {
    if (isTagLine(lines[i])) continue;           // 话题标签行不进卡片
    if (lines[i].trim()) cur.push(lines[i].trim());
    else if (cur.length) { blocks.push(cur); cur = []; }
  }
  if (cur.length) blocks.push(cur);
  var units = [];
  // 优先以「换行」为单位：运营在正文里自己分的行就是最可靠的语义边界。
  // 只有单行超过预算时才在小句（逗号/顿号/冒号）处拆，最后才退化按字宽切。
  for (var b = 0; b < blocks.length; b++) {
    for (var k = 0; k < blocks[b].length; k++) {
      var line = blocks[b][k];
      if (textUnits(line) <= 110) { units.push({ text: line }); continue; }
      var cs = clauses(line);
      var buf = '';
      for (var c = 0; c < cs.length; c++) {
        if (buf && textUnits(buf + cs[c]) > 110) { units.push({ text: buf }); buf = ''; }
        buf += cs[c];
      }
      if (buf.trim()) units.push({ text: buf });
    }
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

/**
 * 找出「不许拆开」的行组：连续的三段式步骤（第1段/第2段/第3段、步骤1/2/3）必须同卡。
 * 拆到两页会让人看不完整个方法，是版式上最扎眼的问题。
 */
function keepTogether(units) {
  var MARK = /^(?:[^\w\s]{0,2}\s*)?(?:第\s*[一二三四五1-9]\s*[段步部分]|步骤\s*[一二三四五1-9]|[①②③④⑤⑥⑦⑧⑨])/;
  var groups = [];      // [startIdx, endIdxInclusive]
  var run = -1;
  for (var i = 0; i < units.length; i++) {
    var hit = MARK.test(String(units[i].text || '').trim());
    if (hit) {
      if (run < 0) { run = i; groups.push([i, i]); }
      else groups[groups.length - 1][1] = i;
    } else { run = -1; }
  }
  return groups.filter(function (g) { return g[1] > g[0]; });
}

/** 按容量把单位切成若干张卡 */
function pack(units, layout) {
  var cap = CAP[layout] || 6;
  var budget = BUDGET[layout] || 200;
  var glue = keepTogether(units);
  // gluing[i] = 与 i 同卡的后续行数上限；用于把绑定组塞进同一张卡
  var locked = {};
  for (var g = 0; g < glue.length; g++) {
    var s = glue[g][0], e = glue[g][1];
    var need = 0;
    for (var q = s; q <= e; q++) need += textUnits(units[q].text || '');
    if (need <= budget && (e - s + 1) <= cap) {
      for (var q2 = s; q2 <= e; q2++) locked[q2] = e;   // 组内每一行都绑定到组尾
    }
  }
  var cards = [];
  var buf = [];
  var sum = 0;
  for (var i = 0; i < units.length; i++) {
    var uu = textUnits(units[i].text || '');
    if (!buf.length) { buf = [units[i]]; sum = uu; continue; }
    // 上一行被绑到本行之后 → 不许开新卡
    var prev = i - 1;
    var stuck = locked[prev] !== undefined && locked[prev] >= i;
    if (!stuck && (buf.length + 1 > cap || sum + uu > budget)) {
      cards.push(buf);
      buf = [units[i]];
      sum = uu;
    } else {
      buf.push(units[i]);
      sum += uu;
    }
  }
  if (buf.length) cards.push(buf);
  // 有绑定组时不走均分：均分只按条数切，会把「第1段/2段/3段」重新拆散
  if (glue.length) return cards;
  return balance(cards, units, cap, budget);
}

function shortTitle(t, max) {
  var s = String(t || '').trim();
  var maxW = max || 12;
  // ⚠️ 三条实测教训（2026-12-11 收尾卡）：
  //   ① 不能无脑按第一个逗号切 —— 正文多是「第一步，用AI工具梳理功能清单…」，
  //      切在逗号前只剩「第一步」，四条要点全叫第X步，等于没回顾。
  //   ② 也不能用 packUnits 按字宽硬切 —— 会切在词中间，图上出现
  //      「…代码框架，在」这种半句，末尾还挂个逗号。
  //   ③ 正确做法：按小句（clauses）累加，装不下就收在上一个完整小句，
  //      并去掉尾部标点，保证每一条都是能读通的完整话。
  var cs = clauses(s);
  if (!cs.length) return s.slice(0, maxW);
  // 至少凑到 MINW 个字才算「能读通」；只为凑长度允许小幅超 maxW，
  // 否则「第三步，」这种短小句会被切剩三个字然后被上层当无效行丢掉。
  var MINW = 10;
  var out = '';
  for (var i = 0; i < cs.length; i++) {
    var next = out + cs[i];
    if (out && textUnits(out) >= MINW && textUnits(next) > maxW) break;
    out = next;
  }
  // 第一小句本身就超长（无标点的长句）→ 只能硬切，但至少不切在标点上
  if (!out) out = cs[0];
  out = out.replace(/[\s，,、：:；;。！？!?]+$/, '').trim();
  return out || s.slice(0, maxW);
}

/**
 * 按“小句”断句：句号/问号/叹号/分号/冒号/逗号/顿号都算边界，标点跟着前一段走。
 * 封面钩子必须落在完整小句上 —— 按字宽硬切会把「拆成三段」切成「拆成三」，
 * 图上就留一句话没说完的半句。
 */
function clauses(text) {
  var s = String(text || '').replace(/\s+/g, ' ').trim();
  var MARKS = '。！？；：，、';
  var out = [], cur = '';
  for (var i = 0; i < s.length; i++) {
    cur += s[i];
    if (MARKS.indexOf(s[i]) >= 0) { out.push(cur); cur = ''; }
  }
  if (cur.trim()) out.push(cur);
  return out;
}

/**
 * 从正文里自动摘一句 8~14 字封面文案（导出给 cover-text.mjs 统一取数用）。
 * 传正文文本，内部按段落切分后复用 autoHook。
 */
export function autoHookFrom(body) {
  var text = String(body || '');
  if (!text.trim()) return '';
  var deck = parseDeck(text);
  return autoHook(deck.segments);
}

function autoHook(segments) {
  // 封面钩子取首行开头的一到两个完整小句：把整段话拼起来再切，
  // 会把「第一段…第二段…第三段…」全塞进封面，钩子变摘要。
  //
  // ⚠️ 2026-12-14 收紧：原来 MAX=62 / MIN=24，实测出来的钩子长达 40+ 字，
  //    在信息流缩略图（3:4 卡缩到 2.5cm 宽）里根本读不完。
  //    小红书爆款规律（3S 定律：用户滑动 1.5~2 条/秒，封面暴露不到半秒）
  //    要求封面只传达**一个**信息，6~14 字。
  //    现在 MAX=14 / MIN=6，和 cover-spec 的 charsMin/charsMax 对齐。
  //    宁可钩子短、留白多，也不要把一句话塞满封面。
  var MAX = 14, MIN = 6;
  for (var i = 0; i < segments.length; i++) {
    for (var L = 0; L < segments[i].lines.length; L++) {
      var line = String(segments[i].lines[L] || '').trim();
      if (!line || isTagLine(line)) continue;
      var cs = clauses(line);
      var out = '';
      for (var k = 0; k < cs.length; k++) {
        var next = out + cs[k];
        // 已够最小长度、且再加就超上限 → 收手（不收在半句上）
        if (out && textUnits(next) > MAX) break;
        out = next;
        if (textUnits(out) >= MIN) break;
      }
      // 句尾是逗号/顿号/分号时去掉，否则封面上就像话没说完
      out = out.replace(/[\s，,、：:；;]+$/, '');
      // 单个小句仍然超长（长定语从句）→ 按 MAX 硬截到最近的停顿
      if (textUnits(out) > MAX) out = clipTo(out, MAX);
      if (!out) out = String(cs[0] || '').replace(/[\s，,、：:；;]+$/, '');
      if (out) return out;
    }
  }
  return '';
}

/** 把一段话截到不超过 maxUnits，尽量停在不切断词的位置 */
function clipTo(s, maxUnits) {  var str = String(s || '');
  var out = '';
  for (var i = 0; i < str.length; i++) {
    var ch = str[i];
    if (textUnits(out + ch) > maxUnits) break;
    out += ch;
  }
  // 末尾如果是标点/半个词，退一个字符让语义完整
  return out.replace(/[\s，,、：:；;。.!?？!]+$/, '');
}

/**
 * 从正文首行里剥掉 hook 已经说过的内容，返回剩余部分。
 *
 * @returns {string}
 *   ''           首行被 hook 完整覆盖 → 调用方删整行
 *   原 line       hook 不是首行前缀 → 一个字都不动（用户手工指定了 hook）
 *   剩余小句       hook 只覆盖前半 → 保留后半，别把没说过的内容一起丢掉
 *
 * 关键：autoHook 会去掉钩子尾部的逗号/顿号，所以不能直接拿 hook 去原文里
 * indexOf+slice —— 标点对不上。改用 clauses() 逐句累加、按「去标点后相等」定位边界。
 */
function stripHookPrefix(line, hook) {
  var src = String(line || '').trim();
  var h = String(hook || '').trim();
  if (!src || !h) return src;
  var flat = (s) => String(s || '').replace(/[\s，,、：:；;。！？!?]/g, '');
  var fh = flat(h);
  if (!fh) return src;
  var fs = flat(src);
  if (fs === fh) return '';
  if (fs.indexOf(fh) !== 0) return src;   // hook 不是前缀 → 不匹配

  var cs = clauses(src);
  var acc = '';
  for (var i = 0; i < cs.length; i++) {
    acc += cs[i];
    if (flat(acc) === fh) return cs.slice(i + 1).join('').trim();
    if (flat(acc).length > fh.length) break;
  }

  // ⚠️ 2026-12-14 新增：hook 收紧到 14 字后，经常**停在句子中间**
  //    （如 hook「设计评审的时候最怕一句话需求」只覆盖首句的前半），
  //    按小句边界永远找不到精确匹配，旧逻辑会保守返回原文 → 封面和正文仍重复。
  //    这里补一条按字符级剥离：hook 是前缀（flat 已确认），就按 flat 长度
  //    在原文里数够对应字符数，剩下的原样保留。
  var need = fh.length;
  var seen = 0, cut = 0;
  for (var j = 0; j < src.length; j++) {
    if (/[\s，,、：:；;。！？!?]/.test(src[j])) { cut = j + 1; continue; }
    if (seen >= need) break;
    seen++;
    cut = j + 1;
  }
  var rest = src.slice(cut).replace(/^[\s，,、：:；;。！？!?]+/, '').trim();
  return rest || '';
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

  // ⚠️ autoHook 取的是正文首行的**前一两个完整小句**。若不清掉，封面刚说完的话
  //    正文第一页原样再说一遍（实测 2026-12-11：「我亲自跑了一遍从零开发流程，
  //    复盘了真实卡点和时间成本。」封面与正文一字不差重复）。
  //    三种情况分开处理（2026-12-14 审核补）：
  //      ① 首行全被 hook 覆盖 → 删整行（后面还有行才删，别把唯一内容删没）
  //      ② hook 只覆盖首行前几句 → 保留剩余小句，别整行丢
  //      ③ hook 与首行不匹配（用户手工指定了 hook）→ 一个字都不动
  if (hook && deck.segments.length) {
    var seg0 = deck.segments[0];
    if (Array.isArray(seg0.lines) && seg0.lines.length) {
      var l0 = String(seg0.lines[0] || '').trim();
      var rest = stripHookPrefix(l0, hook);
      if (rest === '') {
        if (seg0.lines.length > 1) seg0.lines = seg0.lines.slice(1);
      } else if (rest !== l0) {
        // 剩余部分太短（不足 8 字）读起来像半句，直接删整行更干净
        if (String(rest).replace(/\s/g, '').length >= 8) seg0.lines[0] = rest;
        else if (seg0.lines.length > 1) seg0.lines = seg0.lines.slice(1);
      }
    }
  }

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

  // 封面版式（2026-12-14）：由调用方按封面模板决策传入。
  // 大字型内容用 block（大色块当视觉锚点），其余用默认版式。
  var coverStructure = String(opts.structure || input.structure || '').trim();
  var pages = [{ role: 'cover', kicker: kicker, title: title, hook: hook,
    structure: coverStructure || undefined }];
  for (var b = 0; b < body.length; b++) pages.push(body[b]);

  var recap = Array.isArray(opts.recap) ? opts.recap : (deck.meta.recap || []);
  if (!recap.length) {
    // ⚠️ 原来只取每个正文页的 body[r].units[0]，一页 5 段也只出 1 条要点。
    //    实测（2026-12-11）：收尾卡「要点回顾」只有 1 条，页面中间空出 55%，
    //    看着像渲染失败。正确做法是**遍历所有正文单位**，优先取带步骤标记
    //    （第一步/步骤1/①②）或数据卡这种信息密度高的行，凑够 3~4 条。
    var all = [];
    for (var r = 0; r < body.length; r++) {
      var us = body[r].units || [];
      for (var ui = 0; ui < us.length; ui++) {
        var u = us[ui];
        if (!u || !u.text) continue;
        var tx = String(u.text).trim();
        if (tx.length < 6) continue;
        var stepped = /^(?:[^\w\s]{0,2}\s*)?(?:第\s*[一二三四五1-9]\s*[段步]|步骤\s*[一二三四五1-9]|[①②③④⑤⑥⑦⑧⑨])/.test(tx);
        var isData = body[r].layout === 'data' && u.num && u.label;
        var line = isData ? (u.num + ' ' + u.label) : shortTitle(tx, 16);
        // 回顾要点去掉「第一步，」「步骤1：」「①」这类引导词：
        // 收尾卡本身已用 ①②③④ 编号，前面再挂「第一步，」是两套编号叠在一起。
        if (!isData) line = String(line).replace(/^(?:第\s*[一二三四五1-9]\s*[段步部分]|步骤\s*[一二三四五1-9]|[①②③④⑤⑥⑦⑧⑨])\s*[，,、：:。.]?\s*/, '');
        if (!line || String(line).replace(/\s/g, '').length < 4) continue;
        all.push({ line: line, rank: stepped ? 0 : (isData ? 1 : 2) });
      }
    }
    // 步骤行 > 数据行 > 普通行；同档保持原文顺序（稳定排序，sort 在 V8 已稳定）
    all.sort(function (a, b) { return a.rank - b.rank; });
    for (var ai = 0; ai < all.length && recap.length < 4; ai++) {
      // 去重：同一句被切重复进 recap 会让收尾卡看着像复读
      if (recap.indexOf(all[ai].line) < 0) recap.push(all[ai].line);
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

  // 封面文案长度校验（2026-12-14）：爆款规律要求 6~14 字，
  // 超过 14 字在信息流缩略图里读不完，等于白写；过短则信息量不足。
  var hookLen = textUnits(hook);
  if (hook && hookLen > 14) warnings.push(`封面文案 ${hookLen} 字，超过 14 字（缩略图读不完）：「${hook}」`);
  if (hook && hookLen < 4) warnings.push(`封面文案只有 ${hookLen} 字，信息量偏少：「${hook}」`);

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
