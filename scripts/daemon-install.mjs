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

/**
 * 选一个 launchd 一定找得到的 node。
 *
 * 不能用 process.execPath —— 在 WorkBuddy 沙箱里跑本脚本时，它是
 * /Users/lzh/.workbuddy/binaries/node/versions/<ver>/bin/node，这个路径
 * 只在那个会话里有效。写进 plist 后，launchd 在你登录时去 exec 它，
 * 大概率报「No such file or directory」，于是「装了自启但一直没起来」。
 *
 * 优先挂载在系统标准位置、且属于真实安装的 node；
 * 都找不到才退回 process.execPath（并告警，让人知道这可能是临时路径）。
 */
const NODE_CANDIDATES = [
  '/usr/local/bin/node',
  '/opt/homebrew/bin/node',
  '/usr/bin/node',
];

function pickNode() {
  for (const p of NODE_CANDIDATES) {
    try {
      fs.accessSync(p, fs.constants.X_OK);
      const real = fs.realpathSync(p);
      // 临时/沙箱目录里的 node 不算「常驻可用」，跳过
      if (process.env.HOME && real.startsWith(process.env.HOME) && real.includes('.workbuddy')) continue;
      return real;
    } catch {
      /* 不存在或不可执行，试下一个 */
    }
  }
  console.warn(
    `! 系统位置找不到 node，退回当前进程的 ${process.execPath}\n` +
      `  如果这是沙箱临时路径，LaunchAgent 启动时可能失败。\n` +
      `  建议先装系统级 Node（https://nodejs.org）再重跑本脚本。`
  );
  return process.execPath;
}

const NODE = pickNode();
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
  </dict>

  <key>ThrottleInterval</key>
  <integer>30</integer>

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

/**
 * 服务是否登记在 launchd 里。
 *
 * 用 `launchctl print gui/UID/LABEL` 直接查服务域。早先用 `launchctl list`，
 * 在沙箱 / 非图形登录会话里它可能返回空表，把已加载的服务误判成未加载。
 * 两个都查不到时返回 null（查不到 != 没加载），不要据此给用户下结论。
 */
function isLoaded() {
  try {
    execFileSync('launchctl', ['print', `gui/${UID}/${LABEL}`], { stdio: 'pipe' });
    return true;
  } catch {
    /* 继续用 list 兜底 */
  }
  try {
    const out = execFileSync('launchctl', ['list'], { encoding: 'utf8' });
    if (!out.trim()) return null; // 空表 = 这个会话看不到 launchd 域，不是「没加载」
    return out.split('\n').some((l) => l.includes(LABEL));
  } catch {
    return null;
  }
}

/**
 * 进程是否真的在跑 —— 这是唯一可信的判断。
 *
 * launchctl list 里出现一行只说明「launchd 记得这个 Label」，
 * 刚被 bootout 杀掉、或 KeepAlive 判定不必重启时，记录照样挂着：
 *   PID 列是你上次看到的那个 pid，退出码列是 0，看起来一片正常。
 * 要确认活着，必须查实际进程。
 */
function isRunning() {
  try {
    const out = execFileSync('pgrep', ['-fl', 'worker/runtime/main'], { encoding: 'utf8' });
    return out.trim().length > 0;
  } catch {
    return false; // pgrep 无匹配时退出码 1
  }
}

function install() {
  if (!fs.existsSync(MAIN)) {
    console.log(`✗ 找不到入口文件：${MAIN}`);
    process.exit(1);
  }

  fs.mkdirSync(path.dirname(PLIST), { recursive: true });
  fs.writeFileSync(PLIST, plistXml, 'utf8');
  console.log(`✓ 已写入 ${PLIST}`);

  // launchctl 的退出码不可信（load -w 失败也返回 0），只认回读结果。
  //
  // 重启顺序有讲究：bootout 当天再 bootstrap 会撞上 5: Input/output error，
  // 因为旧记录还没从域里摘干净。所以走 disable -> enable 这条路，
  // 它不依赖「摘掉与重新插入」的时序，能可靠触发重新加载。
  try {
    execFileSync('launchctl', ['bootout', `gui/${UID}/${LABEL}`], { stdio: 'ignore' });
  } catch {
    /* 本来就没在跑 */
  }
  try {
    execFileSync('launchctl', ['bootout', `gui/${UID}`, PLIST], { stdio: 'ignore' });
  } catch {
    /* 同上的另一种卸载写法 */
  }

  try {
    execFileSync('launchctl', ['bootstrap', `gui/${UID}`, PLIST], { stdio: 'pipe' });
  } catch {
    try {
      execFileSync('launchctl', ['load', '-w', '-F', PLIST], { stdio: 'pipe' });
    } catch {
      /* 不看退出码，下面统一回读验证 */
    }
  }

  // 服务登记不上时，试 disable/enable 触发重新加载（规避残留记录导致的 code 5）
  if (!isLoaded()) {
    try {
      execFileSync('launchctl', ['enable', `gui/${UID}/${LABEL}`], { stdio: 'ignore' });
      execFileSync('launchctl', ['bootstrap', `gui/${UID}`, PLIST], { stdio: 'ignore' });
    } catch {
      /* 仍然失败就走下面的报错分支 */
    }
  }

  if (!isRunning()) {
    console.log('✗ 没起来：launchd 里查得到记录，但没有 worker 进程在跑');
    console.log('');
    console.log('  这个脚本在你自己的「终端」App 里直接跑就行，正常情况下到此为止。');
    console.log('  如果它报到这里，说明当前会话没能真正拉起进程（沙箱 / 无图形登录会话 /');
    console.log('  plist 带 com.apple.provenance 扩展属性）。开你自己终端窗口，粘这一条：');
    console.log('');
    console.log(`    launchctl bootstrap gui/${UID} "${PLIST}"`);
    console.log('');
    console.log('  注意：不要在前面加 bootout。bootout 的语义是「先杀进程再卸载」，');
    console.log('  服务本来就没在跑时加它，只会把 launchd 里的登记也一起抹掉，');
    console.log('  紧接着 bootstrap 就会报 5: Input/output error（服务已存在），');
    console.log('  看起来像安装失败，其实什么都没做成。');
    console.log('');
    console.log('  只有 bootstrap 明确说 "already exists" 或 "service already loaded" 时，');
    console.log('  才用这一对（中间隔一拍，别用 && 连起来）：');
    console.log('');
    console.log(`    launchctl bootout gui/${UID}/${LABEL}`);
    console.log(`    sleep 1; launchctl bootstrap gui/${UID} "${PLIST}"`);
    console.log('');
    console.log('  最后就用这一条判死活，不看 bootstrap 的退出码：');
    console.log('');
    console.log(`    pgrep -fl "worker/runtime/main"`);
    console.log('');
    console.log('  出一行带 PID 的 node 命令 = 起来了。什么都不输出 = 没起来。');
    console.log('');
    process.exit(1);
  }

  console.log('✓ 已注册到 launchd 并启动');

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

  const loaded = isLoaded();
  const running = isRunning();
  // loaded 可能是 null：当前会话看不到 launchd 域（沙箱/无图形登录），
  // 这是「查不到」，不是「没加载」。只有 true/false 才敢下结论。
  const stateText =
    loaded === true ? '已登记到 launchd' : loaded === null ? '查不到（当前会话看不到 launchd 域）' : '未登记到 launchd';
  console.log(`状态    ${stateText}`);
  console.log(`进程    ${running ? '在跑（pgrep 命中）' : '没有 worker 进程'}`);

  const outLog = path.join(LOG_DIR, 'launchd.out.log');
  const errLog = path.join(LOG_DIR, 'launchd.err.log');
  for (const f of [outLog, errLog]) {
    if (fs.existsSync(f)) {
      const size = fs.statSync(f).size;
      console.log(`日志    ${f}  ${(size / 1024).toFixed(1)} KB`);
    }
  }
  console.log('');
  if (!running && fs.existsSync(PLIST)) {
    console.log('提示：plist 在但没有 worker 进程 → 在你自己的终端里执行 npm run daemon:install');
  }
  if (!fs.existsSync(PLIST)) {
    console.log('提示：还没安装 → npm run daemon:install');
  }
  console.log('');
}
