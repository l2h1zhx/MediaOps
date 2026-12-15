/**
 * 运营日报服务（吸收 Beav：每天 09:00 生成运营日报和今日计划）
 *
 * 从飞书聚合出「昨天发生了什么 + 今天该干什么」：
 *   - 昨日成果：昨日新增发布数 / 播放互动增量 / 新选题 / 新热点 / 新复盘
 *   - 今日待办：到期未发任务、待审核内容、待决策选题
 *   - 选题建议：按优先级列出待决策选题 top N（供人工挑选）
 *   - 撞车提醒：新选题与历史选题的语义撞车（吸收 Beav 账号记忆）
 *
 * 输出：生成一份 Markdown 日报（写 local/reports/ 目录），CLI 可预览，也可落 reviews 表。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { list, F, where, encSelect, encDatetime, create, update, fmtDate } from '../adapters/feishu/records.mjs';
import { createTopicService } from './topic-service/index.mjs';
import { sourceMetaOf, filterByRegion, countByRegion, REGION_LABEL } from './topic-service/source-meta.mjs';
import { compareTopics } from './topic-service/score-spec.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'local', 'reports');

/** 单选字段取首值 */
const one = (v) => Array.isArray(v) ? String(v[0] || '') : String(v || '');
const day = (d) => String(d || '').slice(0, 10);

export class DailyReportService {
  /**
   * @param {object} [opts]
   * @param {string} [opts.region] 选题建议的地区筛选：'CN' | 'GLOBAL' | 'all'（默认 all 混排）
   */
  constructor(opts = {}) {
    this.ts = createTopicService();
    this.region = String(opts.region || 'all');
  }

  /** 聚合日报数据 */
  async collect() {
    const now = new Date();
    // 用本地日期（fmtDate），不能用 toISOString()（UTC 会在北京时间 00:00-08:00 差一天）
    const today = fmtDate(now);
    const yesterday = fmtDate(new Date(now.getTime() - 24 * 3600_000));

    const [calendar, contents, topics, trends, publish, metrics, reviews] = await Promise.all([
      list('content_calendar', { all: true }),
      list('contents', { all: true }),
      list('topics', { all: true }),
      list('trends', { all: true }),
      list('publish_records', { all: true }),
      list('content_metrics', { all: true }),
      list('reviews', { all: true }),
    ]);

    // 昨日成果
    const yPub = publish.filter((p) => day(p.published_at) === yesterday).length;
    const yPubToday = publish.filter((p) => day(p.published_at) === today).length;
    const yMetric = metrics.filter((m) => day(m.collected_at) === yesterday);
    const yViews = yMetric.reduce((s, m) => s + (Number(m.views) || 0), 0);
    const yInter = yMetric.reduce((s, m) => s + ['likes', 'comments', 'saves', 'shares'].reduce((a, k) => a + (Number(m[k]) || 0), 0), 0);

    // 今日待办
    const dueOverdue = calendar.filter((c) => {
      const st = one(c.status);
      return (st === '待发布' || st === '准备中') && c.scheduled_at && new Date(c.scheduled_at).getTime() < now.getTime() + 15 * 60_000;
    });
    // 待办口径（2026-12-14）：内容审核已取消（autoproduce 直接建待发布），
    // 「待审核」统计里只剩母版（永远没人审）—— 改统计日历待发布，
    // 那是人工流程里唯一真正的动作：点发布。
    const pendingPublish = calendar.filter((c) => one(c.status) === '待发布');
    const pendingDecision = topics.filter((t) => one(t.decision) === '待决策');

    // 选题建议：混排 + 三条标注（2026-12-10 调整）
    //
    // 为什么不再按 priority 排：priority 只有高/中两值（门槛 minScore=7 只放
    // high 档和 interesting 上半段进来），拿它排序等于没排。
    // 排序改为 trend_score 主序 + compareTopics 的二级信号破并列
    // （可做度 → 新鲜度 → 信源可信度），见 score-spec.compareTopics 的长注释。
    //
    // 为什么混排而不是按支柱分组：3 个支柱（AI工具/效率方法/副业实操）交叉严重，
    // 同一条选题常常同时属于工具和副业，硬分组会让它无处安放。
    // 改成混排 + 每条标注「来源地区 / 来源平台 / 信源档位」，
    // 人一眼看出「这条是微博热搜、那条是 HN 技术资讯」，自己决定要不要跨平台比
    // —— 系统不替人预设「国内优先」还是「海外优先」。
    //
    // 筛选（region）在返回前做，不写成飞书视图：视图是静态条件，
    // 建「按地区」视图等于暗示「应该分组看」，与混排理念冲突。
    const trendById = new Map(trends.map((t) => [String(t.trend_id || ''), t]));
    const allSuggestions = pendingDecision
      .map((t) => {
        const ids = Array.isArray(t.trend_ids) ? t.trend_ids : (t.trend_ids ? [t.trend_ids] : []);
        const tr = ids.length ? trendById.get(String(ids[0])) : null;
        const meta = sourceMetaOf(tr ? tr.source_id : '');
        return {
          topic_id: t.topic_id,
          title: String(t.topic_title || ''),
          priority: one(t.priority) || '中',
          score: t.trend_score || 0,
          account_fit_score: t.account_fit_score,
          published_at: tr ? tr.published_at : null,
          source_id: tr ? String(tr.source_id || '') : '',
          // ---- 三个标注 ----
          region: meta.region,                 // ① 来源地区：CN / GLOBAL / unknown
          region_label: meta.region_label,     //    给人看的「中国 / 海外 / 未归类」
          platform: meta.platform,             // ② 来源平台：微博 / HN / 少数派 …
          source_tier: meta.tier,              // ③ 信源档位：T1 / T2
          meta_known: meta.known,              //    源是否在表里登记过（false 说明要补表）
        };
      })
      .sort(compareTopics);

    const regionCount = countByRegion(allSuggestions);
    // 名次：在**全部待决策**里排，不受地区筛选影响。
    // 为什么要有这个（2026-12-11 修 priority 全「高」）：
    //   33 条待决策分数全在 7.67~8.9，即全落在「高价值」档（7.6~8.9），
    //   所以 priority 按档位映射必然全是「高」—— 这不是 bug，是分数分布的事实。
    //   但「高」看着像「有人核验过」，实际只是「AI 粗判它属于第二档」。
    //   补一个真实名次（#3/33），人一眼知道它到底在什么位置，
    //   而不是被一个只有单一取值的标签误导。名次不参与任何自动决策。
    const total = allSuggestions.length;
    allSuggestions.forEach((s, i) => { s.rank = i + 1; s.rank_total = total; });
    const suggestions = filterByRegion(allSuggestions, this.region).slice(0, 8);

    // 撞车提醒（新选题 vs 历史）
    let dupAlerts = [];
    try {
      const dup = await this.ts.checkDuplicates({ threshold: 0.6, limit: 100 });
      dupAlerts = dup.similar.map((s) => ({ title: s.title, match: s.matches[0]?.title, score: Math.round((s.matches[0]?.score || 0) * 100) }));
    } catch { /* 撞车检测失败不阻塞日报 */ }

    // 热点速览
    const hotTrends = trends.filter((t) => one(t.trend_status) === '新采集').slice(0, 5)
      .map((t) => ({ title: String(t.title || ''), heat: t.heat_score || 0 }));

    return {
      generatedAt: now.toLocaleString('zh-CN'),
      today, yesterday,
      summary: {
        yPub, yPubToday, yViews, yInter,
        newTopics: topics.filter((t) => day(t.created_at) === yesterday).length,
        newHot: hotTrends.length,
        newReviews: reviews.filter((r) => day(r.reviewed_at) === yesterday).length,
      },
      todos: {
        overdue: dueOverdue.length,
        due: dueOverdue.slice(0, 8).map((c) => ({ task_id: c.task_id, title: String(c.task_title || c.task_id || ''), at: String(c.scheduled_at || '').slice(0, 16) })),
        pendingPublish: pendingPublish.slice(0, 8).map((c) => ({ title: String(c.task_title || c.task_id || ''), at: String(c.scheduled_at || '').slice(0, 16) })),
      },
      suggestions,
      regionCount,
      regionFilter: this.region,
      dupAlerts,
      hotTrends,
    };
  }

  /** 渲染 Markdown 日报 */
  render(d) {
    const L = [];
    L.push(`# 运营日报 · ${d.today}`);
    L.push('');
    L.push(`> 生成于 ${d.generatedAt} · 数据源：飞书多维表格`);
    L.push('');
    L.push('## 📊 昨日成果（' + d.yesterday + '）');
    L.push('');
    L.push(`- 昨日发布：**${d.summary.yPub}** 篇${d.summary.yPubToday ? `（今日已发 ${d.summary.yPubToday}）` : ''}`);
    L.push(`- 昨日播放增量：**${d.summary.yViews.toLocaleString('zh-CN')}** 次`);
    L.push(`- 昨日互动增量：**${d.summary.yInter.toLocaleString('zh-CN')}** 次`);
    L.push(`- 新选题：${d.summary.newTopics} 条 · 新热点：${d.summary.newHot} 条 · 新复盘：${d.summary.newReviews} 篇`);
    L.push('');
    L.push('## ✅ 今日待办');
    L.push('');
    if (d.todos.due.length) {
      L.push(`### 到期发布（${d.todos.overdue} 条）`);
      for (const t of d.todos.due) L.push(`- [ ] ${t.title}（${t.at}）`);
      L.push('');
    } else {
      L.push('- 今日无到期发布任务');
      L.push('');
    }
    if (d.todos.pendingPublish.length) {
      L.push(`### 待发布任务（${d.todos.pendingPublish.length} 条，人工点发布）`);
      for (const t of d.todos.pendingPublish) L.push(`- [ ] ${t.title}（${t.at}）`);
      L.push('');
    }
    L.push('## 🎯 今日选题建议');
    L.push('');
    if (d.suggestions.length) {
      // 混排：按分数从高到低，不按地区/支柱分组。
      // 每行末尾的方括号是三个标注：地区 · 平台 · 档位
      //   地区回答「这条新闻发生在哪个语境」
      //   平台回答「这条是热榜八卦还是垂直技术资讯」
      //   档位回答「这条一手编辑把关过，还是平台热度掺水的」
      // 有了这三个标注，人自己就能判断要不要跨平台比 —— 系统不替他排。
      const rc = d.regionCount || {};
      if (rc.total) {
        L.push(`> 共 ${rc.total} 条待决策：中国 ${rc.CN || 0} · 海外 ${rc.GLOBAL || 0}` +
          (rc.unknown ? ` · 未归类 ${rc.unknown}` : '') +
          (d.regionFilter && d.regionFilter !== 'all'
            ? `（当前只看${REGION_LABEL[d.regionFilter] || d.regionFilter}）` : '')
          + '');
        L.push('');
      }
      for (const s of d.suggestions) {
        const tags = [s.region_label || '未归类', s.platform || '未知来源', s.source_tier || 'T2'].join(' · ');
        // 名次 + 分数 + 档位标签 + 三条标注
        // 名次放最前面：它是唯一「有区分度」的位置信息（33 条里第几）
        const rankTxt = s.rank ? `#${s.rank}/${s.rank_total} · ` : '';
        L.push(`- ${rankTxt}${s.title}（${s.score} 分 · ${s.priority}）\`${tags}\``);
      }
      // 说清 priority 的局限：只在「全库都在同一档」时才会显示这句
      const prSet = new Set(d.suggestions.map((s) => s.priority));
      if (prSet.size === 1 && d.suggestions.length >= 3) {
        L.push('');
        L.push(`> ℹ️ 上面 ${d.suggestions.length} 条 priority 都是「${[...prSet][0]}」，` +
          `因为待决策选题的分数集中在同一档区间内 —— **「${[...prSet][0]}」只代表 AI 粗判它属于这一档，不代表有人核验过**。` +
          `看名次「#几」比看这个标签有用。`);
      }
      if (d.regionCount && d.regionCount.unknown) {
        L.push('');
        L.push(`> ⚠️ 有 ${d.regionCount.unknown} 条选题的来源不在 source-meta.mjs 表里，` +
          `地区标成了「未归类」。请把这些 source_id 补进 SOURCE_META。`);
      }
    } else if (this.region && this.region !== 'all') {
      L.push(`- 当前筛选「只看${REGION_LABEL[this.region] || this.region}」下没有待决策选题。`);
      L.push('- 去掉筛选看全部：`npm run daily-report -- --region all`');
    } else {
      L.push('- 暂无待决策选题，可跑 `npm run topic -- --evaluate` 从热点生成');
    }
    L.push('');
    if (d.dupAlerts.length) {
      L.push('## ⚠️ 撞车提醒');
      L.push('');
      for (const a of d.dupAlerts) L.push(`- 「${a.title}」疑似与「${a.match}」相似（${a.score}%），建议差异化`);
      L.push('');
    }
    if (d.hotTrends.length) {
      L.push('## 🔥 今日热点速览');
      L.push('');
      for (const t of d.hotTrends) L.push(`- ${t.title}（热度 ${t.heat}）`);
      L.push('');
    }
    L.push('---');
    L.push('*由 MediaOps 每日 10:25 自动生成 · 单快照不声称增长（借鉴麦田规则）*');
    return L.join('\n');
  }

  /** 生成日报文件 */
  async generate(opts = {}) {
    const data = await this.collect();
    const md = this.render(data);
    fs.mkdirSync(OUT_DIR, { recursive: true });
    const p = opts.output || path.join(OUT_DIR, `daily-${data.today}.md`);
    fs.writeFileSync(p, md, 'utf8');
    return { path: p, data };
  }

  /** 同步到飞书 reviews 表（review_period='日报'，幂等键 daily-YYYY-MM-DD），运营在飞书直接看 */
  async syncToFeishu(data) {
    const existing = await list('reviews', {
      filter: where(F.eq('review_period', encSelect('日报'))),
      all: true,
    });
    const key = `daily-${data.today}`;
    const hit = existing.find((r) => String(r.review_id || '').startsWith(key));
    const md = this.render(data);
    const fields = {
      review_id: `${key}-${Date.now()}`,
      content_id: `日报-${data.today}`,
      publish_id: '',
      review_period: encSelect('日报'),
      performance_summary: md.slice(0, 2000),
      reviewed_at: encDatetime(new Date()),
    };
    if (hit) {
      // 幂等：已存在则更新摘要（不重复建记录）
      await update('reviews', hit._record_id, { performance_summary: md.slice(0, 2000), reviewed_at: encDatetime(new Date()) });
      return { key, action: 'updated', record_id: hit._record_id };
    }
    await create('reviews', fields);
    return { key, action: 'created' };
  }
}

export function createDailyReportService(opts = {}) {
  return new DailyReportService(opts);
}