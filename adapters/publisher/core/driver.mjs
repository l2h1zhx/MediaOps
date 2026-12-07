// 驱动选择。
//
//   native  原生底座（默认）：services/publisher 直接走 CDP，不装任何浏览器扩展
//   direct  在本进程里加载插件代码（旧的默认值，插件零改动的旁路方案）
//   plugin  通过插件面板的开发桥（最老的方案，需要插件开着面板）
//
// native 模式下 tabId 是 CDP 的 targetId（字符串），direct 模式下是插件 shim 模拟的
// 数字 id。两者不能混用 —— 所以 native 模式下，所有页面操作都必须走
// services/publisher/core/cdp.mjs，绝不能碰 globalThis.chrome。

import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { config } from './feishu.mjs';
import * as bridge from './bridge.mjs';
import { pluginDir, pluginInfo } from './plugin.mjs';

export const mode = (process.env.HUB_DRIVER || config.driver || 'native');
export const sleep = bridge.sleep;

// ---------- native：原生底座 ----------

let nativeLib = null;
async function native() {
  if (nativeLib) return nativeLib;
  return (nativeLib = await import('../../../services/publisher/index.mjs'));
}

/** native 模式覆盖了哪些平台（其余平台必须回落到插件） */
export async function nativeIds() {
  const m = await native();
  return m.NATIVE_IDS;
}

/** 这批 id 里，原生底座能接的和接不了的 */
async function splitNative(ids, kind) {
  const m = await native();
  const ok = [], no = [];
  for (const id of ids) {
    const sup = m.kindsOf(id);
    if (sup && sup.includes(kind)) ok.push(id);
    else no.push({ id, why: sup ? `原生底座只支持 ${sup.join('/')}，这期是 ${kind}` : '原生底座还没做这个平台' });
  }
  return [ok, no];
}

/** 一块工程里所有平台共用同一个 kind（发布载体是一期内容的属性，不是平台的属性） */
const kindOfProject = async (project) => (await native()).kindOf(project.data || {});

/**
 * hub 传进来的 project.dir 是相对 NAS 根的路径（projectOf 里做的 path.relative），
 * 而原生底座要把 "配图/a.png" 拼成真实路径交给 DOM.setFileInputFiles —— 必须绝对路径。
 * 所以在 driver 这层还原：相对目录拼回 config.rootPath。
 */
function absProject(project) {
  if (!project || !project.dir) return project;
  if (path.isAbsolute(project.dir)) return project;
  return { ...project, dir: path.resolve(config.rootPath, project.dir) };
}

// ---------- direct / plugin：插件代码 ----------

let lib = null;   // 插件的 publish.js / cdp.js（direct 模式下在本进程里加载）
async function load() {
  if (lib) return lib;
  const shim = await import('./chrome-shim.mjs');
  globalThis.chrome = shim.chrome;
  const dir = pluginDir();
  const pub = await import(pathToFileURL(path.join(dir, 'lib/publish.js')).href);
  const cdp = await import(pathToFileURL(path.join(dir, 'lib/cdp.js')).href);
  return (lib = { shim, pub, cdp });
}

/** 走插件时用这个（direct/plugin 两条路径都返回 shim 风格的数字 tabId） */
async function pluginLib() {
  if (mode === 'plugin') return null;
  return load();
}

// ---------- 对外接口（内部按 mode 分派）----------

export async function ensure() {
  if (mode === 'native') { const m = await native(); await m.cdp.ensureChrome(); return; }
  if (mode === 'plugin') return bridge.ensureBridge();
  const l = await load();
  await l.shim.launchChrome();
}

export async function evaluate(tabId, expr, timeout) {
  if (mode === 'native') { const m = await native(); return m.cdp.evaluate(tabId, expr); }
  if (mode === 'plugin') return bridge.evaluate(tabId, expr, timeout);
  return (await load()).cdp.evaluate(tabId, expr);
}

// 真实鼠标点击（native/direct 都走真实鼠标事件；开发桥模式退回元素 .click()）
export async function click(tabId, expr) {
  if (mode === 'native') { const m = await native(); return m.cdp.click(tabId, expr); }
  if (mode === 'plugin') return bridge.evaluate(tabId, `(()=>{const e=${expr};if(!e)return false;e.click();return true})()`);
  return (await load()).cdp.click(tabId, expr);
}

export async function send(tabId, method, params) {
  if (mode === 'native') { const m = await native(); return m.cdp.send(tabId, method, params); }
  if (mode === 'plugin') return bridge.call({ op: 'cdp', tabId, method, params });
  return (await load()).cdp.send(tabId, method, params);
}

// 认领已开着的页面（hub submit 用）；插件开发桥不支持
export async function adoptTabs(re) {
  if (mode === 'native') {
    const m = await native();
    const tabs = await m.cdp.listTabs();
    // native 的 tabId 天生是 targetId 字符串，认领＝把匹配的 targetId 直接返回
    return tabs.filter((t) => re.test(t.url || '')).map((t) => t.id);
  }
  if (mode === 'plugin') throw new Error('插件方式不支持认领页面，请用专用 Chrome（driver: native）');
  return (await load()).shim.adoptTargets(re);
}

/**
 * 开页执行 fn 再关掉。
 * native 下 tab 是 targetId 字符串，direct 下是数字 —— fn 拿到的是对应模式自己的 id，
 * fn 里的页面操作必须用同一模式的 evaluate/click（不要自己调 chrome.tabs）。
 */
export async function withTab(url, fn, { wait = 8000 } = {}) {
  if (mode === 'native') {
    const m = await native();
    const tabId = await m.cdp.openTab(url, m.cdp.DEFAULT_PORT, { wait });
    try { return await fn(tabId); } finally { await m.cdp.closeTab(tabId, m.cdp.DEFAULT_PORT); }
  }
  if (mode === 'plugin') return bridge.withTab(url, fn, { wait });
  await load();
  const t = await chrome.tabs.create({ url, active: false });
  try { await sleep(wait); return await fn(t.id); } finally { await chrome.tabs.remove(t.id).catch(() => {}); }
}

export async function busy() {
  if (mode === 'native') return false;
  if (mode !== 'plugin') return false;
  const j = await bridge.panel('job', [], 30000);
  return !!(j && j.running);
}

// ---------- 发布批次 ----------

// 插件版本没有某个平台的适配器（新平台刚加、商店还在审核）：这几个平台先跳过并说明
const split = (pub, ids) => [ids.filter((id) => pub.ADAPTERS[id]), ids.filter((id) => !pub.ADAPTERS[id])];
const tooOld = (id) => { const p = pluginInfo(); return `发布助手 ${p.version || ''}（${p.source === 'store' ? '商店版' : '本地'}）还不支持 ${id}，等插件更新`; };

/**
 * 跑一批平台。onState(st) 每次状态变化调用，st = {id, status, logs, tabId}
 *
 * native 模式：先挑出原生底座能接的，剩下的明确报「还不支持」——
 * 不会静默假装跑过。direct/plugin 模式行为与之前完全一致。
 */
export async function runBatch(project, batch, onState, onStall) {
  if (mode === 'native') {
    const m = await native();
    const pj = absProject(project);
    const kind = await kindOfProject(pj);
    const [ok, no] = await splitNative(batch, kind);
    const skipped = no.map(({ id, why }) => ({
      id, status: '异常', failed: true,
      logs: [{ kind: 'err', msg: `${why}，这批先跳过（原生底座目前支持 ${m.NATIVE_IDS.map((x) => m.adapters[x].name).join('、')}）` }],
    }));
    skipped.forEach(onState);
    if (!ok.length) return skipped;

    const states = await m.engine.run(pj, {
      adapters: m.adapters,
      platforms: ok,
      onChange: (st) => onState(st),
      shouldStop: () => false,
    });
    return [...Object.values(states), ...skipped];
  }

  if (mode !== 'plugin') {
    const { pub } = await load();
    const [ok, missing] = split(pub, batch);
    const gone = missing.map((id) => ({ id, status: '异常', logs: [{ kind: 'err', msg: tooOld(id) }] }));
    gone.forEach(onState);
    if (!ok.length) return gone;
    const states = await pub.run(project, { rootPath: config.rootPath, platforms: ok, onChange: (st) => onState(st), shouldStop: () => false });
    return [...Object.values(states), ...gone];
  }
  const r = await bridge.panel('startRaw', [project, batch, config.rootPath]);
  if (!r || !r.ok) throw new Error(`插件没能开始：${r ? r.error : '没有响应'}`);
  for (let miss = 0, warned = false; ;) {
    await sleep(20000);
    let j; try { j = await bridge.panel('job', [], 30000); miss = 0; } catch { miss++; }
    if (miss >= 6 && !warned) { warned = true; onStall && onStall(); }
    if (!j) continue;
    const st = Array.isArray(j.states) ? j.states : Object.values(j.states || {});
    for (const s of st) if (batch.includes(s.id)) onState(s);
    if (!j.running) return st;
  }
}

/** 登录预检。native 按 project 的 kind 选入口页（小红书的图文/视频是不同页） */
export async function checkLogin(ids, project) {
  if (mode === 'native') {
    const m = await native();
    const pj = project ? absProject(project) : null;
    const kind = pj ? await kindOfProject(pj) : 'video';
    const [ok, no] = await splitNative(ids, kind);
    const r = ok.length ? await m.engine.preflight(ok.map((id) => m.adapters[id]), { kind, keepTabs: false }) : {};
    for (const { id, why } of no) r[id] = { ok: false, reason: `${why}，这个平台先跳过` };
    return r;
  }
  if (mode === 'plugin') { const r = await bridge.panel('checkLogin', [ids], 120000); return r && r.ok ? r.result : {}; }
  const { pub } = await load(); const [ok, missing] = split(pub, ids);
  const r = ok.length ? await pub.preflight(ok, { keepTabs: false }) : {};
  for (const id of missing) r[id] = { ok: false, reason: tooOld(id) };
  return r;
}

/** 发布后回读链接 */
export async function links(project, ids) {
  if (mode === 'native') {
    const m = await native();
    const pj = absProject(project);
    const [ok, no] = await splitNative(ids, await kindOfProject(pj));
    const r = ok.length ? await m.collectLinks(pj.dir, ok) : {};
    for (const { id, why } of no) r[id] = { error: why };
    return r;
  }
  if (mode === 'plugin') { const r = await bridge.panel('links', [project, ids], 600000); if (!r || !r.ok) throw new Error(r ? r.error : '没有响应'); return r.result; }
  return (await load()).pub.collectLinks(project, ids, {});
}

// 登录不需要插件代码：只开专用 Chrome 和页面（第一次还没装插件时也能用）
export async function openForLogin(urls) {
  if (mode === 'native') {
    const m = await native();
    await m.cdp.ensureChrome({ foreground: true });
    for (const u of urls) await m.cdp.openTab(u, m.cdp.DEFAULT_PORT, { wait: 2000 });
    return;
  }
  const shim = await import('./chrome-shim.mjs');
  await shim.launchChrome({ foreground: true });
  for (const u of urls) await shim.chrome.tabs.create({ url: u, active: true });
}

export async function close() {
  if (mode === 'native') {
    if (!nativeLib) return;
    const tabs = await nativeLib.cdp.listTabs().catch(() => []);
    for (const t of tabs) nativeLib.cdp.detach(t.id);
    return;
  }
  if (lib) lib.shim.closeConnection();
}

/** 页面截图（存档用），返回 JPEG Buffer */
export async function screenshot(tabId) {
  const params = { format: 'jpeg', quality: 70 };
  const r = await send(tabId, 'Page.captureScreenshot', params);
  return Buffer.from(r.data, 'base64');
}

// Scope only account traffic to a second Chrome; normal publishing keeps its
// existing driver and profile. Explicitly start Chrome even for a cold daemon.
export async function withTrafficBrowser(target, fn) {
  if (mode === 'native') {
    if (target.accountId && target.accountId !== 'default') throw new Error('B站多账号需要 direct 模式');
    await ensure();
    return fn();
  }
  if (mode === 'plugin') {
    if (target.accountId && target.accountId !== 'default') throw new Error('B站多账号需要 direct 模式');
    await ensure();
    return fn();
  }
  const shim = await import('./chrome-shim.mjs');
  return shim.withBrowser(target, async () => { await ensure(); return fn(); });
}

export async function openTrafficLogin(target) {
  if (mode === 'native') {
    const m = await native();
    await m.cdp.ensureChrome({ foreground: true });
    await m.cdp.openTab('https://member.bilibili.com/', m.cdp.DEFAULT_PORT, { wait: 2000 });
    return;
  }
  if (mode === 'plugin') throw new Error('账号流量登录请使用 direct 模式，或在现有发布助手浏览器中登录');
  const shim = await import('./chrome-shim.mjs');
  return shim.withBrowser(target, () => openForLogin(['https://member.bilibili.com/']));
}
