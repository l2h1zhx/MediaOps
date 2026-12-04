/**
 * 发布错峰（规避「同时操作多个账号」的风控风险）
 *
 * 要防的**不是**「同一篇内容发两个平台」——那个没关系；
 * 要防的是**同一个时刻同时对多个账号做发布动作**：平台侧看起来就是
 * 一个 IP 一分钟内登了两个号、点了两次发布，最容易触发风控。
 *
 * 老实现（staggerMinutes 直接 return 组内 stagger_minutes）是错的：
 * 同组两个账号都被加上同一个固定值，20:00 → 都是 20:15，依然撞在一起。
 * 必须改成「时间槽分配」——按确定顺序依次往后排，每个任务占一个槽。
 *
 * 为什么要确定顺序：这段逻辑在 dry-run 和真实发布前都会跑，
 * 如果每次算出来的时间不一样，publish.json 里的定时就会来回跳。
 * 所以排序键固定为 (基准时间, 账号编号, 任务编号)，同一批数据算出的结果永远一致。
 */

import fs from 'node:fs';
import path from 'node:path';

/** 没有矩阵配置时用的默认错峰间隔（分钟） */
export const DEFAULT_STEP = 15;

/** 读账号矩阵。文件不存在返回 null —— 不是错误，退化成默认全局错峰 */
export function loadMatrix(root) {
  try {
    const f = path.join(root, 'config', 'account-matrix.json');
    if (!fs.existsSync(f)) return null;
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * 该账号所属分组的错峰间隔（分钟）。
 * 不在任何分组 → DEFAULT_STEP；组内显式写 0 → 该组不参与错峰。
 */
export function stepFor(accountId, matrix) {
  if (!matrix) return DEFAULT_STEP;
  for (const g of matrix.groups || []) {
    if ((g.accounts || []).some((a) => a.account_id === accountId)) {
      const n = Number(g.stagger_minutes);
      return Number.isFinite(n) ? n : DEFAULT_STEP;
    }
  }
  return DEFAULT_STEP;
}

/** 一批任务统一用哪个槽宽：取所有涉及账号里最大的那个，保证谁算都一样 */
function stepOf(tasks, matrix) {
  let step = 0;
  for (const t of tasks) step = Math.max(step, stepFor(t.account_id, matrix));
  return step > 0 ? step : DEFAULT_STEP;
}

const baseMs = (t) => {
  const v = t.scheduled_at;
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.getTime();
};

/**
 * 给同一批任务按顺序分配时间槽（纯函数，不改入参）。
 *
 * 贪婪规则：按基准时间升序（同基准再按账号、任务编号），
 * 从当前簇的起点开始排；下一个任务若自己的基准时间已经
 * 不早于「下一个空槽」，就开新簇（说明本来就不冲突）。
 *
 * @returns {Map<string, {at: number, shifted: number}>} key = 任务标识
 */
export function assignSlots(tasks, matrix, keyOf = (t) => t.task_id) {
  const step = stepOf(tasks, matrix);
  const stepMs = step * 60_000;

  const rows = tasks
    .map((t) => ({ t, ms: baseMs(t), key: String(keyOf(t) || '') }))
    .filter((r) => r.ms !== null)
    .sort(
      (a, b) =>
        a.ms - b.ms ||
        String(a.t.account_id || '').localeCompare(String(b.t.account_id || '')) ||
        a.key.localeCompare(b.key)
    );

  const out = new Map();
  let clusterStart = null;
  let idx = 0;
  for (const r of rows) {
    // 自己的基准时间已经落到下一个空槽之后 → 本来就是空闲的，另起一簇，不顺延
    if (clusterStart === null || r.ms >= clusterStart + idx * stepMs) {
      clusterStart = r.ms;
      idx = 0;
    }
    out.set(r.key, { at: clusterStart + idx * stepMs, shifted: idx });
    idx++;
  }
  return { slots: out, step };
}

/**
 * 取某个任务错峰后的定时时间。
 * @param {object} task 目标日历记录
 * @param {object[]} siblings 同一天的所有日历任务（含 task 自己）
 * @returns {{at: Date|null, shifted: number, step: number}}
 */
export function staggeredAt(task, siblings, matrix) {
  const key = (t) => String(t.task_id || t._record_id || '');
  const myKey = key(task);
  const all = siblings.some((t) => key(t) === myKey) ? siblings : [...siblings, task];
  const { slots, step } = assignSlots(all, matrix, key);
  const hit = slots.get(myKey);
  if (!hit) return { at: null, shifted: 0, step };
  return { at: new Date(hit.at), shifted: hit.shifted, step };
}
