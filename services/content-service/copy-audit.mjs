/**
 * 文案质检（2026-12-14）
 *
 * 三层，对应三种不同的处置力度：
 *   block  平台会罚的 —— 极限词（广告法）、诱导互动（社区规范限流）。必须改。
 *   warn   不掉格调但不违规 —— 营销词、夸大词。提示，不拦。
 *   smell  AI 味 —— 不是违规，是「一看就是机器写的」。命中要重写。
 *
 * 为什么分级而不是一刀切（用户 2026-12-14 提出的质疑，判断正确）：
 *   「免费」「白嫖」大量博主在用，平台不罚，只是调性偏营销号。
 *   把它和「最」「第一」「绝对」同等拦死，等于误杀正常表达。
 *   真正的红线只有两类：绝对化用语（《广告法》第九条）+ 诱导互动（平台限流）。
 */

/**
 * block 级：绝对化用语。
 * 依据《广告法》第九条：不得使用「国家级」「最高级」「最佳」等用语。
 * 平台侧表现为限流或下架，不是风格问题。
 */
var ABSOLUTE = [
  /最(?:好|佳|优|强|全|大|新|低价|便宜|先进|专业|权威)/,
  /第[一1](?:品牌|名|选择)/,
  /国家级|世界级|顶级|极致|极品|巅峰/,
  /绝对|100%|百分百|全网(?:最|第一|首发)|史上(?:最|第一)/,
  /唯一|独家(?:首发|拥有|授权)/,
  /万能|永久|彻底(?:解决|根治)|一(?:次|劳永逸)/,
];

/**
 * block 级：诱导互动。
 * 小红书《社区规范》明确限制「诱导点赞/收藏/关注/转发」。
 */
var INDUCE = [
  /点赞(?:收藏|关注)|收藏(?:点赞|关注)|关注(?:点赞|收藏)/,
  /(?:点赞|收藏|转发|关注)\s*[+＋]\s*\d/,
  /(?:求|跪求|拜托).{0,4}(?:点赞|关注|收藏)/,
  /一键三连|三连(?:走起|支持)/,
  /评论区?(?:见|扣\d|留言领)/,
  /(?:转发|分享)(?:给|到).{0,6}(?:抽奖|领|送)/,
];

/**
 * warn 级：营销词 —— 不违规，但「像营销号」。
 * 用户明确指出这类「有人经常这样写，没有事」，所以只提示。
 */
var MARKETING = [
  /免费|白嫖|0元|零元|白送|不要钱/,
  /薅羊毛|福利|羊毛|捡漏|白菜价/,
  /(?:限时|仅限|最后\d+[天个]|手慢无|错过)/,
  /(?:私信|私我|滴滴我).{0,6}(?:领|要|拿)/,
];

/** warn 级：夸大词 —— 没有事实支撑的强度词 */
var EXAGGERATE = [
  /震惊|惊呆|吓人|逆天|炸裂|封神|天花板|yyds/i,
  /必看|必收|必学|速看|速来|赶紧|立刻马上/,
  /史上(?:最|第一)|前所未有|史无前例/,
  /(?:彻底|完全)(?:改变|颠覆|革新)/,
];

/**
 * smell 级：AI 味。
 *
 * 为什么单独一类：这些词不违规、也不营销，但读者一眼能看出是模型写的，
 * 直接掉信任。来源是 title-matrix / 各家 prompt 工程的公开清单。
 */
var AI_SMELL = [
  // 开头套话
  { re: /^(?:在当今|在这个|随着.{0,12}(?:发展|到来|普及)|众所周知|不可否认)/, tag: '开头套话' },
  // 万能句式
  // 万能句式 —— ⚠️ 审核修正：单次「不是…而是…」是正常中文对比句
  //   （「这不是工具的问题，而是流程的问题」完全自然），只有一段里**重复≥2次**
  //   才是模型腔。同理「不仅…而且…」。
  { re: /(?:不是[^。！？]{2,12}而是[^。！？]{2,12}){2,}/, tag: '万能句式「不是…而是…」(重复)' },
  { re: /(?:不仅[^。！？]{2,12}而且[^。！？]{2,12}){2,}/, tag: '万能句式「不仅…而且…」(重复)' },
  // ⚠️ 审核修正：原来要求序词后紧跟标点，「第一步先定锚点，其次才是排版」漏判。
  //    罗列的本质是**一段里出现 ≥2 个序词**（首先…其次… / 第一步…第二步…），
  //    单个「首先，」保留原判据兜底。
  { re: /(?:首先|其次|再次|最后)[，,、]/, tag: '三段式罗列' },
  { re: /(?:首先|其次|再次|最后)[^。！？]{2,30}(?:其次|再次|最后)|第一步[^。！？]{2,30}第[二三四]步/, tag: '序词罗列' },
  { re: /值得(?:每个人|我们)(?:深思|思考)/, tag: '假深度收尾' },
  // 空转黑话
  { re: /赋能|抓手|闭环|颗粒度|心智|打法|生态位|护城河|组合拳|底层逻辑/, tag: '空转黑话' },
  // 假深度
  { re: /深度解析|全面剖析|一文(?:看懂|读懂|讲透)|揭秘.{0,6}底层逻辑|本质是/, tag: '假深度' },
  // 结构性 AI 味：一个句子里两个破折号
  { re: /——[^。！？]{1,30}——/, tag: '破折号嵌套' },
];

/**
 * 两段式结构检查（2026-12-14）
 *
 * 来源：title-matrix 的核心结构规则 ——
 *   「逗号前只放事实，逗号后只放态度，后半句不许增加新信息。」
 * 为什么这条有效：中文标题最常见的失败是「前半句铺垫、后半句才给信息」，
 * 读者滑动时只看到前半句，等于什么都没说。
 * 两段式强制把**事实**放前面，态度（情绪/评价/反差）放后面 —— 前半句就必须能立住。
 *
 * 判定标准（不是硬拦，是给建议）：
 *   ① 有逗号且断在两段 → 看前半段是否「自足」
 *   ② 前半段自足的标准：含主体（人/物/事）+ 动作或结果，不依赖后半句补全
 *   ③ 前半段太短（<5 字）或纯形容词 → 说明信息在往后堆，提示调整
 *
 * @param {string} title
 * @returns {{ok:boolean, head:string, tail:string, issue:string|null}}
 */
export function checkTwoPart(title) {
  var t = String(title || '').trim();
  // 中文标题里常见的两段分隔符：逗号、冒号、破折号
  var m = /^(.{2,40}?)[，,：:—]+(.+)$/.exec(t);
  if (!m) {
    return { ok: true, head: t, tail: '', issue: null };   // 没有两段 = 不适用，不算问题
  }
  var head = m[1].trim();
  var tail = m[2].trim();

  var issue = null;
  // 前半段太短：信息全在后半句，读者只看前半句等于没看
  if (head.length < 5) {
    issue = '前半句只有 ' + head.length + ' 字，信息都堆在后半句，读者滑动时看不到重点';
  }
  // 前半段是纯情绪/评价词（后面才说事）
  if (!issue && /^(?:真的|确实|其实|说实话|讲真|不得不说|我承认)$/.test(head)) {
    issue = '前半句是纯情绪铺垫（「' + head + '」），没给事实';
  }
  // 后半段才是主体动作 → 前后颠倒
  if (!issue && /^(?:我|我们|你)/.test(tail) && !/^(?:我|我们|你)/.test(head)) {
    issue = '主语在后半句，前半句是铺垫，建议把「' + tail.slice(0, 8) + '…」提到前面';
  }

  return { ok: !issue, head: head, tail: tail, issue: issue };
}

/**
 * 封面文案 × 标题互文校验（2026-12-14）
 *
 * 依据（对标 GitHub 头部方案 gtrk-cover 的互文判据 + COSMOS 同源锚定）：
 *   「只看标题不看封面，信息不完整；只看封面不看标题，也不完整；两者合起来才完整。」
 *
 * 两条不通过形态（都要报）：
 *   冗余 —— 封面整句复读标题（浪费一个信号位，封面该给标题没说的那个点）
 *   脱节 —— 封面和标题讲的不是同一件事（读者点进来有受骗感）
 *
 * 健康态是「部分重叠」：共享同一个核心对象（数字/主体名词），但措辞不同。
 *   注意**允许关键词重复**——小红书会读封面文字做检索，关键词命中利于 SEO。
 *
 * @param {string} hook   封面文案（cover_hook，8~14 字）
 * @param {string} title  平台标题
 * @returns {{ok:boolean, verdict:'healthy'|'redundant'|'offtopic'|'weak', overlap:number, issue:string|null}}
 */
export function checkHookTitleMatch(hook, title) {
  var h = String(hook || '').trim();
  var t = String(title || '').trim();
  if (!h || !t) return { ok: true, verdict: 'weak', overlap: 0, issue: null };   // 缺一不走校验

  // ---- ① 冗余检测：字符 bigram 重叠率 ----
  var bigrams = function (s) {
    var set = {};
    var clean = s.replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, '');
    for (var i = 0; i < clean.length - 1; i++) {
      var bg = clean.slice(i, i + 2);
      set[bg] = (set[bg] || 0) + 1;
    }
    return set;
  };
  var hb = bigrams(h), tb = bigrams(t);
  var hbKeys = Object.keys(hb);
  if (!hbKeys.length) return { ok: true, verdict: 'weak', overlap: 0, issue: null };
  var hit = 0;
  hbKeys.forEach(function (k) { if (tb[k]) hit++; });
  var overlap = hit / hbKeys.length;   // hook 的 bigram 有多少出现在标题里

  // >60% = 封面几乎整句来自标题 = 复读
  if (overlap > 0.6) {
    return {
      ok: false, verdict: 'redundant', overlap: overlap,
      issue: '封面文案 ' + Math.round(overlap * 100) + '% 重复标题（「' + h + '」），封面该给标题没说的那个点',
    };
  }

  // ---- ② 脱节检测：核心对象词（数字 + 主体名词）是否共享 ----
  // 通用词不算核心对象 —— 「AI/工具/方法/流程」哪条内容都能用，重叠了也证明不了什么。
  var GENERIC = /^(?:ai|app|工具|方法|流程|效率|提升|体验|使用|教程|干货|分享|实践|实测|模板|技巧|功能|系统|软件|一个|这个|那个|我的|我把|我们|你们|其实|真的|就是|不是|而是|首先|其次|最后|可以|进行|通过|已经)$/;
  // 中文数字归一化：「两周」→「2周」，否则 hook 写「2周」标题写「两周」会被误判脱节
  var CN_NUM = { 一: '1', 二: '2', 两: '2', 三: '3', 四: '4', 五: '5', 六: '6', 七: '7', 八: '8', 九: '9', 十: '10' };
  var normalizeCnNum = function (s) {
    return String(s).replace(/([一二两三四五六七八九十])(周|天|月|年|个|步|款|张|条|台|次|遍|小时|分钟|秒)/g, function (_, n, unit) {
      return (CN_NUM[n] || n) + unit;
    });
  };
  // 滑窗取词（2~4 字）：固定贪心切会把横跨边界的词丢掉
  //   （「深夜厨房做号」贪心 6 字切成「深夜厨房做」+「号」，「做号」就没了 → 误判脱节）。
  var coreWords = function (s) {
    var segs = (normalizeCnNum(s).match(/[\u4e00-\u9fa5]{2,}|\d+/g) || []);
    var seen = {};
    var out = [];
    segs.forEach(function (seg) {
      if (/^\d+$/.test(seg)) { if (!seen[seg]) { seen[seg] = 1; out.push(seg); } return; }
      for (var n = 2; n <= Math.min(4, seg.length); n++) {
        for (var i = 0; i + n <= seg.length; i++) {
          var w = seg.slice(i, i + n);
          if (!GENERIC.test(w) && !seen[w]) { seen[w] = 1; out.push(w); }
        }
      }
    });
    return out;
  };
  var hc = coreWords(h), tc = coreWords(t);
  var shared = hc.filter(function (w) { return tc.indexOf(w) >= 0; });

  // ---- ③ 改写型复读：bigram 抓不到「词序重排但信息相同」的复读 ——
  //    「跑完上架的3步流程」×「3步从零跑到上架」bigram 只有 25%，但去掉虚词后
  //    字符高度重合。hook 的实义字符 ≥60% 出现在标题里 = 没有新增信息点。
  //    （滑窗核心词共享率会被跨词垃圾片段稀释，字符级更稳。）
  var STOPCHAR = /[的了是在我你他她它吗呢啊吧呀把被和与就都也很又再个之于或等很最]/g;
  var charSet = function (s) {
    var set = {};
    String(s).replace(STOPCHAR, '').replace(/[^\u4e00-\u9fa50-9]/g, '').split('').forEach(function (c) { set[c] = 1; });
    return Object.keys(set);
  };
  var hChars = charSet(h), tChars = charSet(t);
  if (hChars.length >= 4) {
    var charHit = hChars.filter(function (c) { return tChars.indexOf(c) >= 0; }).length;
    if (charHit / hChars.length >= 0.6) {
      return {
        ok: false, verdict: 'redundant', overlap: overlap,
        issue: '封面文案（' + h + '）的用字与标题高度重合，没有给出标题之外的信息点',
      };
    }
  }

  if (!shared.length) {
    return {
      ok: false, verdict: 'offtopic', overlap: overlap,
      issue: '封面文案（' + h + '）与标题（' + t.slice(0, 20) + '）没有共同核心对象，封面讲的可能不是标题这件事',
    };
  }

  return { ok: true, verdict: 'healthy', overlap: overlap, issue: null };
}
/**
 * 检查一段文案（标题 + 正文）。
 * @param {string} text
 * @returns {{block:Array,warn:Array,smell:Array,ok:boolean,summary:string}}
 */
export function auditCopy(text) {
  var s = String(text || '');
  var block = [], warn = [], smell = [];

  ABSOLUTE.forEach(function (re) {
    var m = s.match(re);
    if (m) block.push({ level: 'block', kind: '绝对化用语', hit: m[0] });
  });
  INDUCE.forEach(function (re) {
    var m = s.match(re);
    if (m) block.push({ level: 'block', kind: '诱导互动', hit: m[0] });
  });
  MARKETING.forEach(function (re) {
    var m = s.match(re);
    if (m) warn.push({ level: 'warn', kind: '营销词', hit: m[0] });
  });
  EXAGGERATE.forEach(function (re) {
    var m = s.match(re);
    if (m) warn.push({ level: 'warn', kind: '夸大词', hit: m[0] });
  });
  AI_SMELL.forEach(function (item) {
    var m = s.match(item.re);
    if (m) smell.push({ level: 'smell', kind: item.tag, hit: m[0] });
  });

  // 去重（同一句话里同一个词只报一次）
  var dedupe = function (arr) {
    var seen = {};
    return arr.filter(function (x) {
      var k = x.kind + '|' + x.hit;
      if (seen[k]) return false;
      seen[k] = 1; return true;
    });
  };
  block = dedupe(block); warn = dedupe(warn); smell = dedupe(smell);

  // 两段式结构问题归入 warn 级 —— 是「写法可以更好」，不是违规。
  var twoPart = checkTwoPart(s);
  if (twoPart.issue) warn.push({ level: 'warn', kind: '两段式结构', hit: twoPart.issue });

  var parts = [];
  if (block.length) parts.push('硬伤 ' + block.length + '（' + block.map(function (x) { return x.hit; }).join('、') + '）');
  if (warn.length) parts.push('提示 ' + warn.length + '（' + warn.map(function (x) { return x.hit; }).join('、') + '）');
  if (smell.length) parts.push('AI味 ' + smell.length + '（' + smell.map(function (x) { return x.kind; }).join('、') + '）');

  return {
    block: block, warn: warn, smell: smell,
    twoPart: twoPart,
    ok: block.length === 0,
    summary: parts.length ? parts.join('；') : '通过',
  };
}

/**
 * 自动清理：把 block 级问题降级成安全表达。
 *
 * 只处理能安全替换的（极限词、诱导互动），不处理需要重写语义的。
 * 返回清理后的文本 + 做了哪些替换，让调用方可以记录。
 */
export function sanitizeCopy(text) {
  var s = String(text || '');
  var changes = [];
  var rules = [
    [/(?:最好|最佳|最优|最强|最全|最先进|最专业|最权威)/g, '较好'],
    [/(?:国家级|世界级|顶级|极致|极品|巅峰)/g, '出色'],
    // ⚠️ 审核修正：裸「绝对」不能无差别替换 —— 「绝对安静的环境」是正常描述，
    //    改成「基本安静」语义反了。极限词语境是**承诺性**用法（绝对能/绝对有效/绝对第一）。
    [/绝对(?:能|会|可(?:以)?|有效|安全|没问题|值得|不能错)/g, '大概率'],
    [/全网(?:最|第一|首发)/g, '较受关注'],
    [/(?:唯一|独家(?:首发|拥有|授权))/g, '少见'],
    [/(?:万能|永久|一(?:次|劳逸)永逸)/g, '长期可用'],
    [/(?:点赞|收藏|转发|关注)\s*[+＋]\s*\d/g, ''],
    [/(?:点赞|收藏|关注|转发)[、，,\s]*(?:点赞|收藏|关注|转发)(?:[、，,\s]*(?:点赞|收藏|关注|转发))?/g, ''],
    [/一键三连|三连(?:走起|支持)/g, ''],
    [/评论区?(?:见|扣\d)/g, ''],
  ];
  rules.forEach(function (r) {
    var before = s;
    s = s.replace(r[0], r[1]);
    if (before !== s) changes.push(before.match(r[0]) ? before.match(r[0])[0] + ' → ' + r[1] : '清理');
  });
  // 清掉替换后可能出现的连续标点/空格，以及残留的「+关注」这类孤立诱导
  s = s.replace(/[+＋]\s*(?:关注|点赞|收藏|转发)/g, '');
  s = s.replace(/[，,]{2,}/g, '，').replace(/^[，,。\s]+/, '').replace(/[，,]\s*$/, '').replace(/\s{2,}/g, ' ').trim();
  return { text: s, changes: changes };
}

/** AI 味是否需要重写（只看 smell 是否命中，block/warn 不算） */
export function needsRewrite(text) {
  return auditCopy(text).smell.length > 0;
}

export var RULES = { ABSOLUTE, INDUCE, MARKETING, EXAGGERATE, AI_SMELL };
