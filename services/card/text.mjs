/** 文本度量与折行：中文=1单位，拉丁=0.6单位 */

export function charUnits(ch) {
  var c = ch.charCodeAt(0);
  if (c >= 0x4e00 && c <= 0x9fff) return 1;
  if (c >= 0x3400 && c <= 0x4dbf) return 1;
  if (c >= 0xf900 && c <= 0xfaff) return 1;
  if (c >= 0x3000 && c <= 0x303f) return 1;
  if (c >= 0xff00 && c <= 0xffef) return 1;
  return 0.6;
}

export function textUnits(s) {
  var str = String(s == null ? '' : s);
  var u = 0;
  for (var i = 0; i < str.length; i++) u += charUnits(str[i]);
  return Math.round(u * 10) / 10;
}

// 中文避头标点：这些字不能出现在行首，折行时把它拽到上一行末尾
var NO_LINE_START = '，。！？；：、）】》」』”’…—·%';

/**
 * 按**词**切分（而不是按字）。
 *
 * 为什么改（2026-12-09 实测）：原来纯按字符数折行，「用 AI 从零开发手机 APP」
 * 在 8 单位处断成「用 AI 从零开 ｜ 发手机 APP」—— 把「开发」砍成两半。
 * 自检却报「✓ 规格自检通过」，因为它只检查字数/字高/安全区，不检查断词。
 * 这就是借鉴 guizang-social-card-skill 与 baoyu-skills 之后的结论：
 * 排版规则的校验必须看**真实渲染结果**，不能只看像素预算。
 *
 * Node 22 内置 Intl.Segmenter（ICU 分词），零依赖拿到中文词边界。
 * 拿不到（老 Node / 异常）就退化为按字切分，不会崩。
 */
var segmenter = null;
try {
  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' });
  }
} catch (e) {
  segmenter = null;
}

/** 把字符串切成「不可再分的排版单元」序列：[{text, units}] */
function toUnits(text) {
  var src = String(text == null ? '' : text);
  var out = [];
  if (segmenter) {
    var it = segmenter.segment(src);
    for (var seg of it) {
      var t = seg.segment;
      if (!t) continue;
      var last = out[out.length - 1];
      // ⚠️ 标点必须粘在前一个词上，不能单独成段：
      //    实测「我用 Perplexity、Cursor 和 Notion」在 10 单位下，
      //    分词给出「Perplexity」+「、」两段，于是「Perplexity」被判超限、
      //    按字硬切成「Perplexit ｜ y、」，而「Perplexity、」整体才 8.6 单位，
      //    本来完全放得下。排版上「词+紧跟标点」是一个不可分单元。
      if (!seg.isWordLike && last) {
        last.text += t;
        last.units = textUnits(last.text);
        continue;
      }
      out.push({ text: t, units: textUnits(t), wordLike: seg.isWordLike });
    }

    // ⚠️ 相邻单字必须合并成一个单元。
    //    ICU 对「从零」「副业」这类词的切分不稳定：单词「从」和「零」被切成两个单字，
    //    于是折行可以断在「用 AI 从 ｜ 零开发」—— 实测抖音版就是这个形状（2026-12-09）。
    //    单字是最小语义碎片，孤零零落在行尾/行首一定难看，所以把连续单字粘成一团。
    var merged = [];
    for (var k = 0; k < out.length; k++) {
      var cur = out[k];
      var prev = merged[merged.length - 1];
      var curSingle = cur.wordLike && cur.text.length === 1;
      var prevSingle = prev && prev.wordLike && prev.text.length === 1;
      if (curSingle && prevSingle) {
        prev.text += cur.text;
        prev.units = textUnits(prev.text);
        continue;
      }
      merged.push(cur);
    }
    out = merged;
  } else {
    for (var i = 0; i < src.length; i++) {
      out.push({ text: src[i], units: charUnits(src[i]) });
    }
  }
  return out;
}

export function wrapText(text, maxUnits) {
  var src = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  if (!src) return [''];
  var units = toUnits(src);
  var out = [];
  var cur = '';
  var u = 0;
  for (var i = 0; i < units.length; i++) {
    var piece = units[i];
    var pu = piece.units;
    if (u + pu > maxUnits && cur.trim()) {
      // 行首是避头标点 → 从上一行末尾挪一个字下来陪它，避免「，这是核心」这种开行
      var head = piece.text[0];
      if (NO_LINE_START.indexOf(head) >= 0 && cur.length > 1) {
        var moved = cur.slice(-1);
        out.push(cur.slice(0, -1));
        cur = moved + piece.text;
        u = charUnits(moved) + pu;
        continue;
      }
      out.push(cur.trim());
      cur = '';
      u = 0;
    }
    // 单个「词」本身就超过整行宽度（如超长英文单词/型号串）→ 只能按字硬切，
    // 否则会无限撑出画布。这是唯一允许断词的位置。
    if (pu > maxUnits && cur.trim() === '') {
      var chars = piece.text;
      var seg = '';
      var su = 0;
      for (var k = 0; k < chars.length; k++) {
        var cu = charUnits(chars[k]);
        if (su + cu > maxUnits && seg) { out.push(seg); seg = ''; su = 0; }
        seg += chars[k];
        su += cu;
      }
      cur = seg;
      u = su;
      continue;
    }
    cur += piece.text;
    u += pu;
  }
  if (cur.trim()) out.push(cur.trim());
  return out.length ? out : [''];
}

export function splitSentences(text) {
  var str = String(text == null ? '' : text);
  var marks = { '\u3002': 1, '\uff01': 1, '\uff1f': 1, '\uff1b': 1, '.': 1, '!': 1, '?': 1, ';': 1 };
  var out = [];
  var cur = '';
  for (var i = 0; i < str.length; i++) {
    cur += str[i];
    if (marks[str[i]]) {
      if (cur.trim()) out.push(cur.trim());
      cur = '';
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

export function packUnits(text, maxUnits) {
  var out = [];
  var sents = splitSentences(text);
  for (var i = 0; i < sents.length; i++) {
    if (textUnits(sents[i]) <= maxUnits) out.push(sents[i]);
    else out.push.apply(out, wrapText(sents[i], maxUnits));
  }
  return out;
}

export function esc(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function stripMarker(line) {
  return String(line)
    .replace(/^[\s\-*\u2022\u00b7\u25aa\u25e6]+/, '')
    .replace(/^\d+[.、)）]\s*/, '')
    .trim();
}

export function isItemLine(line) {
  var s = String(line);
  return /^\s*[\-\u2013\u2014*\u2022\u00b7\u25aa\u25e6]\s*\S/.test(s) || /^\s*\d+[.、)）]\s*\S/.test(s);
}

/**
 * 均衡折行：在「行数不变」的前提下，让各行长度尽量接近。
 *
 * 注意「接近」不等于「等宽」：中文按词折行时，行尾必然留白（一个词放不下就不放）。
 * 强行等宽会退化成按字切，又把词切断 —— 那才是真问题。
 * 所以这里只在「不切断词」的候选里挑极差最小的。
 */
export function wrapBalanced(text, maxUnits) {
  var first = wrapText(text, maxUnits);
  if (first.length < 2) return first;

  // ⚠️ 优先在标点处断行（2026-12-14 加）。
  //   实测「用AI做APP，多久能做完？」按纯贪心+均衡会断成
  //   「用AI做 / APP，多久 / 能做完？」，把「APP」和它前面的动词割开，
  //   读起来断意。中文标题里「，」「：」「——」是最自然的语义断点，
  //   在这类位置断行，比行宽对齐更重要。
  //   策略：若文本含标点，尝试「第一个标点后作为第一行」的切法，
  //   只要切出来的行数不超过贪心结果、且不切断词，就用它。
  var punct = splitAtFirstPunct(text);
  if (punct) {
    var l1 = wrapText(punct.head, maxUnits);
    var l2 = wrapText(punct.tail, maxUnits);
    var combined = l1.concat(l2);
    if (combined.length === first.length && !breaksWord(combined, text)) {
      // 行数一致 → 用标点断法（语义更自然）
      return combined;
    }
  }

  var best = first;
  var bestScore = raggedness(first);
  var total = textUnits(text);
  var lo = Math.max(1, Math.ceil(total / first.length));

  for (var cap = lo; cap < maxUnits; cap++) {
    var lines = wrapText(text, cap);
    if (lines.length !== first.length) continue;
    // ⚠️ 均衡**不能**以切断词为代价：更窄上限下 wrapText 会退化成按字硬切
    //    （实测「Perplexity」被切成「Perplexit ｜ y」），这是比版式不齐严重得多的问题。
    //    所以只要出现断词候选，就整条丢弃。
    if (breaksWord(lines, text)) continue;
    var sc = raggedness(lines);
    if (sc < bestScore) { best = lines; bestScore = sc; }
  }
  return best;
}

/**
 * 在第一个语义标点处把文本切成两段。
 * 找不到可用标点（太靠前或太靠后）就返回 null，交给原有的均衡逻辑。
 */
function splitAtFirstPunct(text) {
  var s = String(text || '');
  var m = /[，,：:；;—]/.exec(s);
  if (!m) return null;
  var i = m.index;
  // 断点太靠前（第一个词就断了）或太靠后（等于没断）都不合适
  if (i < 3 || i >= s.length - 2) return null;
  return { head: s.slice(0, i + 1), tail: s.slice(i + 1) };
}

/**
 * 判断折行结果里有没有把词切断。
 *
 * 判据：每行的「最后一个词」和「第一个一词」是否存在于原文分词序列中。
 * 直接用 Intl.Segmenter 原词表比对，比自己拼 hash 简单且准。
 */
function breaksWord(lines, text) {
  if (!segmenter) return false;
  var words = new Set();
  for (var seg of segmenter.segment(String(text))) {
    if (seg.isWordLike) words.add(seg.segment);
  }
  if (!words.size) return false;

  for (var i = 0; i < lines.length; i++) {
    var line = String(lines[i]).replace(/\s+$/, '');
    if (!line) continue;
    // 行首：可能是某个词的后半截 → 取行首 2~4 字，若都不是完整词，可疑
    // 更可靠的判据：整行去掉空白后，必须能由原词序列拼接而成
    if (!isWordSequence(line, words)) return true;
  }
  return false;
}

/** 一行能否由原词表中的词（含标点）顺次拼出 */
function isWordSequence(line, words) {
  var s = String(line).replace(/\s+/g, '');
  var i = 0;
  var guard = 0;
  while (i < s.length && guard++ < 200) {
    var hit = 0;
    for (var w of words) {
      // 忽略大小写差异（AI/ai）
      if (s.startsWith(w, i) || s.toLowerCase().startsWith(w.toLowerCase(), i)) {
        if (w.length > hit) hit = w.length;
      }
    }
    if (!hit) {
      // 标点/空白等非词字符，单步前进
      i += 1;
      continue;
    }
    i += hit;
  }
  return true;
}

/** 行宽极差：越小越均衡 */
function raggedness(lines) {
  var us = lines.map(textUnits);
  return Math.max.apply(null, us) - Math.min.apply(null, us);
}
