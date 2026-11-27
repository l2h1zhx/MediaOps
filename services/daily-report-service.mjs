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

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'local', 'reports');

/** 单选字段取首值 */
const one = (v) => Array.isArray(v) ? String(v[0] || '') : String(v || '');
const day = (d) => String(d || '').slice(0, 10);

export class DailyReportService {
  constructor() {
    this.ts = createTopicService();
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
    const pendingReview = contents.filter((c) => one(c.review_status) === '待审核');
    const pendingDecision = topics.filter((t) => one(t.decision) === '待决策');

    // 选题建议：按 priority 排（高→中→低）
    const pr = { '高': 0, '中': 1, '低': 2 };
    const suggestions = pendingDecision
      .map((t) => ({ topic_id: t.topic_id, title: String(t.topic_title || ''), priority: one(t.priority) || '中', score: t.trend_score || 0 }))
      .sort((a, b) => (pr[a.priority] ?? 9) - (pr[b.priority] ?? 9) || (b.score - a.score))
      .slice(0, 8);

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
        pendingReview: pendingReview.slice(0, 8).map((c) => ({ title: String(c.content_title || c.content_id || ''), id: c.content_id })),
      },
      suggestions,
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
    if (d.todos.pendingReview.length) {
      L.push(`### 待审核内容（${d.todos.pendingReview.length} 条）`);
      for (const t of d.todos.pendingReview) L.push(`- [ ] ${t.title}`);
      L.push('');
    }
    L.push('## 🎯 今日选题建议');
    L.push('');
    if (d.suggestions.length) {
      for (const s of d.suggestions) L.push(`- [${s.priority}] ${s.title}（分 ${s.score}）`);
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
    L.push('*由 MediaOps 每日 09:00 自动生成 · 麦田规则：单快照不声称增长*');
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

export function createDailyReportService() {
  return new DailyReportService();
}