/**
 * AI 选题策划服务（吸收 Easel skill-topic-evaluator + content-matrix）
 *
 * 复用已有热点数据（trends 表）+ NIM，做三件事：
 *   1. evaluateTrends()    把新采集的热点按七维打分，产出「做/不做/改方向」建议 → 写 topics 表
 *   2. buildMatrix()       账号内容支柱 × 内容格式生成选题矩阵（蓝海/红海标注）
 *   3. analyzeCompetitors() 拆爆款规律 + 内容缺口（基于已有热点/内容数据）
 *
 * 七维评分（Easel 的 topic-evaluator）：
 *   流量潜力 / 账号匹配 / 差异化 / 时效性 / 变现潜力 / 制作成本 / 合规风险
 *   每维 1-10 分，加权总分；决策阈值：≥7 做，5-7 改方向，<5 不做。
 *
 * 数据落在飞书 topics 表：
 *   - 现有字段：trend_score / account_fit_score / risk_score / priority / decision / status
 *   - 七维明细存 topic_angle（JSON 字符串，飞书文本字段，中文键）
 * 选题由 AI 产出但「decision=通过」仍需人工确认——不自动进入内容生产。
 */

import { list, create, update, F, where, encSelect, encNumber, encDatetime } from '../../adapters/feishu/records.mjs';
import { createGateway } from '../ai-gateway.mjs';
import { classify, titleOverlap, subjectLabel } from './cluster.mjs';

const DECISION_THRESHOLD = { do: 7, redirect: 5 };

/** 七维权重（总分 10） */
const WEIGHTS = {
  流量潜力: 0.2, 账号匹配: 0.2, 差异化: 0.15, 时效性: 0.1,
  变现潜力: 0.1, 制作成本: 0.15, 合规风险: 0.1,
};

const BUDGET_MSG = '\u672c\u8f6e\u8bc4\u4f30\u9884\u7b97\u5df2\u7528\u5b8c\uff1b\u5269\u4f59\u70ed\u70b9\u987a\u5ef6\u5230\u4e0b\u4e00\u8f6e';
const EVAL_SYSTEM = `你是资深自媒体选题策划。对给定热点按七个维度打分（1-10分），输出严格 JSON：
{
  "选题标题": "具体的选题标题（不是热点原文）",
  "切入角度": "差异化切入角度",
  "目标人群": "...",
  "人群痛点": "...",
  "内容价值": "...",
  "评分": {"流量潜力":n,"账号匹配":n,"差异化":n,"时效性":n,"变现潜力":n,"制作成本":n,"合规风险":n},
  "决策": "做|改方向|不做",
  "理由": "一句话理由"
}
评分说明：制作成本分越高表示成本越低、越省事；合规风险分越高表示越安全。
制作成本锚点：10=纯文字排版，本地零成本；7=一张 AI 底图加文字；5=需要真实素材截图并人工整理；2=多图精修加动效、逐张调。
合规风险锚点：10=纯干货无敏感；7=有争议观点但可控；5=涉及品牌或平台负面；2=涉名人隐私、医疗法律断言、财经荐股。
不要输出 JSON 之外的文字。`;

const MATRIX_SYSTEM = `你是内容策略专家。基于账号定位和已有选题，生成「内容支柱 × 内容格式」选题矩阵。
输出严格 JSON：{"矩阵":[{"支柱":"...","格式":"图文|短视频|海报|信息图","选题":"...","蓝海程度":"高|中|低","理由":"..."}]}
不要输出 JSON 之外的文字。`;

const COMPETITOR_SYSTEM = `你是内容分析师。基于给定的热点标题列表和自有内容列表，分析爆款规律与内容缺口。
输出严格 JSON：{"爆款规律":["..."],"内容缺口":["..."],"差异化机会":["..."],"建议选题":["..."]}
不要输出 JSON 之外的文字。`;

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
   * 对热点做七维打分，产出选题写入 topics 表。
   * @param {object} [opts] { limit, accountId, minScore, dryRun }
   * @returns {Promise<object>} { evaluated, created, skipped, topics }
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

    const results = [];
    let created = 0, skipped = 0;

    for (const trend of trends) {
      if (Date.now() - startedAt > budgetMs) {
        results.push({ deferred: true, reason: BUDGET_MSG });
        break;
      }
      const title = String(trend.title || '');
      if (!title) { skipped++; continue; }
      // 撞车检测（吸收 Beav）：精确撞车直接跳过；语义疑似撞车标记进选题
      const exactHit = existingTitles.has(title);
      const dup = exactHit ? { exact: true } : await this._closestTitle(title, existing.map((t) => String(t.topic_title || '')));
      if (exactHit) { skipped++; results.push({ trend: title, skipped: true, reason: '与已有选题精确撞车' }); continue; }

      const user = [
        `热点标题：${title}`,
        `来源平台：${Array.isArray(trend.platform) ? trend.platform[0] : trend.platform || ''}`,
        `热度：${trend.heat_score || ''}`,
        `摘要：${trend.summary || ''}`,
        style ? `账号定位：${style.brand_positioning || ''}\n目标人群：${style.target_audience || ''}\n语气：${style.tone || ''}` : '',
      ].filter(Boolean).join('\n');

      let parsed = null;
      let lastErr = '';
      let emptyCount = 0;
      // NIM 偶发返回空字符串（内容安全/波动）；先用完整提示词，再降级到精简提示词重试
      const SIMPLE_SYSTEM = '输出一个 JSON：{"选题标题":"...","评分":{"流量潜力":n,"账号匹配":n,"差异化":n,"时效性":n,"变现潜力":n,"制作成本":n,"合规风险":n},"决策":"做|改方向|不做","理由":"..."}。各维度1-10分，只输出JSON。';
      const simpleUser = `热点：${title}`;
      for (let attempt = 0; attempt < 4 && !parsed; attempt++) {
        const useSimple = attempt >= 2;
        try {
          const raw = await this.ai.text(
            'topic_analysis',
            useSimple ? SIMPLE_SYSTEM : EVAL_SYSTEM,
            useSimple ? simpleUser : user,
            // max_tokens 含「思考」开销，但现在思考默认是关的（见 adapters/llm/client.mjs）：
            // 实测同一条打分 9.4s -> 1.6s、1333 token -> 40 token，
            // 且不再出现"思考吃完预算、正文被 finish=length 截断成空串"。
            // 关思考后正文只需 200 左右，给 1200 已是四倍余量；
            // 原来那个 4000 是老模型思考链 1300 token 时的补丁，现在纯属白留。
            // thinking:true 可临时开回思考（复盘分析这类要推理的任务再用）。
            { max_tokens: 1200, thinking: false }
          );
          if (!String(raw || '').trim()) {
            // 空正文在关思考后不该出现。真出现了说明不是预算问题，
            // 而是上游内容安全拦截或短时故障 —— 重试同一提示词没有意义，
            // 但换个"精简版"提示词还有救，所以这里只记数、不 break。
            emptyCount++;
            lastErr = 'AI 返回空正文';
            continue;
          }
          parsed = this._parseJson(raw);
        } catch (e) { lastErr = e.message; }
      }
      if (!parsed) {
        results.push({ trend: title, error: lastErr || 'AI 未返回可解析结果', empty: emptyCount });
        continue;
      }

      const scores = this._normalizeScores(parsed['评分'] || {});
      const total = this._weightedTotal(scores);
      const rawDecision = String(parsed['决策'] || '').trim();
      const decision = total >= DECISION_THRESHOLD.do ? '做'
        : total >= DECISION_THRESHOLD.redirect ? '改方向' : '不做';

      if (total < minScore || decision === '不做') {
        skipped++;
        // 标记热点为已忽略，避免下次重复评估
        if (!dryRun) {
          try { await update('trends', trend._record_id, { trend_status: encSelect('已忽略') }); } catch { /* 忽略 */ }
        }
        results.push({ trend: title, total, decision, skipped: true });
        continue;
      }

      const topicId = `t_${Date.now()}_${this._slug(title).slice(0, 20)}`;
      const topicTitle = String(parsed['选题标题'] || title).slice(0, 120);
      const fields = {
        topic_id: topicId,
        trend_ids: encSelect([String(trend.trend_id || '')]),
        account_id: accountId || style?.account_id || '',
        topic_title: topicTitle,
        // 七维明细存 topic_angle（文本字段），中文键，飞书里直接可读
        topic_angle: JSON.stringify({
          七维评分: scores,
          加权总分: total,
          决策: decision,
          理由: parsed['理由'] || '',
          原决策: rawDecision,
          // 撞车检测（吸收 Beav）：语义疑似撞车时标注，不自动不发，给人决策
          撞车提醒: dup?.similar ? `疑似与「${dup.hit}」相似（${dup.score}），建议差异化角度或跳过` : '',
        }, null, 0),
        target_audience: String(parsed['目标人群'] || ''),
        audience_pain: String(parsed['人群痛点'] || ''),
        content_value: String(parsed['内容价值'] || ''),
        trend_score: encNumber(scores['流量潜力'] || 0),
        account_fit_score: encNumber(scores['账号匹配'] || 0),
        risk_score: encNumber(scores['合规风险'] || 0),
        priority: encSelect(total >= 8 ? '高' : total >= 6 ? '中' : '低'),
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
      existingTitles.add(topicTitle);
      results.push({ trend: title, topic_id: topicId, topic_title: topicTitle, total, decision, scores });
    }

    // evaluated 数的是「AI 真的评过」的条数，不能用 created + skipped：
    // 那两个都只在 !dryRun 时自增，dry-run 跑一遍会报「已评 0」，
    // 而实际每条都稳稳出分了 —— 这个 0 曾让我误判成关思考把流程弄断。
    const evaluated = results.filter((r) => !r.error && !r.deferred).length;
    return { evaluated, fetched: trends.length, created, skipped, topics: results };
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
