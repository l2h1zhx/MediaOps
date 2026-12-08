/**
 * 选题评分规格：5 档锚点 + 双评口径。
 *
 * 为什么推倒重来（2026-12-08 实测诊断）：
 *   原实现让 AI 按七个维度各打 1-10 分，再按固定权重加权求和。
 *   各维**打得其实很认真**（标准差 0.71~1.01），但加权后的总分标准差只有 **0.24** ——
 *   167 条全挤在 7.0~8.05，门槛设 7.0 时 98/168 条通过（58%），过滤力为零。
 *
 *   根因是**算术**，不是提示词：
 *   七个维度互相抵消 —— 流量高的往往制作成本高、合规稳的往往变现弱，
 *   加权求和后总是回到中位数。这是独立随机变量求和的方差压缩，
 *   靠「让 AI 打得更狠一点」治不好。
 *
 * 换的做法（学 Horizon 的分档 rubric + AIHOT 的 SCORE_CALLS=2）：
 *   ① **先定档，再在档内微调**。档位是粗粒度判断（这题属于突破/高价值/噪声？），
 *      模型对「归类」的判断力远强于对「打分」的判断力 —— 打分要在 1-10 里挑一个数，
 *      归类只需回答「跟哪个锚点更像」，后者稳定得多。
 *   ② **档位决定分数区间**，档内微调只允许 ±0.4，防止又滑回中位数。
 *   ③ **同一选题独立评 2 次**，两次都过档才算过。单次评分方差大，
 *      两次独立评的方差会显著收窄（且能抓到模型自己拿不准的题）。
 *
 * 七维明细**保留**，但降级为「解释用」：给人看这题好在哪、差在哪，
 * 不再参与定生死。定生死的是档位。
 */

/**
 * 5 档定义。anchor 是给模型看的判断依据，**必须写成「什么样的选题属于这一档」，
 * 而不是「这一档多少分」** —— 后者只会让模型再次输出 7。
 *
 * 档位顺序从高到低，id 用于存储与比较。
 */
export var TIERS = [
  {
    id: 'breakthrough',
    label: '突破',
    min: 9.0,
    max: 10,
    // 这一档的门槛刻意写得很硬：宁可漏，不可滥。
    // 「突破」如果也能轻易拿到，整个分档就退化成第二个七维加权。
    anchor: '同题材里没人做过的角度，或拿到了别人拿不到的一手素材/数据；'
      + '发布后有明确的爆款结构（争议点清晰、人群痛点具体、能被一句话转述）；'
      + '且我们账号有独特优势（亲历、实测、独家信源）。'
      + '绝大多数选题不该在这一档 —— 一轮评估里出现 0~1 条是正常值。',
  },
  {
    id: 'high',
    label: '高价值',
    min: 7.6,
    max: 8.9,
    anchor: '题材明确、角度清晰、人群痛点具体，能直接开工；'
      + '但缺少「别人做不到」的部分（角度容易想到，或素材人人都有）。'
      + '这是正常好选题的档位，一轮 2~4 条。',
  },
  {
    id: 'interesting',
    label: '有意思',
    min: 6.0,
    max: 7.5,
    anchor: '方向成立但缺一环：角度泛（「用AI提效」这种谁都能写）、'
      + '人群不具体、或需要额外素材才成立。'
      + '可以做，但需要先补角度，直接照这个标题写会平庸。',
  },
  {
    id: 'low',
    label: '低优先',
    min: 3.0,
    max: 5.9,
    anchor: '热点本身有价值但与账号定位关系弱，或已被同题材写过很多遍；'
      + '又或者制作成本明显超出这一条能带来的收益。',
  },
  {
    id: 'noise',
    label: '噪音',
    min: 0,
    max: 2.9,
    anchor: '与我们完全无关（纯娱乐八卦、与我们人群不重叠的行业新闻）、'
      + '信息量为零的标题党、或合规上不能碰的内容。'
      + '**这一档要敢用**：库里 167 条里本来就该有一批是不该做的。',
  },
];

var TIER_BY_ID = {};
TIERS.forEach(function (t) { TIER_BY_ID[t.id] = t; });

/** 档内微调允许的幅度：防止「高价值」档被微调成 8.9 又变成新一轮中位数 */
export var TIER_JITTER = 0.4;

/**
 * 标题党检测：**不靠 AI 自觉，用规则硬拦**。
 *
 * 实测教训（2026-12-08）：提示词里写了「不奖励夸张标题，反而要往下压」，
 * 模型照样给「震惊！99%的人都不知道的AI秘密」打了「高价值 8.42」。
 * 这跟生图那边「弱否定提示词写着不等于生效」是同一个规律 ——
 * **凡是能写成规则的判断，就不要交给提示词**。
 *
 * 判据：命中 ≥2 个夸张信号，或命中「震惊/99%/无人知晓」这类极强信号，即判标题党。
 * 强烈的情绪词单用不算（「爆火」「翻车」是正常叙事词），必须成套出现才判。
 */
var CLICKBAIT_STRONG = [/震惊/, /99\s*%/, /100\s*%/, /无人知晓/, /没人知道/, /绝对不[能可]/, /必看/, /速看/,
  /彻底改变/, /颠覆/, /封神/, /天花板/, /史诗级/];
var CLICKBAIT_WEAK = [/秘密/, /内幕/, /真相/, /绝了/, /必学/, /收藏/, /干货满满/, /99%/, /都在用/, /偷偷/,
  /竟然/, /居然/, /后悔/, /错过/];

/**
 * @returns {{clickbait:boolean, hits:string[], severe:boolean}}
 */
export function detectClickbait(title) {
  var t = String(title || '');
  var hits = [];
  var severe = false;
  CLICKBAIT_STRONG.forEach(function (re) {
    var m = t.match(re);
    if (m) { hits.push(m[0]); severe = true; }
  });
  CLICKBAIT_WEAK.forEach(function (re) {
    var m = t.match(re);
    if (m) hits.push(m[0]);
  });
  // 去重（强弱表有重叠词）
  hits = hits.filter(function (x, i) { return hits.indexOf(x) === i; });
  return { clickbait: severe || hits.length >= 2, hits: hits, severe: severe };
}

/**
 * 档位与事实的**自洽约束**。
 *
 * 实测发现：AI 会给出「噪音」档但事实全是 true，或给出「高价值」档但事实全是 false——
 * 档位和事实各说各话（两次独立评里甚至互相矛盾）。
 * 档位是「结论」，事实是「理由」，理由和结论冲突时**以理由为准**往下压：
 * 一个连「人群明确」「标题结构」都不成立的选题，不可能真是高价值。
 *
 * 这不是为了「修正模型」，而是拒绝接受自相矛盾的评估结果。
 *
 * @param {string} tierId AI 给的档位
 * @param {object} flags normalize 后的事实
 * @returns {{tier:string, adjusted:boolean, why:string}}
 */
export function reconcileTier(tierId, flags) {
  var t = TIER_BY_ID[tierId];
  if (!t) return { tier: null, adjusted: false, why: '档位无效' };

  // ⓿ 标题党硬拦：提示词写了「不奖励夸张标题」实测无效（「震惊！99%…」拿到 8.42），
  //    这条必须用规则算，不能指望模型自觉。命中即整体降一档，极强信号直接压到低优先。
  var cb = detectClickbait(flags._title);
  if (cb.clickbait) {
    if (cb.severe) {
      return { tier: 'low', adjusted: true, why: '标题党（' + cb.hits.join('/') + '），压到低优先档' };
    }
    var downOne = { breakthrough: 'high', high: 'interesting', interesting: 'low', low: 'noise', noise: 'noise' };
    return { tier: downOne[t.id] || t.id, adjusted: true,
      why: '标题党（' + cb.hits.join('/') + '），降一档' };
  }

  // 数成立了几项
  var hitCount = 0, total = 0;
  POSITION_SIGNALS.forEach(function (sig) { total += 1; if (flags[sig.key]) hitCount += 1; });

  // 硬约束按「压得最狠」到「压得最轻」排 —— 顺序不能反：
  // 事实全 false 时 structure 也必然 false，若先查 structure 只会压到「有意思」，
  // 一个连人群、素材、时效、结构全都不成立的选题却停在「有意思」，压得不够。
  var isHigh = t.id === 'breakthrough' || t.id === 'high';

  // ① 合规有隐患：最高优先，直接到底
  if (!flags.risk && isHigh) {
    return { tier: 'low', adjusted: true, why: '合规有隐患，压到低优先档' };
  }
  // ② 事实几乎全不成立却给了高档 = 自相矛盾
  if (hitCount <= 2 && isHigh) {
    return { tier: 'low', adjusted: true, why: '仅 ' + hitCount + '/' + total + ' 项事实成立，不支撑高档' };
  }
  // ③ 标题结构不成立 = 看不出讲什么，不能进高档
  if (!flags.structure && isHigh) {
    return { tier: 'interesting', adjusted: true, why: '标题结构不成立，压到有意思档' };
  }
  // 「突破」档必须四项以上成立且含一手素材（突破的门槛是别人做不到）
  if (t.id === 'breakthrough' && (!flags.material || hitCount < 5)) {
    return { tier: 'high', adjusted: true, why: '突破档要求一手素材且事实基本全立，降为高价值' };
  }
  return { tier: t.id, adjusted: false, why: '' };
}

/**
 * 双评口径。
 *
 * SCORE_CALLS=2：同一选题独立评两次，取「保守合并」而非平均：
 *   - 两次都落到同一档 → 用该档，微调取两次的较小值（悲观）
 *   - 两次落在相邻档 → 取较低那档（保守：拿不准就不往上抬）
 *   - 两次相差 ≥2 档 → 判「不稳定」，不自动通过，交人工
 *
 * 为什么不取平均：平均会把「一次说突破、一次说噪音」算成「有意思」，
 * 那是把一个明显的判断分歧抹平成中间值 —— 正是原七维加权犯的同一个错。
 */
export var SCORE_CALLS = 2;
export var MAX_TIER_GAP = 1;

/** 按 id 取档 */
export function tierOf(id) {
  return TIER_BY_ID[id] || null;
}

/** 按分数反查档（老数据没有 tier 字段时用） */
export function tierOfScore(score) {
  var s = Number(score || 0);
  for (var i = 0; i < TIERS.length; i++) {
    if (s >= TIERS[i].min) return TIERS[i];
  }
  return TIERS[TIERS.length - 1];
}

/** 档位 id → 中文标签 */
export function tierLabel(id) {
  var t = TIER_BY_ID[id];
  return t ? t.label : id;
}

/**
 * 档内给分：把「档位 + 档内位置(0-1)」换成最终分。
 * @param {string} tierId
 * @param {number} pos 0=档底 1=档顶
 */
export function scoreInTier(tierId, pos) {
  var t = TIER_BY_ID[tierId];
  if (!t) return 0;
  var p = Math.max(0, Math.min(1, Number(pos) || 0));
  var v = t.min + (t.max - t.min) * p;
  return Math.round(v * 100) / 100;
}

/**
 * 由**可观察的事实**推档内位置，不再让 AI 自己给。
 *
 * 为什么（2026-12-08 实测）：把「档内位置 0~1」交给 AI，它清一色给 0.5~0.7 ——
 * 8 条测试里 0.6 出现 4 次、0.65 出现 3 次。这跟「直接打 1-10 分」掉进同一个坑：
 * 模型面对无锚定的连续量必然回中位数，只是这次小数更小、更隐蔽。
 *
 * 换成数**可数的事实**：下面每一项都是能从选题里读出「有/没有」的，
 * 有就加分。这样档内位置是算出来的，同一输入必然同一输出（可复现），
 * 也解释了为什么是这个分 —— 人能看懂每个 +0.15 从哪来。
 */
export var POSITION_SIGNALS = [
  // field = **JSON 里用的精确键名**，必须和提示词一字不差；
  // label = 给人看的说明，允许带括号补充。
  // 曾拿 label 切括号当键名去匹配（label 是「人群明确到可指认」，JSON 键是「人群明确」），
  // 结果 6 项里 3 项永远读不到 → 所有选题 pos 恒为 0.3，看着像「模型判断稳定」。
  { key: 'angle', field: '角度具体', label: '角度具体（不是「用AI提效」这种谁都能写的）', weight: 0.22 },
  { key: 'audience', field: '人群明确', label: '人群明确（具体到可指认的职业/处境）', weight: 0.18 },
  { key: 'material', field: '一手素材', label: '一手素材（亲测数据、现场照片、独家信源）', weight: 0.22 },
  { key: 'timeWindow', field: '时效窗口', label: '时效窗口（现在做还有意义）', weight: 0.15 },
  { key: 'structure', field: '标题结构', label: '标题结构（能看出讲什么、给谁看、钩子在哪）', weight: 0.15 },
  { key: 'risk', field: '合规无隐患', label: '合规无隐患（不涉隐私/医疗/荐股）', weight: 0.08 },
];

/**
 * 按事实算档内位置。
 * @param {object} flags { angle:true, audience:true, ... } 缺省视为 false
 * @returns {{pos:number, hits:string[], misses:string[]}}
 */
export function positionFromFacts(flags) {
  var f = flags || {};
  var pos = 0, hits = [], misses = [];
  POSITION_SIGNALS.forEach(function (s) {
    if (f[s.key]) { pos += s.weight; hits.push(s.label); }
    else misses.push(s.label);
  });
  return {
    pos: Math.round(Math.min(1, pos) * 100) / 100,
    hits: hits,
    misses: misses,
  };
}

/**
 * 两次独立评分合并。
 *
 * @param {Array<{tier:string, pos?:number}>} calls 长度应为 SCORE_CALLS
 * @returns {{tier:string|null, score:number, stable:boolean, reason:string, calls:Array}}
 */
export function mergeCalls(calls) {
  var list = (Array.isArray(calls) ? calls : []).filter(function (c) {
    return c && TIER_BY_ID[c.tier];
  });
  if (!list.length) {
    return { tier: null, score: 0, stable: false, reason: '两次都没给出有效档位', calls: [] };
  }
  if (list.length === 1) {
    var only = list[0];
    return {
      tier: only.tier,
      // 单次评分的可信度低，取档底（悲观）
      score: scoreInTier(only.tier, 0),
      stable: false,
      reason: '只拿到 1 次有效评分，取档底保守处理',
      calls: list,
    };
  }

  var a = list[0], b = list[1];
  var ia = TIERS.findIndex(function (t) { return t.id === a.tier; });
  var ib = TIERS.findIndex(function (t) { return t.id === b.tier; });
  var gap = Math.abs(ia - ib);

  if (gap === 0) {
    var posMin = Math.min(Number(a.pos) || 0, Number(b.pos) || 0);
    return {
      tier: a.tier,
      score: scoreInTier(a.tier, posMin),
      stable: true,
      reason: '两次同档',
      calls: list,
    };
  }
  if (gap <= MAX_TIER_GAP) {
    // 相邻档：取较低那档的档顶（保守但不至于一棍打死）
    var lower = ia > ib ? a : b;
    return {
      tier: lower.tier,
      score: scoreInTier(lower.tier, 1),
      stable: true,
      reason: '两次落在相邻档，取较低档',
      calls: list,
    };
  }
  // 相差 ≥2 档：模型自己都不确定，不自动通过
  return {
    tier: null,
    score: 0,
    stable: false,
    reason: '两次评分相差 ' + gap + ' 档，判断不稳定，需人工',
    calls: list,
  };
}

/**
 * 给提示词用的档位说明（自动生成，避免手写漂移）。
 */
export function tierPromptBlock() {
  return TIERS.map(function (t) {
    return '- ' + t.label + '（' + t.min + '~' + t.max + '）：' + t.anchor;
  }).join('\n');
}
