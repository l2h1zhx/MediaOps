/**
 * Worker 看门狗 —— ⚠️ 已于 2026-12-14 废弃，launchd 服务已卸载
 *
 * 废弃原因：worker.plist 后来改成 KeepAlive=true（launchd 原生保证进程死了自动重启），
 * 本脚本的「探测+拉起」职责被完全覆盖。两套并存反而互相抢锁：
 * watchdog 用 node v22、launchd worker 用 v24，12-14 凌晨同时拉起过两个进程，
 * 日志里刷「已有 Worker 在运行」。现只保留 launchd worker 一套（系统原生、零额外代码）。
 *
 * 下面保留当年的事故分析，供以后理解为什么 worker.plist 必须有 KeepAlive。
 * 需要手动探活时用 `npm run alive`；不要再 `npm run watchdog:install`。
 *
 * 为什么曾经必须有这个东西（2026-12-11 事故的直接教训）：
 *   12-10 19:28 worker 停了，直到 12-11 11:41 才被人发现，**中间 16 小时全系统停摆**。
 *   原有的 health-check 跑在 worker 自己的队列里 —— worker 死了它就跟着死，
 *   **自己查不出自己死了**。日志里 800 行错误也没人看，因为「看日志的也是它自己」。
 *
 *   结论：能发现「worker 死了」的东西**必须在 worker 外面**。
 *   这个脚本就是那个外面：独立进程、独立 launchd 服务、只读探测 + 必要时拉起。
 *
 * 判据（复用 worker-ctl alive，不另写一套）：
 *   退出码 0 = 心跳新鲜，什么都不做
 *   退出码 1 = 死了/僵尸 → 拉起
 *
 * 为什么用 launchd StartInterval 而不是自己常驻循环：
 *   常驻循环会变成「第二个 worker」，自己也需要被看门，无限套娃。
 *   launchd 每 N 分钟跑一次、跑完就退，进程用完即走，天然可靠。
 *
 * 用法：
 *   node scripts/watchdog.mjs            检查一次，死了就拉起（给 launchd 用）
 *   node scripts/watchdog.mjs --dry      只检查不拉起（人工排查用）
 *   node scripts/watchdog.mjs --install  装 launchd 服务（每 5 分钟一次）
 */

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NODE = process.execPath;
const LOG_DIR = path.join(ROOT, 'local', 'logs');
const STATE_LOG = path.join(LOG_DIR, 'watchdog.log');
const LABEL = 'com.mediaops.watchdog';
const PLIST = path.join(os.homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`);

const ARGV = process.argv.slice(2);
const DRY = ARGV.includes('--dry');
const INSTALL = ARGV.includes('--install');

fs.mkdirSync(LOG_DIR, { recursive: true });

/** 追加一行到看门狗日志（保留时间戳，方便回看「哪次发现停了」） */
function note(msg) {
  const line = `[${new Date().toISOString()}] ${msg}\n`;
  fs.appendFileSync(STATE_LOG, line, 'utf8');
}

/** 探测 worker 是否活着。用 worker-ctl alive 保证判据只有一处实现 */
function probe() {
  const r = spawnSync(NODE, [path.join(ROOT, 'scripts', 'worker-ctl.mjs'), 'alive'], {
    cwd: ROOT, encoding: 'utf8', timeout: 20000,
  });
  const out = String(r.stdout || '').trim().split('\n').filter((l) => l && !l.includes('ExperimentalWarning'));
  return { alive: r.status === 0, detail: out[0] || '' };
}

/** 拉起 worker。detached + unref：看门狗退出后 worker 继续活 */
function startWorker() {
  const out = fs.openSync(path.join(LOG_DIR, `worker-${new Date().toISOString().slice(0, 10)}.log`), 'a');
  const p = spawn(NODE, ['--no-warnings', path.join(ROOT, 'worker', 'runtime', 'main.mjs')], {
    cwd: ROOT, detached: true, stdio: ['ignore', out, out],
    env: { ...process.env, NODE_ENV: 'production' },
  });
  p.unref();
  return p.pid;
}

function checkOnce() {
  const { alive, detail } = probe();
  if (alive) {
    // 活着就不写日志，否则每 5 分钟一行会把日志刷满，真正的问题反而被埋掉
    if (DRY) console.log(`✓ worker 活着：${detail}`);
    return { alive: true, detail };
  }
  note(`发现 worker 未运行（${detail || '无详情'}）`);
  if (DRY) {
    console.log(`✗ worker 未运行：${detail}（--dry 不拉起）`);
    return { alive: false, detail, started: false };
  }
  const pid = startWorker();
  note(`已拉起 worker PID ${pid}`);
  console.log(`✗ worker 未运行 → 已拉起 PID ${pid}`);
  return { alive: false, detail, started: true, pid };
}

function install() {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${NODE}</string>
    <string>--no-warnings</string>
    <string>${path.join(ROOT, 'scripts', 'watchdog.mjs')}</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${ROOT}</string>
  <key>RunAtLoad</key>
  <true/>
  <key>StartInterval</key>
  <integer>300</integer>
  <key>StandardOutPath</key>
  <string>${path.join(LOG_DIR, 'watchdog.out.log')}</string>
  <key>StandardErrorPath</key>
  <string>${path.join(LOG_DIR, 'watchdog.out.log')}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${path.dirname(NODE)}:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    <key>NODE_ENV</key>
    <string>production</string>
  </dict>
</dict>
</plist>
`;
  fs.mkdirSync(path.dirname(PLIST), { recursive: true });
  fs.writeFileSync(PLIST, xml, 'utf8');
  console.log(`✓ 已写入 ${PLIST}`);
  const r = spawnSync('launchctl', ['bootstrap', `gui/${process.getuid()}`, PLIST], { encoding: 'utf8' });
  if (r.status !== 0) {
    console.log(`⚠️ launchctl bootstrap 失败（${String(r.stderr || '').trim()}）`);
    console.log('   plist 已就位，下次登录会自动加载。也可以手动执行：');
    console.log(`   launchctl bootstrap gui/${process.getuid()} "${PLIST}"`);
  } else {
    console.log('✓ 看门狗已加载，每 5 分钟检查一次');
  }
}

if (INSTALL) {
  console.error('已废弃（2026-12-14）：worker.plist 的 KeepAlive=true 已覆盖本脚本职责。');
  console.error('不要再装 watchdog——它和 launchd worker 用不同 node 版本，会互抢锁。');
  console.error('需要探活用 npm run alive；需要保活靠 launchd worker 的 KeepAlive。');
  process.exit(1);
}
const r = checkOnce();
process.exit(r.alive ? 0 : 0);   // 看门狗本身永远算成功，不因「发现故障」而让 launchd 记失败
