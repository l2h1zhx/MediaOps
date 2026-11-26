/**
 * 调度器
 *
 * 职责：到点把 job 投进队列，不负责执行。
 * 执行、锁、重试都交给 worker/queue，避免两套机制。
 *
 * 支持两种触发方式：
 *   cron: '秒级不支持，标准 5 段'   —— 定点
 *   everySeconds: 300              —— 固定间隔
 *
 * 幂等：同一个触发时间点只会入队一次（task_key 带时间片），
 * 所以进程重启、重复 tick 都不会重复执行。
 */

import { compileCron, nextRun, describeCron } from './cron.mjs';

export class Scheduler {
  /**
   * @param {object} opts
   * @param {import('../queue/queue.mjs').Queue} opts.queue
   * @param {(msg:string, extra?:object)=>void} [opts.log]
   */
  constructor({ queue, log }) {
    this.queue = queue;
    this.log = log || (() => {});
    this.jobs = new Map();
    this.timers = new Map(); // name -> { nextAt: Date, cron?: compiled, everySeconds?: number }
  }

  /**
   * 注册 job。
   * @param {object} job
   * @param {string} job.name 唯一名
   * @param {string} [job.cron] 5 段 cron
   * @param {number} [job.everySeconds] 间隔（与 cron 二选一）
   * @param {number} [job.priority]
   * @param {number} [job.maxAttempts]
   * @param {boolean} [job.enabled]
   * @param {(ctx:object)=>Promise<any>} job.run 实际执行体
   */
  register(job) {
    if (!job?.name || typeof job.run !== 'function') {
      throw new Error('job 必须有 name 和 run()');
    }
    if (this.jobs.has(job.name)) throw new Error(`job 重名：${job.name}`);
    if (!job.cron && !job.everySeconds) {
      throw new Error(`job ${job.name} 必须给 cron 或 everySeconds`);
    }

    const entry = {
      enabled: job.enabled !== false,
      nextAt: null,
      cron: null,
      everySeconds: job.everySeconds || null,
    };

    if (job.cron) {
      entry.cron = compileCron(job.cron);
      entry.desc = describeCron(job.cron);
    } else {
      entry.desc = `每 ${job.everySeconds} 秒`;
    }

    this.jobs.set(job.name, job);
    this.timers.set(job.name, entry);

    if (entry.enabled) {
      // 首次触发：cron 算下一个点；间隔类立刻排一个（延迟 0 用 now + 少许）
      entry.nextAt =
        entry.cron ? nextRun(entry.cron) : new Date(Date.now() + entry.everySeconds * 1000);
    }
    return this;
  }

  /** 当前调度表（给 health / 状态命令用） */
  describe() {
    return [...this.timers.entries()].map(([name, t]) => ({
      name,
      desc: t.desc,
      enabled: t.enabled,
      nextAt: t.nextAt ? t.nextAt.toISOString() : null,
      inSeconds: t.nextAt ? Math.round((t.nextAt - Date.now()) / 1000) : null,
    }));
  }

  /** 把所有 job 的下次触发时间拉到当前，用于 --force 立刻跑一轮 */
  forceNow() {
    const now = new Date();
    for (const [, t] of this.timers) {
      if (t.enabled) t.nextAt = now;
    }
  }

  /**
   * 检查到期 job 并入队。tick 间隔应明显小于最小触发粒度。
   * @param {Date} [now]
   * @returns {string[]} 本次触发的 job 名
   */
  tick(now = new Date()) {
    const fired = [];

    for (const [name, t] of this.timers) {
      if (!t.enabled || !t.nextAt) continue;
      if (t.nextAt > now) continue;

      const job = this.jobs.get(name);
      const slot = t.nextAt.toISOString(); // 用计划时间做时间片，保证幂等
      const key = `${name}:${slot}`;

      try {
        const r = this.queue.enqueue({
          job: name,
          key,
          payload: { triggeredAt: slot },
          priority: job.priority ?? 0,
          maxAttempts: job.maxAttempts ?? 3,
        });
        if (!r.enqueued) {
          this.log(`跳过重复触发 ${key}`, { level: 'debug' });
        } else {
          fired.push(name);
        }
      } catch (e) {
        this.log(`入队失败 ${name}: ${e.message}`, { level: 'error' });
      }

      // 推进 nextAt，跳过已经错过的点（进程睡眠后不补跑历史）
      if (t.cron) {
        let next = nextRun(t.cron, t.nextAt);
        while (next <= now) next = nextRun(t.cron, next);
        t.nextAt = next;
      } else {
        let next = new Date(t.nextAt.getTime() + t.everySeconds * 1000);
        while (next <= now) next = new Date(next.getTime() + t.everySeconds * 1000);
        t.nextAt = next;
      }
    }

    return fired;
  }
}
