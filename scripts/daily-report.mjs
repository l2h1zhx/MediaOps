/**
 * 运营日报 CLI（吸收 Beav）
 *
 *   node scripts/daily-report.mjs            生成今日日报（local/reports/daily-YYYY-MM-DD.md）
 *   node scripts/daily-report.mjs --feishu   同步日报到飞书 reviews 表（幂等）
 *   node scripts/daily-report.mjs --out <路径>
 */

import { createDailyReportService } from '../services/daily-report-service.mjs';

const args = process.argv.slice(2);
const val = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };

async function main() {
  const svc = createDailyReportService();
  if (args.includes('--feishu')) {
    const data = await svc.collect();
    const r = await svc.syncToFeishu(data);
    console.log(`日报已同步飞书（${r.action}）：${r.key}`);
    return;
  }
  const r = await svc.generate({ output: val('--out') });
  console.log(`日报已生成：${r.path}`);
  const s = r.data.summary;
  console.log(`昨日：发布${s.yPub} 播放${s.yViews} 互动${s.yInter} | 新选题${s.newTopics} 新热点${s.newHot} 新复盘${s.newReviews}`);
  console.log(`待办：到期${r.data.todos.overdue} 待审核${r.data.todos.pendingReview.length} | 选题建议${r.data.suggestions.length} 撞车提醒${r.data.dupAlerts.length}`);
}

main().catch((e) => { console.error('失败:', e.message); process.exit(1); });