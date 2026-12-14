// 纯 CDP 驱动底座 —— 不依赖任何浏览器扩展。
//
// 和插件 lib/cdp.js 的关系：函数签名完全一致（evaluate/click/setFiles/...），
// 只是把 chrome.debugger.sendCommand 换成 WebSocket 直连 DevTools Protocol，
// 把 chrome.tabs.* 换成 HTTP /json/* 端点。这样 11 个平台适配器一行都不用改。
//
// 为什么可以去插件化（2026-12-07 实测确认）：
//   · 插件没有混淆、没有授权校验、没有服务端验证
//   · 核心只依赖 chrome.tabs / chrome.debugger / chrome.scripting 三类 API
//   · 前两类在 CDP 下都有完全等价的端点
//   · chrome.scripting 只有「移除别的扩展注入的 iframe」一个用途 ——
//     我们不装扩展，这个问题天然不存在，直接删掉
//
// 术语：本文件的 tabId 就是 CDP 的 targetId（字符串），比插件里的数字 id 更稳定。

import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- 专用 Chrome 进程管理 ----------

const CHROME_BIN = process.platform === 'win32'
  ? ([process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA, 'C:\\Program Files']
    .filter(Boolean).map((d) => path.join(d, 'Google', 'Chrome', 'Application', 'chrome.exe'))
    .find((p) => fs.existsSync(p)) || 'chrome.exe')
  : process.platform === 'darwin'
    ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find((p) => fs.existsSync(p)) || 'google-chrome';

export const DEFAULT_PORT = Number(process.env.CHROME_DEBUG_PORT || 9333);
export const DEFAULT_PROFILE = process.env.PUBLISH_CHROME_PROFILE
  || path.join(os.homedir(), 'publish-hub', 'chrome-profile');

/** 调试端口是否活着 */
export async function alive(port = DEFAULT_PORT) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/json/version`, {
      signal: AbortSignal.timeout(2000), redirect: 'error',
    });
    return r.ok;
  } catch { return false; }
}

/**
 * 确保专用 Chrome 在跑。
 *
 * 默认**有头**：最后一步发布要人工点击，headless 下没有「发布」按钮可点。
 * headless=true 只用于**数据回采**（无人值守、只读创作者后台），此时不弹窗、
 * 复用同一个 profile 的登录态（2026-12-14 实测：无头读到真实笔记卡片）。
 *
 * --no-sandbox：部分环境（含本机）Chrome 沙箱初始化失败
 *（sandbox initialization failed: Operation not permitted），不加起不来。
 * 副作用是窗口顶部有一条黄色提示横幅，只影响这个发布专用实例。
 */
export async function ensureChrome({ port = DEFAULT_PORT, profile = DEFAULT_PROFILE, foreground = false, headless = false } = {}) {
  if (await alive(port)) {
    // 端口已有实例：直接复用（可能是发布用的有头浏览器），headless 参数此时无效。
    // 调用方据此判断「要不要在用完后关掉」——只有自己启动的实例才关。
    if (foreground) await bringToFront(port);
    return { started: false, port, profile, headless: false };
  }
  fs.mkdirSync(profile, { recursive: true });
  const args = [
    `--user-data-dir=${profile}`,
    `--remote-debugging-port=${port}`,
    '--remote-debugging-address=127.0.0.1',
    '--no-first-run', '--no-default-browser-check', '--no-sandbox',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-background-timer-throttling',
    '--window-size=1500,1000',
  ];
  if (headless) args.push('--headless=new', '--disable-gpu');
  const proc = spawn(CHROME_BIN, args, { detached: true, stdio: 'ignore' });
  proc.unref();
  for (let i = 0; i < 40; i++) {
    await sleep(500);
    if (await alive(port)) {
      if (foreground) await bringToFront(port);
      return { started: true, port, profile, headless, pid: proc.pid };
    }
  }
  throw new Error(`专用 Chrome 没启动起来：${CHROME_BIN}（检查是否安装 Chrome）`);
}

/**
 * 关闭指定调试端口上的 Chrome（只用于无头采集实例的收尾）。
 * ⚠️ 调用前必须确认这个实例是**自己启动的**（ensureChrome 返回 started=true），
 *    绝不能关掉用户正在发布用的有头浏览器。
 */
export async function shutdownChrome(port = DEFAULT_PORT) {
  let pids = [];
  try {
    const out = execFileSync('lsof', ['-ti', `tcp:${port}`, '-sTCP:LISTEN'], { encoding: 'utf8' });
    pids = out.trim().split('\n').filter(Boolean).map((x) => Number(x)).filter(Boolean);
  } catch { return { closed: 0 }; }
  for (const pid of pids) {
    try { process.kill(pid, 'SIGTERM'); } catch { /* 已经退了 */ }
  }
  // 等端口释放，最多 5 秒
  for (let i = 0; i < 10 && await alive(port); i++) await sleep(500);
  return { closed: pids.length, stillAlive: await alive(port) };
}

/** 把 Chrome 窗口带到前台（登录扫码时要看得见） */
async function bringToFront(port = DEFAULT_PORT) {
  try {
    const pidOut = execFileSync('lsof', ['-ti', `tcp:${port}`, '-sTCP:LISTEN'], { encoding: 'utf8' }).trim();
    const pid = pidOut.split('\n')[0];
    if (pid) {
      execFileSync('osascript', ['-e',
        `tell application "System Events" to set frontmost of (first process whose unix id is ${pid}) to true`]);
    }
  } catch { /* 带前台失败不影响功能 */ }
}

// ---------- 标签页管理（替代 chrome.tabs.*）----------

/** 列出所有可操作的页面标签 */
export async function listTabs(port = DEFAULT_PORT) {
  const r = await fetch(`http://127.0.0.1:${port}/json/list`, {
    signal: AbortSignal.timeout(3000), redirect: 'error',
  });
  if (!r.ok) throw new Error(`CDP /json/list 失败：HTTP ${r.status}`);
  const all = await r.json();
  return (Array.isArray(all) ? all : []).filter((t) => t.type === 'page' && t.webSocketDebuggerUrl);
}

/** 开一个新标签页并等它可连；返回 targetId */
export async function openTab(url, port = DEFAULT_PORT, { wait = 6000 } = {}) {
  const r = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, {
    method: 'PUT', signal: AbortSignal.timeout(10000),
  });
  if (!r.ok) throw new Error(`开标签失败：HTTP ${r.status}（调试端口 ${port}）`);
  const t = await r.json();
  await sleep(wait);
  return t.id;
}

/** 关标签页。已经关掉/不存在都算成功 */
export async function closeTab(tabId, port = DEFAULT_PORT) {
  try {
    await fetch(`http://127.0.0.1:${port}/json/close/${encodeURIComponent(tabId)}`, {
      signal: AbortSignal.timeout(3000),
    });
  } catch { /* 已经没了 */ }
  sessions.delete(tabId);
}

/** 把标签切到前台（替代 chrome.tabs.update({active:true})） */
export async function activateTab(tabId, port = DEFAULT_PORT) {
  try {
    await fetch(`http://127.0.0.1:${port}/json/activate/${encodeURIComponent(tabId)}`, {
      signal: AbortSignal.timeout(3000),
    });
    return true;
  } catch { return false; }
}

/** 标签页当前 URL（替代 chrome.tabs.get(id).url） */
export async function urlOf(tabId, port = DEFAULT_PORT) {
  const tabs = await listTabs(port).catch(() => []);
  return (tabs.find((t) => t.id === tabId) || {}).url || '';
}

// ---------- CDP 会话（替代 chrome.debugger.*）----------

const sessions = new Map();   // tabId -> { ws, seq, waiting, port }

function connect(tabId, port = DEFAULT_PORT) {
  const old = sessions.get(tabId);
  if (old && old.ws && old.ws.readyState === 1) return Promise.resolve(old);

  return new Promise(async (resolve, reject) => {
    let tabs;
    try { tabs = await listTabs(port); } catch (e) { return reject(e); }
    const t = tabs.find((x) => x.id === tabId);
    if (!t) return reject(new Error(`标签页不存在：${tabId}`));

    const ws = new WebSocket(t.webSocketDebuggerUrl);
    const ses = { ws, seq: 0, waiting: new Map(), port };
    const timer = setTimeout(() => reject(new Error('CDP WebSocket 连接超时')), 8000);

    ws.onmessage = (ev) => {
      let m;
      try { m = JSON.parse(ev.data); } catch { return; }
      if (m.id && ses.waiting.has(m.id)) {
        const w = ses.waiting.get(m.id);
        ses.waiting.delete(m.id);
        clearTimeout(w.timer);
        if (m.error) w.reject(new Error(`${m.error.message || 'CDP 出错'}${m.error.data ? '：' + m.error.data : ''}`));
        else w.resolve(m.result || {});
      }
      // 事件不在这里分发：需要事件的调用方自己用 onEvent 订阅
      if (m.method && ses.listeners?.size) {
        for (const fn of ses.listeners) { try { fn(m); } catch { /* 监听器异常不影响主流程 */ } }
      }
    };
    ws.onerror = () => { clearTimeout(timer); reject(new Error('CDP WebSocket 连不上')); };
    ws.onclose = () => { sessions.delete(tabId); };
    ws.onopen = () => {
      clearTimeout(timer);
      sessions.set(tabId, ses);
      resolve(ses);
    };
  });
}

/** 订阅 CDP 事件（Page.loadEventFired 之类）。返回取消函数 */
export async function onEvent(tabId, fn, port = DEFAULT_PORT) {
  const ses = await connect(tabId, port);
  ses.listeners = ses.listeners || new Set();
  ses.listeners.add(fn);
  return () => ses.listeners.delete(fn);
}

/** 发一条 CDP 命令（替代 chrome.debugger.sendCommand） */
export async function send(tabId, method, params = {}, port = DEFAULT_PORT) {
  const ses = await connect(tabId, port);
  return new Promise((resolve, reject) => {
    const id = ++ses.seq;
    const timer = setTimeout(() => {
      if (ses.waiting.has(id)) {
        ses.waiting.delete(id);
        reject(new Error(`${method} 超时（60s）`));
      }
    }, 60000);
    ses.waiting.set(id, { resolve, reject, timer });
    try { ses.ws.send(JSON.stringify({ id, method, params })); }
    catch (e) { clearTimeout(timer); ses.waiting.delete(id); reject(e); }
  });
}

/**
 * 挂上调试会话并开启焦点模拟。
 * setFocusEmulationEnabled 让后台标签页表现得像有焦点：
 * focus()、键盘输入、失焦就收起的弹层都正常工作 —— 这是后台填表能成功的关键。
 */
export async function attach(tabId, port = DEFAULT_PORT) {
  const ses = await connect(tabId, port);
  if (ses.attached) return;
  ses.attached = true;
  try {
    await send(tabId, 'Page.enable', {}, port);
    await send(tabId, 'DOM.enable', {}, port);
    await send(tabId, 'Runtime.enable', {}, port);
  } catch { /* 页面可能还在导航 */ }
  await send(tabId, 'Emulation.setFocusEmulationEnabled', { enabled: true }, port).catch(() => {});
}

/** 断开调试会话（不关标签页） */
export function detach(tabId) {
  const ses = sessions.get(tabId);
  if (!ses) return;
  try { ses.ws.close(); } catch { /* 已断开 */ }
  sessions.delete(tabId);
}

// ---------- 页面操作（与插件 cdp.js 同名同签名）----------

/** 在页面里执行表达式（可 await），取回 JSON 值 */
export async function evaluate(tabId, expression, port = DEFAULT_PORT) {
  await attach(tabId, port);
  const r = await send(tabId, 'Runtime.evaluate', {
    expression, returnByValue: true, awaitPromise: true, userGesture: true,
  }, port);
  if (r.exceptionDetails) {
    throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text || '页面脚本报错');
  }
  return r.result?.value;
}

/** 轮询直到表达式为真值；超时返回 null */
export async function waitFor(tabId, expression, timeoutMs = 20000, intervalMs = 500, port = DEFAULT_PORT) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const v = await evaluate(tabId, expression, port);
      if (v) return v;
    } catch { /* 页面还在加载，继续等 */ }
    await sleep(intervalMs);
  }
  return null;
}

/** expr 必须返回一个 <input type=file> 元素；files 传本地绝对路径数组（大文件不进 JS 内存） */
export async function setFiles(tabId, expr, files, port = DEFAULT_PORT) {
  await attach(tabId, port);
  const r = await send(tabId, 'Runtime.evaluate', { expression: expr }, port);
  const objectId = r.result?.objectId;
  if (!objectId) throw new Error('找不到上传框');
  await send(tabId, 'DOM.setFileInputFiles', { objectId, files }, port);
}

export const insertText = (tabId, text, port = DEFAULT_PORT) =>
  send(tabId, 'Input.insertText', { text }, port);

const KEYS = { Enter: 13, Escape: 27 };
export async function pressKey(tabId, key = 'Enter', port = DEFAULT_PORT) {
  const base = { key, code: key, windowsVirtualKeyCode: KEYS[key], nativeVirtualKeyCode: KEYS[key] };
  const text = key === 'Enter' ? { text: '\r' } : {};
  await send(tabId, 'Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base, ...text }, port);
  if (key === 'Enter') await send(tabId, 'Input.dispatchKeyEvent', { type: 'char', ...base, text: '\r' }, port);
  await send(tabId, 'Input.dispatchKeyEvent', { type: 'keyUp', ...base }, port);
}

/** 多行文字：逐行插入，行间按真实回车（各家富文本编辑器都认） */
export async function typeLines(tabId, text, port = DEFAULT_PORT) {
  const lines = String(text || '').split('\n');
  for (const [i, l] of lines.entries()) {
    if (l) await insertText(tabId, l, port);
    if (i < lines.length - 1) await pressKey(tabId, 'Enter', port);
    await sleep(50);
  }
}

/** 元素中心坐标（先滚到可见）；expr 返回元素 */
export async function rectOf(tabId, expr, port = DEFAULT_PORT) {
  return evaluate(tabId, `(()=>{const e=${expr}; if(!e) return null; e.scrollIntoView({block:'center'});
    const r=e.getBoundingClientRect(); return {x:r.x+r.width/2, y:r.y+r.height/2}})()`, port);
}

const mouse = (tabId, type, x, y, extra = {}, port = DEFAULT_PORT) =>
  send(tabId, 'Input.dispatchMouseEvent', { type, x, y, button: 'left', ...extra }, port);

export async function hover(tabId, expr, port = DEFAULT_PORT) {
  const r = await rectOf(tabId, expr, port);
  if (!r) throw new Error('找不到要悬停的元素');
  await mouse(tabId, 'mouseMoved', r.x, r.y, { button: 'none' }, port);
}

/** 真实鼠标点击（不是 el.click()，平台才不认为是脚本） */
export async function click(tabId, expr, port = DEFAULT_PORT) {
  const r = await rectOf(tabId, expr, port);
  if (!r) return false;
  await mouse(tabId, 'mouseMoved', r.x, r.y, { button: 'none' }, port);
  await sleep(120);
  await mouse(tabId, 'mousePressed', r.x, r.y, { clickCount: 1 }, port);
  await sleep(60);
  await mouse(tabId, 'mouseReleased', r.x, r.y, { clickCount: 1 }, port);
  return true;
}

/** 生成「文字完全等于 text 的最后一个可见元素」的表达式；root 默认 document.body */
export const byText = (text, root = 'document.body') => `(()=>{const w=document.createTreeWalker(${root},NodeFilter.SHOW_TEXT);let n;const h=[];
  while((n=w.nextNode())) if(n.nodeValue.trim()===${JSON.stringify(text)}) h.push(n.parentElement);
  return h.filter(e=>e.getClientRects().length).at(-1)||null})()`;
export const clickText = (tabId, text, root, port) => click(tabId, byText(text, root), port);
/** 同上，但取第一个可见元素 */
export const firstByText = (text, root = 'document.body') => byText(text, root).replace('.at(-1)', '[0]');

/** 原生 setter 赋值（Vue/React 受控输入框） */
export const setValue = (tabId, expr, value, port = DEFAULT_PORT) => evaluate(tabId, `(()=>{const el=${expr}; if(!el) return null;
  Object.getOwnPropertyDescriptor(el.constructor.prototype,'value').set.call(el, ${JSON.stringify(value)});
  el.dispatchEvent(new Event('input',{bubbles:true})); el.dispatchEvent(new Event('change',{bubbles:true})); return el.value})()`, port);

/** 把光标放到可编辑元素末尾并聚焦 */
export const focusEnd = (tabId, expr, port = DEFAULT_PORT) => evaluate(tabId, `(()=>{const e=${expr}; if(!e) return false; e.focus();
  const s=getSelection(); s.selectAllChildren(e); s.collapseToEnd(); return true})()`, port);
export const focusSelectAll = (tabId, expr, port = DEFAULT_PORT) => evaluate(tabId, `(()=>{const e=${expr}; if(!e) return false; e.focus();
  const s=getSelection(); s.selectAllChildren(e); return true})()`, port);

/** 合成一整套鼠标事件（pointerdown → mousedown → pointerup → mouseup → click），给只认 mousedown 的自定义组件用 */
export const fire = (tabId, expr, port = DEFAULT_PORT) => evaluate(tabId, `(()=>{const e=${expr}; if(!e) return false;
  for (const t of ['pointerdown','mousedown','pointerup','mouseup','click']) e.dispatchEvent(new MouseEvent(t,{bubbles:true,cancelable:true,view:window}));
  return true})()`, port);

/** 刷新页面并等加载完 —— 插件不做这一步，是「上次失败态传染下次发布」的根因 */
export async function reload(tabId, { wait = 3000, port = DEFAULT_PORT } = {}) {
  await send(tabId, 'Page.reload', { ignoreCache: false }, port);
  await sleep(wait);
}

/** 页面当前地址 */
export const href = (tabId, port) => evaluate(tabId, 'location.href', port);
