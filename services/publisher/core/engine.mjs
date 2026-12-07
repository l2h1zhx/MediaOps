// 发布编排器 —— 不依赖任何浏览器扩展，直接驱动 CDP。
//
// 职责与插件 lib/publish.js 的 run() 对应：
//   预检登录 → 逐平台填表 → 等上传完成 → 补封面 → 停在「等你点发布」
//
// 与插件版的关键差异（都是踩过的坑，属于改进）：
//   1. 每个平台开页前先 reload —— 插件复用上次的标签，失败态会传染给下一次发布
//      （「视频文件上传失败」→「找不到编辑封面」就是这么来的）
//   2. 单个平台失败不影响其它平台，逐条给结构化失败原因
//   3. 不写死「必须有 video」—— 载体由 publish.json 的 kind 决定
//
// 约定：适配器对象形状
//   { id, name, url, ready, loggedIn?, loginHint?,
//     supports: ['video','image',...],
//     fill(ctx), uploadDone?, afterUpload?(ctx), progress? }

import * as cdp from './cdp.mjs';
import { sleep } from './cdp.mjs';
import { validate, filesOf } from './project.mjs';

const LOGIN_URL = /login|passport|signin|accounts\.google\.com|\/i\/flow\/login/i;
const UPLOAD_TIMEOUT_MS = 4 * 3600e3;   // 大视频转码可能很久

/** 平台执行顺序：视频站先跑（转码慢），图文站后跑 */
const ORDER = ['bilibili', 'douyin', 'channels', 'youtube', 'xhs', 'instagram', 'threads', 'x', 'kuaishou'];

/** 排序后的待发布平台 id */
export function orderPlatforms(ids) {
  const set = new Set(ids);
  const ordered = ORDER.filter((id) => set.has(id));
  for (const id of ids) if (!ordered.includes(id)) ordered.push(id);
  return ordered;
}

function makeState(id, onChange) {
  const st = {
    id, status: '待开始', logs: [], tabId: null, failed: false,
    set(s) { if (this.status === s) return; this.status = s; onChange && onChange(this); },
    log(msg) { this.logs.push({ kind: 'log', msg }); onChange && onChange(this); },
    note(msg) { this.logs.push({ kind: 'note', msg }); onChange && onChange(this); },
    fail(msg) { this.failed = true; this.logs.push({ kind: 'err', msg }); onChange && onChange(this); },
    toJSON() { return { id: this.id, status: this.status, logs: this.logs, tabId: this.tabId, failed: this.failed }; },
  };
  return st;
}

/**
 * 登录预检：打开各平台上传页，判断是否已登录。
 *
 * @param {object[]} adapters 适配器列表
 * @param {{port?:number, keepTabs?:boolean, onState?:Function, kind?:string}} [opts]
 * @returns {Promise<Object<string,{ok:boolean,tabId?:string,reason?:string,secs?:number}>>}
 */
export async function preflight(adapters, opts = {}) {
  const port = opts.port || cdp.DEFAULT_PORT;
  const kind = opts.kind || 'video';
  const out = {};
  await Promise.all(adapters.map(async (ad) => {
    let tabId;
    const t0 = Date.now();
    // 入口地址按 kind 取：小红书/抖音的图文和视频是不同页，用 ad.url 会打开错通道
    const entry = ad.urlFor ? ad.urlFor(kind) : ad.url;
    // 「页面就绪」判据也按 kind 取：小红书长文页在点「新的创作」之前没有任何上传框/编辑器
    const readyExpr = ad.readyFor ? ad.readyFor(kind) : ad.ready;
    try {
      tabId = await cdp.openTab(entry, port, { wait: 3000 });
      const end = Date.now() + 60000;
      let res = null;
      while (!res && Date.now() < end) {
        await sleep(1000);
        const url = await cdp.urlOf(tabId, port);
        if (!url) { res = { ok: false, reason: '页面被关掉了' }; break; }
        if (LOGIN_URL.test(url)) { res = { ok: false, reason: `${ad.name}没有登录（跳到了登录页）` }; break; }
        // 有的平台（抖音）掉登录后不跳转，同一地址直接显示扫码登录框
        const needLogin = await cdp.evaluate(tabId,
          `/扫码登录/.test(document.body.innerText) && /验证码登录|密码登录/.test(document.body.innerText)`, port,
        ).catch(() => false);
        if (needLogin) { res = { ok: false, reason: `${ad.name}没有登录（页面显示扫码登录）` }; break; }
        const ready = await cdp.evaluate(tabId, readyExpr, port).catch(() => false);
        if (ready) {
          const who = ad.loggedIn ? await cdp.evaluate(tabId, ad.loggedIn, port).catch(() => false) : true;
          res = who ? { ok: true } : { ok: false, reason: `${ad.name}没有登录${ad.loginHint ? `（${ad.loginHint}）` : ''}` };
        }
      }
      out[ad.id] = { ...(res || { ok: false, reason: '上传页 60 秒没打开（可能没登录或网络慢）' }), tabId, entry, secs: Math.round((Date.now() - t0) / 1000) };
    } catch (e) {
      out[ad.id] = { ok: false, reason: e.message, tabId };
    }
    if (!opts.keepTabs && tabId) await cdp.closeTab(tabId, port);
  }));
  return out;
}

/** 把标签短暂切到前台执行 fn（有些步骤后台做不成，例如小红书的封面编辑器） */
async function withFocus(tabId, fn, port) {
  await cdp.activateTab(tabId, port);
  await sleep(1000);
  try { return await fn(); } finally { /* 失败/成功都留在当前页，方便你直接接管发布 */ }
}

async function runAfterUpload(st, ad, ctx, port) {
  if (!ad.afterUpload) return;
  if (ad.focusForAfterUpload) {
    await withFocus(ctx.tabId, () => ad.afterUpload(ctx), port);
    return;
  }
  try { await ad.afterUpload(ctx); }
  catch (e) {
    st.note(`后台补步骤没成功（${e.message}），切到前台重试一次`);
    try { await withFocus(ctx.tabId, () => ad.afterUpload(ctx), port); }
    catch (e2) { st.fail(e2.message); }
  }
}

/**
 * 跑一次发布。
 *
 * @param {object} project { dir:绝对路径, data:publish.json内容 }
 * @param {{adapters:Object, platforms:string[], port?:number, onChange?:Function,
 *          shouldStop?:()=>boolean, keepTabs?:boolean}} opts
 * @returns {Promise<Object<string,object>>} 各平台最终状态
 */
export async function run(project, opts) {
  const b = project.data || {};
  const port = opts.port || cdp.DEFAULT_PORT;
  const ADAPTERS = opts.adapters || {};
  const dir = project.dir;
  const abs = (rel) => {
    if (!rel) return null;
    if (rel.startsWith('/')) return rel;
    return `${dir}/${rel}`;
  };

  const kind = b.kind || ((b.images || []).length ? 'image' : 'video');
  const ids = orderPlatforms(opts.platforms || Object.keys(b.platforms || {}));
  const states = {};
  const pending = [];

  // 开浏览器之前先校验工程。
  //
  // 为什么必须在这一层做：DOM.setFileInputFiles 对**不存在的路径是静默忽略**的 ——
  // 文件没传上去，页面却照样出现表单（草稿恢复），uploadDone 判据也可能成立，
  // 结果状态报「待你发布」，人以为填好了。这是最危险的一类假成功。
  const v = validate(b, filesOf(dir));
  if (v.errors.length) {
    for (const id of ids) {
      const st = makeState(id, opts.onChange);
      st.fail(`工程校验不通过，整批没有开始：${v.errors.join('；')}`);
      st.set('异常');
      states[id] = st;
    }
    return states;
  }

  for (const id of ids) { states[id] = makeState(id, opts.onChange); states[id].set('检查登录'); }

  const todo = ids.filter((id) => ADAPTERS[id] && !(b.platforms?.[id]?.skip));
  const pre = await preflight(todo.map((id) => ADAPTERS[id]), { port, keepTabs: true, kind });

  for (const id of ids) {
    const p = b.platforms?.[id];
    const st = states[id];
    const ad = ADAPTERS[id];

    if (!p) { st.note('publish.json 里没有这个平台的配置'); st.set('跳过'); continue; }
    if (p.skip) { st.note(`跳过：${p.skip}`); st.set('跳过'); continue; }
    if (!ad) { st.fail(`没有 ${id} 的适配器`); st.set('异常'); continue; }
    if (ad.supports && !ad.supports.includes(kind)) {
      st.fail(`${ad.name} 不支持 kind=${kind}（它支持：${ad.supports.join('/')}）`);
      st.set('异常');
      continue;
    }
    if (!pre[id]?.ok) {
      st.tabId = pre[id]?.tabId || null;
      st.fail(`${pre[id]?.reason || '登录检查未通过'}，这个平台先跳过`);
      st.set('未登录');
      continue;
    }
    if (opts.shouldStop && opts.shouldStop()) { st.set('已停止'); continue; }

    const ctx = {
      kind,
      p,
      tabId: pre[id].tabId,
      // 载体素材：视频/图片数组/音频/长文正文，按 kind 取
      video: abs(p.video || b.video),
      images: ((p.images || b.images) || []).map(abs).filter(Boolean),
      audio: abs(p.audio || b.audio),
      articleBody: p.articleBody || b.articleBody || p.body || '',
      durationSec: b.durationSec || 0,
      projectId: b.id || '',
      covers: b.covers || {},
      cover: (k) => ((p.covers || []).includes(k) && (b.covers || {})[k]) ? abs(b.covers[k]) : null,
      schedule: b.schedule ? bjTime(b.schedule) : null,   // 北京时间；null = 立即发布
      log: st.log.bind(st),
      note: st.note.bind(st),
      fail: st.fail.bind(st),
      withFocus: (fn) => withFocus(ctx.tabId, fn, port),
    };
    st.tabId = ctx.tabId;

    // 「等上传完成」也是按 kind 取：小红书图文的 fill() 自己已经把上传等完了，
    // 而它的封面编辑入口（.cover .default）只在视频页存在 —— 用视频的选择器去等图文，
    // 会永远等不到，卡片停在「上传中」直到 4 小时超时。
    const uploadDone = ad.uploadDoneFor ? ad.uploadDoneFor(kind) : ad.uploadDone;
    const progress = ad.progressFor ? ad.progressFor(kind) : ad.progress;

    try {
      st.set('填写中');
      await ad.fill(ctx);
      if (st.failed) { st.set('异常'); continue; }
      if (uploadDone) {
        st.set('上传中');
        pending.push({ st, ad, ctx, uploadDone, progress });
      } else {
        st.set('已填写');
      }
    } catch (e) {
      st.fail(e.message);
      st.set('异常');
    }
  }

  // 等上传完成；需要传完才能做的步骤（封面）在这里补
  const deadline = Date.now() + UPLOAD_TIMEOUT_MS;
  while (pending.length && Date.now() < deadline && !(opts.shouldStop && opts.shouldStop())) {
    for (const item of [...pending]) {
      const { st, ad, ctx, uploadDone, progress } = item;
      let done = false;
      try {
        done = await cdp.evaluate(ctx.tabId, uploadDone, port);
      } catch (e) {
        st.fail(`页面丢失：${e.message}`);
        st.set('异常');
        pending.splice(pending.indexOf(item), 1);
        continue;
      }
      if (!done) {
        if (progress) {
          const txt = await cdp.evaluate(ctx.tabId, progress, port).catch(() => '');
          if (txt && txt !== st.status) st.set(txt);
        }
        continue;
      }
      pending.splice(pending.indexOf(item), 1);
      st.log('上传完成');
      await runAfterUpload(st, ad, ctx, port);
      st.set(st.failed ? '异常' : '待你发布');
    }
    if (pending.length) await sleep(20000);
  }
  for (const { st } of pending) st.set('上传超时');

  return states;
}

/**
 * publish.json 的 schedule → 页面要填的各字段。
 *
 * ⚠️ 返回的是**对象**，不是字符串 —— 适配器统一读 `ctx.schedule.text`，
 * 这和插件 lib/platforms/common.js 的 bjTime 契约一致。早先返回字符串时，
 * `s.text` 拿到 undefined，CDP 报
 * 「Failed to deserialize params.text - BINDINGS: mandatory field missing」。
 *
 * 两种输入分开处理（插件原版只有第一种，第二种会被多算 8 小时）：
 *   · 带时区的 ISO（2026-11-05T18:00:00+08:00 / 带 Z）→ 转成北京时间字段
 *   · 不带时区的裸时间（2026-11-05 18:00）→ **已经是本地/北京时间语义，原样取**
 *     Date.parse('2026-11-05 18:00') 在 V8 里按本地解析，再 +8h 就变成次日 02:00。
 */
export function bjTime(v) {
  const pad = (n) => String(n).padStart(2, '0');
  const build = (y, m, d, hh, mm) => ({
    y, m, d, hh, mm,
    ymd: `${y}-${pad(m)}-${pad(d)}`,
    hm: `${pad(hh)}:${pad(mm)}`,
    text: `${y}-${pad(m)}-${pad(d)} ${pad(hh)}:${pad(mm)}`,
  });

  if (v === null || v === undefined || v === '') {
    return build(0, 1, 1, 0, 0);
  }

  // Date 对象：本地语义，直接取本地字段
  if (v instanceof Date) {
    return build(v.getFullYear(), v.getMonth() + 1, v.getDate(), v.getHours(), v.getMinutes());
  }

  const s0 = String(v).trim();

  // 时间戳（秒 / 毫秒）→ 北京时间
  if (/^\d{10}$|^\d{13}$/.test(s0)) {
    const ms = s0.length === 13 ? Number(s0) : Number(s0) * 1000;
    const d = new Date(ms + 8 * 3600e3);
    return build(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes());
  }

  // 带时区的 ISO → 换算成北京时间
  if (/T/.test(s0) && /(?:Z|[+-]\d{2}:?\d{2})$/i.test(s0)) {
    const ms = Date.parse(s0);
    if (Number.isFinite(ms)) {
      const d = new Date(ms + 8 * 3600e3);
      return build(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes());
    }
  }

  // 裸日期时间 → 已经是北京时间，不要换算
  // 注意 m[1] 是正则捕获组（字符串），必须 Number() —— 早先漏了，
  // 导致 s.y 是 '2026' 而页面读回的是数字 2026，适配器里 `===` 恒 false，
  // 快手就表现成「翻不到 2026 年 12 月（当前 2026-12）」这种自相矛盾的报错。
  const m = s0.match(/(\d{4})\D+(\d{1,2})\D+(\d{1,2})\D+(\d{1,2}):(\d{2})/);
  if (m) return build(Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]));

  return build(0, 1, 1, 0, 0);
}
