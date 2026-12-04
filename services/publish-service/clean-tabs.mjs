// 发布前置保险：清掉专用 Chrome 里目标平台的残留标签页。
//
// 为什么需要：插件适配器（lib/platforms/xhs.js 等）不会重置页面状态。
// 如果标签页里残留上次失败的页面（例如小红书停在「视频文件.mp4 上传失败
// 检测到视频文件无视频流信息」的 error 态），适配器只是重新往 file input 里
// 注入文件，页面仍停在旧 error 态 —— 而 `.cover-edit-entry-text`（「编辑封面」）
// 只在视频上传成功后才出现，于是永远找不到，发布停在「找不到编辑封面」。
//
// 实测：手动关掉残留标签后重跑，一条链路完全正常。
// 插件代码不可改（自动升级会覆盖），所以修在发布侧。
//
// 实现：走 CDP HTTP 端点 /json/list + /json/close，零依赖，不用 WebSocket。

const LOGIN_HOSTS = {
  bilibili: ['member.bilibili.com', 'bilibili.com'],
  xhs: ['creator.xiaohongshu.com', 'xiaohongshu.com'],
  douyin: ['creator.douyin.com', 'douyin.com'],
  channels: ['channels.weixin.qq.com'],
  wechat: ['mp.weixin.qq.com'],
  youtube: ['studio.youtube.com', 'youtube.com'],
  x: ['x.com', 'twitter.com'],
  instagram: ['instagram.com'],
  threads: ['threads.com', 'threads.net'],
};

/**
 * 平台 id → 该平台相关的主机名清单。zsz（自有知识站）不属于这些，不参与清理。
 * @param {string} id
 * @returns {string[]}
 */
export function hostsOf(id) {
  return LOGIN_HOSTS[id] || [];
}

function hostOfUrl(u) {
  try { return new URL(u).hostname.toLowerCase(); } catch { return ''; }
}

/**
 * 判断某标签页 url 是否属于目标平台。
 * 用「域名等于或后缀匹配」而不是 includes 子串，避免 x.com 命中任何带 x 的域名。
 */
export function belongsTo(url, platformIds) {
  const h = hostOfUrl(url);
  if (!h) return false;
  for (const id of platformIds) {
    for (const base of hostsOf(id)) {
      if (h === base || h.endsWith('.' + base)) return true;
    }
  }
  return false;
}

async function cdpJson(port, pathname, timeoutMs = 2500) {
  const r = await fetch(`http://127.0.0.1:${port}${pathname}`, {
    signal: AbortSignal.timeout(timeoutMs),
    redirect: 'error',
  });
  if (!r.ok) throw new Error(`CDP ${pathname} -> HTTP ${r.status}`);
  const txt = await r.text();
  try { return JSON.parse(txt); } catch { return txt; }
}

/**
 * 关闭专用 Chrome 中目标平台的残留标签页。
 *
 * 设计取舍：
 *  - Chrome 没起来（端口不通）时**不报错**，返回 ok:false 让调用方继续 ——
 *    发布流程会自己拉起 Chrome，不能因为「本来就没开」而阻断发布。
 *  - 只关 page 类型、只关命中平台的标签，绝不关用户的 chrome:// 或其它站。
 *  - 关失败（标签已经自己没了 / 正在导航）不视为错误，逐条记入 skipped。
 *
 * @param {string[]} platformIds 目标平台 id（如 ['xhs']）
 * @param {{port?: number, dryRun?: boolean}} [opts]
 * @returns {Promise<{ok:boolean, port:number, closed:string[], skipped:string[], reason?:string}>}
 */
export async function closeStaleTabs(platformIds, opts = {}) {
  const port = Number(opts.port || process.env.CHROME_DEBUG_PORT || 9333);
  const ids = (platformIds || []).filter(Boolean);
  const out = { ok: false, port, closed: [], skipped: [] };
  if (!ids.length) { out.reason = '没有目标平台'; return out; }

  let list;
  try {
    list = await cdpJson(port, '/json/list');
  } catch (e) {
    // 专用 Chrome 没开：正常情况，不是错误
    out.reason = `专用 Chrome 未运行（${port} 端口无响应），跳过清理`;
    return out;
  }
  if (!Array.isArray(list)) { out.reason = 'CDP /json/list 返回格式异常，跳过清理'; return out; }

  const targets = list.filter((t) => t && t.type === 'page' && belongsTo(t.url || '', ids));
  if (!targets.length) { out.ok = true; out.reason = '没有残留标签'; return out; }

  if (opts.dryRun) {
    out.ok = true;
    out.closed = targets.map((t) => t.url);
    out.reason = `dryRun：将关闭 ${targets.length} 个标签`;
    return out;
  }

  for (const t of targets) {
    try {
      await cdpJson(port, `/json/close/${encodeURIComponent(t.id)}`);
      out.closed.push(t.url);
    } catch (e) {
      out.skipped.push(`${String(t.url).slice(0, 80)} (${e.message})`);
    }
  }
  out.ok = true;
  // 关闭是异步生效的，给 Chrome 一点时间把 target 真正销毁，避免适配器 attach 到僵尸 target
  if (out.closed.length) await new Promise((r) => setTimeout(r, 600));
  return out;
}
