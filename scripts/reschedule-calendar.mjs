/**
 * 重排发布日历：把「同一天堆了太多条」的待发布任务按账号配额顺延。
 *
 * 为什么要有这个（2026-12-14）：
 *   每日上限 MEDIAOPS_DAILY_PUBLISH 只约束**新建**任务，不会回头清理已经排好的积压。
 *   结果就是 12-14 这一天排了 17 条小红书 —— 全在同一账号、同一时刻，
 *   既违反「单账号每天 2-3 条」的节奏，人也要连着点 17 次发布。
 *
 * 规则（与 autoproduce 的 scheduledSlotForToday 保持一致）：
 *   · 每个账号每天最多 N 条（默认 3，可用 --per-day 覆盖）
 *   · 当天第 1 条 20:00、第 2 条 20:15、第 3 条 20:30（15 分钟错峰，学麦田时间槽）
 *   · 超出的顺延到下一个有额度的日子，同样时刻规则
 *   · 已逾期的不动（那是需要人决定的，不是排期问题）
 *   · 只动「待发布」，其余状态一概不碰（「去发布」是人已发令在准备，不重排）
 *
 * 用法：
 *   node scripts/reschedule-calendar.mjs                  # dry-run 预览
 *   node scripts/reschedule-calendar.mjs --write          # 真正写入
 *   node scripts/reschedule-calendar.mjs --per-day 2      # 每账号每天 2 条
 *   node scripts/reschedule-calendar.mjs --from 2026-12-14  # 只重排从这天起的
 */
import { list, update, encDatetime } from '../adapters/feishu/records.mjs';

const WRITE = process.argv.includes('--write');
const argVal = (k, d) => {
  const i = process.argv.indexOf(k);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : d;
};
const PER_DAY = Number(argVal('--per-day', '3'));
const FROM = argVal('--from', null);

const BASE_HOUR = 20;   // 20:00 起排（与 autoproduce 一致）
const SLOT_MIN = 15;    // 每条间隔 15 分钟

const pick = (v) => (Array.isArray(v) ? v[0] : v);
const dayKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const rows = await list('content_calendar', { all: true, limit: 500 });
const pending = rows.filter((r) => pick(r.status) === '待发布');
console.log(`待发布 ${pending.length} 条，每账号每天上限 ${PER_DAY} 条`);

// 按账号分组：每个账号独立算配额（多账号并行时各自不超限）
const byAccount = new Map();
for (const r of pending) {
  const acc = String(pick(r.account_id) || '(无账号)');
  if (!byAccount.has(acc)) byAccount.set(acc, []);
  byAccount.get(acc).push(r);
}

const now = new Date();
const changes = [];

for (const [acc, tasks] of byAccount) {
  // 按原计划时间排序：早的优先保留原时段
  tasks.sort((a, b) => String(a.scheduled_at || '').localeCompare(String(b.scheduled_at || '')));

  // 已占用的槽位统计（只统计「不改动」的日子之外，本次重排全量重算）
  const perDayCount = new Map();
  let dayCursor = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  // FROM 指定时从那天开始（用于「今天先不发」场景）
  if (FROM) {
    const [y, m, d] = FROM.split('-').map(Number);
    dayCursor = new Date(y, m - 1, d);
  }

  for (const r of tasks) {
    const orig = String(r.scheduled_at || '').slice(0, 16);
    // 已逾期（原计划在今天之前且没发）→ 不动，交给人决定
    const origDate = orig ? new Date(orig.replace('T', ' ').replace(/-/g, '/')) : null;
    if (origDate && !Number.isNaN(origDate.getTime()) && origDate < now && dayKey(origDate) !== dayKey(now)) {
      continue;
    }

    // 找当天还有额度的日子
    let dk = dayKey(dayCursor);
    let n = perDayCount.get(dk) || 0;
    while (n >= PER_DAY) {
      dayCursor.setDate(dayCursor.getDate() + 1);
      dk = dayKey(dayCursor);
      n = perDayCount.get(dk) || 0;
    }
    perDayCount.set(dk, n + 1);

    const slot = new Date(dayCursor);
    slot.setHours(BASE_HOUR, n * SLOT_MIN, 0, 0);
    const next = `${dayKey(slot)} ${String(slot.getHours()).padStart(2, '0')}:${String(slot.getMinutes()).padStart(2, '0')}`;

    if (next !== orig.replace('T', ' ')) {
      changes.push({ rec: r._record_id, title: String(r.task_title || '').slice(0, 22), from: orig, to: next, acc });
    }
  }
}

console.log(`\n需要调整 ${changes.length} 条：`);
for (const c of changes) console.log(`  ${c.from} → ${c.to}  ${c.title}`);

if (!changes.length) {
  console.log('无需调整');
} else if (WRITE) {
  let ok = 0;
  for (const c of changes) {
    try {
      await update('content_calendar', c.rec, {
        scheduled_at: encDatetime(new Date(c.to.replace(' ', 'T') + ':00+08:00')),
        due_at: encDatetime(new Date(c.to.replace(' ', 'T') + ':00+08:00')),
      });
      ok += 1;
    } catch (e) {
      console.log(`  ✗ ${c.title}：${e.message.slice(0, 80)}`);
    }
  }
  console.log(`\n已写入 ${ok}/${changes.length} 条`);
} else {
  console.log('\n（dry-run 预览，加 --write 执行）');
}
