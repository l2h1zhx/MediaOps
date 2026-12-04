// 小红书「图文笔记」发布通道。
//
// 为什么单独做这条：插件（麦田发布助手 0.7.1）的 lib/platforms/xhs.js
// 只有**视频**通道 —— url 硬编码 target=video，fillForm 里只有
// setFiles(T, 'input[type=file]', [ctx.video])，整份文件没有图文分支。
// 拿图文内容往视频管道里塞，就是「视频文件.mp4 上传失败 检测到视频文件
// 无视频流信息」→「找不到编辑封面」的由来。
//
// 两条通道的真实差异（已实测）：
//   │ 元素            │ target=video      │ target=image        │
//   │ 标题输入框       │ 同选择器           │ 同选择器             │
//   │ 正文编辑器       │ .tiptap.ProseMirror│ 同选择器             │
//   │ 定时发布         │ 有                │ 有                  │
//   │ 封面编辑         │ 必须有（编辑封面）  │ **不存在**，首图即封面 │
//   │ 上传 input       │ video             │ .jpg,.jpeg,.png,.webp│
//
// 所以图文通道不需要 setCover —— 这是它比视频通道更简单、更稳的原因。
//
// 手法与插件保持一致（真实鼠标点击 + Input.insertText + 回车 dispatchKeyEvent），
// 保证平台不把我们当机器人。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const IMAGE_URL = 'https://creator.xiaohongshu.com/publish/publish?source=official&target=image';
const TITLE = `document.querySelector('input[placeholder="填写标题会有更多赞哦"]')`;
const EDITOR = `document.querySelector('.tiptap.ProseMirror')`;
const STEP_GAP_MS = 800;

// 专用 Chrome 的定位与启动。和 adapters/publisher/core/chrome-shim.mjs 保持一致，
// 避免两处各写一套（自由标签关光后 Chrome 会自己退出，黄页模式下必须能自愈）。
const CHROME_BIN = process.platform === 'win32'
  ? ([process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA, 'C:\\Program Files']
    .filter(Boolean).map((d) => path.join(d, 'Google', 'Chrome', 'Application', 'chrome.exe'))
    .find((p) => fs.existsSync(p)) || 'chrome.exe')
  : '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const CHROME_PROFILE = process.env.PUBLISH_CHROME_PROFILE
  || path.join(os.homedir(), 'publish-hub', 'chrome-profile');

/** 端口是否活着 */
async function cdpAlive(port) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(2000), redirect: 'error' });
    return r.ok;
  } catch { return false; }
}

/**
 * 确保专用 Chrome 在跑；没跑就拉起来。
 * --no-sandbox：该环境下 Chrome 沙箱初始化失败（sandbox initialization failed:
 * Operation not permitted），不加起不来。副作用是顶部出现一条黄色提示横幅，
 * 只影响这个发布专用实例，用户日常 Chrome 不受影响。
 */
async function ensureChrome(port, log) {
  if (await cdpAlive(port)) return false;
  log(`专用 Chrome 未运行，正在拉起（端口 ${port}）`);
  fs.mkdirSync(CHROME_PROFILE, { recursive: true });
  const args = [
    `--user-data-dir=${CHROME_PROFILE}`,
    `--remote-debugging-port=${port}`,
    '--remote-debugging-address=127.0.0.1',
    '--no-first-run', '--no-default-browser-check', '--no-sandbox',
    '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
    '--disable-background-timer-throttling', '--window-size=1500,1000',
  ];
  const proc = spawn(CHROME_BIN, args, { detached: true, stdio: 'ignore' });
  proc.unref();
  for (let i = 0; i < 30; i++) {
    await sleep(500);
    if (await cdpAlive(port)) { log('专用 Chrome 已就绪'); return true; }
  }
  throw new Error(`专用 Chrome 没启动起来（${CHROME_BIN}），请手动运行 npm run hub login`);
}

// ---------- CDP 基础 ----------

function makeClient(ws) {
  let seq = 0;
  const waiting = new Map();
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); }
  };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const id = ++seq;
    const timer = setTimeout(() => { if (waiting.has(id)) { waiting.delete(id); rej(new Error(`${method} 超时`)); } }, 60000);
    waiting.set(id, (m) => { clearTimeout(timer); res(m); });
    ws.send(JSON.stringify({ id, method, params }));
  });
  return { send, close: () => ws.close() };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function evaluate(c, expression) {
  const r = await c.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.error) throw new Error(`evaluate: ${r.error.message}`);
  if (r.result?.exceptionDetails) throw new Error(`evaluate: ${r.result.exceptionDetails.text}`);
  return r.result?.result?.value;
}

async function waitFor(c, expression, timeoutMs = 20000, intervalMs = 500) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try { if (await evaluate(c, expression)) return true; } catch { /* 页面切换中，继续等 */ }
    await sleep(intervalMs);
  }
  return false;
}

async function setFiles(c, expression, files) {
  const r = await c.send('Runtime.evaluate', { expression, returnByValue: false });
  const objectId = r.result?.result?.objectId;
  if (!objectId) throw new Error('找不到上传框');
  await c.send('DOM.setFileInputFiles', { objectId, files });
}

const insertText = (c, text) => c.send('Input.insertText', { text });

const KEYS = { Enter: 13, Escape: 27 };
async function pressKey(c, key = 'Enter') {
  const base = { key, code: key, windowsVirtualKeyCode: KEYS[key], nativeVirtualKeyCode: KEYS[key] };
  const text = key === 'Enter' ? { text: '\r' } : {};
  await c.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base, ...text });
  if (key === 'Enter') await c.send('Input.dispatchKeyEvent', { type: 'char', ...base, text: '\r' });
  await c.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
}

async function typeLines(c, text) {
  const lines = String(text || '').split('\n');
  for (const [i, l] of lines.entries()) {
    if (l) await insertText(c, l);
    if (i < lines.length - 1) await pressKey(c, 'Enter');
    await sleep(50);
  }
}

async function rectOf(c, expression) {
  return evaluate(c, `(()=>{const e=${expression}; if(!e) return null; e.scrollIntoView({block:'center'});
    const r=e.getBoundingClientRect(); return {x:r.x+r.width/2, y:r.y+r.height/2}})()`);
}

const mouse = (c, type, x, y, extra = {}) =>
  c.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', ...extra });

async function hover(c, expression) {
  const r = await rectOf(c, expression);
  if (!r) throw new Error('找不到要悬停的元素');
  await mouse(c, 'mouseMoved', r.x, r.y, { button: 'none' });
}

async function click(c, expression) {
  const r = await rectOf(c, expression);
  if (!r) return false;
  await mouse(c, 'mouseMoved', r.x, r.y, { button: 'none' });
  await sleep(120);
  await mouse(c, 'mousePressed', r.x, r.y, { clickCount: 1 });
  await sleep(60);
  await mouse(c, 'mouseReleased', r.x, r.y, { clickCount: 1 });
  return true;
}

// 按文字找可见元素（和插件的 byText 同义）
const byText = (t) => `[...document.querySelectorAll('button,div,span,a')].filter(e=>e.getClientRects().length).find(e=>(e.innerText||'').trim()===${JSON.stringify(t)})`;

async function focusEnd(c, expression) {
  await evaluate(c, `(()=>{const e=${expression}; e.focus();
    const r=document.createRange(); r.selectNodeContents(e); r.collapse(false);
    const s=getSelection(); s.removeAllRanges(); s.addRange(r); return 1})()`);
}

// ---------- 话题 ----------
async function pickTopics(c, topics) {
  const picked = [], plain = [];
  for (const t of topics) {
    await insertText(c, '#' + t);
    let hit = 'none';
    for (let i = 0; i < 8 && hit !== 'picked'; i++) {
      await sleep(500);
      hit = await evaluate(c, `(()=>{const it=[...document.querySelectorAll('.item')].filter(e=>e.getClientRects().length);
        const h=it.find(e=>e.innerText.split('\\n')[0].trim()==='#'+${JSON.stringify(t)});
        if(h){h.click(); return 'picked'} return it.length?'nomatch':'none'})()`);
    }
    if (hit === 'picked') picked.push(t);
    else { plain.push(t); await insertText(c, ' '); }
    await sleep(400);
  }
  return { picked, plain };
}

// ---------- 定时发布 ----------
async function openTimeSwitch(c, sw) {
  const open = `${sw}.classList.contains('checked')`;
  if (await evaluate(c, open)) return true;
  if (!await click(c, sw)) return false;
  return !!(await waitFor(c, open, 3000));
}

async function schedule(c, text) {
  const SW = `document.querySelector('.post-time-switch-container .d-switch-simulator')`;
  const IN = `document.querySelector('.post-time-wrapper .d-datepicker-input-filter input')`;
  if (!await evaluate(c, `!!${SW}`)) return { ok: false, why: '找不到定时发布开关' };
  if (!await openTimeSwitch(c, SW)) return { ok: false, why: '定时发布开关没打开' };
  if (!await waitFor(c, `!!${IN}`, 5000)) return { ok: false, why: '定时发布的时间框没出现' };
  await evaluate(c, `(()=>{const i=${IN}; i.focus(); i.select(); return 1})()`);
  await insertText(c, text);
  await sleep(400);
  await pressKey(c, 'Enter');
  await sleep(500);
  await evaluate(c, `${IN}.blur()`);
  await sleep(500);
  const got = await evaluate(c, `${IN}.value`);
  return { ok: got === text, got, why: got === text ? '' : `定时没设对：页面上是「${got}」，应该是「${text}」` };
}

// 正文里若已带话题行（整行都是 #xxx），要剥掉再由 pickTopics 生成真标签。
// 否则页面上会出现两处话题：正文自带的纯文本 + 我们加的 [话题]# 真标签。
// 纯文本那串在小红书里不可点击、不算话题，留着只是脏数据。
function stripTagLines(body) {
  return String(body || '')
    .split('\n')
    .filter((line) => !/^\s*(#[^\s#]+\s*)+$/.test(line))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ---------- 主流程 ----------
// 把各种时间输入统一成页面要的「2026-12-04 23:05」。
// 认三种：带 T 的 ISO（2026-12-04T23:05:00+08:00）、纯日期时间（2026-12-04 23:05）、Date 对象。
// 已经是本地时间语义，不做任何时区换算 —— 换算一次就会少 8 小时。
function scheduleText(iso) {
  if (!iso) return '';
  if (iso instanceof Date) {
    const p2 = (n) => String(n).padStart(2, '0');
    return `${iso.getFullYear()}-${p2(iso.getMonth() + 1)}-${p2(iso.getDate())} ${p2(iso.getHours())}:${p2(iso.getMinutes())}`;
  }
  const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}`;
  return '';
}

/**
 * 发布一条小红书图文笔记。
 * 停在「填好表单、等人工点发布」——不自动提交（write_uncertain，不虚构已发布）。
 *
 * @param {{port:number, images:string[], title:string, body:string, topics?:string[],
 *          schedule?:string, log?:(m:string)=>void, dryRun?:boolean}} opts
 * @returns {Promise<{ok:boolean, stage:string, tabId?:string, url?:string,
 *                    uploaded?:number, topics?:object, scheduled?:object,
 *                    error?:string, logs:string[]}>}
 */
export async function publishXhsImage(opts) {
  const logs = [];
  const log = (m) => { logs.push(m); opts.log?.(m); };
  const port = Number(opts.port || 9333);

  const images = (opts.images || []).filter(Boolean);
  if (!images.length) return { ok: false, stage: 'blocked', error: '没有图片：图文笔记至少要 1 张图', logs };
  if (images.length > 18) return { ok: false, stage: 'blocked', error: `小红书图文最多 18 张，当前 ${images.length} 张`, logs };

  // 1. 确保专用 Chrome 在跑（自由标签关光后它会自己退出），再开标签
  await ensureChrome(port, log);
  const r = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(IMAGE_URL)}`, { method: 'PUT' });
  if (!r.ok) throw new Error(`专用 Chrome 的调试端口不可用（${port}），请先运行 hub login 拉起 Chrome`);
  const tab = await r.json();
  const tabId = tab.id;
  log(`已打开图文上传页 ${tabId.slice(0, 8)}`);

  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = () => rej(new Error('CDP WebSocket 连不上'));
  });
  const c = makeClient(ws);
  await c.send('Page.enable');
  await c.send('DOM.enable');
  await c.send('Runtime.enable');

  try {
    // 2. 等上传框
    if (!await waitFor(c, `!!document.querySelector('input[type=file]')`, 30000)) {
      return { ok: false, stage: 'failed', tabId, url: IMAGE_URL, error: '图文上传页没加载出上传框（可能未登录）', logs };
    }
    if (!await evaluate(c, `/上传图文/.test(document.body.innerText)`)) {
      log('页面没有出现「上传图文」，仍按图文页继续');
    }

    // 3. 上传图片（multiple=true 一次全传）
    await setFiles(c, `document.querySelector('input[type=file]')`, images);
    log(`已注入 ${images.length} 张图，等上传完成`);

    // 4. 等表单出现（图传完后标题框和编辑器才渲染）
    if (!await waitFor(c, `!!${TITLE} && !!${EDITOR}`, 60000, 1000)) {
      return { ok: false, stage: 'failed', tabId, url: IMAGE_URL, error: '图片上传后没有出现笔记表单', logs };
    }
    log('表单已出现，图片上传完成');
    await sleep(1500);
    await click(c, byText('我知道了'));   // 「图片可以编辑啦」引导弹窗，有就关掉
    await sleep(400);

    if (opts.dryRun) {
      return { ok: true, stage: 'ready', tabId, url: IMAGE_URL, uploaded: images.length, logs };
    }

    // 5. 标题
    await evaluate(c, `${TITLE}.focus()`);
    await insertText(c, String(opts.title || ''));
    await sleep(300);
    const titleGot = await evaluate(c, `${TITLE}.value`);
    log(`标题：${titleGot}`);

    // 6. 正文（先剥掉正文里自带的话题行，话题统一由第 7 步生成真标签）
    await sleep(STEP_GAP_MS);
    await focusEnd(c, EDITOR);
    const cleanBody = stripTagLines(opts.body);
    await typeLines(c, cleanBody);
    const bodyLen = await evaluate(c, `${EDITOR}.innerText.length`);
    log(`正文：${cleanBody.length} 字（编辑器 ${bodyLen}）`);

    // 7. 话题
    let topics = { picked: [], plain: [] };
    const tags = (opts.topics || []).filter(Boolean);
    if (tags.length) {
      await sleep(STEP_GAP_MS);
      await pressKey(c, 'Enter'); await pressKey(c, 'Enter');
      topics = await pickTopics(c, tags);
      log(`话题：${topics.picked.join('、') || '无'}${topics.plain.length ? `（未命中保留文字：${topics.plain.join('、')}）` : ''}`);
    }

    // 8. 定时
    let scheduled = { ok: true, why: '未指定定时' };
    const st = scheduleText(opts.schedule);
    if (st) {
      await sleep(STEP_GAP_MS);
      scheduled = await schedule(c, st);
      log(scheduled.ok ? `定时发布：${st}` : `定时失败：${scheduled.why}`);
    }

    // 9. 图文不需要封面编辑 —— 第一张图自动就是封面。
    //    这里只确认一下页面确实没有封面编辑入口，避免误判成「缺步骤」。
    const hasCoverEdit = await evaluate(c, `!!document.querySelector('.cover-edit-entry-text')`);

    return {
      ok: true,
      stage: 'awaiting_user',
      tabId,
      url: IMAGE_URL,
      uploaded: images.length,
      titleGot,
      bodyLen,
      topics,
      scheduled,
      hasCoverEdit,
      logs,
    };
  } finally {
    c.close();
  }
}

export const XHS_IMAGE = { url: IMAGE_URL, TITLE, EDITOR, scheduleText };
