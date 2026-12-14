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

/**
 * cron 的周期长度（毫秒）—— 相邻两个触发点的间隔。
 *
 * 只用来判断「断档是不是真的漏跑了一轮」：
 * 差了几十秒的 health-check 重启不算漏，差了一整天的 collect-trends 才算漏。
 * 对于非等间隔的表达式（如 0 8,20 * * *）取第一个间隔，
 * 8:00→20:00 是 12 小时，用它做门槛偏宽，但宁可少补一次也不要在
 * 一天真正只该跑两轮的任务上补出四轮。
 */
function cronPeriodMs(c) {
  // 周期 = 一天 / 每天响几次。
  // 对 '0 8,20 * * *'：1 分钟×2 小时 = 2 次 → 12 小时；
  // 对 '*/5 * * * *'：12×24 = 288 次 → 5 分钟。
  // 日/周 被限定时不去算真实周期，一律当一天，
  // 宁可少补一次也不要在周任务上补出乱子。
  if (c.domRestricted || c.dowRestricted) return 24 * 3600 * 1000;
  const perDay = c.minute.size * c.hour.size;
  if (!perDay) return 24 * 3600 * 1000;
  return Math.round((24 * 3600 * 1000) / perDay);
}


export class Scheduler {
  /**
   * @param {object} opts
   * @param {import('../queue/queue.mjs').Queue} opts.queue
   * @param {(msg:string, extra?:object)=>void} [opts.log]
   * @param {number} [opts.maxCatchUpMs] 补跑窗口；不传用默认 2 小时
   */
  constructor({ queue, log, state, maxCatchUpMs }) {
    this.queue = queue;
    this.log = log || (() => {});
    this.jobs = new Map();
    this.timers = new Map(); // name -> { nextAt: Date, cron?: compiled, everySeconds?: number }
    /**
     * 跨重启记性（可选）：{ get(name), set(name, iso) }。
     * 传了它，断电 / 关机 / 进程被杀期间错过的那个点会在启动后立刻补跑一次；
     * 不传就退回旧行为：从启动时刻往后算，断档期不补。
     */
    this.state = state || null;
    /**
     * 补跑上限（默认 2 小时）：只在「短暂停摆」时补跑，正常关机过夜不补。
     *
     * 为什么从 7 天收窄到 2 小时（2026-12-14 开机弹 Chrome 事故的第二个教训）：
     *   7 天窗口下，每天开机都会把昨晚到今早错过的 job 全部补跑一遍。
     *   12-14 实测开机一次补跑 11 个 job、最晚的晚了 3693 分钟，其中 metrics-check
     *   直接拉起专用 Chrome 弹了一堆页面。补跑本意是「进程崩了马上自愈」，
     *   不是「把关机这段时间的历史全部回放」——后者既无业务价值又制造副作用。
     *   2 小时覆盖崩溃重启 / 短暂断网；超过它就从当前时刻往后正常排，不补账。
     *
     *   需要更长窗口时用 maxCatchUpMs 显式覆盖（如离线数采场景）。
     */
    this.maxCatchUpMs = maxCatchUpMs ?? (2 * 3600 * 1000);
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

      // 补跑：如果抽屉里记着「上次触发的时间点」，从那儿往后推一格。
      // 推出来的点比现在早 → 说明这中间进程没在（关机 / 被杀 / 崩溃），
      // 就把 nextAt 定在那儿，第一个 tick 立刻补一次，不补第二次。
      const last = this.state?.get(job.name);
      if (last) {
        const lastAt = new Date(last);
        if (!Number.isNaN(lastAt.getTime()) && Date.now() - lastAt.getTime() < this.maxCatchUpMs) {
          const missed = entry.cron
            ? nextRun(entry.cron, lastAt)
            : new Date(lastAt.getTime() + entry.everySeconds * 1000);
          // 只有「断档明显超过自己的周期」才算漏，才值得补。
          // 门槛量的是【上次触发到现在】的空白，不是【错过的点有多旧】——
          // 两个数差一个周期：0 8,20 一天两次（周期=12h），
          // 12-01 20:00 跑过、12-02 08:00 漏了、12:13 才重启，
          // 空白 16h > 周期 12h -> 该补（那个点确实没跑）；
          // 若只看「错过的点(08:00)距现在 4h」，反而判成不该补，漏跑就被吃掉了。
          // 反过来 health-check */5 空白几十秒 < 周期 5min → 不补，
          // 不会一重启就补一次噪音。
          const period = entry.cron ? cronPeriodMs(entry.cron) : entry.everySeconds * 1000;
          const gap = Date.now() - lastAt.getTime();
          if (missed < entry.nextAt && gap >= period) {
            entry.nextAt = missed;
            entry.catchUp = true;
          }
        }
      }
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
      /** true = 断档期错过的点，启动后会立刻补一次 */
      catchUp: Boolean(t.catchUp),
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

      // 断档补跑：这次触发的是「早已过去的点」，说明进程刚被拉起来补账。
      // 补跑不静默发生 —— 日志里要能看出「这一次是被补出来的」，
      // 否则事后排查会误以为定时器当时正常工作。
      if (t.catchUp) {
        const lateMin = Math.round((now - t.nextAt) / 60000);
        this.log(`补跑 ${name}：计划点 ${t.nextAt.toISOString()}，晚 ${lateMin} 分钟`, {
          level: 'warn',
        });
        t.catchUp = false;
      }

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

      // 记下「这个计划点已经处理过」。下次进程起来时，register() 会从这里往后推一格：
      // 推出来的点仍在未来 → 说明断档期没错过东西，正常排队；
      // 推出来的点已经过去 → 说明这中间没跑，当场补一次。
      // 度量：补一次就够了，不补历史洪流——采集 6 个平台只为了拿到现在的热榜，
      // 把三天前的热榜也补一遍只会把队列塞死。
      this.state?.set(name, slot);

      // 推进 nextAt 到未来：同一个 tick 内不重复轮转，但下次启动会回头看断档。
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
