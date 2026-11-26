#!/usr/bin/env node
/**
 * Worker 控制台
 *
 * 用法：
 *   node scripts/worker-ctl.mjs status        队列/调度状态 + 运行锁
 *   node scripts/worker-ctl.mjs dead          列出 dead 任务
 *   node scripts/worker-ctl.mjs retry <id>    把 dead 任务重新排队
 *   node scripts/worker-ctl.mjs drop <id>     彻底删除一条任务
 *   node scripts/worker-ctl.mjs runs [n]      最近 n 次运行记录
 *   node scripts/worker-ctl.mjs enqueue <job> [json]  手动投一个任务
 *
 * 好处：Worker 在后台跑的时候，不用停进程就能处理卡住的任务。
 */

import path from 'node:path';
import { ROOT } from '../adapters/feishu/client.mjs';
import { openDb } from '../worker/queue/db.mjs';
import { Queue } from '../worker/queue/queue.mjs';
import { lockStatus } from '../worker/runtime/lock.mjs';
import { Scheduler } from '../worker/scheduler/scheduler.mjs';
import { jobMap } from '../worker/jobs/index.mjs';

const C = {
  g: (s) => `\x1b[32m${s}\x1b[0m`,
  r: (s) => `\x1b[31m${s}\x1b[0m`,
  y: (s) => `\x1b[33m${s}\x1b[0m`,
  gray: (s) => `\x1b[90m${s}\x1b[0m`,
  b: (s) => `\x1b[1m${s}\x1b[0m`,
};

const ARGV = process.argv.slice(2);
const cmd = ARGV[0] || 'status';

const db = openDb(path.join(ROOT, 'local', 'queue.db'));
const q = new Queue(db);

try {
  switch (cmd) {
    case 'status':
      status();
      break;
    case 'dead':
      dead();
      break;
    case 'retry':
      retry(ARGV[1]);
      break;
    case 'drop':
      drop(ARGV[1]);
      break;
    case 'runs':
      runs(Number(ARGV[1]) || 15);
      break;
    case 'enqueue':
      enqueue(ARGV[1], ARGV[2]);
      break;
    case 'jobs':
      jobs();
      break;
    default:
      console.log(`未知命令：${cmd}`);
      console.log('可用：status | dead | retry <id> | drop <id> | runs [n] | enqueue <job> [json] | jobs');
      process.exit(1);
  }
} finally {
  db.close();
}

// ---------- 命令实现 ----------

function status() {
  const lock = lockStatus(path.join(ROOT, 'local', 'worker.lock'));

  console.log(`\n${C.b('== Worker 状态 ==')}\n`);

  if (lock.locked) {
    console.log(`${C.g('●')} 运行中  PID ${lock.pid}  启动于 ${lock.startedAt || '未知'}`);
  } else if (lock.stale) {
    console.log(`${C.y('○')} 未运行（发现陈旧锁 PID ${lock.pid}，下次启动会自动覆盖）`);
  } else {
    console.log(`${C.gray('○')} 未运行`);
  }

  const stats = q.stats();
  console.log(`\n${C.b('队列')}`);
  if (!Object.keys(stats).length) {
    console.log(`  ${C.gray('空')}`);
  } else {
    const order = ['pending', 'running', 'done', 'dead'];
    for (const k of order) {
      if (stats[k]) console.log(`  ${k.padEnd(8)} ${stats[k]}`);
    }
    for (const k of Object.keys(stats)) {
      if (!order.includes(k)) console.log(`  ${k.padEnd(8)} ${stats[k]}`);
    }
  }

  const running = q.running();
  if (running.length) {
    console.log(`\n${C.b('正在执行')}`);
    for (const r of running) {
      const flag = r.expired ? C.y(' [租约已过期]') : '';
      console.log(`  #${r.id} ${r.job}  锁定于 ${r.locked_at}${flag}`);
    }
  }

  const recent = q.recentRuns(5);
  if (recent.length) {
    console.log(`\n${C.b('最近运行')}`);
    for (const r of recent) {
      const icon = r.status === 'done' ? C.g('✓') : r.status === 'dead' ? C.r('✗') : C.y('↻');
      console.log(`  ${icon} ${r.job.padEnd(16)} ${r.status.padEnd(6)} ${r.started_at}`);
    }
  }
  console.log('');
}

function dead() {
  const list = q.dead(50);
  console.log(`\n${C.b('== dead 任务 ==')}\n`);
  if (!list.length) {
    console.log(`${C.g('✓')} 没有 dead 任务\n`);
    return;
  }
  for (const t of list) {
    console.log(`${C.r('#')}${t.id} ${C.b(t.job)}  尝试 ${t.attempts}/${t.max_attempts}  键 ${C.gray(t.task_key)}`);
    if (t.last_error) console.log(`    ${C.gray(t.last_error.slice(0, 200))}`);
    console.log(`    重试：npm run retry ${t.id}    删除：node scripts/worker-ctl.mjs drop ${t.id}`);
    console.log('');
  }
}

function retry(id) {
  const n = Number(id);
  if (!n) {
    console.log('用法：node scripts/worker-ctl.mjs retry <task-id>');
    process.exit(1);
  }
  const t = q.getById(n);
  if (!t) {
    console.log(`${C.r('✗')} 任务 #${n} 不存在`);
    process.exit(1);
  }
  if (q.revive(n)) {
    console.log(`${C.g('✓')} 任务 #${n}（${t.job}）已重新排队，下次 tick 会执行`);
  } else {
    console.log(`${C.r('✗')} 重排失败`);
    process.exit(1);
  }
}

function drop(id) {
  const n = Number(id);
  if (!n) {
    console.log('用法：node scripts/worker-ctl.mjs drop <task-id>');
    process.exit(1);
  }
  if (q.drop(n)) console.log(`${C.g('✓')} 任务 #${n} 已删除`);
  else {
    console.log(`${C.r('✗')} 任务 #${n} 不存在`);
    process.exit(1);
  }
}

function runs(n) {
  const list = q.recentRuns(n);
  console.log(`\n${C.b(`== 最近 ${list.length} 次运行 ==`)}\n`);
  for (const r of list) {
    const icon = r.status === 'done' ? C.g('✓') : r.status === 'dead' ? C.r('✗') : C.y('↻');
    const dur = r.duration_ms != null ? `${r.duration_ms}ms` : '-';
    console.log(`${icon} ${String(r.id).padStart(4)} ${r.job.padEnd(16)} ${r.status.padEnd(6)} ${dur.padStart(8)}  ${r.started_at}`);
    if (r.error) console.log(`     ${C.gray(r.error.slice(0, 160))}`);
  }
  console.log('');
}

function enqueue(job, jsonArg) {
  if (!job) {
    console.log('用法：node scripts/worker-ctl.mjs enqueue <job> [json]');
    process.exit(1);
  }
  const known = [...jobMap().keys()];
  if (!known.includes(job)) {
    console.log(`${C.r('✗')} 没有注册名为 ${job} 的 job`);
    console.log(`可用：${known.join(', ')}`);
    process.exit(1);
  }
  let payload = {};
  if (jsonArg) {
    try {
      payload = JSON.parse(jsonArg);
    } catch (e) {
      console.log(`${C.r('✗')} payload 不是合法 JSON：${e.message}`);
      process.exit(1);
    }
  }
  const key = `manual:${job}:${Date.now()}`;
  const r = q.enqueue({ job, key, payload, priority: 100 });
  console.log(`${C.g('✓')} 已入队 #${r.id} ${job}（key=${key}）`);
}

function jobs() {
  const map = jobMap();
  const scheduler = new Scheduler({ queue: q });
  for (const j of map.values()) scheduler.register(j);

  console.log(`\n${C.b('== 已注册 job ==')}\n`);
  for (const d of scheduler.describe()) {
    console.log(`  ${d.name.padEnd(18)} ${d.desc.padEnd(14)} ${d.enabled ? C.g('启用') : C.gray('停用')}`);
  }
  console.log('');
}
