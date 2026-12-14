/**
 * 调度器补跑窗口回归（2026-12-14 开机弹 Chrome 事故后新加）
 *
 * 钉住的事故：launchd 开机启动 worker → scheduler catchUp 把停机期间错过的 11 个
 * job 全部补跑 → metrics-check 调 hub metrics → ensureChrome() → 开机弹出专用 Chrome
 * 和一堆创作者后台页。实测日志里补跑晚 3693 分钟（≈2.5 天）。
 *
 * 根因不是「补跑机制本身错」，而是窗口 7 天太宽：正常关机过夜/周末也触发补跑。
 * 修复后默认窗口 2 小时，只补崩溃/短暂断档，长断档从当前时刻正常往后排。
 *
 * 两组断言都要有：
 *   ① 短断档（<2h）仍要补 —— 否则崩溃自愈能力被误删
 *   ② 长断档（过夜 >2h）不补 —— 这才是本次事故的直接防线
 *   ③ maxCatchUpMs 可显式覆盖 —— 留给确实需要长窗口的场景
 */
import { Scheduler } from '../../worker/scheduler/scheduler.mjs';

let pass = 0, fail = 0;
const say = (ok, msg) => { if (ok) { pass++; console.log('  ok   ' + msg); } else { fail++; console.log('  FAIL ' + msg); } };

// 极简 queue stub：只记录 enqueue 调用，不碰 SQLite
function fakeQueue() {
  const calls = [];
  return {
    calls,
    enqueue(t) { calls.push(t); return { id: calls.length }; },
  };
}
function fakeState(lastIso) {
  let v = lastIso;
  return { get: () => v, set: (_n, iso) => { v = iso; } };
}
const HOUR = 3600 * 1000;

function makeScheduler({ lastHoursAgo, maxMs }) {
  const q = fakeQueue();
  const s = new Scheduler({ queue: q, state: fakeState(new Date(Date.now() - lastHoursAgo * HOUR).toISOString()), ...(maxMs != null ? { maxCatchUpMs: maxMs } : {}) });
  let fired = 0;
  s.register({
    name: 'demo',
    cron: '0 * * * *',       // 每小时整点
    run: async () => { fired++; },
  });
  return { s, q, fired: () => fired };
}

console.log('[A] 短断档仍要补（崩溃自愈能力不能丢）');
{
  const { s, q } = makeScheduler({ lastHoursAgo: 1 });
  say(s.maxCatchUpMs === 2 * HOUR, '默认补跑窗口是 2 小时');
  s.tick();
  say(q.calls.length === 1, '1 小时前的断档补跑 1 次');
  say(q.calls[0].key.includes('demo:'), '补跑入队 key 带 job 名');
}

console.log('[B] 长断档不补（过夜关机不该回放历史）');
{
  const { s, q } = makeScheduler({ lastHoursAgo: 15 }); // 昨晚关机，今早开机
  s.tick();
  say(q.calls.length === 0, '15 小时断档不补跑（本次事故的直接防线）');
  const t = s.timers.get('demo');
  say(t.catchUp !== true, '没有被标记成 catchUp');
}

console.log('[C] 刚好卡在窗口边界');
{
  const near = makeScheduler({ lastHoursAgo: 1.9 });
  near.s.tick();
  say(near.q.calls.length === 1, '1.9 小时（窗口内）补跑');
  const far = makeScheduler({ lastHoursAgo: 2.1 });
  far.s.tick();
  say(far.q.calls.length === 0, '2.1 小时（超窗口）不补');
}

console.log('[D] maxCatchUpMs 可显式覆盖');
{
  const { s, q } = makeScheduler({ lastHoursAgo: 50, maxMs: 7 * 24 * HOUR });
  say(s.maxCatchUpMs === 7 * 24 * HOUR, '显式传入的长窗口被采用');
  s.tick();
  say(q.calls.length === 1, '长窗口下 50 小时断档补跑');
}

console.log('[E] 传 null 退回「不补跑」语义');
{
  const q = fakeQueue();
  const s = new Scheduler({ queue: q, state: fakeState(new Date(Date.now() - HOUR).toISOString()), maxCatchUpMs: 0 });
  s.register({ name: 'demo', cron: '0 * * * *', run: async () => {} });
  s.tick();
  say(s.maxCatchUpMs === 0, 'maxCatchUpMs=0 被保留');
  say(q.calls.length === 0, '窗口 0 时任何断档都不补');
}

console.log(`\n结论: ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
