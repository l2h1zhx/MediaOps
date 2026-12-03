/**
 * 系统代理探测（macOS scutil --proxy）
 *
 * 为什么需要这个：
 *   worker 由 launchd 拉起，环境里只有 PATH / NODE_ENV，**没有** HTTP_PROXY。
 *   所以 Python 采集子进程拿到的 environment 是空的，境外 RSS（HN / YouTube / X）
 *   一律直连 → 超时 → 采集失败。
 *
 *   人在终端里 `curl` 是通的，因为他那个 shell 有代理变量；worker 没有。
 *   这个模块负责把「系统设置里那个节点」翻译成子进程能用的 http_proxy/https_proxy。
 *
 * 和 adapters/net/request.mjs 的分工：
 *   request.mjs 解决的是 **Node 自己** 在 Clash fake-IP 下拿到假地址的问题（直连真 IP）。
 *   本模块解决的是 **Python 子进程** 完全不认识代理的问题。
 *   两者策略相反（一个绕过代理直连、一个显式走代理），因为受众不同：
 *   Node 走的是飞书/模型 API（国内直连更快），Python 走的是境外 RSS（必须过节点）。
 *
 * 优先级：显式 MEDIAOPS_PROXY > 系统代理 > 无（直连）
 */

import { execFile } from 'node:child_process';

/** 探测结果缓存时间：代理开关是低频操作，30 秒足够，避免每次采集都 fork 一个 scutil */
const CACHE_MS = 30_000;

let cache = { at: 0, env: {} };

/**
 * 解析 `scutil --proxy` 的类 plist 文本。
 *
 * 输出长这样（注意是缩进的 key : value，不是标准 plist XML）：
 *   <dictionary> {
 *     HTTPEnable : 1
 *     HTTPPort : 1082
 *     HTTPProxy : 127.0.0.1
 *     HTTPSEnable : 1
 *     HTTPSPort : 1082
 *     HTTPSProxy : 127.0.0.1
 *   }
 *
 * @param {string} text
 * @returns {Record<string,string>}
 */
export function parseScutilProxy(text) {
  const get = (key) => {
    const m = new RegExp(`^\\s*${key}\\s*:\\s*(.+?)\\s*$`, 'm').exec(text);
    return m ? m[1] : '';
  };
  const out = {};
  const httpOn = get('HTTPEnable') === '1';
  const httpsOn = get('HTTPSEnable') === '1';
  const httpHost = get('HTTPProxy');
  const httpPort = get('HTTPPort');
  const httpsHost = get('HTTPSProxy');
  const httpsPort = get('HTTPSPort');

  if (httpOn && httpHost && httpPort) out.http_proxy = `http://${httpHost}:${httpPort}`;
  if (httpsOn && httpsHost && httpsPort) out.https_proxy = `http://${httpsHost}:${httpsPort}`;
  // 只开了 HTTP 代理没单开 HTTPS 时，HTTPS 也复用同一个（Clash 常见配置）
  if (!out.https_proxy && out.http_proxy) out.https_proxy = out.http_proxy;
  if (!out.http_proxy && out.https_proxy) out.http_proxy = out.https_proxy;

  if (out.http_proxy || out.https_proxy) {
    // 本机与内网永远不走代理：飞书回调、本地 mock 服务都要能直连
    out.no_proxy = 'localhost,127.0.0.1,::1,*.local';
  }
  return out;
}

/**
 * 取采集子进程该用的代理环境变量。
 *
 * @param {object} [opts]
 * @param {boolean} [opts.force] 忽略缓存重新探测
 * @returns {Promise<Record<string,string>>} 没有代理时返回 {}
 */
export async function collectorProxyEnv(opts = {}) {
  const explicit = process.env.MEDIAOPS_PROXY;
  if (explicit) {
    return {
      http_proxy: explicit,
      https_proxy: explicit,
      no_proxy: process.env.MEDIAOPS_NO_PROXY || 'localhost,127.0.0.1,::1,*.local',
    };
  }

  // 非 macOS（或 scutil 不可用）时退回直接读环境变量，Linux 服务器上通常就是这么配的
  if (process.platform !== 'darwin') {
    const p = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy;
    return p ? { http_proxy: p, https_proxy: p, no_proxy: process.env.NO_PROXY || 'localhost,127.0.0.1,::1' } : {};
  }

  const now = Date.now();
  if (!opts.force && now - cache.at < CACHE_MS) return cache.env;

  const env = await new Promise((resolve) => {
    execFile('scutil', ['--proxy'], { timeout: 3000 }, (err, stdout) => {
      if (err || !stdout) {
        resolve({});
        return;
      }
      resolve(parseScutilProxy(stdout));
    });
  });

  cache = { at: now, env };
  return env;
}

/** 清缓存（测试用） */
export function resetProxyCache() {
  cache = { at: 0, env: {} };
}

export default collectorProxyEnv;
