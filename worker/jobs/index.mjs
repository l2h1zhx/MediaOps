/**
 * job 注册表
 *
 * 每个 job 是一个模块，默认导出对象：
 *   { name, cron | everySeconds, priority?, maxAttempts?, run(ctx) }
 *
 * 加新 job 只需在这里 import + 加进数组，调度器会自动排上。
 */

import healthCheck from './health-check.mjs';
import dispatch from './dispatch.mjs';
import collectTrends from './collect-trends.mjs';
import metricsCheck from './metrics-check.mjs';
import topics from './topics.mjs';
import autoproduce from './autoproduce.mjs';
import dailyReport from './daily-report.mjs';
import maintenance from './maintenance.mjs';

/**
 * 注册表从 11 个收敛为 8 个（行为不变，只减少定时触发次数）：
 *   - dispatch   = scan-calendar + publish-check（每 15 分钟）
 *   - topics     = topic-plan + topic-review（每小时，评估完立刻分流）
 *   - maintenance= trend-archive + data-retention（每周日 03:30，顺序执行）
 * 被合并的子 job 文件保留原样（dispatch/topics/maintenance 里 import），
 * 仍可单独复用（例如 scripts/topic-review.mjs 直接 import topic-review.mjs）。
 */
export const JOBS = [healthCheck, dispatch, collectTrends, metricsCheck, topics, autoproduce, dailyReport, maintenance];

/** job 名 → 定义 */
export function jobMap() {
  const m = new Map();
  for (const j of JOBS) {
    if (m.has(j.name)) throw new Error(`job 重名：${j.name}`);
    m.set(j.name, j);
  }
  return m;
}
