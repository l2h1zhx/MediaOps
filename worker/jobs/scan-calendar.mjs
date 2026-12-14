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

import { list, update, parseDatetime, fmtDateTime, encSelect } from '../../adapters/feishu/records.mjs';

/** 终态：到了这些状态就不再算「待办」 */
// 终态：不再提醒。「放弃」是 2026-12-14 新增的终态 —— 人不想发某条时
// 在飞书日历里把状态改成「放弃」，scan-calendar 从此不再对它做逾期提醒。
const TERMINAL = new Set(['已完成', '放弃']);
/** 需要人立刻处理的中间态 */
const NEEDS_HUMAN = new Set(['等待人工发布']);

/**
 * 日历「放弃」→ 选题「已放弃」（反向同步）。
 *
 * 为什么只同步「放弃」，不同步「已完成」：
 *   三层状态是流水线的三个阶段，不是一一映射。全量双向同步会让
 *   topic-sync（5 分钟）和 publish-service 互相覆盖，两轮就打架。
 *
 *   而「放弃」是**终止信号**：人在日历里说「这条不发了」，选题库还挂着
 *   「已完成/已通过」就是两个地方说两件事。终止信号必须双向一致，
 *   否则数据保留策略永远清不掉它（data-retention 只删「已放弃」）。
 *
 *   「已发布」不需要回写：选题的「已完成」本来就对，再写一次只是无谓 API 调用。
 *
 * 只写确实不一致的（幂等）：已经是「已放弃」的跳过。
 */
async function propagateAbandon(rows, log) {
  const abandoned = rows.filter(
    (r) => pickSelect(r.status) === '放弃' && String(r.topic_id || '').trim()
  );
  if (!abandoned.length) return 0;

  // 一次拉全量选题，本地比对 —— 比逐条查省 N 次 API 往返
  const topics = await list('topics', { all: true }).catch(() => []);
  const byId = new Map(topics.map((t) => [String(t.topic_id || ''), t]));

  let changed = 0;
  for (const r of abandoned) {
    const tid = String(r.topic_id).trim();
    const t = byId.get(tid);
    if (!t) continue;                                    // 选题已删，无需同步
    if (pickSelect(t.status) === '已放弃') continue;      // 已一致，跳过（幂等）
    await update('topics', t._record_id, {
      status: encSelect('已放弃'),
      decision: encSelect('放弃'),
    });
    changed += 1;
  }
  if (changed) log.info(`日历「放弃」反推选题：${changed} 条标为已放弃`);
  return changed;
}

export default {
  name: 'scan-calendar',
  // 每 15 分钟，不再每 2 分钟。
  //
  // 它只做一件事：读全表 → 把「逾期/今日待办/等待人工发布」打进日志。
  // 不推进状态机（P2 的定位就是识别+报告），也不写飞书。
  // 2 分钟一轮 = 一天 720 次全表读，而日志里人根本不会盯着看；
  // 真正推进发布的是 publish-check（每小时，按状态筛，不是全表）。
  // 15 分钟足够及时发现「今天的稿子还没发」，开销砍到 96 次/天。
  cron: '*/15 * * * *',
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

    // 反向同步先做：日历里标了「放弃」的，把选题也标成已放弃（终止信号双向一致）
    const abandoned = await propagateAbandon(rows, log);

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
      abandoned_propagated: abandoned,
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
