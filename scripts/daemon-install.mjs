#!/usr/bin/env node
/**
 * macOS LaunchAgent 安装/卸载
 *
 * 让 Worker 开机自启、崩溃自动重启。
 * 只在 macOS 上有效；其它系统会提示用 systemd / 手动启动。
 *
 * 用法：
 *   node scripts/daemon-install.mjs install    安装并启动
 *   node scripts/daemon-install.mjs uninstall  停止并移除
 *   node scripts/daemon-install.mjs status     查看状态
 *   node scripts/daemon-install.mjs print      只打印 plist 内容，不动系统
 *
 * 注意：日志走 local/logs/launchd.out.log 和 launchd.err.log，
 * Worker 自己的结构化日志在 local/logs/worker-YYYY-MM-DD.log。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ROOT } from '../adapters/feishu/client.mjs';

const LABEL = 'com.mediaops.worker';
const PLIST = path.join(os.homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`);
const LOG_DIR = path.join(ROOT, 'local', 'logs');
const MAIN = path.join(ROOT, 'worker', 'runtime', 'main.mjs');
const NODE = process.execPath;
const UID = process.getuid?.() ?? 501;

const cmd = process.argv[2] || 'status';

if (process.platform !== 'darwin' && cmd !== 'print') {
  console.log('这个脚本只支持 macOS LaunchAgent。');
  console.log('Linux 请用 systemd，或直接 node worker/runtime/main.mjs');
  process.exit(1);
}

fs.mkdirSync(LOG_DIR, { recursive: true });

const plistXml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>

  <key>ProgramArguments</key>
  <array>
    <string>${NODE}</string>
    <string>--no-warnings</string>
    <string>${MAIN}</string>
  </array>

  <key>WorkingDirectory</key>
  <string>${ROOT}</string>

  <key>RunAtLoad</key>
  <true/>

  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
    <key>ThrottleInterval</key>
    <integer>30</integer>
  </dict>

  <key>StandardOutPath</key>
  <string>${path.join(LOG_DIR, 'launchd.out.log')}</string>

  <key>StandardErrorPath</key>
  <string>${path.join(LOG_DIR, 'launchd.err.log')}</string>

  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${path.dirname(NODE)}:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin:${path.join(os.homedir(), '.workbuddy/binaries/node/cli-connector-packages/bin')}</string>
    <key>NODE_ENV</key>
    <string>production</string>
  </dict>

  <key>ProcessType</key>
  <string>Background</string>

  <key>LowPriorityIO</key>
  <true/>
</dict>
</plist>
`;

switch (cmd) {
  case 'install':
    install();
    break;
  case 'uninstall':
    uninstall();
    break;
  case 'status':
    status();
    break;
  case 'print':
    process.stdout.write(plistXml);
    break;
  default:
    console.log(`未知命令：${cmd}`);
    console.log('可用：install | uninstall | status | print');
    process.exit(1);
}

function install() {
  if (!fs.existsSync(MAIN)) {
    console.log(`✗ 找不到入口文件：${MAIN}`);
    process.exit(1);
  }

  // 已加载的先卸载，保证幂等
  try {
    execFileSync('launchctl', ['bootout', `gui/${UID}/${LABEL}`], { stdio: 'ignore' });
  } catch {
    /* 本来就没加载 */
  }

  fs.mkdirSync(path.dirname(PLIST), { recursive: true });
  fs.writeFileSync(PLIST, plistXml, 'utf8');
  console.log(`✓ 已写入 ${PLIST}`);

  try {
    execFileSync('launchctl', ['bootstrap', `gui/${UID}`, PLIST], { stdio: 'pipe' });
    console.log('✓ 已注册到 launchd 并启动');
  } catch (e) {
    // 老系统 fallback
    try {
      execFileSync('launchctl', ['load', '-w', PLIST], { stdio: 'pipe' });
      console.log('✓ 已用旧接口 load 成功');
    } catch (e2) {
      console.log(`✗ 注册失败：${e.message}`);
      console.log(String(e.stderr || e2.stderr || '').trim().slice(0, 500));
      process.exit(1);
    }
  }

  console.log('');
  console.log('Worker 会开机自启，退出后自动重启（30 秒节流）。');
  console.log(`日志：${path.join(LOG_DIR, 'launchd.out.log')}`);
  console.log(`      ${path.join(LOG_DIR, 'launchd.err.log')}`);
  console.log('');
  console.log('查看状态：npm run daemon:status');
  console.log('停止移除：npm run daemon:uninstall');
}

function uninstall() {
  if (!fs.existsSync(PLIST)) {
    console.log('没有安装记录（plist 不存在）');
    return;
  }
  try {
    execFileSync('launchctl', ['bootout', `gui/${UID}/${LABEL}`], { stdio: 'pipe' });
    console.log('✓ 已停止并从 launchd 移除');
  } catch {
    try {
      execFileSync('launchctl', ['unload', '-w', PLIST], { stdio: 'pipe' });
      console.log('✓ 已用旧接口 unload');
    } catch (e) {
      console.log(`! 停止失败（可能本来就没跑）：${e.message}`);
    }
  }
  try {
    fs.unlinkSync(PLIST);
    console.log(`✓ 已删除 ${PLIST}`);
  } catch {
    /* 忽略 */
  }
}

function status() {
  console.log(`\n== LaunchAgent 状态 ==\n`);
  console.log(`Label   ${LABEL}`);
  console.log(`Plist   ${PLIST}  ${fs.existsSync(PLIST) ? '（存在）' : '（不存在）'}`);

  let loaded = false;
  try {
    const out = execFileSync('launchctl', ['list'], { encoding: 'utf8' });
    const line = out.split('\n').find((l) => l.includes(LABEL));
    if (line) {
      loaded = true;
      const [pid, exitCode, label] = line.trim().split(/\s+/);
      console.log(`状态    已加载`);
      console.log(`PID     ${pid === '-' ? '未运行' : pid}`);
      console.log(`上次退出码  ${exitCode}`);
    }
  } catch {
    /* launchctl 不可用 */
  }
  if (!loaded) console.log('状态    未加载');

  const outLog = path.join(LOG_DIR, 'launchd.out.log');
  const errLog = path.join(LOG_DIR, 'launchd.err.log');
  for (const f of [outLog, errLog]) {
    if (fs.existsSync(f)) {
      const size = fs.statSync(f).size;
      console.log(`日志    ${f}  ${(size / 1024).toFixed(1)} KB`);
    }
  }
  console.log('');
  if (!loaded && fs.existsSync(PLIST)) {
    console.log('提示：plist 在但没加载 → 重新执行 npm run daemon:install');
  }
  if (!fs.existsSync(PLIST)) {
    console.log('提示：还没安装 → npm run daemon:install');
  }
  console.log('');
}
