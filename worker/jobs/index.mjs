/**
 * job 注册表
 *
 * 每个 job 是一个模块，默认导出对象：
 *   { name, cron | everySeconds, priority?, maxAttempts?, run(ctx) }
 *
 * 加新 job 只需在这里 import + 加进数组，调度器会自动排上。
 */

import healthCheck from './health-check.mjs';
import scanCalendar from './scan-calendar.mjs';

export const JOBS = [healthCheck, scanCalendar];

/** job 名 → 定义 */
export function jobMap() {
  const m = new Map();
  for (const j of JOBS) {
    if (m.has(j.name)) throw new Error(`job 重名：${j.name}`);
    m.set(j.name, j);
  }
  return m;
}
