/**
 * AI 选题策划服务（吸收 Easel skill-topic-evaluator + content-matrix）
 *
 * 复用已有热点数据（trends 表）+ NIM，做三件事：
 *   1. evaluateTrends()    热点过门槛 → 过线的才改写选题 → 写 topics 表
 *   2. buildMatrix()       账号内容支柱 × 内容格式生成选题矩阵（蓝海/红海标注）
 *   3. analyzeCompetitors() 拆爆款规律 + 内容缺口（基于已有热点/内容数据）
 *
 * 两段流程（2026-12-09 重构，别按旧文档理解）：
 *   第 1 段「热点门槛」：只看原热点，回答**能不能做**，AI 有否决权。
 *     判据是 HOTSPOT_SIGNALS 四项（事件真实/人群关切/赛道相关/时效在场），
 *     可做度 < HOTSPOT_MIN_USABILITY 直接出局，不进第 2 段。
 *   第 2 段「选题改写」：只对过门槛的热点，产出标题/角度/人群。
 *
 * 为什么必须拆成两次调用（旧流程的结构性病灶）：
 *   旧流程在**同一次 AI 调用**里先改写标题、再给改写结果打档位分。
 *   模型照着自己的要求写标题，再评这个标题「角度具体」「人群明确」「标题结构」，
 *   必然三项 true —— 214 条里 79.9% 恰好 pos=0.78，分数坍缩到 8.61，
 *   94.9% 的选题「六项事实成立 ≥5 项」。那不是评分，是自我确认。
 *   更根本的是旧流程没有「这条热点不该做」这个选项，于是
 *   「金正恩逛天津麻花」→「用AI拆解金正恩天津行程」。
 *
 * 另外两道**代码级**兜底（提示词写了不等于生效，本项目已验证多次）：
 *   - _checkAnchor()            改写是否还在说同一件事，跑题则退回原热点标题
 *   - stripUnverifiedNumbers()  改写是否编造了原热点没有的数字，能剥则剥、否则退回原题
 *
 * 数据落在飞书 topics 表：
 *   - trend_score（档位分）/ account_fit_score（可做度）/ priority / decision / status
 *   - 明细存 topic_angle（JSON 字符串，飞书文本字段，中文键），含热点原文与改写锚定结论
 * 选题由 AI 产出但「decision=通过」仍需人工确认——不自动进入内容生产。
 */

import { list, create, update, F, where, encSelect, encNumber, encDatetime } from '../../adapters/feishu/records.mjs';
import { createGateway } from '../ai-gateway.mjs';
import { classify, titleOverlap, subjectLabel } from './cluster.mjs';
import { mergeCalls, scoreInTier, tierLabel, tierPromptBlock, SCORE_CALLS, positionFromFacts, POSITION_SIGNALS, reconcileTier,
  reconcileHotspotTier, hotspotUsability, normalizeHotspotFlags, HOTSPOT_MIN_USABILITY, stripUnverifiedNumbers,
  markUnverifiedNumbers, positionFromHeat, positionFromRecency, blendPosition,
  PRIORITY_BY_TIER } from './score-spec.mjs';
import { checkTopicRules } from './topic-rules.mjs';

const DECISION_THRESHOLD = { do: 7, redirect: 5 };

/**
 * 信源分级：不同来源的「热度」可信度不同，用不同分数线。
 *
 * 为什么只做这一条（2026-12-08 裁决）：
 *   读过 Horizon/AIHOT 的完整体系（校准脚本、跨源去重、信源分级），按「极简轻量」总纲逐条验：
 *   - 人工标注 200 条做校准 → **不做**：要人花两天，且选题库每天新增会过期；
 *     替代方案是拿真实库存做前后对比（撞车判得准不准就是这么验的）
 *   - 跨源去重 → **不做**：实测 950 条热点里只有 30 条冗余（3%），收益不值
 *   - 信源分级 → **做**：10 个源、191/192 选题都带 trend_ids 关联完整，改一个表就够
 *
 * 分级依据（不是查来的权威名单，是本项目实测的信源特性）：
 *   T1 一手/垂直：RSS 科技媒体（ithome/sspai/HN）—— 编辑把关过，热点基本是真事
 *   T2 平台热榜：微博/头条/百度/抖音/知乎/B站 —— 热度真实但掺大量标题党和无价值八卦
 * 门槛机制：T2 来源的要求更高（同样的选题，平台热榜来的要多证明自己一点）。
 */
// ⚠️ 2026-12-10 起，档位定义搬到 `source-meta.mjs`，和「地区 / 平台」放一张表。
//    原因：三个标注本来就是同一条记录（这条热点从哪来），分开维护一定会不同步。
//    SOURCE_TIER 仍导出给老调用方与回归测试，它是从 SOURCE_META 现算的派生视图。
import { sourceMetaOf, sourceTierOf as _sourceTierOf, REGION_LABEL, filterByRegion,
  countByRegion } from './source-meta.mjs';

var SOURCE_TIER = {
  // 从 SOURCE_META 派生（顺序按原表，保持稳定）
  T1: ['rss_ithome', 'rss_sspai', 'rss_hn', 'rss_ars', 'hackernews'],
  T2: ['weibo', 'toutiao', 'baidu', 'douyin', 'zhihu', 'bilibili'],
};

/** 信源 id → 档位。认不出来源按 T2 处理（保守：要多证明自己） */
function sourceTierOf(sourceId) {
  return _sourceTierOf(sourceId);
}

/**
 * 按信源档位调整分数线。
 * 只有 T2 需要额外门槛，T1 用基础线 —— 这样「加个 RSS 源」不会被误伤。
 */
function scoreFloorFor(tier, baseMin) {
  var base = Number(baseMin) || 7;
  return tier === 'T1' ? base : base + 0.3;
}

/** 七维权重（总分 10） */
const WEIGHTS = {
  流量潜力: 0.2, 账号匹配: 0.2, 差异化: 0.15, 时效性: 0.1,
  变现潜力: 0.1, 制作成本: 0.15, 合规风险: 0.1,
};

const BUDGET_MSG = '\u672c\u8f6e\u8bc4\u4f30\u9884\u7b97\u5df2\u7528\u5b8c\uff1b\u5269\u4f59\u70ed\u70b9\u987a\u5ef6\u5230\u4e0b\u4e00\u8f6e';

// ============================================================
// 第 1 段：热点门槛（只看原热点，能不能做）
// ============================================================
//
// 旧流程没有这一步，导致所有热点都被强行包装成选题。
// 这一段的核心是给 AI **否决权**，而且明确告诉它「拒绝是好事」——
// 否则模型面对「这是热点」的默认倾向是「尽量找出可做的角度」。
const GATE_SYSTEM = `你是自媒体主编，任务是**筛掉**不该做的热点，不是把每条热点都写成选题。

你的账号定位会写在下面。请判断：**这条热点，这个号该不该做？**

判断时先在心里问三个问题，任一答「否」就直接判不可做：
1. 这条新闻跟账号赛道有关系吗？（时政、明星八卦、纯社会事故、军事外交、与我们人群无关的行业新闻 → 没有关系）
2. 我们的读者（账号定位里的目标人群）会关心这件事吗？
3. 这是真实发生的事，还是传闻/标题党/无信息量？

**主动拒绝是本次评估的价值所在。** 一批 20 条热点里，通常只有 3~6 条真该做。
如果你判了 15 条以上可做，说明你又在硬凑 —— 那是失职，不是勤奋。
不要为了「凑满」而给明显跑题的热点找角度。宁可漏，不可滥。

输出严格 JSON：
{
  "可做": true 或 false,
  "档位": "突破|高价值|有意思|低优先|噪音",
  "事实": {"事件真实":true/false,"人群关切":true/false,"赛道相关":true/false,"时效在场":true/false},
  "理由": "一句话说明为什么可做/不可做（不可做要说清是哪里不对）"
}
不要输出 JSON 之外的文字。`;

// ============================================================
// 第 2 段：选题改写（只对过门槛的热点）
// ============================================================
//
// 与第 1 段的分工必须清楚：
//   第 1 段已确认「这件事该做」，第 2 段只解决「怎么做」。
// 所以这里**不再打档位、不再评角度具体/标题结构**——
// 那些是它自己刚写出来的，自评没有信息量（旧流程就栽在这）。
const REWRITE_SYSTEM = `你是资深自媒体选题策划。这条热点已通过筛选，确认值得做。
现在只做一件事：**把它变成一条我们账号能开工的选题。**

**最硬的一条：改写后的标题必须锚定原热点。**
读者看到标题要能认出"这就是那条新闻"。原热点里的人名、产品名、事件名，
**必须出现在标题里**（或紧邻的上下文里），不许换成一类事。
反例（绝对禁止）：
  原热点「我装了20款AI浏览器扩展」→ 改成「用AI整理行业热点做选题库」← 换了件事，不是改写
  原热点「银行下调存款利率」→ 改成「用AI整理行业报告」← 原热点消失了
正例：
  原热点「Qwen4开源首发」→「Qwen4 开源后，我在 32GB 卡上跑了三天…」← 主体还在

账号风格设定会写在下面，必须贴合。输出要求：
- 选题标题：锚定原热点 + 具体动作/数字。要有具体数字或具体动作，
  **但不要为了凑数字编造**（没数字就不写数字，别写「30分钟」「3小时」这类空壳数字）。

**英文原热点必须写成中文标题**（2026-12-10 实测：HN 源全是英文，直接入库后
人在飞书列表里看到一串英文，要逐条点开才知道讲什么；有人建议「展示时再补翻译」，
那是补锅 —— 标题本来就是给人快速扫的，靠后置翻译等于每次都多一步）。
规则：
  - 产品名/公司名/专有名词**保留原文**（Claude、Cloudflare、Anthropic、Rust、SDK）
  - 其余部分翻成中文，读起来像中文标题，不要留半句英文
  - 长度与中文标题一致，不要为了直译而拖长
正例：「US draft law that could restrict publication of open weights」
      →「美国起草法案：可能限制开源模型权重发布」
正例：「Cloudflare CLI (cf) 1.0 is now generally available」
      →「Cloudflare CLI (cf) 1.0 正式版发布」
反例：保留英文原文、或只在中英混排里塞几个中文字。

- 切入角度：这条热点里**我们能提供而别人提供不了**的部分；
  如果确实没有独家优势，就诚实写「公开信息整理，无独家优势」，不要吹。
- 目标人群：具体到可指认（职业/处境），不要写「职场人」。
- 人群痛点：我们的读者在这件事上具体卡在哪。
- 内容价值：读者看完能得到什么（可执行的方法/可复用的判断/被说清的困惑）。

**不要为了贴账号定位而扭曲内容。** 如果这条热点本身与 AI 提效无关（如行业趋势、
职业变化），就在角度里如实写清切入点，别硬加「我用AI做了X」。

输出严格 JSON：
{
  "选题标题": "...",
  "切入角度": "...",
  "目标人群": "...",
  "人群痛点": "...",
  "内容价值": "..."
}
不要输出 JSON 之外的文字。`;

/**
 * 选题评估提示词。
 *
 * 两处关键改动（2026-12-08，治「分数无分辨力」）：
 *   ① **先归到 5 档，再在档内微调**，不再直接给 1-10 分。
 *      模型对「归类」的判断力远强于「在 1-10 里挑一个数」——
 *      实测直接打分时七维标准差 0.7~1.0（打得认真），加权后总分标准差只剩 0.24，
 *      167 条全挤在 7.0~8.05。归类比打分稳定得多，因为只需回答「跟哪个锚点更像」。
 *   ② 加入 Horizon/AIHOT 的**评委守则**：不迷信热度、不奖励夸张标题、证据不足保留不确定。
 *      缺这三条时 AI 面对「热门 + 夸张标题」会一律给高分，正是分数扁平的推手。
 *
 * 七维明细保留但降级为解释用，不参与定生死。
 */
const EVAL_SYSTEM = `你是资深自媒体选题策划。评估给定热点，判断它是否值得我们账号做成一条内容。

**第一步：定档**（这是本次评估的核心，决定后续一切）
先读下面 5 个档位的锚点，把这个选题归到其中一档。

${tierPromptBlock()}

**第二步：数事实**（不要给档内位置，只回答这 6 项「有 / 没有」）
档内位置由这 6 项算出，不让你估数字 —— 让你估你必然给 0.6。
- 角度具体：切入角度具体到能开工，不是「用AI提效」这种谁都能写的
- 人群明确：人群具体到可指认（有职业/处境），不是「职场人」这种泛称
- 一手素材：有亲测数据、现场照片、独家信源等别人拿不到的东西
- 时效窗口：现在做还有意义，晚一周就失效
- 标题结构：能看出讲什么、给谁看、钩子在哪
- 合规无隐患：不涉名人隐私、医疗法律断言、财经荐股

**评委守则（必须遵守，违反则本次评估作废）**
1. 不迷信热度。热点很热不代表我们该做 —— 热度是别人的，角度才是自己的。
2. 不奖励夸张标题。标题里有「震惊/必看/99%的人不知道/彻底改变」这类词，
   **不构成加分**，反而要在档内往下压：夸张往往是没内容可说的信号。
3. 证据不足时保留不确定。如果热点信息太少、看不出能写成什么，就给「有意思」档并
   在理由里直说「信息不足」，**不要靠想象补出一个好选题的分数**。
4. 敢于给低档。一次评估里全部落在「高价值」以上，说明这次评估不合格 ——
   库里本来就有一批选题是不该做的。

**第二步：解释**（七维分数只用于说明好在哪、差在哪，不参与定档）
- 制作成本：分越高表示成本越低、越省事。10=纯文字排版本地零成本；7=一张AI底图加文字；5=需真实素材截图并人工整理；2=多图精修加动效。
- 合规风险：分越高越安全。10=纯干货无敏感；7=有争议观点但可控；5=涉品牌或平台负面；2=涉名人隐私/医疗法律断言/财经荐股。

输出严格 JSON：
{
  "选题标题": "具体的选题标题（不是热点原文）",
  "切入角度": "差异化切入角度",
  "目标人群": "...",
  "人群痛点": "...",
  "内容价值": "...",
  "档位": "突破|高价值|有意思|低优先|噪音",
  "事实": {"角度具体":true,"人群明确":true,"一手素材":false,"时效窗口":true,"标题结构":true,"合规无隐患":true},
  "评分": {"流量潜力":n,"账号匹配":n,"差异化":n,"时效性":n,"变现潜力":n,"制作成本":n,"合规风险":n},
  "理由": "一句话理由（若给低档或不稳定，要说明缺什么）"
}
不要输出 JSON 之外的文字。`;

const MATRIX_SYSTEM = `你是内容策略专家。基于账号定位和已有选题，生成「内容支柱 × 内容格式」选题矩阵。
输出严格 JSON：{"矩阵":[{"支柱":"...","格式":"图文|短视频|海报|信息图","选题":"...","蓝海程度":"高|中|低","理由":"..."}]}
不要输出 JSON 之外的文字。`;

const COMPETITOR_SYSTEM = `你是内容分析师。基于给定的热点标题列表和自有内容列表，分析爆款规律与内容缺口。
输出严格 JSON：{"爆款规律":["..."],"内容缺口":["..."],"差异化机会":["..."],"建议选题":["..."]}
不要输出 JSON 之外的文字。`;

/** 供回归测试验证信源门槛（纯函数，无副作用） */
export { sourceTierOf, scoreFloorFor, SOURCE_TIER, sourceMetaOf, REGION_LABEL,
  filterByRegion, countByRegion };

export class TopicService {
  constructor(opts = {}) {
    this.ai = opts.gateway || createGateway();
  }

  /**
   * 取待评估热点。
   *
   * 防重第一层（麦田式「库状态」护栏）：本库已经评估过的热点，一律不再送 AI。
   * trends 表里有「已分析」「已忽略」两态，它们就是这一层的凭证 ——
   * 不额外记状态、不查第二个表，直接用采集侧本来就有的字段。
   *
   * 为什么必须有这一层：原先只靠 topics 里比标题去重，而 AI 每次起的标题
   * 都可能不一样，同一条热点改一个字就当成新选题，再烧一次 20 秒推理。
   * 按热度降序则保证「一次评不完」时先评热门的，冷门的留在下一轮。
   */
  async getNewTrends(limit = 30) {
    return list('trends', {
      filter: where(F.eq('trend_status', encSelect('新采集'))),
      sort: [{ field: 'heat_score', desc: true }],
      limit,
    });
  }

  /** 取全部选题（用于去重） */
  async getAllTopics() {
    return list('topics', { all: true });
  }

  /**
   * 选题撞车检测（吸收 Beav 账号长期记忆：发过的不重复发）
   *
   * 两层检测：
   *   1. 精确查重 —— 候选标题与「已有选题 / 已发布内容标题」完全相同 → 撞车（跳过）
   *   2. 语义相似 —— 标题不同但关键词交集高 → 疑似撞车（标记，附撞的是哪条历史，让人决定）
   *
   * 设计原则：语义相似【不自动不发】，只把证据摆出来（撞了哪条、相似度多高），决策权在人。
   *
   * @param {object} opts
   *   { title?: string  只检查单个标题
   *     topics?: array  只检查给定选题数组（默认检查全部 topics 表里的待拍板选题）
   *     threshold?: number  相似度阈值 0-1，默认 0.5
   *     limit?: number }
   * @returns {Promise<object>} { checked, exact, similar, safe }
   */
  async checkDuplicates(opts = {}) {
    const { title, topics, threshold = 0.5, limit = 200 } = opts;
    const existing = await this.getAllTopics();
    const pubRecords = await list('publish_records', { all: true });
    const candidates = title
      ? [{ title, topic_id: '(手动检查)' }]
      : (topics || existing).slice(0, limit).map((t) => ({ title: String(t.topic_title || t.content_title || ''), topic_id: t.topic_id }));
    // 历史记忆 = 已有选题标题 + 已发布内容标题（Beav：账号记住已发内容）
    const memory = [
      ...existing.map((t) => String(t.topic_title || t.content_title || '')),
      ...pubRecords.map((p) => String(p.task_title || p.publish_id || '')),
    ].filter(Boolean);

    const out = { checked: 0, exact: [], similar: [], safe: [] };
    for (const c of candidates) {
      if (!c.title) continue;
      out.checked++;
      // 1) 精确查重（排除候选自身：同 topic_id 的历史不算撞车）
      const exactHit = memory.find((m) => m === c.title && !(existing.find((t) => t.topic_id === c.topic_id && String(t.topic_title || t.content_title || '') === m)));
      if (exactHit) { out.exact.push({ title: c.title, topic_id: c.topic_id, hit: exactHit }); continue; }
      // 2) 语义相似（关键词交集，同样排除候选自身）
      const sims = memory
        .map((m) => ({ title: m, score: this._titleSimilarity(c.title, m), self: existing.some((t) => t.topic_id === c.topic_id && String(t.topic_title || t.content_title || '') === m) }))
        .filter((s) => !s.self && s.score >= threshold)
        .sort((a, b) => b.score - a.score);
      if (sims.length) out.similar.push({ title: c.title, topic_id: c.topic_id, matches: sims.slice(0, 3) });
      else out.safe.push({ title: c.title, topic_id: c.topic_id });
    }
    return out;
  }

  /**
   * 标题语义相似度（0-1）。
   *
   * 保留这个方法只为兼容老调用方，实现已转交 cluster.mjs 的 titleOverlap。
   * **别再改回 2-gram**：实测 7 条航展选题两两最高才 0.42（阈值 0.55）全部漏判，
   * 因为中文长标题措辞一换 2-gram 交集就被稀释，信息量越大分数越低，方向是反的。
   */
  _titleSimilarity(a, b) {
    return titleOverlap(a, b);
  }

  /**
   * 找与目标标题疑似撞车的历史标题。
   *
   * 判定口径换成「同题材簇内比」，不再全库两两比：
   *   - 不同主体词的选题天然是不同选题，**永不比较**（避免「航展」和「副业」因为
   *     都写了「3小时」「AI」被误判撞车，那会让人丢掉好选题）
   *   - 同簇内：字面高度重合，或「有共同角度 + 字面中等重合」才算撞车
   *
   * 认不出主体词的标题 → 直接返回 null（不比撞车），
   * **不判 ≠ 不值得做**，只是无法判断。别在这里拦下它。
   */
  async _closestTitle(title, memory) {
    const me = classify(title);
    if (!me.recognized) return null;
    let best = null, bestScore = 0, bestShared = [];
    for (const m of memory) {
      if (String(m) === String(title)) continue;
      const other = classify(m);
      if (!other.recognized) continue;
      // 跨簇永不比较
      if (other.cluster !== me.cluster) continue;
      const overlap = titleOverlap(title, m);
      const shared = me.angles.filter((x) => other.angles.indexOf(x) >= 0);
      const isDup = overlap >= 0.62 || (shared.length > 0 && overlap >= 0.42);
      if (isDup && overlap > bestScore) {
        bestScore = overlap; best = m; bestShared = shared;
      }
    }
    if (!best) return null;
    return {
      similar: true,
      hit: best,
      score: Math.round(bestScore * 100) / 100,
      cluster: subjectLabel(me.cluster),
      sharedAngles: bestShared,
    };
  }

  /** 取账号风格库（账号匹配维度用） */
  async getStyles() {
    return list('account_styles', { all: true });
  }

  /**
   * 热点过门槛 → 过线的改写选题 → 写入 topics 表。
   *
   * 两段调用：门槛 2 次（SCORE_CALLS，任一次判不可做即出局）+ 改写 1 次（仅过线的）。
   * 旧流程固定 2 次/条；实测 10 条真实库存里 9 条在门槛被拒，
   * 净成本 2.1 次/条 —— 拒得越多越省，因为被拒的不再花改写的钱。
   *
   * @param {object} [opts] { limit, accountId, minScore, dryRun, budgetMs }
   * @returns {Promise<object>} { evaluated, created, skipped, unstable, topics }
   */
  async evaluateTrends(opts = {}) {
    // minScore 默认 7：与 DECISION_THRESHOLD.do 对齐，只有「做」档进选题库。
    // 原来是 5，等于把「改方向」（5-7 分）也全放进来了 —— 实测 394 条选题里
    // 262 条是 5-7 分的「改方向」，选题库被稀释成流水账，人工挑不出重点。
    // 现在：>=7 进选题库（待决策），<7 热点标「已忽略」、不落选题。
    const { limit = 20, accountId = '', minScore = 7, dryRun = false, budgetMs = 480000 } = opts;
    const startedAt = Date.now();
    const trends = await this.getNewTrends(limit);
    if (!trends.length) return { evaluated: 0, fetched: 0, created: 0, skipped: 0, topics: [], note: '没有新采集的热点' };

    const styles = await this.getStyles();
    const style = accountId ? styles.find((s) => s.account_id === accountId) : styles[0];
    const existing = await this.getAllTopics();
    const existingTitles = new Set(existing.map((t) => String(t.topic_title || '')));

    // 去重还要按**来源热点 id**，不能只比标题（2026-12-10 实测重复建题）。
    //
    // 坑：原来的去重是 `existingTitles.has(title)` —— 拿「原热点标题」去比「已有选题标题」，
    //     但选题标题是**改写过的**（「派早报：Google 发布…」→「大公司用 Mac 的 Apple at Work…」），
    //     两者必然不同，于是这个判断**永远不命中**。
    //     同一个热点每轮采集一次就新建一条选题，实测库里已出现同一 trend_id 对应 2 条选题，
    //     而且两条分数还不一样（8.9 / 8.71，因为重算时间不同，源池变了）。
    //     后果：选题库里同一件事反复出现，还排在 TOP，人分不清该做哪条。
    //
    // 正解：按 trend_ids 判「这条热点已经产出过选题了吗」。这才是真正的幂等键。
    const existingTrendIds = new Set();
    for (const t of existing) {
      const ids = Array.isArray(t.trend_ids) ? t.trend_ids : (t.trend_ids ? [t.trend_ids] : []);
      for (const id of ids) if (id) existingTrendIds.add(String(id));
    }

    const results = [];
    let created = 0, skipped = 0, unstable = 0;

    // 热度池：按 **来源平台分池**，算「这条在它自己那个平台上排第几」。
    //
    // ⚠️ 不要再用「本批全部热度混成一个池」（2026-12-10 实测抓到的排序反转）：
    //    各平台的 heat_score 是平台自己的统计口径，量级差近 100 倍 ——
    //    微博 28万~284万、抖音 901万~1214万、头条 919万~2731万。
    //    混池后「微博热搜第 1 名」（284万）拿到的分位是 0.35，
    //    而「头条中游」（1499万）拿到 0.87，排序直接反转。
    //    这等于用「来源平台」决定选题分数，而不是用「它在自己平台有多热」。
    //
    //    分层是这里唯一的正解：微博第 1 名 和 头条第 1 名都该拿 ~1.0，
    //    因为它们表达的语义相同（「在各自平台是头部」），绝对值不可比不是问题。
    //
    // 池子必须在循环外算：分位是「相对本批」的概念，逐条成池会产生
    // 「先评的拿 1.0、后评的拿 0.0」的顺序依赖。这里按源预建 Map，同样满足。
    const heatPools = new Map();   // source_id -> number[]
    const freshPools = new Map();  // source_id -> 发布时间串[]（无热度的源用它排）
    for (const t of trends) {
      const src = String(t.source_id || '');
      const h = Number(t.heat_score);
      if (isFinite(h) && h > 0) {
        if (!heatPools.has(src)) heatPools.set(src, []);
        heatPools.get(src).push(h);
      }
      if (t.published_at) {
        if (!freshPools.has(src)) freshPools.set(src, []);
        freshPools.get(src).push(t.published_at);
      }
    }

    for (const trend of trends) {
      if (Date.now() - startedAt > budgetMs) {
        results.push({ deferred: true, reason: BUDGET_MSG });
        break;
      }
      const title = String(trend.title || '');
      if (!title) { skipped++; continue; }

      // 幂等闸门：这条热点已经产出过选题 → 不再新建（按 trend_id，不按标题，见上面注释）
      const trendKey = String(trend.trend_id || '');
      if (trendKey && existingTrendIds.has(trendKey)) {
        skipped++;
        results.push({ trend: title, skipped: true, reason: '这条热点已产出过选题（按 trend_id 去重）' });
        continue;
      }

      // 撞车检测（吸收 Beav）：精确撞车直接跳过；语义疑似撞车标记进选题
      const exactHit = existingTitles.has(title);
      const dup = exactHit ? { exact: true } : await this._closestTitle(title, existing.map((t) => String(t.topic_title || '')));
      if (exactHit) { skipped++; results.push({ trend: title, skipped: true, reason: '与已有选题精确撞车' }); continue; }

      let lastErr = '';
      let emptyCount = 0;

      // ===== 第 0 段：题材黑名单（确定性闸门，零 AI 成本）=====
      //
      // 必须在 AI 之前（2026-12-10 实测：4 条跑偏选题进了高分榜）。
      //   「杨有林22亿受贿案」被判 赛道相关=true、可做度 1.0、分数 8.82 排第 4，
      //   而 AI 自己在理由里写着「与AI提效账号定位**弱关联**」。
      //   根因不是提示词不够狠（已经写了「主动拒绝是价值所在」），
      //   而是 AI 的「找角度」能力太强 —— 任何题材它都能编出一个「AI 怎么看」的角度。
      //   这类判断不该交给模型：题材禁区是可枚举的，就该校验代码说了算。
      //
      // 借鉴（三个来源一致）：
      //   TrendRadar 58.6k star —— 黑白名单是字符串匹配，不经过模型；
      //   AWS Bedrock 护栏规范 —— 「越能确定表达的规则，越该优先用确定性代码」，
      //     推荐顺序「确定性校验 → 分类器 → LLM 评审 → 人工审批」；
      //   同规范提醒 —— 「政治/宗教/竞品」不天生有害，是否越界取决于产品定位，
      //     所以规则表放在 topic-rules.mjs，由人增删，不进提示词。
      //
      // 放在撞车检测之后、AI 门槛之前：省的是一整次 AI 调用（双评 = 2 次）。
      const ruleHit = checkTopicRules(title);
      if (ruleHit.blocked) {
        skipped++;
        if (!dryRun) {
          try { await update('trends', trend._record_id, { trend_status: encSelect('已忽略') }); } catch { /* 忽略 */ }
        }
        results.push({
          trend: title, skipped: true, ruleRejected: true,
          reason: ruleHit.reason,
          matched: ruleHit.matched.map((m) => ({ label: m.label, why: m.why, hit: m.hit })),
        });
        continue;
      }

      // ===== 第 1 段：热点门槛 =====
      //
      // 旧流程直接进双评（对同一次调用里 AI 自己写出的标题打分），
      // 结果 214 条里 79.9% 分数坍缩到 8.61，且时政新闻被硬套成「AI 提效选题」。
      // 现在先过门槛：只看原热点，回答「这个号该不该做」。
      //
      // 双评同样用在门槛上：门槛判断会漂，两次都放行才继续。
      // 为什么是 2 次而不是 1 次：单次判断里「这条新闻好像能蹭个角度」的倾向太强，
      // 两次独立评里只要有一次判不可做就出局 —— 用「宁可漏」压住「硬凑」。
      const gateResults = [];
      for (let call = 0; call < SCORE_CALLS; call++) {
        const g = await this._gateOnce({ title, trend, style });
        gateResults.push(g);
        if (!g.parsed) lastErr = g.error || lastErr;
      }
      const gatesOk = gateResults.filter((g) => g.parsed);
      if (!gatesOk.length) {
        results.push({ trend: title, error: lastErr || '门槛判断失败', empty: emptyCount });
        continue;
      }

      // 门槛判定：**任一次判不可做 → 出局**（保守，宁可漏）。
      // 理由取「判不可做」那条的，它更能说明问题。
      const anyReject = gatesOk.find((g) => !g.usable);
      const gateUsability = Math.min(...gatesOk.map((g) => g.usability));
      if (anyReject) {
        skipped++;
        if (!dryRun) {
          // 出局的热点标「已忽略」，不再参与后续评估。
          // 注意：只能用 schema 登记过的选项，见下方 unstable 分支的长注释。
          try { await update('trends', trend._record_id, { trend_status: encSelect('已忽略') }); } catch { /* 忽略 */ }
        }
        results.push({
          trend: title, skipped: true, gateRejected: true,
          usability: gateUsability, sourceTier: sourceTierOf(trend.source_id),
          reason: anyReject.reason || `可做度 ${gateUsability}，未过门槛`,
        });
        continue;
      }

      // ===== 第 2 段：选题改写（已确认该做，只解决怎么写）=====
      const rw = await this._rewriteOnce({ title, trend, style });
      if (!rw.parsed) {
        results.push({ trend: title, error: rw.error || '选题改写失败', empty: emptyCount });
        continue;
      }

      // 档位仍用第 1 段门槛判断给的（那是对「热点本体」的判断，不是对改写结果的），
      // 这样档位和分数都不再受改写质量影响 —— 旧流程的自评问题就出在这里。
      const calls = gatesOk.map((g) => {
        const rawTier = g.parsed ? this._normalizeTier(g.parsed['档位']) : null;
        // 档内位置 = 热度分位 ×0.8 + 可做度微调 ×0.2（见 score-spec.blendPosition 的来由）。
        //
        // ⚠️ 不要再用 `pos: g.usability`（2026-12-10 实测诊断）：
        //    可做度同时是准入门槛（>=0.8 才进），4 项权重和为 1.00 且门槛卡在 0.8，
        //    穷举 16 种组合后只有 0.85 / 1.00 能过 —— pos 因此只有两个取值，
        //    映射到「高价值」档后分数只剩 8.71 / 8.9。实测库里 27 条里 8 条都是 8.9，
        //    分数彻底失去排序能力，人看不出该先做哪条。
        //    根因是一个量承担两个职责：门槛要二值、档内位置要有分布。
        //
        // ⚠️ 用 reconcileHotspotTier 而不是 reconcileTier：
        //    后者按 6 项选题判据统计 hitCount，喂它 4 项热点判据会让 4 项全是 undefined，
        //    hitCount=1 触发「自相矛盾」压到低优先。实测误杀了
        //    「Claude Code 新增子代理编排」这类正该做的技术更新。
        const rec = reconcileHotspotTier(rawTier, { ...g.flags, _title: title });
        // 分位池必须取「本条热点所属来源」的池，不能取全局池（见上面 heatPools 注释）。
        // 无热度的源（RSS 资讯流，标准里就没有热度字段）退回按新鲜度排 ——
        // 一律给 0.5 会让半个选题库在排序上等于没有信息（实测 17/34 条全挤 8.25）。
        const srcKey = String(trend.source_id || '');
        const srcPool = heatPools.get(srcKey) || [];
        const ownHeat = Number(trend.heat_score);
        let heatPos, poolSize, posBy;
        // 判据要用「这一条自己的热度」，不能只看源池够不够大：
        // B站改接口后新采的 10 条有播放量，但库里 20 条旧的没有 ——
        // 若只判 srcPool.length 会把旧记录也标成 heat，其实拿的是 0.5 中性位。
        if (isFinite(ownHeat) && ownHeat > 0 && srcPool.length >= 2) {
          heatPos = positionFromHeat(ownHeat, srcPool);
          poolSize = srcPool.length;
          posBy = 'heat';
        } else if (trend.published_at && (freshPools.get(srcKey) || []).length >= 2) {
          const freshPool = freshPools.get(srcKey) || [];
          heatPos = positionFromRecency(trend.published_at, freshPool);
          poolSize = freshPool.length;
          posBy = 'recency';
        } else {
          // 既无热度也无发布时间：给中性位，不编造区分度
          heatPos = 0.5;
          poolSize = 2;
          posBy = 'none';
        }
        const pos = blendPosition(heatPos, g.usability, poolSize);
        return { tier: rec.tier, pos, heatPos, usability: g.usability, srcPoolSize: poolSize, posBy,
          hits: g.hits, misses: g.misses,
          adjusted: rec.adjusted, adjustWhy: rec.why, rawTier };
      });
      const merged = mergeCalls(calls);
      const total = merged.tier ? merged.score : 0;
      const decision = merged.tier === 'breakthrough' || merged.tier === 'high' ? '做'
        : merged.tier === 'interesting' ? '改方向'
        : merged.tier === 'low' ? '不做' : '不做';

      // 判过线（三条都满足）：
      //   ① 两次评分稳定（或只拿到一次但档位够高）
      //   ② 合并档位在「高价值」及以上 —— 「有意思」及以下不进库，
      //      它们正是把 167 条稀释成流水账的那批
      //   ③ 合并分数过 minScore
      // 不稳定（两评差 ≥2 档）**不静默丢**，也不自动进库：单独列出交人工，
      // 因为那是「模型自己都不确定」的题，可能是好题，只是难判。
      if (!merged.stable && !merged.tier) {
        unstable++;
        // 必须写回热点状态，否则 getNewTrends 下次还会捞它出来重评 ——
        // 每次重评烧 2 次模型调用，两次仍可能分歧，形成无限重试。
        //
        // ⚠️ 只能写 schema 里登记过的选项（`新采集/已分析/已采用/已忽略`）。
        // 想标「待人工」但**表里没这个选项**，写进去服务端不报错、匹配却是零，
        // 下次照样被当「新采集」捞出来 —— 跟「单选字段裸字符串」是同一个坑。
        // 用「已分析」：表示这条已评过、不再自动重评，但没落选题，
        // 具体不稳定原因留在 results.reason 里（dry-run 会打出来）。
        if (!dryRun) {
          try { await update('trends', trend._record_id, { trend_status: encSelect('已分析') }); } catch { /* 忽略 */ }
        }
        results.push({ trend: title, unstable: true, total: 0, reason: merged.reason, calls });
        continue;
      }
      const passTier = merged.tier === 'breakthrough' || merged.tier === 'high';
      // 信源分级门槛：T2（平台热榜）比 T1（垂直媒体）多 0.3 分要求。
      // 平台热榜热度真实但掺标题党，同样的分数要更谨慎；这一条只调门槛，不动档位判断。
      const srcTier = sourceTierOf(trend.source_id);
      const floor = scoreFloorFor(srcTier, minScore);
      if (!passTier || total < floor) {
        skipped++;
        // 标记热点为已忽略，避免下次重复评估
        if (!dryRun) {
          try { await update('trends', trend._record_id, { trend_status: encSelect('已忽略') }); } catch { /* 忽略 */ }
        }
        results.push({ trend: title, total, decision, tier: merged.tier, tierLabel: tierLabel(merged.tier || ''),
          sourceTier: srcTier, floor, skipped: true,
          reason: merged.reason || (total < floor ? `${srcTier} 来源门槛 ${floor}` : '') });
        continue;
      }

      const topicId = `t_${Date.now()}_${this._slug(title).slice(0, 20)}`;

      // 改写校验两道关，顺序不能反：先判「是不是同一件事」，再判「有没有编数字」。
      //   ① 锚定：AI 会把「20款浏览器扩展」改成「整理行业热点做选题库」—— 换了件事。
      //   ② 数字：AI 会在改写里补「我测了3天，每天省出约1小时」—— 原热点没有这些数。
      // 顺序理由：锚定失败时整个标题退回原题，原题的数字都自带出处，根本没有「编造」可言；
      // 反过来先查数字，就会去修一个马上要被丢弃的标题，白做功。
      const rawNew = String(rw.parsed['选题标题'] || '');
      const anchor = this._checkAnchor(title, rawNew);

      // 数字真实性：提示词已明令「不要为了凑数字编造」，实测仍会编（规律：提示词写了不等于生效）。
      // 处理分两级：
      //   - 能剥：只删掉含未证实数字的子句，标题主干保留（「…只留下这7款：我测了3天…」→「…只留下这7款」）
      //   - 剥完只剩半句（degraded）：退回原热点标题，不为一个残句买单
      const numCheck = anchor.anchored
        ? stripUnverifiedNumbers(title, rawNew)
        : { title: rawNew, removed: [], degraded: false };
      const anchoredTitle = anchor.anchored ? (numCheck.degraded ? title : numCheck.title) : title;

      // 改写结论落一条可读记录，飞书里能直接看出「为什么是这个标题」
      const rewriteNote = !anchor.anchored
        ? `跑题退回原题（保留率 ${anchor.ratio}）`
        : numCheck.degraded
          ? `编造数字过多，退回原题（删 ${numCheck.removed.join('、')}）`
          : numCheck.removed.length
            ? `锚定，剥离未证实数字（删 ${numCheck.removed.join('、')}）`
            : '锚定';

      const topicTitle = String(anchoredTitle).slice(0, 120);
      const fields = {
        topic_id: topicId,
        trend_ids: encSelect([String(trend.trend_id || '')]),
        account_id: accountId || style?.account_id || '',
        topic_title: topicTitle,
        // 明细存 topic_angle（文本字段），中文键，飞书里直接可读。
        //
        // 这里的字段含义和旧流程不同，改结构时别照抄：
        //   档位/加权总分 —— 来自**第 1 段对原热点的判断**，不受改写质量影响。
        //   展开度       —— 可做度（0~1），4 项热点判据加权，可复现。
        //   热点判据     —— 那 4 项的 true/false 原文，人能看出分是怎么来的。
        //   热点原文     —— 保留原热点标题，才能对照「改写成什么了」。
        //                   旧流程没存这个，导致后来查模板化问题时要反查 trends 表。
        topic_angle: JSON.stringify({
          加权总分: total,
          档位: tierLabel(merged.tier || ''),
          档位id: merged.tier || '',
          评分稳定: merged.stable,
          信源档位: srcTier,
          合并说明: merged.reason,
          两评: calls.map((c) => ({ 档位: tierLabel(c.tier || '') || '无效', 档内位置: c.pos,
            原始档位: tierLabel(c.rawTier || '') || '无效', 自洽调整: c.adjustWhy || '' })),
          可做度: gateUsability,
          热点判据: gatesOk[0].flags,
          热点原文: title,
          改写锚定: rewriteNote,
          切入角度: String(rw.parsed['切入角度'] || ''),
          决策: decision,
          理由: String(rw.parsed['理由'] || gatesOk[0].reason || ''),
          // 撞车检测（吸收 Beav）：语义疑似撞车时标注，不自动不发，给人决策
          撞车提醒: dup?.similar ? `疑似与「${dup.hit}」相似（${dup.score}），建议差异化角度或跳过` : '',
        }, null, 0),
        target_audience: String(rw.parsed['目标人群'] || ''),
        audience_pain: String(rw.parsed['人群痛点'] || ''),
        // 内容价值要单独过一遍数字校验。
        // 实测漏点（2026-12-09）：标题里的编造数字剥干净了，
        // content_value 里却原样写着「真实的耗时对比数据（8 小时 vs 22 分钟）」——
        // 同一批假数字从另一个字段漏出去。人审核只看到标题干净、却从「内容价值」
        // 得知这是「真实的」数据，放行后内容环节就要去圆这个谎。
        // 处理：正文类字段不做「删子句」（会读不成句），改成给数据打上待核实标记。
        content_value: markUnverifiedNumbers(title, String(rw.parsed['内容价值'] || '')),
        // 七维评分已停用（旧口径产物，新版两段流程不再产出）。
        // 这三个字段保留写入「档位分」，让飞书的排序/筛选仍有数可用；
        // 不再写「流量潜力/账号匹配/合规风险」，那些数已无来源，硬填等于造数据。
        trend_score: encNumber(total),
        account_fit_score: encNumber(gateUsability),
        risk_score: null,
        // priority 必须由**档位**决定，不能由分数阈值决定（2026-12-10 实测）。
        // 旧写法 `total >= 8 ? '高' : total >= 6 ? '中' : '低'` 有两个问题：
        //   ① 选题库只收 >=7 的题（minScore），「低」这一支永远走不到；
        //   ② 「高价值」档的分值区间是 7.6~8.9，其中 >=8 占 76% ——
        //      用 8 当阈值等于「高价值档里 3/4 都算高优先级」，实测库里 34/34 全是「高」。
        //      档位字段彻底失去区分度，人看列表时没有任何优先级线索。
        // 改成按档位映射，与「突破/高价值/有意思/低价值」的语义一一对应。
        priority: encSelect(PRIORITY_BY_TIER[merged.tier] || '中'),
        decision: encSelect('待决策'),   // AI 只建议，人工确认
        status: encSelect('待拍板'),
        created_at: encDatetime(new Date()),
      };

      if (!dryRun) {
        await create('topics', fields);
        // 标记热点已分析
        try { await update('trends', trend._record_id, { trend_status: encSelect('已分析') }); } catch { /* 忽略 */ }
        created++;
      }
      // 同一轮内也要登记，否则本批次里重复出现的同一 trend 会被建两条
      existingTitles.add(topicTitle);
      if (trendKey) existingTrendIds.add(trendKey);
      // 必须把 tierLabel / sourceTier 一起带出去：CLI 要打印「T2 【高价值】8.61」，
      // 少了这两个字段进库那几条就只剩一个裸分数，看不出为什么进/为什么被拦。
      // 早先只在 skipped 分支赋了值，进库的不带 —— 同一份结果对象字段不一致，
      // 是这类「日志少一列」最常见的来源。
      results.push({ trend: title, topic_id: topicId, topic_title: topicTitle, total, decision,
        tier: merged.tier, tierLabel: tierLabel(merged.tier || ''), sourceTier: srcTier, floor,
        usability: gateUsability });
    }

    // evaluated 数的是「AI 真的评过」的条数，不能用 created + skipped：
    // 那两个都只在 !dryRun 时自增，dry-run 跑一遍会报「已评 0」，
    // 而实际每条都稳稳出分了 —— 这个 0 曾让我误判成关思考把流程弄断。
    // unstable 也算「评过」：模型确实评了，只是自己拿不准
    const evaluated = results.filter((r) => !r.error && !r.deferred).length;
    return { evaluated, fetched: trends.length, created, skipped, unstable, topics: results };
  }

  /** 生成内容矩阵：支柱 × 格式 */
  async buildMatrix(opts = {}) {
    const { accountId = '', dryRun = false } = opts;
    const styles = await this.getStyles();
    const style = accountId ? styles.find((s) => s.account_id === accountId) : styles[0];
    if (!style) return { error: '账号风格库为空，先建一条' };

    const user = [
      `账号定位：${style.brand_positioning || ''}`,
      `目标人群：${style.target_audience || ''}`,
      `内容支柱：${Array.isArray(style.content_pillars) ? style.content_pillars.join('、') : style.content_pillars || ''}`,
      `写作风格：${style.writing_style || ''}`,
    ].join('\n');

    // 关思考：矩阵是「按给定定位生成 20 条选题」的结构化输出，不需要推理链。
    // 20 条条目正文约 1200 token，给 2000 已是近两倍余量
    // （原先 4000 里有一半额度是留给思考链吃的）。
    const raw = await this.ai.text('topic_analysis', MATRIX_SYSTEM, user, {
      max_tokens: 2000,
      thinking: false,
      // 20 条选题是一条长输出，客户端默认 60s 超时对它偏紧：
      // 实测在本机代理链路上刚好卡在 60s 被掐（reasoning 关掉后仍在
      // 生成 1200+ token 正文）。给 180s，超时值本身不影响正常耗时。
      timeout_ms: 180_000,
    });
    const parsed = this._parseJson(raw);
    const matrix = Array.isArray(parsed['矩阵']) ? parsed['矩阵'] : [];

    if (!dryRun && matrix.length) {
      // 把矩阵里的选题写进 topics（待决策），用矩阵标记来源
      for (const item of matrix.slice(0, 20)) {
        const topicId = `m_${Date.now()}_${this._slug(String(item['选题'] || '')).slice(0, 16)}`;
        await create('topics', {
          topic_id: topicId,
          account_id: style.account_id || '',
          topic_title: String(item['选题'] || '').slice(0, 120),
          topic_angle: JSON.stringify({ 支柱: item['支柱'], 格式: item['格式'], 蓝海程度: item['蓝海程度'], 理由: item['理由'], 来源: '内容矩阵' }),
          priority: encSelect(item['蓝海程度'] === '高' ? '高' : '中'),
          decision: encSelect('待决策'),
          status: encSelect('待拍板'),
          created_at: encDatetime(new Date()),
        });
      }
    }
    return { account_id: style.account_id || '', matrix, created: dryRun ? 0 : Math.min(matrix.length, 20) };
  }

  /** 竞品规律 + 内容缺口分析 */
  async analyzeCompetitors(opts = {}) {
    const { limit = 50, dryRun = false } = opts;
    const trends = await list('trends', { limit });
    const contents = await list('contents', { all: true });
    const trendTitles = trends.map((t) => `【${Array.isArray(t.platform) ? t.platform[0] : t.platform || '?'}】${t.title || ''}`).slice(0, 40).join('\n');
    const ownTitles = contents.map((c) => c.platform_title || c.content_title || '').filter(Boolean).slice(0, 40).join('\n');

    if (!trendTitles) return { error: '没有热点数据可分析' };
    const user = [
      '近期热点标题：', trendTitles, '',
      '自有内容标题：', ownTitles || '（暂无）', '',
      '请分析：可持续的爆款规律、我们的内容缺口、差异化机会、建议选题。',
    ].join('\n');

    let parsed = null;
    let lastErr = '';
    const SIMPLE = '输出JSON：{"爆款规律":["..."],"内容缺口":["..."],"差异化机会":["..."],"建议选题":["..."]}。只输出JSON。';
    for (let attempt = 0; attempt < 4 && !parsed; attempt++) {
      try {
        const raw = await this.ai.text(
          'topic_analysis',
          attempt < 2 ? COMPETITOR_SYSTEM : SIMPLE,
          attempt < 2 ? user : `热点标题：${trendTitles.slice(0, 1200)}`,
          // 竞品分析是这几处里唯一真需要一点推理的（要从标题里归纳规律），
          // 但归纳 5-10 条标题也只值 1200 token，不是 4000。
          // 仍关思考：这个任务的产出是「观察到的模式」，不是「解法」。
          { max_tokens: attempt < 2 ? 1800 : 1200, thinking: false }
        );
        parsed = this._parseJson(raw);
      } catch (e) { lastErr = e.message; }
    }
    if (!parsed) {
      // NIM 对长文本偶发返回空；用本地统计兜底，保证功能永远可用（无 AI 时也能跑）
      parsed = this._localCompetitorInsight(trends, contents);
      lastErr = 'AI 无返回，已用本地统计兜底';
    }

    if (!dryRun) {
      // 洞察写进 topics 表的一条汇总选题（人工可删）
      await create('topics', {
        topic_id: `insight_${Date.now()}`,
        topic_title: `竞品与缺口分析（${new Date().toLocaleDateString('zh-CN')}）`,
        topic_angle: JSON.stringify(parsed),
        decision: encSelect('待决策'),
        status: encSelect('待拍板'),
        priority: encSelect('中'),
        created_at: encDatetime(new Date()),
      });
    }
    return { ...parsed, written: !dryRun };
  }

  // ---------- 内部 ----------

  /** 无 AI 时的本地统计兜底：从真实数据统计平台分布、热词、自有内容覆盖 */
  _localCompetitorInsight(trends, contents) {
    const platforms = {};
    const words = new Map();
    for (const t of trends) {
      const p = Array.isArray(t.platform) ? t.platform[0] : t.platform || '未知';
      platforms[p] = (platforms[p] || 0) + 1;
      for (const w of String(t.title || '').match(/[\u4e00-\u9fa5]{2,4}/g) || []) {
        words.set(w, (words.get(w) || 0) + 1);
      }
    }
    const topPlatform = Object.entries(platforms).sort((a, b) => b[1] - a[1])[0];
    const topWords = [...words.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([w]) => w);
    const ownTitles = contents.map((c) => String(c.platform_title || c.content_title || ''));
    const covered = topWords.filter((w) => ownTitles.some((t) => t.includes(w)));
    const gaps = topWords.filter((w) => !covered.includes(w));
    return {
      爆款规律: [`热点集中在${topPlatform?.[0] || '各平台'}（${topPlatform?.[1] || 0}条）`, `高频词：${topWords.join('、')}`],
      内容缺口: gaps.length ? [`热点高频词尚未覆盖：${gaps.join('、')}`] : ['自有内容已覆盖主要热词，需找细分角度'],
      差异化机会: [`围绕「${gaps[0] || topWords[0] || '热点'}」做深度拆解`, '把热点高频词与自有内容支柱交叉，找未组合的角度'],
      建议选题: topWords.slice(0, 3).map((w) => `从「${w}」切入：结合账号定位做一期实操拆解`),
      数据来源: '本地统计兜底（AI 未返回）',
    };
  }

  _parseJson(raw) {
    const text = String(raw || '').trim();
    // 不能用「第一个 { 到最后一个 }」切片：模型经常在 JSON 后面再补一段
    // 解释、或者吐两个对象、或者被 max_tokens 截断后带出半个新对象，
    // 那样切出来的整段是非法 JSON（报错长得像 "position 881 after JSON"，
    // 误导人去怀疑 token 不够，其实第一个对象是完好的）。
    // 改为从第一个 { 起做花括号配平（跳过字符串里的括号和转义），
    // 取到第一个完整对象就停，后面的东西一律不管。
    const start = text.indexOf('{');
    if (start < 0) throw new Error('AI 输出没有 JSON');

    const candidates = [];
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let i = start; i < text.length; i++) {
      const ch = text[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') { inStr = true; continue; }
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) { candidates.push(text.slice(start, i + 1)); break; }
      }
    }
    // 配平失败（多半是 max_tokens 截断）：退回「到最后一个 }」，
    // 至少给下面那个去尾逗号的兜底一次机会。
    if (!candidates.length) {
      const end = text.lastIndexOf('}');
      if (end <= start) throw new Error('AI 输出 JSON 不完整');
      candidates.push(text.slice(start, end + 1));
    }

    let lastErr = null;
    for (const json of candidates) {
      try { return JSON.parse(json); }
      catch (e) {
        lastErr = e;
        try { return JSON.parse(json.replace(/,\s*([}\]])/g, '$1')); }
        catch { /* 继续下一个候选 */ }
      }
    }
    throw new Error('AI 输出 JSON 解析失败：' + (lastErr?.message || '未知'));
  }

  /**
   * 校验改写后的标题是否还锚定原热点。
   *
   * 为什么要代码校验而不只靠提示词（2026-12-09 实测）：
   *   提示词里写了「必须锚定原热点」并给了正反例，AI 仍然会把
   *   「我装了20款AI浏览器扩展」改成「用AI整理行业热点做选题库」——
   *   主体完全换了。这是本项目验证过多次的规律：**提示词写了不等于生效**。
   *
   * 判据取「原热点里的实体词是否出现在新标题里」：
   *   抽原热点里长度≥2 的连续中文/英文/数字片段，看新标题命中了多少。
   *   命中率 < 0.34 视为跑题（三条里一条都没留下，基本就是换了件事）。
   *
   * 命中率阈值为什么是 0.34 而不是更高：
   *   改写本来就会换措辞（「装了20款…只留下7款」→「20款扩展到7款」），
   *   要求全留会把正常改写也判掉。只要「有一个实体还在」就算锚住了。
   *
   * @returns {{anchored:boolean, kept:string[], lost:string[], ratio:number}}
   */
  _checkAnchor(origTitle, newTitle) {
    const norm = (s) => String(s || '').replace(/[\s\u3000]+/g, '');
    const orig = norm(origTitle), neu = norm(newTitle);
    if (!orig) return { anchored: true, kept: [], lost: [], ratio: 1 };
    if (!neu) return { anchored: false, kept: [], lost: [], ratio: 0 };

    // 抽「实体段」：按标点切成语义段，每段整体作为一个实体。
    //
    // 前两版分词都不对，记下来免得再走：
    //   ① `match(/[\u4e00-\u9fa5]{2,}/g)` → 「本地部署显存实测」整段当一个 token，
    //      合理改写（写成「32GB 显卡跑了三天」）失配 → 误判跑题。
    //   ② 段内取 3 字滑窗 → 切出「开源首」「源首发」这种跨词边界的碎片，
    //      一个都没命中，比例被稀释到 0.11 → 还是误判跑题。
    // 实质问题：**中文没有词边界，靠切分算比例本身走不通**。切得越细，越容易切错词。
    //
    // 改成「整段命中」：一段之内只要有 2 字以上的连续片段命中，就算这段锚住。
    //   「Qwen4开源首发」这段，新标题里有「Qwen4」或「开源」即算命中 ——
    //   一个实体还在，就说明「说的还是那件事」，不求全文覆盖。
    const segs = orig.split(/[，。、：；！？,.:;!?（）()【】\[\]「」《》""''\-—~\/|]+/).filter(Boolean);
    if (!segs.length) return { anchored: true, kept: [], lost: [], ratio: 1 };

    // 虚词段不参与判定（「我们」「如何」这类在哪儿都出现）。
    // 另外要挡掉**无区分力的高频词**：英文短词「AI」「GPT」这种每条热点都带的，
    // 一旦算作命中，「用AI整理行业热点」这种换了件事的标题也会被判成锚定。
    // 实测：第 1 条反例正是靠「AI」这个 2 字片段蒙混过关的（保留率 0.5）。
    // 判据不是「长度」而是「是否是我们赛道里的通用词」—— 通用词证明不了主体。
    const STOP = /^(我们|你们|他们|这个|那个|可以|如何|怎么|什么|为什么|已经|还是|就是|一个|没有|因为|所以|但是|而且|如果|这样|那样|现在|今天|最近|背后|之后|最后)/;
    const GENERIC = /^(AI|ai|Ai|GPT|gpt|LLM|API|App|app)$/;

    const kept = [], lost = [];
    for (const seg of segs) {
      // 段内取候选片段：英文/数字全长 + 每个 2 字相邻组合。
      // 2 字是最低可信单位：「开源」「部署」「显存」「Qwen」都比「一个」「可以」具体。
      const frags = new Set();
      for (const m of seg.match(/[A-Za-z]{2,}[0-9]*|[0-9]{2,}/g) || []) frags.add(m);
      for (const cn of seg.match(/[\u4e00-\u9fa5]+/g) || []) {
        if (cn.length <= 2) { frags.add(cn); continue; }
        for (let i = 0; i + 2 <= cn.length; i++) frags.add(cn.slice(i, i + 2));
      }
      const meaningful = [...frags].filter((x) => !STOP.test(x) && !GENERIC.test(x));
      if (!meaningful.length) continue;   // 整段都是虚词/通用词，跳过不计
      if (meaningful.some((x) => neu.includes(x))) kept.push(seg);
      else lost.push(seg);
    }

    const total = kept.length + lost.length;
    const ratio = total ? kept.length / total : 1;
    return { anchored: ratio >= 0.34, kept, lost, ratio: Math.round(ratio * 100) / 100 };
  }

  /**
   * 第 1 段：热点门槛。只看原热点，判断能不能做。
   *
   * 与 _evalOnce 的区别（别混）：
   *   _evalOnce 评的是「一条已经写好的选题」，含「标题结构/角度具体」这类
   *   依赖改写质量的事实项 —— 让 AI 给自己的改写打分，是旧流程的核心病灶。
   *   _gateOnce 评的是「一条原热点」，此时标题没写、角度没定，
   *   只问事件真实/人群关切/赛道相关/时效在场，全是看热点本身就能回答的。
   *
   * 双评同样适用：门槛判断也会漂，两次都放行才算过。
   *
   * @returns {{parsed:object|null, usable:boolean, usability:number, flags:object, hits:string[], misses:string[], error:string}}
   */
  async _gateOnce({ title, trend, style }) {
    const lane = [
      style ? `账号定位：${style.brand_positioning || '（未设置）'}` : '',
      style ? `目标人群：${style.target_audience || '（未设置）'}` : '',
      // ⚠️ compliance_rules 装的是**话术红线**（不承诺收益、不用「稳赚」、不伪造数据），
      //    不是**题材禁区**。早先的注释把它当成「不做题材清单」喂给这一层，
      //    结果 AI 手上根本没有题材禁区，只能自己判断「赛道相关」——
      //    而它找角度的能力太强，时政/刑事案件全被判 true（2026-12-10 实测）。
      //    题材禁区已挪到 topic-rules.mjs 的确定性闸门（在调用本函数之前就拦掉），
      //    这里只保留话术红线，让 AI 知道「就算做，也不能这么写」。
      style && style.compliance_rules ? `写作红线（不是题材禁区，题材已另行校验）：${style.compliance_rules}` : '',
    ].filter(Boolean).join('\n');

    const user = [
      `热点标题：${title}`,
      `来源平台：${Array.isArray(trend.platform) ? trend.platform[0] : trend.platform || ''}`,
      `热度：${trend.heat_score || ''}`,
      `摘要：${trend.summary || ''}`,
      '',
      lane,
    ].filter(Boolean).join('\n');

    // 降级版：NIM 偶发空正文时用。必须同样带「可做」与 4 项事实，否则降级后数据不兼容。
    const SIMPLE_GATE = '判断这条热点该不该做成自媒体内容。先回答 4 项事实 true/false：'
      + '事件真实（不是传闻/标题党）、人群关切（25-40岁职场人会关心）、'
      + '赛道相关（属 AI 提效/职场效率/相关行业变化，不含时政/明星八卦/纯社会事故）、'
      + '时效在场（现在做还有意义）。'
      + '然后判断可做：4 项里「赛道相关」或「人群关切」为 false 就必须判不可做。'
      + '输出 JSON：{"可做":true,"档位":"高价值",'
      + '"事实":{"事件真实":true,"人群关切":true,"赛道相关":true,"时效在场":true},"理由":"..."}。只输出JSON。';

    let lastErr = '';
    for (let attempt = 0; attempt < 3; attempt++) {
      const useSimple = attempt >= 2;
      try {
        const raw = await this.ai.text(
          'topic_analysis',
          useSimple ? SIMPLE_GATE : GATE_SYSTEM,
          useSimple ? `热点：${title}\n${lane}` : user,
          { max_tokens: 600, thinking: false }
        );
        if (!String(raw || '').trim()) { lastErr = 'AI 返回空正文'; continue; }
        const parsed = this._parseJson(raw);
        if (!parsed) { lastErr = 'AI 未返回可解析 JSON'; continue; }

        const flags = normalizeHotspotFlags(parsed['事实']);
        const u = hotspotUsability(flags);
        // 「可做」以 AI 明说的为准，但**同时要过可做度门槛** ——
        // 只信 AI 的自述会退回「模型说什么就是什么」；
        // 只信公式则会让 AI 的理由（它可能发现了我们没预料的问题）失效。
        // 两者都要过：AI 说不做 → 不做；AI 说做但赛道/人群缺失 → 也不做。
        const saidOk = parsed['可做'] === true || parsed['可做'] === 'true' || parsed['可做'] === '是';
        const usable = saidOk && u.usability >= HOTSPOT_MIN_USABILITY;

        let reason = String(parsed['理由'] || '').trim();
        if (saidOk && !usable) {
          reason = `AI 判可做但可做度仅 ${u.usability}（缺：${u.misses.join('、')}）`;
        } else if (!saidOk && !reason) {
          reason = `AI 判不可做（缺：${u.misses.join('、') || '未说明'}）`;
        }

        return {
          parsed, usable, usability: u.usability, flags,
          hits: u.hits, misses: u.misses, reason, error: '',
        };
      } catch (e) { lastErr = e.message; }
    }
    // 三次都失败：**不放行**。宁可不做，也不能把没判过的热点塞进选题库 ——
    // 旧流程在这里是当「可做」继续往下走的，等于把失败转成污染。
    return { parsed: null, usable: false, usability: 0, flags: {}, hits: [], misses: [], reason: lastErr || '门槛判断失败', error: lastErr };
  }

  /**
   * 第 2 段：选题改写。只对已过门槛的热点调用。
   *
   * 不含档位、不含事实项 —— 档位在第 1 段已定，这里只解决「怎么写」。
   * @returns {{parsed:object|null, error:string}}
   */
  async _rewriteOnce({ title, trend, style }) {
    const user = [
      `热点标题：${title}`,
      `摘要：${trend.summary || ''}`,
      style ? `账号定位：${style.brand_positioning || ''}` : '',
      style ? `目标人群：${style.target_audience || ''}` : '',
      style ? `语气：${style.tone || ''}` : '',
      style ? `标题套路：${style.title_patterns || ''}` : '',
    ].filter(Boolean).join('\n');

    let lastErr = '';
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const raw = await this.ai.text('topic_analysis', REWRITE_SYSTEM, user, {
          max_tokens: 800, thinking: false,
        });
        if (!String(raw || '').trim()) { lastErr = 'AI 返回空正文'; continue; }
        const parsed = this._parseJson(raw);
        if (!parsed) { lastErr = 'AI 未返回可解析 JSON'; continue; }
        return { parsed, error: '' };
      } catch (e) { lastErr = e.message; }
    }
    return { parsed: null, error: lastErr };
  }

  /**
   * 单次评估调用（含空正文降级重试）。
   *
   * 抽出来是为了双评能复用：两次评必须**各自独立走完整重试链**，
   * 不能共享 parsed —— 否则第二次只是复制第一次的结果，双评毫无意义。
   *
   * @returns {{parsed:object|null, error:string}}
   */
  async _evalOnce({ title, trend, style }) {
    const user = [
      `热点标题：${title}`,
      `来源平台：${Array.isArray(trend.platform) ? trend.platform[0] : trend.platform || ''}`,
      `热度：${trend.heat_score || ''}`,
      `摘要：${trend.summary || ''}`,
      style ? `账号定位：${style.brand_positioning || ''}\n目标人群：${style.target_audience || ''}\n语气：${style.tone || ''}` : '',
    ].filter(Boolean).join('\n');

    // NIM 偶发返回空字符串（内容安全/波动）；先用完整提示词，再降级到精简提示词重试。
    // 降级版也必须带档位，否则降级后拿到的分数和新口径不兼容。
    const SIMPLE_SYSTEM = '判断这个热点值不值得做成内容。先归到一档：突破|高价值|有意思|低优先|噪音，'
      + '再对 6 项事实回答 true/false：角度具体、人群明确、一手素材、时效窗口、标题结构、合规无隐患。'
      + '输出 JSON：{"选题标题":"...","档位":"高价值",'
      + '"事实":{"角度具体":true,"人群明确":true,"一手素材":false,"时效窗口":true,"标题结构":true,"合规无隐患":true},'
      + '"评分":{"流量潜力":n,"账号匹配":n,"差异化":n,"时效性":n,"变现潜力":n,"制作成本":n,"合规风险":n},"理由":"..."}。只输出JSON。';

    let lastErr = '';
    for (let attempt = 0; attempt < 4; attempt++) {
      const useSimple = attempt >= 2;
      try {
        const raw = await this.ai.text(
          'topic_analysis',
          useSimple ? SIMPLE_SYSTEM : EVAL_SYSTEM,
          useSimple ? `热点：${title}` : user,
          { max_tokens: 1200, thinking: false }
        );
        if (!String(raw || '').trim()) {
          lastErr = 'AI 返回空正文';
          continue;
        }
        return { parsed: this._parseJson(raw), error: '' };
      } catch (e) { lastErr = e.message; }
    }
    return { parsed: null, error: lastErr };
  }

  /**
   * 事实归一化：把 AI 给的 6 项事实统一成 boolean。
   *
   * ⚠️ **必须精确匹配键名，不许模糊匹配前缀**（2026-12-08 踩的坑）：
   * 曾用 `k.includes(cn.slice(0, 2))` 做容错，结果「时效窗口」的 2 字前缀「时效」
   * 先匹配到了别的键，5 条完全不同的选题归一化后**事实一模一样、pos 全是 0.63**。
   * 最坏的是它不报错、输出看着很稳定，让人误以为「模型判断一致」——
   * 实际是容错逻辑把数据全串了。容错宁可不要，也不要在这种地方容错。
   *
   * 键认不出就当 false：少算一项只是分数偏低（保守），多算会把平庸题抬上来。
   */
  _normalizeFacts(raw) {
    const obj = raw && typeof raw === 'object' ? raw : {};
    const out = {};
    const truthy = (v) => v === true || v === 'true' || v === 1 || v === '是' || v === '有';
    POSITION_SIGNALS.forEach((sig) => {
      // 只认两个精确键：英文 key 与 sig.field（**不是 label 切出来的**，见 score-spec 注释）
      let v = obj[sig.key];
      if (v == null) v = obj[sig.field];
      out[sig.key] = truthy(v);
    });
    return out;
  }

  /**
   * 档位归一化：模型会写「高价值」「高价值档」「high」「高」等各种花样。
   * 认不出就回 null（→ mergeCalls 当无效评分处理，走保守路径），**不猜**。
   */
  _normalizeTier(raw) {
    const t = String(raw || '').trim();
    if (!t) return null;
    // 先按 id 直接匹配
    const ids = ['breakthrough', 'high', 'interesting', 'low', 'noise'];
    if (ids.includes(t.toLowerCase())) return t.toLowerCase();
    // 再按中文标签 / 常见别名匹配
    const map = {
      突破: 'breakthrough', 突破级: 'breakthrough', 爆款: 'breakthrough', 顶级: 'breakthrough',
      高价值: 'high', 高价值档: 'high', 高: 'high', 优质: 'high', 值得做: 'high',
      有意思: 'interesting', 有兴趣: 'interesting', 中等: 'interesting', 一般: 'interesting', 可改: 'interesting',
      低优先: 'low', 低: 'low', 低价值: 'low', 较弱: 'low',
      噪音: 'noise', 噪声: 'noise', 无关: 'noise', 不做: 'noise',
    };
    // 长的先匹配：否则「高价值」会先命中「高」
    const keys = Object.keys(map).sort((a, b) => b.length - a.length);
    for (const k of keys) {
      if (t.includes(k)) return map[k];
    }
    return null;
  }

  /** 同义字段名 → 标准七维（模型经常不按提示词原名输出） */
  _scoreAlias() {
    return {
      流量潜力: ['流量潜力', '话题热度', '热度', '流量', '传播潜力'],
      账号匹配: ['账号匹配', '受众匹配度', '受众匹配', '匹配度', '账号契合'],
      差异化: ['差异化', '内容创新性', '创新性', '独特性'],
      时效性: ['时效性', '时效'],
      变现潜力: ['变现潜力', '变现', '商业化潜力'],
      制作成本: ['制作成本', '制作难度', '成本', '制作门槛'],
      合规风险: ['合规风险', '合规', '安全性', '合规安全'],
    };
  }

  _normalizeScores(obj) {
    if (!obj || typeof obj !== 'object') obj = {};
    const alias = this._scoreAlias();
    const out = {};
    for (const [std, names] of Object.entries(alias)) {
      let v = NaN;
      for (const n of names) {
        if (obj[n] != null) { v = Number(obj[n]); break; }
      }
      // 制作成本/制作难度：模型给的是「难度高分」= 成本高，需要反转
      if ((std === '制作成本') && Number.isFinite(v) && /难度|成本/.test(Object.keys(obj).find((k) => names.includes(k)) || '')) {
        v = 11 - v;
      }
      out[std] = Number.isFinite(v) ? Math.max(1, Math.min(10, Math.round(v))) : 5;
    }
    return out;
  }

  _weightedTotal(scores) {
    const sum = Object.entries(WEIGHTS).reduce((s, [k, w]) => s + (scores[k] || 5) * w, 0);
    return Number(sum.toFixed(2));
  }

  _slug(s) {
    return String(s || '').replace(/[^\w\u4e00-\u9fa5]+/g, '_').replace(/^_+|_+$/g, '');
  }
}

/** 便捷工厂 */
export function createTopicService(opts) {
  return new TopicService(opts);
}
