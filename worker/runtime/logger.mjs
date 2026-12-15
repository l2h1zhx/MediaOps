/**
 * 日志
 *
 * 双写：stdout（人类看）+ local/logs/worker-YYYY-MM-DD.log（排查用）。
 * 不引入 pino 之类的依赖，保持零 npm 包。
 */

import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../../adapters/feishu/client.mjs';

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

let currentLevel = 'info';
let logDir = path.join(ROOT, 'local', 'logs');
let stream = null;
let streamDate = null;

export function initLogger({ level = 'info', dir } = {}) {
  currentLevel = LEVELS[level] ? level : 'info';
  if (dir) logDir = dir;
  fs.mkdirSync(logDir, { recursive: true });
  return logger;
}

/** 日志保留天数。data-retention 的 ⑥ 用同一个口径，改这里就够 */
export const LOG_KEEP_DAYS = 14;

/**
 * 清掉超过 LOG_KEEP_DAYS 天的 worker-*.log。
 *
 * 为什么在切日时做而不是专门挂个 job：切日是天然的「一天一次」触发点，
 * 且此刻不在写日志（刚换新文件），删旧文件不会撞上写入句柄。
 * 单个删不掉就跳过 —— 日志清理失败不该影响主流程。
 *
 * @returns {number} 删掉的文件数
 */
function pruneOldLogs() {
  let removed = 0;
  try {
    const cutoff = Date.now() - LOG_KEEP_DAYS * 86400e3;
    for (const n of fs.readdirSync(logDir)) {
      // 只认自己的日志文件；launchd.*.log 由 launchd 持有句柄，绝不能删
      if (!/^worker-\d{4}-\d{2}-\d{2}\.log$/.test(n)) continue;
      const f = path.join(logDir, n);
      try {
        if (fs.statSync(f).mtimeMs < cutoff) { fs.unlinkSync(f); removed += 1; }
      } catch { /* 单个失败不影响其余 */ }
    }
  } catch { /* 目录读不到就放弃，下一天再试 */ }
  return removed;
}

function dailyStream() {
  const today = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const name = `worker-${today.getFullYear()}-${p(today.getMonth() + 1)}-${p(today.getDate())}.log`;
  if (stream && streamDate === name) return stream;
  try {
    stream?.end();
    // 切日 = 上一次的流已经关掉，此时清旧日志最安全
    pruneOldLogs();
    stream = fs.createWriteStream(path.join(logDir, name), { flags: 'a' });
    streamDate = name;
  } catch {
    stream = null;
  }
  return stream;
}

function fmt(level, msg, extra) {
  // 用本地时间。用 toISOString() 会输出 UTC，跟用户看到的时间差 8 小时，排查时会误导
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const time = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(
    d.getHours()
  )}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  let line = `${time} ${level.toUpperCase().padEnd(5)} ${msg}`;
  if (extra && Object.keys(extra).length) {
    line += ' ' + JSON.stringify(extra);
  }
  return line;
}

function emit(level, msg, extra) {
  if (LEVELS[level] < LEVELS[currentLevel]) return;
  const line = fmt(level, msg, extra);

  // stdout：warn/error 走 stderr，便于重定向
  if (level === 'error' || level === 'warn') console.error(line);
  else console.log(line);

  const s = dailyStream();
  s?.write(line + '\n');
}

export const logger = {
  debug: (msg, extra) => emit('debug', msg, extra),
  info: (msg, extra) => emit('info', msg, extra),
  warn: (msg, extra) => emit('warn', msg, extra),
  error: (msg, extra) => emit('error', msg, extra),
  /** 兼容 scheduler 的 (msg, {level}) 签名 */
  log: (msg, opts = {}) => emit(opts.level || 'info', msg, opts.extra),
  child: (prefix) => ({
    debug: (m, e) => emit('debug', `[${prefix}] ${m}`, e),
    info: (m, e) => emit('info', `[${prefix}] ${m}`, e),
    warn: (m, e) => emit('warn', `[${prefix}] ${m}`, e),
    error: (m, e) => emit('error', `[${prefix}] ${m}`, e),
    log: (m, o = {}) => emit(o.level || 'info', `[${prefix}] ${m}`, o.extra),
  }),
  close: () => {
    try {
      stream?.end();
    } catch {
      /* 忽略 */
    }
  },
};

export default logger;
