/**
 * 运营日报 CLI（吸收 Beav）
 *
 *   node scripts/daily-report.mjs                  生成今日日报（local/reports/daily-YYYY-MM-DD.md）
 *   node scripts/daily-report.mjs --feishu         同步日报到飞书 reviews 表（幂等）
 *   node scripts/daily-report.mjs --out <路径>
 *   node scripts/daily-report.mjs --region cn      选题建议只看国内（也可写 中国）
 *   node scripts/daily-report.mjs --region global  选题建议只看海外（也可写 海外）
 *   node scripts/daily-report.mjs --region all     混排看全部（默认，不改）
 */

import { createDailyReportService } from '../services/daily-report-service.mjs';

const args = process.argv.slice(2);
const val = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };

/**
 * 地区入参归一化。接受中英文写法，因为这是人每天要敲的命令，
 * 不该逼人记「CN 还是 china」。
 * 认不出来就退回 all 并提示 —— 静默当成 all 会让人以为筛选生效了。
 */
function normalizeRegion(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return { region: 'all' };
  if (['all', '全部', '不分', '混合'].includes(s)) return { region: 'all' };
  if (['cn', 'china', '中国', '国内', 'cn_mainland'].includes(s)) return { region: 'CN' };
  if (['global', 'intl', 'international', '海外', '国外', '外网'].includes(s)) return { region: 'GLOBAL' };
  if (['unknown', '未归类'].includes(s)) return { region: 'unknown' };
  return { region: 'all', unknownInput: raw };
}

async function main() {
  const parsed = normalizeRegion(val('--region'));
  const region = parsed.region;
  if (parsed.unknownInput) {
    console.log(`⚠️ 不认识的地区「${parsed.unknownInput}」，按全部处理。可用：cn / global / all`);
  }
  const svc = createDailyReportService({ region });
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
  const rc = r.data.regionCount || {};
  console.log(`待拍板选题 ${rc.total || 0} 条（中国 ${rc.CN || 0} · 海外 ${rc.GLOBAL || 0}` +
    (rc.unknown ? ` · 未归类 ${rc.unknown}` : '') + `）`);
  console.log(`待办：到期${r.data.todos.overdue} 待发布${r.data.todos.pendingPublish.length}（其中去发布${r.data.todos.pendingGo || 0}） | 选题建议${r.data.suggestions.length} 撞车提醒${r.data.dupAlerts.length}`);
}

main().catch((e) => { console.error('失败:', e.message); process.exit(1); });