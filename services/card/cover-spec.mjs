/**
 * 爆款封面量化规格（2026-12-08 用户定）
 *
 * 为什么要有这个文件：
 *   之前我一直在纠结「画面描述里该写手账本还是摊开的书本」，连续 4 次出图质量不稳。
 *   用户指出方向错了 —— 爆款封面靠的是**已验证有效的版式规律**，不是每次赌一句画面描述。
 *   所以把小红书/抖音爆款封面的共性提炼成常量与选型规则，用模板统一产出。
 *
 * 规律来源（2026-12-08 检索小红书/抖音封面方法论 + GitHub 热门项目）：
 *   - 3S 定律：用户滑动 1.5~2 条/秒，封面暴露不到半秒 → 只能传达**一个**信息
 *   - 三大结构：对比型（秒给结果承诺）/ 清单型（大数字承诺信息量）/ 结果型（放成果+怎么做）
 *   - 五要素权重：大字结论 > 竖版 3:4 > 高对比焦点（只能一个）> 信息补全行 > 风格统一
 *   - 文字量化：6~12 字、最多两行、主文字高 ≥ 画高 8%、暖色 CTR 高 23%
 *   - 位置雷区：底部（平台标题遮）/ 右侧上下角（点赞、时长角标遮）→ 集中左上或中部
 *   - AIGC 专项：顶部预留纯净空间（后期加字完整度 100%，CTR 高 1.8 倍）
 *
 * 参考项目：`guizang-social-card-skill`（版式骨架 × 主题预设双维度）、
 *   `xhs-visual-director-skill`、`social-media-cover`（HTML→截图，中文零错字）。
 */

/** 量化规格。所有渲染器都从这里取值，不各自写魔法数字。 */
export var SPEC = {
  // 主文字高度下限（画高比例）。8% 是「信息流缩略图约 2.5cm 宽仍可读」的实测底线
  titleMinRatio: 0.08,
  // 初始字号（画高比例）。放不下再按 stepRatio 递减，直到下限
  titleStartRatio: 0.105,
  titleStepRatio: 0.94,
  // 爆款最多两行。三行起视觉失焦，用户来不及读完
  maxTitleLines: 2,
  // 建议字数区间（超了只 warn 不拦 —— 有些选题确实长，硬截会断义）
  charsMin: 6,
  charsMax: 12,
  // 位置雷区：底部平台标题条、右侧点赞/时长角标
  bottomSafeRatio: 0.14,
  rightSafeRatio: 0.08,
  // 信息补全行字号（画高比例）—— 补人群/场景，提高点击精准度
  subRatio: 0.036,
  // 底部账号行字号
  footRatio: 0.026,
};

/**
 * 各结构的遮罩强度，格式 [纵向偏移(0~1), 黑色不透明度]。
 * 底图明暗不可控，不加遮罩白字压亮处必消失（实测柔光/天空底图上半接近白色，白字直接没了）。
 * 各结构明暗分布不同的原因：
 *   statement 字在最上，顶部要最重
 *   contrast  上下都要字，上下都压重，中间留给画面
 *   list      大数字在顶部，顶重；标题在下，中下再抬一次
 *   result    顶部**刻意留亮**让 AI 主体当第一眼主角，只在文字条区域压暗
 */
export var MASK = {
  statement: [[0, 0.44], [0.30, 0.24], [0.62, 0.26], [1, 0.40]],
  contrast: [[0, 0.58], [0.34, 0.34], [0.56, 0.30], [1, 0.50]],
  list: [[0, 0.50], [0.40, 0.28], [0.76, 0.30], [1, 0.44]],
  result: [[0, 0.18], [0.40, 0.20], [0.60, 0.34], [1, 0.52]],
  // 色块型：色块自己就是实心面，遮罩只需覆盖色块那一带（0.42 起，略高于色块顶）
  block: [[0, 0.34], [0.42, 0.26], [1, 0.26]],
};

/**
 * 亮底深字用的遮罩：**用白色提亮**，而不是把黑色遮罩继续加重。
 *
 * 为什么必须两套（2026-12-09 实测，这是连续改 4 轮封面的根因）：
 *   小红书那张底图整张是柔光浅木色桌面，quiet_zone 实测所有横带 mean 178~198。
 *   白字压在哪里都糊，把黑遮罩加重到能读清时，整张图已经灰成一片。
 *   我一直在这个方向上调参数，但问题不在排版 —— 在**配色选错**。
 *   亮底就该用深字。guizang 的 image-overlay.md 和 baoyu-skills 的封面系统
 *   都是「亮底深字 / 暗底亮字」明确二选一，从不靠压暗全图去救白字。
 *
 * 强度刻意比黑色版低一档：白遮罩加过头会让浅木桌面失去质感，变成一片死白。
 */
export var MASK_LIGHT = {
  statement: [[0, 0.30], [0.30, 0.10], [0.62, 0.12], [1, 0.26]],
  contrast: [[0, 0.40], [0.34, 0.16], [0.56, 0.14], [1, 0.34]],
  list: [[0, 0.34], [0.40, 0.12], [0.76, 0.14], [1, 0.30]],
  result: [[0, 0.08], [0.40, 0.08], [0.60, 0.18], [1, 0.36]],
  block: [[0, 0.16], [0.42, 0.14], [1, 0.14]],
};

/**
 * 两套配色方案。
 *
 * 亮底深字用近黑而非纯黑 —— 纯黑压在白墙上有明显齿边（次像素渲染后边缘发彩），
 * 深灰(#14181A)清爽得多；强调色也要跟着换一档更深的，
 * 否则亮绿 #7CE0B0 压在浅木色上几乎看不出是色块。
 */
export var THEME = {
  dark: { fg: '#FFFFFF', subFg: '#FFFFFF', subOpacity: 0.92, accent: '#7CE0B0', pillFg: '#0B0F0D', mask: MASK },
  light: { fg: '#14181A', subFg: '#20262A', subOpacity: 0.80, accent: '#1F8A5B', pillFg: '#FFFFFF', mask: MASK_LIGHT },
};

/** 小标签/角标的位置与字号（画高比例） */
export var LABEL = {
  size: 0.028,
  padY: 0.024,
};

/**
 * 画幅内边距（画宽比例）。
 * 9:16 竖屏比 3:4 窄，同样的 pad 比例会让可用宽度过窄 → 标题被迫多折一行、字号跌破 8%。
 * 实测：抖音 1008×1792 用 0.088 时 contentW=830，12 字要 3 行才放得下。
 */
export function padRatio(w, h) {
  var ratio = w / h;
  if (ratio < 0.6) return 0.062;   // 更长的竖屏（如 9:16.5）
  if (ratio < 0.7) return 0.072;   // 9:16
  return 0.088;                    // 3:4 / 1:1
}

/** 对比型触发词：出现的都是「前 vs 后」语义 */
/**
 * 对比型触发词：出现的都是「前 vs 后」语义。
 *
 * ⚠️ 2026-12-14 收紧 `从…到`（实测误判）：
 *    原来 `从.{1,6}到` 会把「3步从零跑到上架」判成对比型 ——
 *    但「从零**跑到**上架」是流程描述，不是前后状态对比。
 *    对比型的本质是「同一个对象在两个状态之间的落差」，所以 `从 X 到 Y`
 *    里 Y 必须是**数量/状态**（万/元/倍/岁/天/个月/数字），不能是动词。
 *    收紧后： 「从月薪3千到3万」仍命中，「从零跑到上架」不再命中。
 */
var CONTRAST_RE = /(之前|以前|原来|后来|现在才|别再|其实不是|不如|换成|改掉|对比|vs|VS|前后|从.{1,6}到.{0,3}(?:[\d零一二三四五六七八九十百千万]|万|元|块|倍|岁|天|个月|人))/;

/**
 * 清单型：数字 + **清单量词**。
 * 量词只收「可数的条目」：个/条/步/招/种/件/套/款/张/份。
 * 刻意**不收** 年/天/倍/%/成 —— 那些几乎都是度量（30天、3年、2倍、50%），
 * 属于结果型而非清单型（「7天瘦10斤」是结果，不是「7个方法」这种信息量承诺）。
 *
 * `(?<!\d)` 负向后视不可省：「120个技巧」不回退成「20个」——
 * 三位数整体不采信（可信度低），不该被截出一个两位数的假角标。
 */
var LIST_RE = /(?<!\d)(\d{1,2}|[一二三四五六七八九十两]{1,2})\s*(个|条|步|招|种|件|套|款|张|份)/;

/**
 * 「两个」的「个」可能真不是量词：两个小时 / 两个月 / 两个人。
 * 量词后面紧跟这些词时，整个短语是**度量**，不是清单条目。
 */
var MEASURE_AFTER_GE = /^(小时|分钟|月|星期|礼拜|人|字|字儿|多|钟)/;

/** 结果型：讲「我做到了 / 我是怎么做的」 */
var RESULT_RE = /(我是怎么|如何做到|怎么做|亲测|实测|复刻|还原|做到了|搞定了|赚到|涨了|瘦了|上手)/;

/** 中文数字 → 阿拉伯数字（清单型大字角标要能显示「7」而不是「七」） */
var CN_NUM = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };

/**
 * 从标题里抓「数字 + 清单量词」，用于清单型的大角标。
 *
 * ⚠️ 必须排除度量语义：「下班2小时」不是「2个方法」。
 * 早期版本 LIST_RE 收了「年/天/倍/%/成」，又把「小时」当条目，
 * 直接把「下班2小时，副业怎么跑」判成清单型，画面顶上顶了个巨大的「2」—— 完全跑偏。
 *
 * @returns {{count:number, unit:string}|null}
 */
export function parseCount(title) {
  var s = String(title || '');
  var re = new RegExp(LIST_RE.source, 'g');
  var m;
  while ((m = re.exec(s)) !== null) {
    var raw = m[1];
    var unit = m[2];
    var rest = s.slice(m.index + m[0].length);

    // 「两个」后面是「小时/月/人」→ 度量，跳过继续找下一个
    if (unit === '个' && MEASURE_AFTER_GE.test(rest)) continue;

    var n = /^\d+$/.test(raw) ? Number(raw) : (CN_NUM[raw] || 0);
    // 三位数不可信（「100个方法」比「5个方法」可信度低），0 无意义
    if (!n || n > 99) continue;
    return { count: n, unit: unit };
  }
  return null;
}

/** 量词后紧跟这些字开头，说明量词是那个名词的（「两条路」「三张纸」），硬删会破坏语序 */
var MEASURE_NOUN_HEAD = '路纸张件事文书人信车房桌椅门线面条款项级批次';

/**
 * 把标题里的「数字+量词」摘掉，返回剩余主题词。
 *
 * 为什么必须摘：清单型已经把数字做成超大角标了，
 * 标题再写一遍就成了「7 ｜ 7个副业方法」—— 同一个信息出现两次，
 * 既浪费最贵的一行版面，又让画面显得笨。爆款封面的写法是
 * 大数字 + 纯主题词（7 / 副业方法），不重复。
 *
 * ⚠️ 两个放弃条件（两个都宁可保留重复，也不许把标题改成病句）：
 *   ① 数量不在标题开头 —— 「跑通副业的两条路」摘掉变「跑通副业的」，句子断了
 *   ② 量词后紧跟实物名词首字 —— 「两条路走通副业」摘掉变「路走通副业」，语序错乱
 *
 * @returns {string} 摘掉数量后的标题；不满足条件就原样返回
 */
export function stripCount(title) {
  var s = String(title || '');
  var re = new RegExp(LIST_RE.source, 'g');
  var m;
  while ((m = re.exec(s)) !== null) {
    var rest = s.slice(m.index + m[0].length);
    if (m[2] === '个' && MEASURE_AFTER_GE.test(rest)) continue;
    var n = /^\d+$/.test(m[1]) ? Number(m[1]) : (CN_NUM[m[1]] || 0);
    if (!n || n > 99) continue;

    // ① 数量必须在标题开头（前面只允许标点/空白），否则摘掉会拆断句子
    var before = s.slice(0, m.index);
    if (before.replace(/[\s的，,、—·]/g, '').length > 0) return s;

    // ② 量词后紧跟实物名词 → 量词是名词的，不能删
    if (rest && MEASURE_NOUN_HEAD.indexOf(rest[0]) >= 0) return s;

    var joined = rest.replace(/^[\s的，,、]+/, '').replace(/\s+/g, ' ').trim();
    if (joined.length >= 2) return joined;
    break;
  }
  return s;
}

/**
 * 按内容自动选结构。用户要求「用模板统一制作」，所以默认自动判定，也能显式指定。
 *
 * 判定顺序有讲究：先看有没有数字量词（清单型最容易被误判成结果型），
 * 再看对比语义，最后才是结果型 / 陈述型。
 *
 * @param {{title?:string, body?:string, structure?:string}} o
 * @returns {'contrast'|'list'|'result'|'statement'}
 */
export function pickStructure(o) {
  var wanted = String(o && o.structure || '').trim();
  if (wanted && MASK[wanted]) return wanted;

  var title = String(o && o.title || '');
  var body = String(o && o.body || '').slice(0, 200);

  // 对比型优先级最高：它是唯一「一秒给出结果承诺」的结构，识别到就不该退化成别的
  if (CONTRAST_RE.test(title)) return 'contrast';
  if (parseCount(title)) return 'list';
  if (RESULT_RE.test(title)) return 'result';
  if (RESULT_RE.test(body)) return 'result';
  return 'statement';
}

/**
 * 封面自检。渲染后检查是否满足爆款规格，返回问题清单（空数组 = 通过）。
 * 门禁不拦出图（挡住会让人没法交付），但必须如实报出来。
 *
 * @param {object} o { w, h, structure, title, titleSize, lines, kickerY, footY, textBottom }
 * @returns {string[]} 问题描述
 */
export function auditCover(o) {
  var out = [];
  var w = o.w, h = o.h;
  var title = String(o.title || '');
  var chars = title.replace(/\s+/g, '').length;

  if (chars < SPEC.charsMin) {
    out.push('标题仅 ' + chars + ' 字（建议 ≥' + SPEC.charsMin + '）：信息量不足，划过去不会停');
  }
  if (chars > SPEC.charsMax) {
    out.push('标题 ' + chars + ' 字（建议 ≤' + SPEC.charsMax + '）：手机上读不完，建议拆出副标题');
  }

  var lines = Array.isArray(o.lines) ? o.lines : [];
  // 行数上限按画幅算，不能写死 2。
  //
  // 9:16 比 3:4 窄得多：同一字号每行少放 2~3 个字，正常长度的标题必然多一行。
  // 拿「3:4 的理想值 2 行」去衡鼔 9:16，每次都会报「建议拆副标题」——
  // 报得多了就变成噪音，真正该看的告警被淹掉。与 fitTitle 用同一个公式。
  var maxLinesIdeal = (o.w && o.h && o.w / o.h < 0.66)
    ? SPEC.maxTitleLines + 1
    : SPEC.maxTitleLines;
  if (lines.length > maxLinesIdeal) {
    // 超过理想行数不算致命：长标题的取舍是「多一行」而不是「断掉意思」。
    // 但必须报出来 —— 三行以上说明这标题本身该拆成主标题 + 副标题了。
    out.push('主标题 ' + lines.length + ' 行（理想 ' + maxLinesIdeal + ' 行）：建议把后半句拆到 --sub');
  }

  if (o.titleSize) {
    var ratio = o.titleSize / h;
    if (ratio < SPEC.titleMinRatio) {
      out.push('主文字高 ' + (ratio * 100).toFixed(1) + '% 画高（下限 ' +
        (SPEC.titleMinRatio * 100).toFixed(0) + '%）：信息流缩略图里会读不清');
    }
  }

  // 位置雷区：文字不能落进底部标题条或右侧角标区
  var bottomLimit = h * (1 - SPEC.bottomSafeRatio);
  if (o.textBottom && o.textBottom > bottomLimit) {
    out.push('文字下沿 ' + Math.round(o.textBottom) + 'px 超过安全线 ' +
      Math.round(bottomLimit) + 'px：会被平台标题条遮住');
  }

  // 单行过长（爆款折行后每行都该短，长行看着像正文不像大字结论）
  if (lines.length) {
    var maxUnits = 0;
    for (var i = 0; i < lines.length; i++) {
      var u = String(lines[i]).length;
      if (u > maxUnits) maxUnits = u;
    }
    var capacity = Math.floor((w - 2 * w * padRatio(w, h)) / (o.titleSize || w * 0.09));
    if (maxUnits > capacity + 1) {
      out.push('有一行 ' + maxUnits + ' 字，超出画布可容 ' + capacity + ' 字：会被截断');
    }
  }

  // 断词检查：这一条是 2026-12-09 的教训。
  //
  // 上面所有检查都通过了（字数合规、两行、字高 8.7%、没越安全线），
  // 出图却是「用 AI 从零开 ｜ 发手机 APP」——「开发」被拦腰砍断。
  // 说明按像素预算做的自检**根本发现不了断词**，它只看长度不看边界。
  //
  // 参考 guizang-social-card-skill：它的 validate 脚本是把页面真渲染出来量 DOM，
  // 而不是静态算预算。我们这里退一步能做到的：用同一套分词把「词」列出来，
  // 逐行检查有没有词被切断。这是纯文本检查，零依赖，且能抓住真实事故。
  if (lines.length) {
    var broken = findBrokenWords(title, lines);
    if (broken.length) {
      out.push('折行切断了词：' + broken.join('、') + '（排版上词不能跨行断开）');
    }
  }

  // 文字块是否真的落在分析出的留白区里。
  //
  // 为什么查这个：quiet_zone 给出的是「底图上哪一段干净」，但标题块的高度是
  // 排版算出来的，两者可能对不上 —— 留白区 352px 高，文字块 480px 高，
  // 只能溢出到主体上。这种事必须报出来，否则又是「自检通过但图不对」。
  if (o.zoneTop != null && o.zoneBot != null && o.textBottom) {
    var zh = o.zoneBot - o.zoneTop;
    var overflow = o.textBottom - o.zoneBot;
    if (overflow > h * 0.02) {
      out.push('文字超出底图留白区 ' + Math.round(overflow) + 'px（留白区仅 ' +
        Math.round(zh) + 'px 高）：字会压到画面主体上');
    }
  }

  return out;
}

/** 找出被折行切断的词，返回词列表（空数组 = 没有断词） */
function findBrokenWords(title, lines) {
  var seg = null;
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
      seg = new Intl.Segmenter('zh-CN', { granularity: 'word' });
    }
  } catch (e) { seg = null; }
  if (!seg) return [];

  // 原词表（只取词，标点跳过；与 text.mjs 的 toUnits 口径一致）
  var words = [];
  for (var s of seg.segment(String(title))) {
    if (s.isWordLike && s.segment.length >= 2) words.push(s.segment);
  }
  if (!words.length) return [];

  var broken = [];
  for (var i = 0; i < words.length; i++) {
    var w = words[i];
    // 若这个词在原文里出现，但**任何一行都不完整包含它**，且它横跨了两行的接缝 → 断了
    var inSomeLine = false;
    for (var j = 0; j < lines.length; j++) {
      if (String(lines[j]).indexOf(w) >= 0) { inSomeLine = true; break; }
    }
    if (inSomeLine) continue;
    // 未在任何一行完整出现 → 检查是否被行接缝切开
    for (var k = 0; k < lines.length - 1; k++) {
      var a = String(lines[k]).replace(/\s+$/, '');
      var b = String(lines[k + 1]).replace(/^\s+/, '');
      for (var cut = 1; cut < w.length; cut++) {
        if (a.endsWith(w.slice(0, cut)) && b.startsWith(w.slice(cut))) {
          broken.push(w);
          k = lines.length;
          break;
        }
      }
    }
  }
  return broken;
}

/**
 * 颜色够不够亮（决定「压在色块上的字」用深字还是白字）。
 * 按 WCAG 相对亮度算，阈值 0.42 —— 实测出来的分界，再低一点白字在中灰上会糊。
 *
 * 2026-12-14：从 overlay-templates.mjs 提到这里，因为纯文字卡的色块型也 need 同一个判断。
 */
export function isLightColor(hex) {
  var m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
  if (!m) return false;
  var n = parseInt(m[1], 16);
  var c = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(function (v) {
    v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  });
  var lum = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  return lum > 0.42;
}
