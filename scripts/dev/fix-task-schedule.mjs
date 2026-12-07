// 把测试日历任务的 scheduled_at 改到未来可用时间，好跑端到端真实发布。
import { list, update, where, F, encDatetime, fmtDateTime } from '../../adapters/feishu/records.mjs';

const TASK = process.argv[2] || 'cal_c_t_e2e_live_20261204__xhs';
const WHEN = process.argv[3] || '2026-12-12 21:00';

const rows = await list('content_calendar', { filter: where(F.eq('task_id', TASK)), limit: 1 });
if (!rows.length) { console.log('找不到任务', TASK); process.exit(1); }
const r = rows[0];
console.log('当前:', r.task_id, '|', r.platform, '|', r.scheduled_at, '|', r.status);

const d = new Date(WHEN.replace(' ', 'T') + ':00+08:00');
const res = await update('content_calendar', r._record_id, { scheduled_at: encDatetime(d) });
console.log('已改为:', fmtDateTime(d), '| 返回:', JSON.stringify(res).slice(0, 200));
process.exit(0);
