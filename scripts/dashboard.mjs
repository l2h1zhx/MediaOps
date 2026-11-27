/**
 * 运营数据大屏 CLI
 *
 *   node scripts/dashboard.mjs            生成 local/dashboard.html
 *   node scripts/dashboard.mjs --json     打印聚合数据（不生成 HTML）
 *   node scripts/dashboard.mjs --feishu   同步 KPI/异常快筛到飞书第一屏仪表盘
 *   node scripts/dashboard.mjs --out <路径>
 */

import { createDashboardService } from '../services/dashboard-service.mjs';
const args = process.argv.slice(2);
const val = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };

async function main() {
  const svc = createDashboardService();
  if (args.includes('--feishu')) {
    const data = await svc.collect();
    const r = await svc.syncToFeishu(data, { dashboard_id: val('--dashboard-id') });
    console.log(`飞书仪表盘同步完成：新建 ${r.created.length} 块，复用 ${r.existed} 块`);
    console.log(`告警 ${data.alerts.length} 条 · 快照 ${data.integrity.snapshotCount} 个（可显示增长=${data.integrity.canShowGrowth}）`);
    return;
  }
  if (args.includes('--json')) {
    console.log(JSON.stringify(await svc.collect(), null, 2));
    return;
  }
  const r = await svc.generate({ output: val('--out') });
  console.log(`大屏已生成：${r.path}`);
  console.log(`KPI：作品${r.data.kpi.works} 播放${r.data.kpi.totalViews} 互动${r.data.kpi.totalInteractions} 互动率${r.data.kpi.engagementRate ?? '—'}%`);
  console.log(`完整性：快照${r.data.integrity.snapshotCount} 可显示增长=${r.data.integrity.canShowGrowth} 样本充足=${r.data.integrity.enoughSamples}`);
}
main().catch((e) => { console.error('失败:', e.message); process.exit(1); });
