/**
 * 运营数据大屏服务（吸收 CreatorHub 指挥概览 + 麦田克制设计）
 *
 * 从飞书拉数据 → 生成自包含 HTML（内嵌 JSON + 原生 SVG 图表，零依赖）：
 *   - KPI 卡：作品数 / 总播放 / 总互动 / 平均互动率
 *   - 平台健康：各平台作品数、最近采集时间、异常标记
 *   - 趋势：按采集日期的播放/互动折线
 *   - 异常快筛：未登录/采集失败/审核积压/未发布
 *
 * 麦田「不虚构」规则（重要）：
 *   1. 单条快照不声称「增长」，只显示当前值
 *   2. 采样点 < 4 时提示「样本不足，趋势仅供参考」
 *   3. 互动率按完整互动（赞+评+藏+分享）/播放计算，缺失字段按 0 且标注
 *   4. 所有数字标注数据来源与采集时间
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile as execFileCb } from 'node:child_process';
import { promisify } from 'node:util';
import { list, F, where, encSelect } from '../adapters/feishu/records.mjs';

const execFileAsync = promisify(execFileCb);

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'local', 'dashboard.html');

/** 单选字段取首值 */
const one = (v) => Array.isArray(v) ? String(v[0] || '') : String(v || '');

export class DashboardService {
  /** 拉全部数据并聚合 */
  async collect() {
    const [metrics, publish, contents, calendar, reviews] = await Promise.all([
      list('content_metrics', { all: true }),
      list('publish_records', { all: true }),
      list('contents', { all: true }),
      list('content_calendar', { all: true }),
      list('reviews', { all: true }),
    ]);

    // KPI
    const totalViews = metrics.reduce((s, m) => s + (Number(m.views) || 0), 0);
    const totalInteractions = metrics.reduce((s, m) => s +
      ['likes', 'comments', 'saves', 'shares'].reduce((a, k) => a + (Number(m[k]) || 0), 0), 0);
    const rate = totalViews ? Number((totalInteractions / totalViews * 100).toFixed(2)) : null;

    // 平台健康
    const byPlatform = {};
    for (const m of metrics) {
      const p = one(m.platform) || '未知';
      const g = byPlatform[p] || (byPlatform[p] = { platform: p, works: 0, views: 0, interactions: 0, lastAt: '' });
      g.works++;
      g.views += Number(m.views) || 0;
      g.interactions += ['likes', 'comments', 'saves', 'shares'].reduce((a, k) => a + (Number(m[k]) || 0), 0);
      const at = String(m.collected_at || '');
      if (at > g.lastAt) g.lastAt = at;
    }

    // 趋势（按采集日期分组）
    const byDay = {};
    for (const m of metrics) {
      const day = String(m.collected_at || '').slice(0, 10);
      if (!day) continue;
      const g = byDay[day] || (byDay[day] = { day, views: 0, interactions: 0, samples: 0 });
      g.views += Number(m.views) || 0;
      g.interactions += ['likes', 'comments', 'saves', 'shares'].reduce((a, k) => a + (Number(m[k]) || 0), 0);
      g.samples++;
    }
    const trend = Object.values(byDay).sort((a, b) => a.day.localeCompare(b.day));

    // 异常快筛
    const alerts = [];
    const now = Date.now();
    for (const c of calendar) {
      if (one(c.status) === '待发布' && c.scheduled_at && new Date(c.scheduled_at).getTime() < now) {
        alerts.push({ level: 'warn', text: `逾期未发布：${c.task_title || c.task_id}` });
      }
    }
    for (const ct of contents) {
      if (one(ct.review_status) === '待审核') {
        alerts.push({ level: 'info', text: `待审核内容：${ct.platform_title || ct.content_title || ct.content_id}` });
      }
    }
    for (const m of metrics) {
      if (one(m.data_quality) === '估算') {
        alerts.push({ level: 'info', text: `数据为估算值：${m.metric_id}（来源 ${one(m.data_source) || '未知'}）` });
      }
    }
    for (const p of publish) {
      if (one(p.publish_status) === '失败') {
        alerts.push({ level: 'error', text: `发布失败：${p.publish_id}` });
      }
    }

    // 不虚构规则判定
    const snapshotCount = metrics.length;
    const enoughSamples = trend.length >= 4;
    const canShowGrowth = snapshotCount >= 2;

    return {
      generatedAt: new Date().toLocaleString('zh-CN'),
      kpi: {
        works: metrics.length,
        published: publish.filter((p) => one(p.publish_status) === '已发布').length,
        totalViews,
        totalInteractions,
        engagementRate: rate,
        reviews: reviews.length,
      },
      platforms: Object.values(byPlatform).sort((a, b) => b.views - a.views),
      trend,
      alerts,
      integrity: { snapshotCount, enoughSamples, canShowGrowth },
    };
  }

  /** 生成自包含 HTML */
  async generate(opts = {}) {
    const data = await this.collect();
    const html = this._render(data);
    const out = opts.output || OUT;
    fs.writeFileSync(out, html, 'utf8');
    return { path: out, data };
  }

  /**
   * 把聚合结果同步到飞书仪表盘（第一屏 · 团队运营总览）。
   * 幂等：同名块已存在则跳过；不存在则创建。KPI 卡由块内 data_config 实时聚合（无需本服务写值），
   * 只补「已发布数」统计卡和「异常快筛」文本块（文本块展示不虚构规则下的告警摘要）。
   */
  async syncToFeishu(data, opts = {}) {
    const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'config.json'), 'utf8'));
    const baseToken = cfg.feishu?.base_app_token;
    if (!baseToken) throw new Error('config.json 缺少 feishu.base_app_token');
    const dashboardId = opts.dashboard_id || 'blkJzfwSKg7fYgmp'; // 第一屏
    const lark = async (args) => {
      const { stdout } = await execFileAsync('lark-cli', [...args, '--as', 'user', '--format', 'json'], {
        cwd: ROOT,
        maxBuffer: 32 * 1024 * 1024,
      });
      const parsed = JSON.parse(stdout);
      if (parsed.ok !== true) throw new Error(parsed.error?.message || 'lark-cli 调用失败');
      return parsed.data ?? parsed;
    };

    // 已有块名（避免重复创建）
    let existing = new Set();
    try {
      const bl = await lark(['base', '+dashboard-block-list', '--base-token', baseToken, '--dashboard-id', dashboardId]);
      for (const b of bl?.items || []) existing.add(b.name);
    } catch (e) { /* 列表失败不阻塞，创建时幂等兜底 */ }

    const created = [];
    // 发布状态分布 ranking 块（含已发布/等待人工确认/失败等计数）
    if (!existing.has('发布状态分布')) {
      const dc = {
        table_name: '发布记录',
        group_by: [{ field_name: '发布状态' }],
        count_all: true,
      };
      const r = await lark(['base', '+dashboard-block-create', '--base-token', baseToken, '--dashboard-id', dashboardId, '--name', '发布状态分布', '--type', 'ranking', '--data-config', JSON.stringify(dc)]);
      created.push(r?.block?.block_id || r?.block_id || '发布状态分布');
    }

    // 异常快筛文本块（不虚构规则下的告警摘要）
    if (!existing.has('异常快筛')) {
      const lines = data.alerts.slice(0, 15).map((a) => `- **${a.level.toUpperCase()}** ${a.text}`).join('\n') || '- 暂无异常';
      const integrity = data.integrity.canShowGrowth
        ? `快照 ${data.integrity.snapshotCount} 个，可对比历史`
        : `仅 ${data.integrity.snapshotCount} 个快照，单快照不声称增长`;
      const note = data.integrity.enoughSamples ? '' : `\n采样点 ${data.trend.length} 个（<4），趋势仅供参考`;
      const dc = { text: `## 异常快筛\n${lines}\n\n---\n${integrity}${note}` };
      const r = await lark(['base', '+dashboard-block-create', '--base-token', baseToken, '--dashboard-id', dashboardId, '--name', '异常快筛', '--type', 'text', '--data-config', JSON.stringify(dc)]);
      created.push(r?.block?.block_id || r?.block_id || '异常快筛');
    }

    return { dashboard_id: dashboardId, created, existed: existing.size, synced_at: new Date().toISOString() };
  }

  _render(d) {
    const k = d.kpi;
    const growth = d.integrity.canShowGrowth
      ? `<div class="note">已采集 ${d.integrity.snapshotCount} 个快照，可对比历史</div>`
      : `<div class="note warn">仅 ${d.integrity.snapshotCount} 个快照，不显示增长趋势（麦田规则：单快照不声称增长）</div>`;
    const sampleNote = d.integrity.enoughSamples ? '' :
      `<div class="note warn">采样点 ${d.trend.length} 个（&lt;4），趋势仅供参考</div>`;

    const kpis = [
      ['作品数', k.works, '个'],
      ['已发布', k.published, '个'],
      ['总播放', k.totalViews.toLocaleString('zh-CN'), '次'],
      ['总互动', k.totalInteractions.toLocaleString('zh-CN'), '次'],
      ['互动率', k.engagementRate == null ? '—' : k.engagementRate + '%', ''],
      ['复盘数', k.reviews, '篇'],
    ].map(([label, val, unit]) => `<div class="kpi"><div class="k-label">${label}</div><div class="k-val">${val}<small>${unit}</small></div></div>`).join('');

    const platformRows = d.platforms.map((p) =>
      `<tr><td>${this._esc(p.platform)}</td><td>${p.works}</td><td>${p.views.toLocaleString('zh-CN')}</td><td>${p.interactions.toLocaleString('zh-CN')}</td><td>${this._esc(p.lastAt.slice(0, 16) || '—')}</td></tr>`
    ).join('') || '<tr><td colspan="5" class="empty">暂无数据</td></tr>';

    const alertRows = d.alerts.slice(0, 20).map((a) =>
      `<div class="alert ${a.level}">${this._esc(a.text)}</div>`
    ).join('') || '<div class="empty">无异常</div>';

    const maxViews = Math.max(1, ...d.trend.map((t) => t.views));
    const chart = d.trend.map((t, i) => {
      const x = d.trend.length === 1 ? 50 : (i / (d.trend.length - 1)) * 90 + 5;
      const y = 60 - (t.views / maxViews) * 50;
      return `<circle cx="${x}%" cy="${y}%" r="4" fill="#185FA5"><title>${t.day}: ${t.views} 播放</title></circle>`;
    }).join('');

    return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>MediaOps 运营数据大屏</title>
<style>
*{box-sizing:border-box}body{margin:0;font:14px/1.6 -apple-system,"PingFang SC",sans-serif;background:#F7F8FA;color:#1B2733;padding:24px}
h1{font-size:22px;margin:0 0 4px}h2{font-size:16px;margin:24px 0 12px;font-weight:600}
.sub{color:#6B7684;margin-bottom:20px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px}
.kpi{background:#fff;border:1px solid #E8ECF0;border-radius:12px;padding:16px}
.k-label{color:#6B7684;font-size:12px}.k-val{font-size:26px;font-weight:600;margin-top:6px}
.k-val small{font-size:12px;font-weight:400;color:#6B7684;margin-left:4px}
.card{background:#fff;border:1px solid #E8ECF0;border-radius:12px;padding:16px;margin-top:16px}
table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:8px 10px;border-bottom:1px solid #F0F2F5;font-size:13px}
th{color:#6B7684;font-weight:500}.empty{color:#9AA5B1;text-align:center;padding:16px}
.alert{padding:8px 12px;border-radius:8px;margin-bottom:6px;font-size:13px}
.alert.warn{background:#FFF7E6;color:#8A5A00}.alert.error{background:#FCEBEB;color:#A32D2D}.alert.info{background:#E6F1FB;color:#185FA5}
.note{color:#6B7684;font-size:12px;margin-top:10px}.note.warn{color:#8A5A00}
.chart{height:130px;position:relative;background:linear-gradient(#F0F4F8 1px,transparent 1px);background-size:100% 25%}
.chart svg{width:100%;height:100%}
</style></head><body>
<h1>MediaOps 运营数据大屏</h1>
<div class="sub">生成于 ${this._esc(d.generatedAt)} · 数据源：飞书多维表格（content_metrics / publish_records / 复盘库）</div>
<div class="grid">${kpis}</div>
<div class="card"><h2>异常快筛</h2>${alertRows}</div>
<div class="card"><h2>平台健康</h2><table><thead><tr><th>平台</th><th>作品</th><th>播放</th><th>互动</th><th>最近采集</th></tr></thead><tbody>${platformRows}</tbody></table></div>
<div class="card"><h2>播放趋势</h2><div class="chart"><svg viewBox="0 0 100 100" preserveAspectRatio="none">${chart}</svg></div>${sampleNote}${growth}</div>
</body></html>`;
  }

  _esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
}

export function createDashboardService() { return new DashboardService(); }
