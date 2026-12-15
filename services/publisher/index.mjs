// 原生发布底座 · 对外入口。
//
// 用法（不经插件、不经 driver）：
//   import { publishProject } from './services/publisher/index.mjs'
//   const r = await publishProject(dir, { platforms: ['xhs'], dryRun: true })
//
// 与旧的 services/publish-service 的分工：
//   publish-service  飞书任务态、账号错峰、审核联动（业务层）
//   publisher        纯 DOM 驱动，只接「一个工程目录 + 平台清单」（执行层）
// 业务层调执行层，执行层不反向依赖业务层。

import fs from 'node:fs';
import path from 'node:path';
import * as cdp from './core/cdp.mjs';
import * as project from './core/project.mjs';
import * as engine from './core/engine.mjs';
import adapters, { NATIVE_IDS, kindsOf, urlFor } from './platforms/index.mjs';
import { collectors, setPort } from './metrics.mjs';

export { cdp, project, engine, adapters, NATIVE_IDS, kindsOf, urlFor, collectors };

/**
 * 采集一个平台的流量数据（只读自己创作者后台）。
 *
 * 浏览器生命周期由调用方管：先 cdp.alive()，没有就 ensureChrome({ headless: true })，
 * 采完再 shutdownChrome()（只关自己启动的无头实例，绝不能关用户正在用的有头浏览器）。
 *
 * @param {string} platform 平台 id（bilibili/xhs/douyin/channels 有采集器）
 * @param {{url?:string, p?:object, detail?:string}} target url=作品链接，p=publish.json 的 platforms[platform]
 * @param {{port?:number, startChrome?:boolean}} [opts]
 */
export async function collectMetrics(platform, target = {}, { port = cdp.DEFAULT_PORT, startChrome = true } = {}) {
  const fn = collectors[platform];
  if (!fn) return null;
  setPort(port);
  if (startChrome) await cdp.ensureChrome({ port, headless: true });
  return fn(target);
}

/** 读工程目录里的 publish.json */
export function loadProject(dir) {
  const file = path.join(dir, 'publish.json');
  if (!fs.existsSync(file)) throw new Error(`找不到 ${file}`);
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  return { dir, data };
}

/** kind 判定：显式 kind > 有 images 当图文 > 当视频 */
export function kindOf(data) {
  return data.kind || ((data.images || []).length ? 'image' : 'video');
}

/**
 * 校验工程（不启浏览器、不碰网络）。
 * @returns {{ok:boolean, errors:string[], warnings:string[], kind:string, platforms:string[]}}
 */
export function check(dir, { platforms } = {}) {
  const p = loadProject(dir);
  const files = project.filesOf(dir);
  const { errors, warnings } = project.validate(p.data, files);
  const kind = kindOf(p.data);
  const ids = platforms && platforms.length ? platforms : Object.keys(p.data.platforms || {});

  // 原生底座能接哪些、接不了哪些，提前说清楚（别等跑到一半才报「没有适配器」）
  const unknown = [];
  for (const id of ids) {
    const sup = kindsOf(id);
    if (!sup) unknown.push(`${id}（原生底座还没做，需要走插件）`);
    else if (!sup.includes(kind)) unknown.push(`${id}（只支持 ${sup.join('/')}，这期是 ${kind}）`);
  }
  return { ok: errors.length === 0 && unknown.length === 0, errors, warnings, unknown, kind, platforms: ids };
}

/**
 * 发布一个工程。
 *
 * @param {string} dir 工程目录（含 publish.json）
 * @param {{platforms?:string[], port?:number, dryRun?:boolean,
 *          onChange?:Function, keepTabs?:boolean, data?:object}} [opts]
 *   data: 用内存里的 publish.json 覆盖磁盘上那份（业务层按需改 kind/images，
 *         不想污染工程文件时用）。校验和适配器读的都是这份覆盖后的数据。
 */
export async function publishProject(dir, opts = {}) {
  const p = loadProject(dir);
  // data 覆盖：业务层可能要把视频形态临时当图文发（小红书图文通道），
  // 但**不能把工程里的 publish.json 改掉** —— 那次发布失败后工程就被永久污染了，
  // 下次重试还会拿着错的 kind 走错通道。所以只在这里替换内存对象，磁盘不动。
  const b = opts.data ? opts.data : p.data;
  const kind = kindOf(b);
  const port = opts.port || cdp.DEFAULT_PORT;

  const platformIds = (opts.platforms && opts.platforms.length
    ? opts.platforms
    : Object.keys(b.platforms || {})).filter((id) => adapters[id]);

  const missing = (opts.platforms || Object.keys(b.platforms || {})).filter((id) => !adapters[id]);
  if (!platformIds.length) {
    return { ok: false, kind, error: `没有可执行的平台：${missing.join('、') || '（空）'}`, states: {} };
  }

  // 工程目录要绝对路径 —— 适配器用它把 "配图/a.png" 拼成真实路径交给 DOM.setFileInputFiles
  if (!path.isAbsolute(dir)) dir = path.resolve(dir);

  // 开浏览器之前先校验。文件缺失时 DOM.setFileInputFiles 会静默忽略，
  // 页面照样出现表单，最后报出假的「待你发布」—— 这类假成功必须在入口就掐掉。
  const files = project.filesOf(dir);
  const v = project.validate(b, files);
  if (v.errors.length) {
    return {
      ok: false, kind, dir, port, stage: 'invalid',
      error: `工程校验不通过：${v.errors.join('；')}`,
      errors: v.errors, warnings: v.warnings,
      states: {}, awaiting: [], failed: [],
    };
  }

  const chrome = await cdp.ensureChrome({ port });

  const states = await engine.run(
    { dir, data: b },
    { adapters, platforms: platformIds, port, onChange: opts.onChange, keepTabs: opts.keepTabs },
  );

  // 收尾必须断开所有 CDP WebSocket，否则 Node 进程退不出去。
  //
  // 实测症状（2026-12-07 踩了三次）：表单明明 21 秒就填好了、日志全绿，
  // 但 `node scripts/dev/test-kuaishou.mjs` 要拖到 3~4 分钟才返回，看起来像「卡住了」。
  // 原因是 preflight 用 keepTabs:true 保留了标签，evaluate 每次都 attach 一次会话，
  // 这些 ws 一直没人关 —— Node 的事件循环被它们挂着，等浏览器那边超时才松手。
  // 标签保留（人要接着点发布）和会话保留是两件事：这里只断会话，不动标签。
  for (const id of Object.keys(states)) cdp.detach(states[id].tabId);

  const failed = Object.values(states).filter((s) => s.failed);
  // 「已填写」和「待你发布」都是「表单填好了等人点发布」：
  //   待你发布 = 走过等上传完成的队列（视频通道）
  //   已填写   = fill() 内部就把上传等完了（图文/长文/播客通道）
  const awaiting = Object.values(states).filter((s) => s.status === '待你发布' || s.status === '已填写');
  return {
    ok: failed.length === 0 && awaiting.length > 0,
    kind,
    dir,
    port,
    chrome,
    states,
    missing,
    // 明确说清楚现在停在哪一步：程序不点发布按钮，等人工确认真实内容
    stage: failed.length ? 'failed' : awaiting.length ? 'awaiting_user' : 'no_upload',
    awaiting: awaiting.map((s) => ({ id: s.id, tabId: s.tabId })),
    failed: failed.map((s) => ({ id: s.id, logs: s.logs.filter((l) => l.kind === 'err').map((l) => l.msg) })),
  };
}

/** 发布后回读链接：打开各平台的「作品管理」页，从页面里取作品 ID + 状态 + 时间 */
export async function collectLinks(dir, ids, { port = cdp.DEFAULT_PORT } = {}) {
  const p = loadProject(dir);
  const out = {};
  for (const id of ids) {
    const ad = adapters[id];
    if (!ad || !ad.links) { out[id] = null; continue; }
    let tabId;
    try {
      tabId = await cdp.openTab(ad.links.url, port, { wait: 4000 });
      const ok = await cdp.waitFor(tabId, ad.links.ready, 40000, 1000);
      if (!ok) {
        // 分不清「页面没起来」和「账号没作品」会误导排查方向。
        // 实测（2026-12-07）：小红书 0 条笔记、视频号 0 个作品时，
        // 原 ready 判据（要求有卡片）永远等不到，报出「没加载出来」—— 实际一切正常。
        // 现在 ready 已把空态算进去，这里再兜一层：能读到明确空态文案就说明是没作品。
        const body = await cdp.evaluate(tabId, 'document.body.innerText || ""').catch(() => '');
        const shadow = await cdp.evaluate(tabId,
          `(()=>{const R=document.querySelector('wujie-app')?.shadowRoot; return R?(R.innerText||''):''})()`,
        ).catch(() => '');
        const txt = `${body}\n${shadow}`;
        const empty = /没有找到相关笔记|全部\s*0|一个稿件都没有|共0个作品|视频\s*\(\s*0\s*\)|暂无/.test(txt);
        out[id] = empty
          ? { matched: false, reason: '账号下还没有作品（页面显示空态）' }
          : { error: '作品管理页没加载出来', bodyLen: body.length };
        continue;
      }
      out[id] = await ad.links.collect(tabId, p.data.platforms?.[id] || {}, p.data, port);
    } catch (e) {
      out[id] = { error: e.message };
    } finally {
      if (tabId) await cdp.closeTab(tabId, port);
    }
  }
  return out;
}

export default { publishProject, check, loadProject, kindOf, collectLinks, collectMetrics, cdp, project, engine, adapters };
