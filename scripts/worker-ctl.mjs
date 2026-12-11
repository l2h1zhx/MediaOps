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

/** 毫秒 → 人话（状态行里说「心跳 3 分钟前」比「180000ms」有用） */
function fmtSec(ms) {
  const n = Number(ms);
  if (!isFinite(n) || n < 0) return '未知';
  const s = Math.round(n / 1000);
  if (s < 90) return `${s} 秒`;
  const m = Math.round(s / 60);
  if (m < 90) return `${m} 分钟`;
  return `${Math.round(m / 60)} 小时`;
}

const db = openDb(path.join(ROOT, 'local', 'queue.db'));
const q = new Queue(db);

try {
  switch (cmd) {
    case 'status':
      status();
      break;
    case 'alive': {
      // 给外部 watchdog 用的机器可读探测（退出码 0=活，1=死）。
      //
      // 为什么需要这个：健康检查本身跑在 worker 里，worker 死了它就跟着停，
      // **自己查不出自己死了**。这次停摆 16 小时就是这么来的 ——
      // 日志里 800 行错误没人看，因为「看日志的也是它自己」。
      // 唯一能发现「worker 死了」的东西必须在 worker 外面，
      // 所以这里提供一个只读探测：谁都能调（cron / launchd / 监控脚本），
      // 判据统一走 lockStatus，不各自实现一套。
      const st = lockStatus(path.join(ROOT, 'local', 'worker.lock'));
      if (st.locked) {
        console.log(`alive pid=${st.pid} heartbeat=${st.heartbeatAt || 'n/a'}`);
        process.exitCode = 0;
      } else {
        console.log(`dead${st.zombie ? ` zombie=true pid=${st.pid}` : ''}`);
        process.exitCode = 1;
      }
      break;
    }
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

  // 三态之外再加一个「僵尸锁」态。
  // 2026-12-11 事故：只显示「运行中」骗了 16 小时 —— 锁里 PID 被系统复用，
  // 号一直在，但 worker 早停了。现在把「号在但心跳停」单独报出来，
  // 并直接给出处置命令，不用人再去猜。
  if (lock.locked) {
    // 心跳来源为 none(legacy) 说明这是旧版代码写的锁（没 heartbeatAt 字段），
    // 此时只能靠 PID 判断，僵尸锁识别能力还没生效 —— 说清楚，别让人误以为已经安全了。
    const legacy = String(lock.heartbeatSource || '').startsWith('none');
    const ageTxt = legacy
      ? '心跳未启用（旧版锁，重启后生效）'
      : (lock.heartbeatAgeMs >= 0 ? `心跳 ${fmtSec(lock.heartbeatAgeMs)}前` : '心跳未知');
    console.log(`${C.g('●')} 运行中  PID ${lock.pid}  ${ageTxt}  启动于 ${lock.startedAt || '未知'}`);
  } else if (lock.zombie) {
    console.log(`${C.r('✗')} 僵尸锁  PID ${lock.pid} 的号仍被占用，但心跳已停 ${fmtSec(lock.heartbeatAgeMs)}`);
    console.log(`  ${C.y('说明：原 worker 已被强杀、PID 被系统复用，不是真在运行。')}`);
    console.log(`  ${C.y('处置：npm run daemon:install（新 worker 会自动接管僵尸锁，无需手删文件）')}`);
  } else if (lock.corrupt) {
    console.log(`${C.y('○')} 未运行（锁文件损坏，下次启动会自动覆盖）`);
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
