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

const DECISION_THRESHOLD = { do: 7, redirect: 5 };

/** 七维权重（总分 10） */
const WEIGHTS = {
  流量潜力: 0.2, 账号匹配: 0.2, 差异化: 0.15, 时效性: 0.1,
  变现潜力: 0.1, 制作成本: 0.15, 合规风险: 0.1,
};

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
评分说明：制作成本分越高表示成本越低；合规风险分越高表示越安全。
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
   * 取未处理的热点（trend_status=新采集）。
   *
   * 按 heat_score 降序取 —— 早先是 list 不带 sort，拿的是表的物理顺序，
   * 等于「谁先入库谁被评估」。但采集每轮都会写入几百条，排在后面的热点
   * 永远轮不到（评估吞吐只有每小时 8 条），于是出现「明明有爆点热点，
   * AI 却天天在评第 40 名的长尾」。改成按热度取，保证每小时这 8 个名额
   * 落在当前最热的那批上。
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
   *     topics?: array  只检查给定选题数组（默认检查全部 topics 表里的待分析选题）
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

  /** 标题语义相似度（0-1）：中文按 2-gram 字符交集，兼顾同义字面差异 */
  _titleSimilarity(a, b) {
    const ta = String(a || '').replace(/[\s，。！？、,.!?]/g, '');
    const tb = String(b || '').replace(/[\s，。！？、,.!?]/g, '');
    if (!ta || !tb) return 0;
    if (ta === tb) return 1;
    const grams = (s) => { const g = new Set(); for (let i = 0; i < s.length - 1; i++) g.add(s.slice(i, i + 2)); return g; };
    const ga = grams(ta), gb = grams(tb);
    if (!ga.size || !gb.size) return 0;
    let inter = 0;
    for (const x of ga) if (gb.has(x)) inter++;
    return inter / Math.max(ga.size, gb.size);
  }

  /** 找与目标标题最相似的历史标题（语义撞车；阈值 0.55） */
  async _closestTitle(title, memory) {
    let best = null, bestScore = 0;
    for (const m of memory) {
      const s = this._titleSimilarity(title, m);
      if (s > bestScore) { bestScore = s; best = m; }
    }
    return bestScore >= 0.55 ? { similar: true, hit: best, score: Math.round(bestScore * 100) / 100 } : null;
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
    const { limit = 20, accountId = '', minScore = 5, dryRun = false } = opts;
    const trends = await this.getNewTrends(limit);
    if (!trends.length) return { evaluated: 0, created: 0, skipped: 0, topics: [], note: '没有新采集的热点' };

    const styles = await this.getStyles();
    const style = accountId ? styles.find((s) => s.account_id === accountId) : styles[0];
    const existing = await this.getAllTopics();
    const existingTitles = new Set(existing.map((t) => String(t.topic_title || '')));

    const results = [];
    let created = 0, skipped = 0;

    // 跨平台共现索引：同一话题若多个平台同时在榜，说明是全网级事件而非某平台
    // 小众梗，破圈概率显著更高 —— 这是「流量潜力」维度该吃进去的信号。
    // 只在内存里算，不改表结构：一次 list 拿回近期全量，按归一化标题聚类。
    // 拿不到就降级成空索引（不影响评估，只是不加分）。
    let cooccurIndex = new Map();
    try {
      cooccurIndex = await this._buildCooccurIndex();
    } catch { /* 索引失败不阻断选题 */ }

    for (const trend of trends) {
      const title = String(trend.title || '');
      if (!title) { skipped++; continue; }
      // 撞车检测（吸收 Beav）：精确撞车直接跳过；语义疑似撞车标记进选题
      const exactHit = existingTitles.has(title);
      const dup = exactHit ? { exact: true } : await this._closestTitle(title, existing.map((t) => String(t.topic_title || '')));
      if (exactHit) { skipped++; results.push({ trend: title, skipped: true, reason: '与已有选题精确撞车' }); continue; }

      const hits = cooccurIndex.get(this._titleKey(title)) || [];
      const crossHint = hits.length >= 2
        ? `跨平台共现：同一话题同时出现在 ${hits.join('、')}（共 ${hits.length} 个平台）——这是全网级事件，流量潜力可往上打，但注意同质内容也更多，差异化要给足`
        : '';

      const user = [
        `热点标题：${title}`,
        `来源平台：${Array.isArray(trend.platform) ? trend.platform[0] : trend.platform || ''}`,
        `热度：${trend.heat_score || ''}`,
        `摘要：${trend.summary || ''}`,
        crossHint,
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
            // max_tokens 必须含「思考」开销：当前文本模型是 reasoning 模型，
            // 实测单次 reasoning_tokens 就有 742-926。原来精简版给 800，
            // 思考就吃光预算、正文被 finish=length 截断成空串，于是这里
            // 4 次重试全部白跑（这正是 topic-plan 每条要 30-50 秒的真凶）。
            // 精简版 2500 = 思考约 900 + 正文约 400，留足余量；完整版 4000。
            { max_tokens: useSimple ? 2500 : 4000 }
          );
          if (!String(raw || '').trim()) {
            // 空正文不是「格式问题」，是模型把预算烧在思考上还没写正文就被截断。
            // 这种情况重试同一个预算毫无意义，记下来让它显形。
            emptyCount++;
            lastErr = 'AI 返回空正文（多为 max_tokens 被思考耗尽），已跳过重试';
            break;
          }
          parsed = this._parseJson(raw);
        } catch (e) { lastErr = e.message; }
      }
      if (!parsed) {
        results.push({ trend: title, error: lastErr || 'AI 未返回可解析结果', empty: emptyCount });
        continue;
      }

      const scores = this._normalizeScores(parsed['评分'] || {});
      // 跨平台共现加分：只在「流量潜力」这一维加，且封顶 10；
      // 其余六维（尤其账号匹配/合规风险）不动，避免全网级八卦
      // 因为「大家都热」而被误判成适合本账号的选题。
      const cooccur = this._applyCooccurBoost(scores, hits);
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
          // 跨平台共现：命中时留下一行，方便复盘「加分有没有道理」。
          // 空串表示该热点只有一个平台在榜，未加分。
          共现加分: cooccur?.note || '',
        }, null, 0),
        target_audience: String(parsed['目标人群'] || ''),
        audience_pain: String(parsed['人群痛点'] || ''),
        content_value: String(parsed['内容价值'] || ''),
        trend_score: encNumber(scores['流量潜力'] || 0),
        account_fit_score: encNumber(scores['账号匹配'] || 0),
        risk_score: encNumber(scores['合规风险'] || 0),
        priority: encSelect(total >= 8 ? '高' : total >= 6 ? '中' : '低'),
        decision: encSelect('待决策'),   // AI 只建议，人工确认
        status: encSelect('待分析'),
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

    return { evaluated: trends.length, created, skipped, topics: results };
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

    const raw = await this.ai.text('topic_analysis', MATRIX_SYSTEM, user, { max_tokens: 4000 });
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
          status: encSelect('待分析'),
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
          { max_tokens: attempt < 2 ? 4000 : 2800 }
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
        status: encSelect('待分析'),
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
    // 找第一个 { 到最后一个 }（容忍前后有解释文字）
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start < 0 || end <= start) throw new Error('AI 输出没有 JSON');
    const json = text.slice(start, end + 1);
    try { return JSON.parse(json); }
    catch (e) {
      try { return JSON.parse(json.replace(/,\s*([}\]])/g, '$1')); }
      catch { throw new Error('AI 输出 JSON 解析失败：' + e.message); }
    }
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

  /**
   * 标题归一化键：用于跨平台「同一件事」聚类。
   * 去掉空白、标点、emoji 和常见修饰前缀，转小写。
   * 不用向量、不调模型 —— 宁可漏合并，也不要错合并两条无关热点。
   */
  _titleKey(title) {
    return String(title || '')
      .replace(/[\s\u3000]+/g, '')
      .replace(/[#【】\[\]（）()「」《》""''"'!！?？,，。.、:：;；|~～\-—+*&/\\]/g, '')
      .toLowerCase();
  }

  /**
   * 构建「跨平台共现」索引：归一化标题 → 出现在哪些平台。
   *
   * 只认「完全归一化后相同」的标题，不做模糊匹配 —— 模糊匹配会把
   * 「小米汽车发布会」和「小米汽车降价」误判成同一件事semantic，
   * 进而给出错误的流量加分。宁可保守。
   *
   * 平台数 >= 2 才有意义，1 个平台的不放进索引（省内存）。
   */
  async _buildCooccurIndex() {
    const index = new Map();
    // 只扫「新采集」和「已分析」两态：已忽略的老热点没必要参与共现
    const rows = await list('trends', { all: true, limit: 2000 });
    for (const r of rows) {
      const key = this._titleKey(r.title);
      if (!key) continue;
      const st = Array.isArray(r.trend_status) ? r.trend_status[0] : r.trend_status;
      if (st === '已忽略') continue;
      const p = Array.isArray(r.platform) ? r.platform[0] : r.platform;
      if (!p) continue;
      if (!index.has(key)) index.set(key, new Set());
      index.get(key).add(String(p));
    }
    const out = new Map();
    for (const [k, set] of index) {
      if (set.size >= 2) out.set(k, [...set].sort());
    }
    return out;
  }

  /**
   * 共现加分：把「同话题在几个平台同时在榜」折算成流量潜力的增量。
   *
   * 口径（确定性规则，不依赖模型是否听话）：
   *   2 个平台 → +0.5
   *   3 个平台 → +1
   *   4 个平台及以上 → +1.5
   * 上限锁 10 分（评分量表本来就是 1-10）。
   *
   * @returns {{score:number, delta:number, platforms:string[], note:string}}
   */
  _applyCooccurBoost(scores, hits) {
    const platforms = Array.isArray(hits) ? hits : [];
    const n = platforms.length;
    const delta = n >= 4 ? 1.5 : n === 3 ? 1 : n === 2 ? 0.5 : 0;
    if (!delta) return { score: scores['流量潜力'], delta: 0, platforms, note: '' };
    const before = Number(scores['流量潜力'] || 5);
    const after = Math.min(10, Math.round((before + delta) * 10) / 10);
    scores['流量潜力'] = after;
    return {
      score: after,
      delta,
      platforms,
      note: `跨平台共现 +${delta}（${platforms.join('、')}，${before} → ${after}）`,
    };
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
