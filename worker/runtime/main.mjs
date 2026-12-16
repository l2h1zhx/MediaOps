#!/usr/bin/env node
/**
 * MediaOps Worker 主进程
 *
 * 常驻进程，做三件事（循环）：
 *   1. 调度器看有没有到点的 job，有就投进队列表
 *   2. 消费器从队列抢一个任务执行（并发 1）
 *   3. 回收租约过期的僵死任务
 *
 * 用法：
 *   node worker/runtime/main.mjs            常驻运行
 *   node worker/runtime/main.mjs --once     跑一轮就退出（测试用）
 *   node worker/runtime/main.mjs --once --force  立刻把所有 job 跑一遍再退出
 *   node worker/runtime/main.mjs --tick 3   自定义 tick 间隔（秒）
 *   node worker/runtime/main.mjs --verbose  输出 debug 日志
 *
 * 业务数据都在飞书，本地 SQLite 只存队列和运行记录。
 */

// node:sqlite 还是实验特性，会打印警告。这里只过滤它，别的警告照常显示。
// 注意：ESM 的 import 会先于本段执行，所以 Warning 可能在替换生效前就发出；
// npm scripts 里统一加了 --no-warnings 兜底。
const origEmitWarning = process.emitWarning;
process.emitWarning = (warning, ...args) => {
  const text = typeof warning === 'string' ? warning : warning?.message || '';
  if (/SQLite is an experimental feature/i.test(text)) return;
  return origEmitWarning.call(process, warning, ...args);
};

import path from 'node:path';
import os from 'node:os';
import { ROOT, ensureAuth } from '../../adapters/feishu/client.mjs';
import { loadConfig } from '../../adapters/feishu/records.mjs';
import { openDb } from '../queue/db.mjs';
import { Queue } from '../queue/queue.mjs';
import { Consumer } from '../queue/consumer.mjs';
import { Scheduler } from '../scheduler/scheduler.mjs';
import { applyJobSchedule, loadScheduleOverrides } from '../scheduler/schedule-config.mjs';
import { createStateStore } from '../scheduler/state.mjs';
import { jobMap } from '../jobs/index.mjs';
import { initLogger, logger } from './logger.mjs';
import { acquireLock } from './lock.mjs';

const ARGV = process.argv.slice(2);
const ONCE = ARGV.includes('--once');
const FORCE = ARGV.includes('--force');
const VERBOSE = ARGV.includes('--verbose');
const TICK = Number(ARGV[ARGV.includes('--tick') ? ARGV.indexOf('--tick') + 1 : -1]) || 5;

const LOCK_FILE = path.join(ROOT, 'local', 'worker.lock');
const DB_FILE = path.join(ROOT, 'local', 'queue.db');

let lock = null;
let db = null;
let running = false;
let stopping = false;
const workerId = `${os.hostname()}#${process.pid}`;

async function main() {
  const cfg = loadConfig();
  const wcfg = cfg.worker || {};

  initLogger({ level: VERBOSE ? 'debug' : wcfg.log_level || 'info' });
  logger.info('MediaOps Worker 启动', {
    pid: process.pid,
    tick: TICK,
    once: ONCE,
    node: process.version,
  });

  // 1. 单实例锁
  // 心跳过期阈值：默认 120 秒。AI 任务单条可跑 60 秒，主循环会被阻塞，
  // 阈值必须大于「最长的单任务耗时」，否则健康 worker 会被自己人当僵尸接管。
  // 允许用配置覆盖（config.worker.heartbeat_stale_seconds），默认不配。
  lock = acquireLock(LOCK_FILE, {
    heartbeatStaleMs: (Number(wcfg.heartbeat_stale_seconds) || 0) * 1000 || undefined,
    warn: (m) => logger.warn(m),
  });
  logger.info('已获取运行锁', { pid: lock.pid });

  // 2. 飞书授权
  const auth = await ensureAuth({ warnDays: 3 });
  logger.info('飞书授权就绪', {
    user: auth.userName,
    expiresInDays: auth.expiresInDays === null ? null : Number(auth.expiresInDays.toFixed(1)),
  });
  for (const w of auth.warnings) logger.warn(w);

  // 3. 队列
  db = openDb(DB_FILE);
  const queue = new Queue(db, {
    retryDelaySeconds: wcfg.retry_delay_seconds ?? 60,
  });
  const lockTimeout = wcfg.lock_timeout_seconds ?? 600;
  const reaped = queue.reapExpired(lockTimeout);
  if (reaped) logger.warn(`回收了 ${reaped} 个租约过期的任务`);

  // 4. 调度器 + 消费者
  const jobs = jobMap();
  // 补跑窗口可配（分钟）：默认 2 小时，只在崩溃/短暂断档时补。
  // 设 0 表示完全不补跑。开机过夜这种长断档不该回放一整晚的 job ——
  // 12-14 就是补跑 metrics-check 把专用 Chrome 弹了出来。
  const catchUpMin = Number(wcfg.catch_up_window_minutes);
  const scheduler = new Scheduler({
    queue,
    log: (m, o) => logger.log(m, o),
    state: createStateStore(db),
    maxCatchUpMs: Number.isFinite(catchUpMin) && catchUpMin >= 0
      ? catchUpMin * 60 * 1000
      : undefined,
  });
  // 用户自定义定时（config/schedules.json，可选）：不写就用各 job 代码默认；非法覆盖 warn 后回退
  const scheduleOverrides = loadScheduleOverrides((m) => logger.warn(m));
  for (const job of jobs.values()) scheduler.register(applyJobSchedule(job, scheduleOverrides, (m) => logger.warn(m)));

  const consumer = new Consumer({
    queue,
    jobs,
    log: logger,
    workerId,
    taskTimeoutSeconds: lockTimeout,
  });

  logger.info('调度表', {
    jobs: scheduler.describe().map((j) => ({
      name: j.name,
      desc: j.desc,
      enabled: j.enabled,
      nextAt: j.nextAt,
      catchUp: j.catchUp || undefined,
    })),
  });

  if (FORCE) {
    scheduler.forceNow();
    logger.info('--force：所有 job 立即触发一次');
  }

  // 5. 优雅退出
  const shutdown = (sig) => {
    if (stopping) return;
    stopping = true;
    logger.info(`收到 ${sig}，等待当前任务结束后退出`);
    setTimeout(() => {
      logger.warn('等待超时，强制退出');
      cleanup();
      process.exit(1);
    }, 30_000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  // 6. 主循环
  //
  // 心跳必须**独立于主循环**：`consumer.drain()` 里跑一条 AI 任务要 30~60 秒，
  // 这期间主循环整个被阻塞，如果把心跳写在循环体里，它就跟着停 60 秒 ——
  // 而阈值是 120 秒，一个稍长的任务就能让锁「看起来死了」，被别的 worker 抢走。
  // 用单独定时器（每 5 秒）就与任务耗时彻底解耦。
  const heartbeatTimer = setInterval(() => {
    const ok = lock.heartbeat();
    if (!ok) {
      // 锁已不属于自己（被别人接管）：继续跑就会双写，必须立刻停
      logger.error('心跳失败：运行锁已被其他进程接管，本进程立即退出以免双写');
      stopping = true;
    }
  }, 5000);
  heartbeatTimer.unref();   // 不让定时器单独撑住进程，退出时自动清掉

  running = true;
  while (running && !stopping) {
    const t0 = Date.now();
    try {
      const fired = scheduler.tick();
      if (fired.length) logger.debug('触发 job', { jobs: fired });

      await consumer.drain(ONCE ? 100 : 5);

      if (ONCE) break;
    } catch (e) {
      logger.error(`主循环异常：${e.message}`, { stack: VERBOSE ? e.stack : undefined });
    }

    const elapsed = Date.now() - t0;
    const wait = Math.max(500, TICK * 1000 - elapsed);
    await sleep(wait);
  }
  clearInterval(heartbeatTimer);

  if (ONCE) {
    const stats = queue.stats();
    logger.info('单轮执行完成', { queue: stats, runs: queue.recentRuns(5).length });
  }

  cleanup();
  logger.info('Worker 已退出');
  process.exit(0);
}

function cleanup() {
  running = false;
  try {
    db?.close();
  } catch {
    /* 忽略 */
  }
  try {
    lock?.release();
  } catch {
    /* 忽略 */
  }
  logger.close();
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

main().catch((e) => {
  logger.error(`启动失败：${e.message}`, { stack: VERBOSE ? e.stack : undefined });
  cleanup();
  process.exit(1);
});
