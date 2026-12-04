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

export function wrapText(text, maxUnits) {
  var src = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  var out = [];
  var cur = '';
  var u = 0;
  for (var i = 0; i < src.length; i++) {
    var ch = src[i];
    var cu = charUnits(ch);
    if (u + cu > maxUnits && cur) {
      // 行首是避头标点 → 从上一行末尾挪一个字下来陪它，避免「，这是核心」这种开行
      if (NO_LINE_START.indexOf(ch) >= 0 && cur.length > 1) {
        var moved = cur.slice(-1);
        out.push(cur.slice(0, -1));
        cur = moved + ch;
        u = charUnits(moved) + cu;
        continue;
      }
      out.push(cur);
      cur = '';
      u = 0;
    }
    cur += ch;
    u += cu;
  }
  if (cur.trim()) out.push(cur);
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

/** 均衡折行：避免最后一行只剩一两个字（孤字） */
export function wrapBalanced(text, maxUnits) {
  var first = wrapText(text, maxUnits);
  if (first.length < 2) return first;
  var total = textUnits(text);
  var n = first.length;
  var ideal = Math.ceil(total / n);
  var per = Math.min(maxUnits, Math.max(1, ideal));
  if (per <= maxUnits * 0.5) return first;
  var second = wrapText(text, per);
  if (second.length <= n) {
    var a = textUnits(first[first.length - 1]);
    var b = textUnits(second[second.length - 1]);
    return b >= a ? second : first;
  }
  return first;
}
