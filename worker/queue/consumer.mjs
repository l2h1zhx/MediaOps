/**
 * 队列消费器
 *
 * 一次只跑一个任务（配置里 concurrency 默认 1），避免 8GB Mac 上多任务抢内存。
 * 执行超时会强制判失败，防止某个任务死等把队列堵住。
 */

import * as feishu from '../../adapters/feishu/records.mjs';
import { loadConfig } from '../../adapters/feishu/records.mjs';

export class Consumer {
  /**
   * @param {object} opts
   * @param {import('../queue/queue.mjs').Queue} opts.queue
   * @param {Map<string, object>} opts.jobs job 名 → 定义
   * @param {object} opts.log
   * @param {string} opts.workerId
   * @param {number} [opts.taskTimeoutSeconds]
   */
  constructor({ queue, jobs, log, workerId, taskTimeoutSeconds = 600 }) {
    this.queue = queue;
    this.jobs = jobs;
    this.log = log;
    this.workerId = workerId;
    this.taskTimeout = taskTimeoutSeconds;
    this.busy = false;
  }

  /** 构造 job 执行上下文 */
  makeCtx(task) {
    const jobLog = this.log.child ? this.log.child(task.job) : this.log;
    return {
      payload: task.payload || {},
      task,
      log: jobLog,
      queue: this.queue,
      feishu,
      config: loadConfig(),
      workerId: this.workerId,
      now: () => new Date(),
      /** 派生一个子任务（同 job 不同类型可自行实现） */
      enqueue: (t) => this.queue.enqueue(t),
    };
  }

  /** 带超时执行 */
  async withTimeout(fn, seconds, label) {
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`${label} 执行超时（${seconds}s）`)),
        seconds * 1000
      );
    });
    try {
      return await Promise.race([fn(), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * 抢一个任务并执行。
   * @returns {Promise<{ran:boolean, task?:object, ok?:boolean, error?:string}>}
   */
  async runOne() {
    if (this.busy) return { ran: false };

    const task = this.queue.claim(this.workerId);
    if (!task) return { ran: false };

    const job = this.jobs.get(task.job);
    if (!job) {
      const e = new Error(`没有注册名为 ${task.job} 的 job`);
      this.queue.fail(task.id, e);
      this.log.error(e.message, { taskId: task.id });
      return { ran: true, task, ok: false, error: e.message };
    }

    this.busy = true;
    const startedAt = Date.now();
    this.log.info(`开始执行 ${task.job}`, { taskId: task.id, attempt: task.attempts + 1 });

    try {
      const ctx = this.makeCtx(task);
      const result = await this.withTimeout(
        () => job.run(ctx),
        this.taskTimeout,
        task.job
      );
      this.queue.complete(task.id, result ?? null);
      this.log.info(`执行成功 ${task.job}`, {
        taskId: task.id,
        ms: Date.now() - startedAt,
      });
      return { ran: true, task, ok: true, result };
    } catch (err) {
      const r = this.queue.fail(task.id, err);
      this.log.error(`执行失败 ${task.job}: ${err.message}`, {
        taskId: task.id,
        retry: r.retry,
        attempts: r.attempts,
        nextAt: r.nextAt || null,
      });
      return { ran: true, task, ok: false, error: err.message, retry: r.retry };
    } finally {
      this.busy = false;
    }
  }

  /**
   * 连续执行直到队列空或达到上限。
   * @param {number} maxTasks 单次最多执行几个（默认 5，避免长时间霸占 tick）
   */
  async drain(maxTasks = 5) {
    const results = [];
    for (let i = 0; i < maxTasks; i++) {
      const r = await this.runOne();
      if (!r.ran) break;
      results.push(r);
    }
    return results;
  }
}
