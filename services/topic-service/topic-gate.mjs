/**
 * AI 自动审核：决定一条选题是「自动通过」「自动放弃」还是「必须人看」。
 *
 * 背景（2026-12-11 用户定档：严格档）：
 *   原来人审是唯一闸门，结果 167 条选题全卡在「待决策」，一条都没过 ——
 *   不是人不愿意审，是逐条看 38 条以上谁都不干。自动化在这里断了。
 *
 *   用户问的原话是「拦截的放弃，其余的有没有标准，符合标准的通过，还是直接通过」。
 *   这问的是两件事：**有没有标准**，以及**标准之外要不要兜底**。
 *
 * 为什么不能「拦截之外直接通过」（实测反证，这是本文件存在的全部理由）：
 *   拿库里 38 条待决策真跑一遍，只保留现有题材黑名单，其余 35 条直接放行，
 *   里面躺着这些：
 *     8.90 黄仁勋年薪降至1美元              薪资八卦，无可复用操作
 *     8.90 Slimbook 发布第 3 代 EVO 笔记本    硬件发布，手上没这台机器
 *     8.90 大公司怎么用 Mac（Apple at Work）  AI 自己写「账号没有内部渠道」
 *     8.45 英伟达第三财季营收1158.44亿美元    财报数字，必然滑向投资视角
 *     8.41 派早报：Google 发布 Nano Banana 3  资讯流水账
 *     7.86 2026 年，你见过最离谱的学术造假    知乎提问，原贴没答案
 *   分数全在 7.8 以上，最高 8.9 —— **任何单一分数门槛都会放它们过去**。
 *   这是第二次实测同一结论（第一次是 8.90 的「中央经济工作会议在北京举行」）。
 *
 * 设计原则：确定性优先（AWS Bedrock 护栏规范）
 *   「越能确定表达的规则，越应该优先用确定性代码」
 *   「推荐顺序：确定性校验 → 分类器 → LLM 语义评审 → 人工审批」
 *
 *   本文件全部 8 道闸门里，**前 8 道一道模型都不调**。理由不是省钱，是**可解释**：
 *   自动通过意味着内容会被真的生产出来、真的推到发布页。这个决定必须能一句话说清
 *   「为什么放行」，且同一输入永远同一输出。模型给的「可做度 1.0」做不到这一点 ——
 *   实测它会一边给 8.2 分一边在理由里写「不涉及收益承诺」，而标题就明写着「月入过万」。
 *
 * 三档结论的不对称代价（决定了默认值往哪边偏）：
 *   误放行  = 一条垃圾内容被生产出来，占掉发布配额，人还得在发布页否决 → 看得见，烦
 *   误拦截  = 一条好选题没人看见，永久躺在库里                             → 看不见，亏
 *   所以**拦截要保守**（只拦确定性规则能证明的），**放行要严格**（必须逐条自证）。
 *   落在中间的统统给「必须人看」—— 这是这套设计里唯一安全的方向。
 */

import { checkTopicRules } from './topic-rules.mjs';

/** 热点判据的四个键，顺序与 HOTSPOT_SIGNALS 保持一致 */
var HOTSPOT_KEYS = ['real', 'audience', 'lane', 'window'];

/**
 * 「独家自证」：切入角度/理由里必须出现第一人称实操。
 *
 * 这是第 8 道闸门，也是这套标准里唯一不是「否决式」的闸门 ——
 * 前面七道全在回答「这件事能不能做」，而「能不能做」和「该不该由我们做」是两个问题。
 *
 * 实测这道闸门立刻筛掉 8 条（全部 7.8~8.9 分）：
 *   · 大公司用 Mac（Apple at Work）  —— AI 原话「账号没有内部 Apple at Work 渠道，无法提供」
 *   · Slimbook EVO 3 代笔记本        —— AI 原话「公开信息整理，无独家优势」
 *   · 一键二创 Anthropic Explore     —— AI 原话「公开信息整理，无独家优势」
 *   · 用 Midjourney 做《陆判》动画    —— AI 原话「需确认是创作者本人跑通过的可复现流程」
 *   · LibGen 诉状披露                —— AI 原话「公开信息整理，无独家优势」
 * 共同点：AI 在「切入角度」里**自己承认做不了**，但仍然给了 8.5+ 的分。
 * 模型的自评分和它的自知之明是两套东西 —— 所以要把它的自知之明当判据，把分数当噪声。
 *
 * ⚠️ 正向判据为什么不用「检查有没有『公开信息整理』这类词」的反向写法：
 *    反向写会漏掉「AI 没写免责声明但也没有实操」的情况（实测就有：
 *    黄仁勋年薪、Anthropic announces Explore 两条都没写免责，也同样没有实操）。
 *    正向要求「必须出现我亲自/实测/跑通」才是穷尽的 —— 因为**没写就是没做**。
 */
var OWN_HANDS_ON = /(我|账号主|本人|笔者).{0,10}(亲自|亲手|实测|亲测|跑通|跑过|试了|用了|做了|踩坑|踩过|复盘|拆解|重做|动手|上手|测了)|(亲手|实测|亲测|跑通了?|跑过)/;

/**
 * 「AI 自己承认做不了」：反向判据，与上面的正向判据是**并列的两道**，不是二选一。
 *
 * 为什么正向判据不够（2026-12-11 实测抓到的漏网，这是本文件里最难发现的一个）：
 *   Slimbook EVO 3 代那条的切入角度原文是：
 *     「公开信息整理，无独家优势，但可基于 AMD 锐龙 AI 9 HX 470 的 NPU 算力，做本地 AI 模型跑通测试」
 *   正向正则 `跑通` 命中 → 判为「有独家自证」→ 自动通过。
 *   但这条的真实含义是「**我打算去跑**」，不是「**我已经跑过**」——
 *   一个「但可…」把开场就承认的「无独家优势」翻成了看似有实操。
 *
 *   这就是**弱否定无效**在判据上的表现：AI 写「无独家优势」是真的，
 *   但后面补一个意向句，正向关键词就把它盖住了。
 *   光靠「有没有出现动作词」判不出「动作是否已经发生」——
 *   所以必须让反向声明**一票否决**，不管后面写了什么。
 *
 * 为什么两条都要留，不能只留反向：
 *   只留反向会漏「AI 没写免责声明、也没有实操」的题（实测真有：
 *   「黄仁勋年薪降至1美元」「Anthropic announces Explore」两条都没写免责）。
 *   正向负责「必须有」，反向负责「有也不算」。
 */
var SELF_DISQUALIFY = /无独家优势|没有.{0,8}渠道|无法提供|无法获取|公开信息整理|仅?公开信息|不站队|需确认是|待实际测试|前提是|尚未(测试|跑通|验证)/;

/**
 * 单轮自动通过的配额。
 *
 * 为什么必须有（不是因为标准不够严，而是因为标准永远不可能严到 100%）：
 *   一次评 30 条，理论上可能 30 条全过；但一天发不了 3 条。
 *   配额把「过关」变成「过关 + 按分排序取前 N」，
 *   于是即使标准有漏，实际产出量也是有界的、可预期的。
 *   这是兜底层，不是主要手段 —— 主要手段仍是那 8 道闸门。
 */
var DEFAULT_AUTO_PASS_QUOTA = 3;

/**
 * 判定一条已有选题。
 *
 * @param {object} topic 飞书 topics 表的一条记录（已解码）
 * @param {object} [opts] { quota, autoPassUsed }
 * @returns {{
 *   decision: 'auto_pass'|'auto_reject'|'human',
 *   gate: string,        // 命中的闸门 id，给日志和飞书备注用
 *   reason: string,      // 一句话人话理由
 *   score: number,
 * }}
 */
export function judgeTopic(topic, opts) {
  var o = opts || {};
  var t = topic || {};
  var one = function (v) { return Array.isArray(v) ? v[0] : v; };
  var title = String(t.topic_title || '');
  var angle = parseAngle(t.topic_angle);
  var score = Number(t.trend_score);

  // ===== 闸门 0：题材黑名单（确定性，命中即放弃）=====
  //
  // 两条标题都要过：改写后的标题 和 热点原文。
  // 只看改写后的会漏 —— 改写会把「中央经济工作会议在北京举行」包装成
  // 「AI 视角看会议关键词」，触发词被稀释掉；而热点原文是事实本体，跑不掉。
  var rawTitle = String(angle['热点原文'] || '');
  var r1 = checkTopicRules(title);
  var r2 = rawTitle ? checkTopicRules(rawTitle) : { blocked: false, matched: [], detected: [], noted: [] };
  var blockHit = r1.matched.concat(r2.matched).filter(function (v, i, a) {
    return a.findIndex(function (x) { return x.id === v.id; }) === i;
  });
  if (blockHit.length) {
    return {
      decision: 'auto_reject',
      gate: 'topic_rules',
      reason: '题材禁区：' + blockHit.map(function (m) { return m.label; }).join('、')
        + (blockHit[0].why ? '（' + blockHit[0].why + '）' : ''),
      score: score,
    };
  }

  // note 类：只留痕，**不影响结论**（2026-12-11 用户明确要求放开收益数字）。
  // 放在这里算好，最后随 auto_pass 一起返回 —— 不参与任何 return 分支。
  // 为什么不是 detect：detect 会打断自动通过，而收益数字本身不该挡题。
  // 为什么不是彻底删掉：发布前要核对正文有没有对应的真实依据，留一笔线索。
  var noted = r1.noted.concat(r2.noted).filter(function (v, i, a) {
    return a.findIndex(function (x) { return x.id === v.id; }) === i;
  });

  // ===== 闸门 1：detect 类命中 → 人可以看，但不能自动过 =====
  //
  // 「医疗/荐股/政策法规」这三类不是天生有害（见 topic-rules.mjs 的长注释），
  // 所以不拦；但它们最容易写成越界内容，必须有人看一眼。
  var detHit = r1.detected.concat(r2.detected).filter(function (v, i, a) {
    return a.findIndex(function (x) { return x.id === v.id; }) === i;
  });
  if (detHit.length) {
    return {
      decision: 'human',
      gate: 'detect',
      reason: '需人工确认边界：' + detHit.map(function (m) { return m.label; }).join('、'),
      score: score,
    };
  }

  // ===== 闸门 2：判据缺失（老口径数据）→ 必须人看 =====
  //
  // 12-09 那批 17 条是七维评分时代的产物，topic_angle 里没有「热点判据」四项，
  // 也没有「评分稳定」。这类记录**没法判**，不是「判了不合格」。
  // 混为一谈会造成两种错：当通过 → 用旧口径的东西冒充新标准；
  // 当放弃 → 白白丢掉 17 条可能还行的题。所以单列一档交人。
  var flags = angle['热点判据'];
  var hasFlags = flags && HOTSPOT_KEYS.some(function (k) { return flags[k] !== undefined; });
  if (!hasFlags) {
    return {
      decision: 'human',
      gate: 'no_flags',
      reason: '缺少热点判据（12-09 旧口径记录），无法按现行标准判断',
      score: score,
    };
  }

  // ===== 闸门 3：判据未全立 → 必须人看 =====
  var missing = HOTSPOT_KEYS.filter(function (k) { return flags[k] !== true; });
  if (missing.length) {
    var labelOf = { real: '事件真实', audience: '人群关切', lane: '赛道相关', window: '时效在场' };
    return {
      decision: 'human',
      gate: 'flags_incomplete',
      reason: '热点判据未全立：' + missing.map(function (k) { return labelOf[k] || k; }).join('、'),
      score: score,
    };
  }

  // ===== 闸门 4：两评不一致 → 必须人看 =====
  //
  // 双评的意义是「模型自己拿不准就别自己定」。合并逻辑已经取保守值，
  // 但 stable=false 说明两次判断跨了 ≥2 档，这类题的分数不可信。
  if (angle['评分稳定'] !== true) {
    return {
      decision: 'human',
      gate: 'unstable',
      reason: '两次评分不一致（模型自己拿不准），分数不可信',
      score: score,
    };
  }

  // ===== 闸门 5：疑似撞车 → 必须人看 =====
  if (angle['撞车提醒']) {
    return {
      decision: 'human',
      gate: 'duplicate',
      reason: String(angle['撞车提醒']),
      score: score,
    };
  }

  // ===== 闸门 6a：AI 自己承认做不了 → 必须人看 =====
  //
  // 必须放在正向判据**之前**：一旦先过正向，「公开信息整理，无独家优势，
  // 但可基于…做跑通测试」这种句式就会被 `跑通` 命中而放行（实测就是这么漏的）。
  var selfProof = String(angle['切入角度'] || '') + ' ' + String(angle['理由'] || '');
  var disq = selfProof.match(SELF_DISQUALIFY);
  if (disq) {
    return {
      decision: 'human',
      gate: 'self_disqualified',
      reason: '切入角度里 AI 自己承认做不了：「' + disq[0] + '」',
      score: score,
    };
  }

  // ===== 闸门 6b：无独家自证 → 必须人看 =====
  if (!OWN_HANDS_ON.test(selfProof)) {
    return {
      decision: 'human',
      gate: 'no_own_proof',
      reason: '切入角度里没有第一人称实操（我亲自/实测/跑通/复盘），无法证明我们比别家做得出来',
      score: score,
    };
  }

  // ===== 闸门 6c：标题必须已经是中文 =====
  //
  // 2026-12-11 实测抓到的真实漏洞：上一轮自动通过 6 条，其中 3 条标题是纯英文：
  //   · Zerostack Client SDK – the Unix-like library for building agents
  //   · An Anthropic AI tried to hide its thinking in a made-up language
  //   · GitLab pushes a prompt injection to every instance
  //   全库 44 条里 6 条标题无中文，占了 14%。
  //
  //   这是个**纯程序缺陷**，不是判断标准问题：改写的提示词要求过「标题用中文」，
  //   但实测英文源（HN / Ars Technica）的标题经常原样透过 —— 走了「锚定失败退回原题」那条路
  //   （见 index.mjs 的 rewriteNote：`跑题退回原题`），而原题是英文的。
  //
  //   为什么不该自动放行而是交人：
  //   这类题素材可能真好，只是标题没过改写这一关。直接放弃会白丢；
  //   直接通过则内容环节会拿英文标题去生成中文正文，题目和正文对不上。
  //   正确处置是人在选题库改个中文标题 —— 或者干脆不产。
  if (!/[\u4e00-\u9fa5]/.test(title)) {
    return {
      decision: 'human',
      gate: 'title_not_chinese',
      reason: '标题没有中文（英文源改写失败、退回原题），需人工改成中文标题或放弃',
      score: score,
    };
  }

  // ===== 闸门 7：分数兜底（最后一道，不是第一道）=====
  //
  // ⚠️ 放在最后，不放在最前 —— 这是本文件最容易写错的地方。
  //    分数是最不可靠的信号（实测 8.9 的时政新闻排第 1），
  //    先用分数筛会把「分数低但其他都对」的好题误杀，
  //    也会把「分数高但其他都不对」的垃圾放过去。
  //    在此之前的 7 道闸门全是确定性的、可解释的；分数只在它们都过了之后当兜底。
  if (!isFinite(score) || score <= 0) {
    return { decision: 'human', gate: 'no_score', reason: '没有有效分数', score: score };
  }

  // ===== 配额：过关了，但这一轮额度用完了 =====
  var quota = Number(o.quota) > 0 ? Number(o.quota) : DEFAULT_AUTO_PASS_QUOTA;
  if (Number(o.autoPassUsed) >= quota) {
    return {
      decision: 'human',
      gate: 'quota',
      reason: '已达本轮自动通过配额 ' + quota + ' 条，这条条件达标但排在后面',
      score: score,
    };
  }

  return {
    decision: 'auto_pass',
    gate: 'pass',
    reason: '八道闸门全过：' + (angle['切入角度'] ? '切入角度含第一人称实操' : '')
      + (noted.length ? '；留痕：' + noted.map(function (m) { return m.label; }).join('、') : ''),
    score: score,
    noted: noted,
  };
}

/** 解析 topic_angle（JSON 串），坏数据不炸 */
export function parseAngle(raw) {
  if (!raw) return {};
  if (typeof raw === 'object') return raw;
  try {
    var v = JSON.parse(String(raw));
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

/**
 * 批量判定：先逐条判，再对「条件达标但超配额」的按分数排序补位。
 *
 * 为什么要两遍：单遍遍历时配额是「先到先得」，而 trends 的顺序是采集顺序，
 * 不是分数顺序。实测会出现「8.2 的占了配额，8.9 的反而被判超配额」。
 * 所以第一遍只判条件（quota 传 Infinity），第二遍按分数排序后切前 N 条。
 *
 * @param {object[]} topics
 * @param {object} [opts] { quota }
 * @returns {{auto_pass:object[], auto_reject:object[], human:object[], summary:object}}
 */
export function judgeTopics(topics, opts) {
  var o = opts || {};
  var quota = Number(o.quota) > 0 ? Number(o.quota) : DEFAULT_AUTO_PASS_QUOTA;
  var list = Array.isArray(topics) ? topics : [];

  var judged = list.map(function (t) {
    return { topic: t, verdict: judgeTopic(t, { quota: Infinity }) };
  });

  // 条件达标的按分数降序，取前 quota 条
  var passable = judged
    .filter(function (j) { return j.verdict.decision === 'auto_pass'; })
    .sort(function (a, b) { return b.verdict.score - a.verdict.score; });

  passable.forEach(function (j, i) {
    if (i >= quota) {
      j.verdict = {
        decision: 'human',
        gate: 'quota',
        reason: '已达本轮自动通过配额 ' + quota + ' 条，这条条件达标但排在后面',
        score: j.verdict.score,
      };
    }
  });

  var out = { auto_pass: [], auto_reject: [], human: [] };
  judged.forEach(function (j) {
    out[j.verdict.decision].push({ topic: j.topic, ...j.verdict });
  });

  var byGate = {};
  judged.forEach(function (j) {
    byGate[j.verdict.gate] = (byGate[j.verdict.gate] || 0) + 1;
  });

  // 有收益/省时数字留痕的条目 —— 不参与分流，只给发布前核对用
  var withNote = judged.filter(function (j) { return j.verdict.noted && j.verdict.noted.length; }).length;

  return {
    ...out,
    summary: {
      scanned: list.length,
      auto_pass: out.auto_pass.length,
      auto_reject: out.auto_reject.length,
      human: out.human.length,
      quota: quota,
      with_note: withNote,
      by_gate: byGate,
    },
  };
}

export { DEFAULT_AUTO_PASS_QUOTA, HOTSPOT_KEYS, OWN_HANDS_ON };
