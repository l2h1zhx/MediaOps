/**
 * 单实例锁回归（2026-12-11 事故后新加）
 *
 * 钉住的事故：12-10 19:28 worker 被强杀 → 锁文件残留 →
 * launchd 每 30 秒重启、每次都报「已有 Worker 在运行（PID 494）」→
 * **连续失败 16 小时**，采集/选题/日报全停。
 *
 * 根因不是「忘了删锁」，而是只判 `process.kill(pid, 0)`：
 * PID 会被系统复用，号一直在 → 陈旧锁永远判不出来。
 *
 * 这组断言必须覆盖两个方向（只测一个方向最容易写出「看起来对」的实现）：
 *   ① 真僵尸要能识别（PID 被复用、心跳停了）
 *   ② **健康 worker 不能误判**（长任务阻塞主循环时心跳也是「旧」的）
 * 方向②比①更要紧：误判会导致两个 worker 并存、双写飞书。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { acquireLock, lockStatus } from '../../worker/runtime/lock.mjs';

let pass = 0, fail = 0;
const say = (ok, msg) => { if (ok) { pass++; console.log('  ok   ' + msg); } else { fail++; console.log('  FAIL ' + msg); } };

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lock-test-'));
const tmp = (n) => path.join(dir, n);
const write = (f, obj) => fs.writeFileSync(f, JSON.stringify(obj, null, 2), 'utf8');
const agoIso = (ms) => new Date(Date.now() - ms).toISOString();

console.log('[A] 正常抢锁与释放');
{
  const f = tmp('a.lock');
  const l = acquireLock(f, { warn: () => {} });
  say(fs.existsSync(f), '抢锁后锁文件存在');
  const info = JSON.parse(fs.readFileSync(f, 'utf8'));
  say(info.pid === process.pid, '锁里记的是自己的 PID');
  say(!!info.heartbeatAt, '抢锁时就写入 heartbeatAt（新锁一定带心跳）');
  say(lockStatus(f).locked === true, '刚抢的锁判为「运行中」');
  l.release();
  say(!fs.existsSync(f), '释放后锁文件被删除');
  say(lockStatus(f).locked === false, '释放后判为「未运行」');
}

console.log('\n[B] 真僵尸锁：PID 被复用 + 心跳停了 → 必须能接管');
{
  const f = tmp('b.lock');
  // 用自己这个活着的 PID 模拟「号被别的进程占用」（PID 复用就是这个效果）
  write(f, { pid: process.pid, startedAt: agoIso(3600_000), heartbeatAt: agoIso(600_000) });
  const st = lockStatus(f, { heartbeatStaleMs: 120_000 });
  say(st.zombie === true, '号活着但心跳停 10 分钟 → 判为僵尸锁');
  say(st.locked === false, '僵尸锁不算「运行中」');

  const warns = [];
  const l = acquireLock(f, { heartbeatStaleMs: 120_000, warn: (m) => warns.push(m) });
  say(warns.length === 1, '接管僵尸锁时打了一条告警（不静默）');
  say(/心跳已停/.test(warns[0] || ''), '告警里写明「心跳已停」这个判据');
  const after = JSON.parse(fs.readFileSync(f, 'utf8'));
  say(after.pid === process.pid && after.heartbeatAt !== agoIso(600_000), '接管后锁换成了自己');
  l.release();
}

console.log('\n[C] 健康 worker 不能误判（long-task 场景）');
{
  const f = tmp('c.lock');
  // 心跳 30 秒前（阈值 120 秒）→ 还有效
  write(f, { pid: process.pid, startedAt: agoIso(3600_000), heartbeatAt: agoIso(30_000) });
  const st = lockStatus(f, { heartbeatStaleMs: 120_000 });
  say(st.locked === true && st.zombie === false, '心跳 30 秒前 → 正常运行，不判僵尸');

  let threw = false;
  try { acquireLock(f, { heartbeatStaleMs: 120_000, warn: () => {} }); }
  catch (e) { threw = /已有 Worker 在运行/.test(e.message); }
  say(threw, '健康锁存在时拒绝启动第二个 worker（防双写）');
}

console.log('\n[D] 老锁文件（无 heartbeatAt）不能因 mtime 旧被误杀');
{
  const f = tmp('d.lock');
  // 模拟旧版代码写的锁：没有 heartbeatAt
  write(f, { pid: process.pid, startedAt: agoIso(7200_000) });
  // 把文件 mtime 改到 1 小时前（旧实现会因此判「僵尸」并接管 → 双写）
  const old = new Date(Date.now() - 3600_000);
  fs.utimesSync(f, old, old);

  const st = lockStatus(f, { heartbeatStaleMs: 120_000 });
  say(st.locked === true, '老锁只按 PID 判断，mtime 旧也不判僵尸（否则会双写）');
  say(st.zombie === false, '老锁不报僵尸');

  let threw = false;
  try { acquireLock(f, { heartbeatStaleMs: 120_000, warn: () => {} }); }
  catch (e) { threw = true; }
  say(threw, '老锁 + 进程活着 → 仍然拒绝第二个 worker');
}

console.log('\n[E] 心跳真的能被更新（否则阈值毫无意义）');
{
  const f = tmp('e.lock');
  const l = acquireLock(f, { warn: () => {} });
  const t1 = JSON.parse(fs.readFileSync(f, 'utf8')).heartbeatAt;
  await new Promise((r) => setTimeout(r, 20));
  say(l.heartbeat() === true, 'heartbeat() 返回 true（自己持有锁）');
  const t2 = JSON.parse(fs.readFileSync(f, 'utf8')).heartbeatAt;
  say(t1 !== t2, '心跳时间戳被更新了');
  l.release();
}

console.log('\n[F] 锁被别人接管后，原持有者必须停止心跳');
{
  const f = tmp('f.lock');
  const l = acquireLock(f, { warn: () => {} });
  // 模拟被接管：把 pid 改成别人
  write(f, { pid: 999999, startedAt: agoIso(1000), heartbeatAt: agoIso(1000) });
  say(l.heartbeat() === false, '锁不属于自己时 heartbeat() 返回 false');
  const cur = JSON.parse(fs.readFileSync(f, 'utf8'));
  say(cur.pid === 999999, '没有覆盖别人的心跳（否则两个 worker 互相踩）');
  // release 也不该删别人的锁
  l.release();
  say(fs.existsSync(f), 'release() 不删别人的锁文件');
}

console.log('\n[G] 坏文件 / 不存在 / 空值都不炸');
{
  const f = tmp('g.lock');
  fs.writeFileSync(f, '{坏掉的 JSON', 'utf8');
  const st = lockStatus(f);
  say(st.locked === false, '坏 JSON → 未运行，不抛异常');
  const l = acquireLock(f, { warn: () => {} });
  say(fs.existsSync(f), '坏锁能被直接覆盖');
  l.release();
  say(lockStatus(tmp('nope.lock')).locked === false, '文件不存在 → 未运行');
  write(f, {});
  say(lockStatus(f).locked === false, '锁里没 PID → 未运行');
  write(f, { pid: 'abc' });
  say(lockStatus(f).locked === false, 'PID 非数字 → 未运行');
}

console.log(`\n${fail ? '有失败：' : '全部通过：'}${pass} 通过 / ${fail} 失败`);
fs.rmSync(dir, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
