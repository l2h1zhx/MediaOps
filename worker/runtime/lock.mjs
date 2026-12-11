/**
 * 单实例锁
 *
 * 用 PID 文件防止同时跑起两个 Worker（两个进程抢队列虽然靠数据库锁也能防重复执行，
 * 但会产生重复的定时入队日志、双倍飞书调用，没必要）。
 *
 * ⚠️ 2026-12-11 事故（本文件全部设计理由都来自这次事故）：
 *   12-10 19:28:40 worker 收到 SIGTERM，日志停在「等待当前任务结束后退出」，
 *   之后**没有**「Worker 已退出」—— 进程是被强杀的（SIGKILL 不触发 exit 钩子），
 *   所以 `process.on('exit', release)` 那次兜底清理没机会跑，锁文件留在盘上。
 *   接着 launchd 每 30 秒重启，**每一次都报「已有 Worker 在运行（PID 494）」**，
 *   连续失败 16 小时（err 日志 800+ 行），采集/选题/日报全停。
 *
 *   根因不是「忘了删锁」，而是原判定只做 `process.kill(pid, 0)`：
 *   那个 PID 早被系统回收、号被别的进程占用，于是「这个号存在」被当成「那个 worker 活着」
 *   —— **陈旧锁永远判不出来**。这是 PID 复用（PID reuse）的教科书坑：
 *   PID 只能证明「这个号被占用」，不能证明「占用它的还是当初那个进程」。
 *
 * 修法：加**心跳**（heartbeat）。
 *   worker 每个 tick 更新锁文件的 heartbeatAt（并 touch 文件）；
 *   抢锁时同时看两件事，**都为真才算真在运行**：
 *     ① PID 活着  → 号被占用
 *     ② 心跳新鲜  → 占用它的那个进程还在干活
 *   心跳过期即当僵尸锁接管，但**不静默**：打出接管原因，方便事后追。
 *
 *   为什么不用「比对进程启动时间」（ps/lsof）：本项目零依赖，且沙箱里 ps 被禁
 *   （实测 Operation not permitted）；心跳只需要 fs，跨平台、无权限问题，
 *   而且能同时覆盖 SIGKILL、休眠被杀、机器断电三种情况。
 *
 * 兼容：老锁文件没有 heartbeatAt 时退回看文件 mtime（worker 每 tick 都 touch，
 *   mtime 天然就是心跳），这样升级后第一次启动不会把健康 worker 误判成僵尸。
 */

import fs from 'node:fs';
import path from 'node:path';

/** 心跳多久算过期。见 DEFAULT_HEARTBEAT_STALE_MS 注释 */
var DEFAULT_HEARTBEAT_STALE_MS = 120000;

/** 进程是否活着。只能证明「号被占用」，不能证明是谁占用 —— 见文件头 */
function isAlive(pid) {
  if (!pid || Number.isNaN(pid)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

/**
 * 心跳是否新鲜。
 *
 * ⚠️ 2026-12-11 第二次踩坑（改完第一版当天就踩到）：
 *   第一版「老锁文件没 heartbeatAt 就退回看 mtime」。实测**误报僵尸**：
 *   正在干活的 worker 跑一个 60 秒 AI 任务时，主循环被阻塞、文件不被 touch，
 *   mtime 一过 120 秒就被判成僵尸 —— 而它活得好好的。
 *   更糟的是这种误判会触发「接管」，两个 worker 并存。
 *
 *   所以：**mtime 不能当心跳**。只有显式写了 heartbeatAt 的锁才能判新鲜度；
 *   没有该字段（老代码写的锁 / 升级过渡期）→ 只认 PID，退回旧行为，
 *   宁可漏判僵尸（人会看到日志停在老时间），也不要误杀健康 worker。
 *   错误方向的代价不对称：漏判 = 服务停着（看得见）；误判 = 双写（不好发现）。
 *
 * @returns {{fresh:boolean, ageMs:number, at:number|null, source:string}}
 */
function heartbeatState(info, file, staleMs) {
  var raw = info && info.heartbeatAt;
  if (!raw) {
    // 老锁文件：不判新鲜度。返回 fresh=true 让调用方退回「只认 PID」
    return { fresh: true, ageMs: -1, at: null, source: 'none(legacy)' };
  }
  var t = Date.parse(raw);
  if (!isFinite(t)) {
    return { fresh: true, ageMs: -1, at: null, source: 'none(bad)' };
  }
  var age = Date.now() - t;
  return { fresh: age < staleMs, ageMs: age, at: t, source: 'heartbeatAt' };
}

/** 秒数给人看的简短描述 */
function fmtAge(ms) {
  if (!isFinite(ms) || ms < 0) return '未知';
  var s = Math.round(ms / 1000);
  if (s < 90) return s + ' 秒';
  var m = Math.round(s / 60);
  if (m < 90) return m + ' 分钟';
  return Math.round(m / 60) + ' 小时';
}

/**
 * 获取锁。失败时抛出带指引的错误。
 *
 * @param {string} file 锁文件路径
 * @param {object} [opts]
 * @param {number} [opts.heartbeatStaleMs] 心跳过期阈值，默认 120000
 * @param {function} [opts.warn] 接管僵尸锁时的告警（默认 console.warn）
 * @returns {{pid:number, file:string, heartbeat:function, release:function}}
 */
export function acquireLock(file, opts) {
  var o = opts || {};
  var staleMs = Number(o.heartbeatStaleMs) > 0 ? Number(o.heartbeatStaleMs) : DEFAULT_HEARTBEAT_STALE_MS;
  var warn = typeof o.warn === 'function' ? o.warn : function (m) { console.warn(m); };

  fs.mkdirSync(path.dirname(file), { recursive: true });

  if (fs.existsSync(file)) {
    var info = null;
    try {
      info = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      /* 内容坏了当陈旧锁 */
    }

    if (info && info.pid && isAlive(info.pid)) {
      var hb = heartbeatState(info, file, staleMs);
      if (hb.fresh) {
        throw new Error(
          '已有 Worker 在运行（PID ' + info.pid + '，启动于 ' + (info.startedAt || '未知') +
            '，心跳 ' + fmtAge(hb.ageMs) + ' 前）。如果确认没在跑，删掉 ' + file + ' 再试。'
        );
      }
      // 号还占着但心跳停了 → PID 已被别的进程复用，接管
      warn(
        '接管僵尸锁：PID ' + info.pid + ' 的号仍被占用，但心跳已停 ' + fmtAge(hb.ageMs) +
          '（阈值 ' + fmtAge(staleMs) + '，依据 ' + hb.source + '）。' +
          '这说明原 worker 已被强杀且 PID 被复用，不是真在运行。'
      );
    }
  }

  var self = {
    pid: process.pid,
    startedAt: new Date().toISOString(),
    heartbeatAt: new Date().toISOString(),
    cwd: process.cwd(),
  };
  fs.writeFileSync(file, JSON.stringify(self, null, 2), 'utf8');

  /**
   * 心跳：只更新自己持有的锁。
   * 若锁文件的 pid 已经不是自己（被接管了），就停手 ——
   * 否则两个 worker 会互相覆盖心跳，锁彻底失去意义。
   */
  var beat = function () {
    try {
      var cur = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (cur.pid !== process.pid) return false;
      cur.heartbeatAt = new Date().toISOString();
      fs.writeFileSync(file, JSON.stringify(cur, null, 2), 'utf8');
      return true;
    } catch {
      return false;
    }
  };

  var released = false;
  var release = function () {
    if (released) return;
    released = true;
    try {
      var cur = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (cur.pid === process.pid) fs.unlinkSync(file);
    } catch {
      /* 文件已不在，忽略 */
    }
  };

  process.on('exit', release);

  return { pid: process.pid, file: file, heartbeat: beat, release: release };
}

/** 读取当前锁状态（不获取），给状态命令用 */
export function lockStatus(file, opts) {
  if (!fs.existsSync(file)) return { locked: false, stale: false };
  try {
    var info = JSON.parse(fs.readFileSync(file, 'utf8'));
    var alive = isAlive(info.pid);
    var staleMs = Number(opts && opts.heartbeatStaleMs) > 0
      ? Number(opts.heartbeatStaleMs) : DEFAULT_HEARTBEAT_STALE_MS;
    var hb = heartbeatState(info, file, staleMs);
    // 真在运行 = 号活着 且 心跳新鲜
    var locked = alive && hb.fresh;
    return {
      locked: locked,
      stale: !locked,
      zombie: alive && !hb.fresh,   // 号被占但心跳停 → PID 复用
      pid: info.pid,
      startedAt: info.startedAt,
      heartbeatAt: info.heartbeatAt,
      heartbeatAgeMs: hb.ageMs,
      heartbeatSource: hb.source,
      cwd: info.cwd,
    };
  } catch {
    return { locked: false, stale: true, corrupt: true };
  }
}
