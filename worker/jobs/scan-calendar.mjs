/**
 * job: scan-calendar
 *
 * 每 2 分钟扫一遍发布日历（content_calendar，系统里唯一的待办中心），
 * 找出三类需要人关注的事：
 *   1. 逾期未完成 —— due_at 已过，status 还没到终态
 *   2. 今日到期待办 —— scheduled_at 是今天，还没发布
 *   3. 等待人工发布 —— status = 等待人工发布（必须人来点发布按钮）
 *
 * P2 阶段只做「识别 + 报告」，不推进状态机。
 * 状态流转要等 P5 发布系统落地，这里提前把发现逻辑跑通、把数据摸清。
 */

import { list, parseDatetime, fmtDateTime } from '../../adapters/feishu/records.mjs';

/** 终态：到了这些状态就不再算「待办」 */
const TERMINAL = new Set(['已完成']);
/** 需要人立刻处理的中间态 */
const NEEDS_HUMAN = new Set(['等待人工发布']);

export default {
  name: 'scan-calendar',
  cron: '*/2 * * * *',
  priority: 5,
  maxAttempts: 2,

  async run(ctx) {
    const { log } = ctx;
    const today = startOfDay(new Date());

    // 日历表行数不会大（免费版上限 2000 行），一次拉全，本地筛选
    const rows = await list('content_calendar', { all: true, limit: 200 });

    if (!rows.length) {
      log.info('发布日历为空，跳过');
      return { total: 0, overdue: 0, today: 0, waiting: 0 };
    }

    const overdue = [];
    const todayTasks = [];
    const waiting = [];

    for (const r of rows) {
      const status = pickSelect(r.status);
      if (TERMINAL.has(status)) continue;

      const due = parseDatetime(r.due_at);
      const scheduled = parseDatetime(r.scheduled_at);
      const item = {
        id: r.task_id || r._record_id,
        title: r.task_title || '(无标题)',
        status,
        platform: pickSelect(r.platform),
        due: due ? fmtDateTime(due) : null,
        scheduled: scheduled ? fmtDateTime(scheduled) : null,
      };

      if (NEEDS_HUMAN.has(status)) waiting.push(item);
      if (due && due < today) overdue.push(item);
      if (scheduled && startOfDay(scheduled).getTime() === today.getTime()) todayTasks.push(item);
    }

    const report = {
      total: rows.length,
      overdue: overdue.length,
      today: todayTasks.length,
      waiting: waiting.length,
    };

    if (overdue.length) {
      log.warn(`有 ${overdue.length} 个任务已逾期`, { items: overdue.slice(0, 5) });
    }
    if (waiting.length) {
      log.warn(`有 ${waiting.length} 个任务等待人工发布（需要人去平台点发布）`, {
        items: waiting.slice(0, 5),
      });
    }
    if (todayTasks.length) {
      log.info(`今天待办 ${todayTasks.length} 个`, { items: todayTasks.slice(0, 5) });
    }

    log.info('日历扫描完成', report);
    return { ...report, sample: { overdue: overdue.slice(0, 3), today: todayTasks.slice(0, 3) } };
  },
};

/** 单选字段值可能是数组，统一取第一个 */
function pickSelect(v) {
  if (v === null || v === undefined) return '';
  if (Array.isArray(v)) return String(v[0] ?? '');
  return String(v);
}

function startOfDay(d) {
  const x = new Date(d.getTime());
  x.setHours(0, 0, 0, 0);
  return x;
}
