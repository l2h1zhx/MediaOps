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

/**
 * 为什么是 KeepAlive=true 而不是 <dict><key>SuccessfulExit</key><false/></dict>
 * ————————————————————————————————————————————————
 * 2026-12-10 19:28 → 12-11 11:41，worker 停了 **16 小时**，造成这次停摆的是两个缺陷叠加：
 *
 * ① 直接原因：`SuccessfulExit: false` 的含义是「**只有非正常退出才重启**」。
 *    worker 收到 SIGTERM 会走优雅退出：cleanup() → process.exit(0)，
 *    **退出码 0 = 正常退出** → launchd 判定「它自己正常结束了，不用管」→ 不再拉起。
 *    一次关机/注销的 SIGTERM，就足以让它永久躺平。
 *
 * ② 掩盖原因：即使 launchd 想重启，`local/worker.lock` 里残留的 PID 会被系统复用，
 *    `process.kill(pid, 0)` 一直返回成功 → 判定「已有 Worker 在运行」→ 启动失败。
 *    err 日志里 800+ 行全是这句，持续 16 小时没人发现。
 *
 * 两个都得修，只修一个症状会变形：
 *   只修 ① → 「重启，但每次都因僵尸锁起不来」（err 日志继续刷）
 *   只修 ② → 「能起来，但死了还是没人叫」（依然是停 16 小时）
 *
 * KeepAlive=true 会不会导致「代码有 bug 一直崩、无限重启打爆日志」？
 * 由 ThrottleInterval=30 兜住：最快 30 秒一次。而「服务停了没人知道」的代价远大于「日志多一点」。
 */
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

  <!-- KeepAlive=true 取代原来的 SuccessfulExit:false。原因见下方 KEEPALIVE_NOTE 注释 -->
  <key>KeepAlive</key>
  <true/>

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
 * 服务是否登记在 launchd 里。三态：true 已登记 / false 明确未登记 / null 判断不了。
 *
 * `launchctl print gui/UID/LABEL` 的失败原因要分开看，早先一刀切成 null 是错的：
 *   · "Could not find service ... in domain"     → 域看得见，里面确实没有它 → false
 *   · "Bad request" 且出现在 print gui/UID 之后  → 这个会话根本没有该域 → null
 * 前一种是被明确查否了，应当放心下结论；后一种才是「查不到」。
 *
 * `launchctl list` 在沙箱 / 非图形登录会话里会返回空表，不能拿空表当「没加载」的证据，
 * 只能当作正面命中时的补充确认。
 */
function isLoaded() {
  let stderr = '';
  try {
    execFileSync('launchctl', ['print', `gui/${UID}/${LABEL}`], {
      stdio: 'pipe',
      encoding: 'utf8',
    });
    return true;
  } catch (e) {
    stderr = String((e && e.stderr) || '') + String((e && e.stdout) || '');
  }

  const s = stderr.toLowerCase();
  // 先认“服务不存在”：它常跟着 Bad request 一起输出，
  // 顺序一错就会被 Bad request 抢先判成“看不到域”。
  if (s.includes('could not find service')) return false;
  // 域本身看不到，什么都不能断言
  if (s.includes('bad request') || s.includes('could not find domain')) return null;

  // 报错文本不认识时，退回 list 做正面确认（只认命中，不认空表）
  try {
    const out = execFileSync('launchctl', ['list'], { encoding: 'utf8' });
    if (!out.trim()) return null;
    return out.split('\n').some((l) => l.includes(LABEL)) ? true : null;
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
  // 关于 bootstrap 报 5: Input/output error —— 网上常见的说法是
  // 「bootout 之后残留记录没摘干净」，所以要先 bootout 再 bootstrap 等等。
  // 这个说法在 AI 沙箱（WorkBuddy / CodeBuddy 的 sandbox-exec 会话）里是错的。
  //
  // 实测对照（2026-12-02，macOS 15.8.3）：
  //   launchctl print gui/501/com.apple.Finder     → OK     读操作放行
  //   launchctl print-disabled gui/501             → OK     读操作放行
  //   launchctl bootstrap gui/501 合法最小 plist    → 5      写操作被拒
  //   launchctl bootstrap gui/501 语法错误的 plist  → 5      写操作被拒
  //   launchctl bootstrap gui/501 根本不存在的文件 → 5      ← 关键
  // 最后一条是决定性的：文件不存在本该报 "No such file or directory"，
  // 却也报 5，说明请求在「读文件、解析 plist」之前就被挡住了。
  //
  // 真正原因是审计会话（audit session）归属：沙箱派生的 shell 挂在
  // agent 的 session 下，不属于图形登录会话 gui/501，因此没有向该域
  // 写入的 mach 授权。这个限制与 plist 内容、node 路径、文件权限、
  // 扩属性、同名 Label 全都无关 —— 换哪个 label 都进不去。
  //
  // 结论：脚本自己 bootstrap 不上是环境限制，不是脚本写了 bug。
  // 但也不必依赖它 —— plist 已在 ~/Library/LaunchAgents 且 enabled 时，
  // 用户下次登录/重启 launchd 会自动扫描加载。所以这里把
  // 事实说清楚，顺手给出「此刻就想跑」的两条路。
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

  const loaded = isLoaded();
  const running = isRunning();

  // 两个判据必须分开说。「进程在跑」不等于「launchd 登记成功」：
  // 手动 npm run start 起的进程一样会被 pgrep 命中，早先这里只看 running，
  // 于是 bootstrap 明明失败、脚本却报「✓ 已注册到 launchd 并启动」—— 谎报安装成功，
  // 用户下次开机才发现没自启。
  if (loaded === true && running) {
    console.log('✓ 已注册到 launchd 并启动');
  } else if (loaded === true && !running) {
    console.log('△ 已登记到 launchd，但进程没起来');
    console.log('');
    console.log('  看这两处找原因：');
    console.log(`    ${path.join(LOG_DIR, 'launchd.err.log')}`);
    console.log(`    launchctl print gui/${UID}/${LABEL} | grep -E "last exit|state"`);
    console.log('');
    process.exit(1);
  } else if (loaded === false) {
    // 明确查不到 = 这次没登记上。plist 已经落盘，登录时仍会被扫描。
    console.log('✗ 没登记上：launchd 域里查不到这个服务');
    console.log('');
    if (running) {
      console.log('  （但检测到一个 worker 进程在跑 —— 那是手动启动的，不受 launchd 管理，');
      console.log('   重启后不会自动恢复。先 Ctrl+C 或 kill 掉它，再按下面做。）');
      console.log('');
    }
    console.log('  plist 已经就位，状态是 enabled --> 下次登录或重启，launchd 会自动扫描并加载它，');
    console.log('  所以「开机自启」这个目标本身已经达成，缺的只是让进程现在就跑起来。');
    console.log('');
    console.log('  当前的沙箱会话没有向 gui/501 域写入的 mach 授权（bootstrap 一律返回 5），');
    console.log('  换你自己机器上的普通终端执行这一条即可（前面不要加 bootout）：');
    console.log('');
    console.log(`    launchctl bootstrap gui/${UID} "${PLIST}"`);
    console.log('');
    console.log('  不想折腾，就直接前台跑，效果一样：');
    console.log('');
    console.log('    npm run start');
    console.log('');
    process.exit(1);
  } else {
    // loaded === null：这个会话看不到 launchd 域，不能下结论。
    console.log('? 无法确认 launchd 登记状态（当前会话看不到 gui/' + UID + ' 域）');
    console.log('');
    console.log('  到你自己机器上的普通终端里跑这一条，有输出 = 登记好了：');
    console.log('');
    console.log(`    launchctl print gui/${UID}/${LABEL} | head -n 3`);
    console.log('');
    console.log(`  进程侧：${running ? '有 worker 在跑' : '没有 worker 进程'}`);
    console.log('');
    process.exit(running ? 0 : 1);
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
  if (running && loaded !== true) {
    console.log('提示：进程在跑，但不是 launchd 拉起的（当前会话无法写入 gui/' + UID + ' 域）。');
    console.log('      这种情况重启机器不会自动恢复，但 plist 已在且 enabled，登录时 launchd 会自己扫到它。');
  }
  if (!fs.existsSync(PLIST)) {
    console.log('提示：还没安装 → npm run daemon:install');
  }
  console.log('');
}
