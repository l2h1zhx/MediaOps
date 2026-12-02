/**
 * 统一 HTTPS JSON 请求（零依赖，只用 node:https + node:dns）
 *
 * 为什么不用全局 fetch —— 这是本机「随机卡 10 秒、十条坏四条」的真正根因：
 *
 *   本机开着 Clash，且是 fake-IP 模式（系统 DNS 指向 198.18.0.2）。fake-IP 的
 *   工作方式是「先编一个假地址应付查询，等真连接进来再按规则转发」，所以：
 *
 *     integrate.api.nvidia.com  ->  198.18.0.27
 *
 *   198.18.0.0/15 是 RFC 2544 保留段（网络设备基准测试），公网上根本不存在。
 *   dns.reverse() 还能把它反查回原域名，看起来「解析完全正常」—— 这是排查时
 *   最大的陷阱。
 *
 *   而 Node 的 fetch（undici）有三条与本机环境冲突的硬事实：
 *     1. 不读 HTTP_PROXY / HTTPS_PROXY（curl 读）
 *     2. 不认 macOS 系统代理设置（curl 认）
 *     3. 建连超时硬编码 10 秒，没有环境变量能改
 *   它拿到 198.18.0.27 就当真去发 SYN。这个包只有 Clash 的 TUN 层会接，
 *   而 undici 走的是自己的 socket，不进 TUN —— 于是没人应答，静静等到
 *   10.5 秒报 UND_ERR_CONNECT_TIMEOUT。
 *
 *   之所以表现为「随机」，是因为它取决于 Clash 规则此刻有没有命中那个域名：
 *   命中就转发正常，没命中就直接卡满 10 秒。
 *
 * 实测证据（2026-12-02，Mac / Node 22 与 24 均复现）：
 *   - 裸连真实 IP 75.2.113.119  -> 200，0.85s
 *   - 裸连真实 IP 99.83.136.103 -> 200，1.35s   <- NVIDIA 国内可直连，无需外国节点
 *   - 全局 fetch 连 198.18.0.27 -> 10 次坏 4~5 次，坏的全落在 10.49~10.58s
 *   - 本模块自定义 lookup + 真实 IP -> 10/10 成功，0.66~6.7s
 *
 * 结论：不是「网络不通」，也不是「必须挂代理」，是查询层给了一个假地址。
 * 修法只有一条 —— 我们自己解析，把真 IP 交给 https，别让它去问系统 DNS。
 *
 * 策略（不猜域名、不写死名单，自适应）：
 *   1. 先问系统 DNS（dns.lookup）。它答得快，本机就是 Clash 的本地服务，毫秒级。
 *   2. 看答案落不落在 fake-IP 段（198.18.0.0/15、fc00::/7）。
 *      - 不在 -> 这台机器的 DNS 是干净的，直接用，零额外开销。
 *                （所以本模块在没装 Clash 的机器上等于透明，不用改配置）
 *      - 在   -> 说明这条域名会被骗，改用公共 DNS（223.5.5.5 / 119.29.29.29）
 *                重新 resolve4/resolve6 拿真实 A/AAAA 记录，缓存 60 秒。
 *   3. 公共 DNS 也失败 -> 退回系统结果。宁可像以前一样慢，也不能把任务搞挂。
 *   4. 建连阶段单独设预算（默认 8 秒）。TLS 握手被 RST 时不靠 TCP 自己重传
 *      熬到总超时（那会等到 30 秒以上），而是立刻失败、换下一个 IP 再来。
 */

import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import dns from 'node:dns';

/** 公共 DNS。只在这台机器的系统 DNS 返回 fake-IP 时才会用到。 */
const PUBLIC_DNS = ['223.5.5.5', '119.29.29.29'];
/** 真实 IP 缓存时长。短一点能吃到上游的轮询调度，又不至于每条请求都去查。 */
const TTL_MS = 60_000;

let resolver;

/** 独立的 DNS 解析器，绕开系统 DNS（也就是绕开 Clash）。 */
function getResolver() {
  if (resolver !== undefined) return resolver;
  const r = new dns.Resolver({ timeout: 4000, tries: 2 });
  try {
    r.setServers(PUBLIC_DNS);
    resolver = r;
  } catch {
    // setServers 只在极端环境下抛（比如 dns 模块被裁剪）。抛了就当没有，
    // 后面 publicLookup 返回空、整体退回系统解析，不至于整个进程起不来。
    resolver = null;
  }
  return resolver;
}

/**
 * 判断一个地址是不是 fake-IP（代理软件编出来的假地址）。
 * @param {string} ip
 * @returns {boolean}
 */
export function isFakeIp(ip) {
  const family = net.isIP(String(ip || ''));
  if (family === 4) {
    const parts = String(ip).split('.').map(Number);
    // 198.18.0.0/15 —— RFC 2544 网络设备基准测试保留段，公网不存在。
    // Clash / Surge / sing-box 的 fake-IP 默认都落在这里。
    return parts[0] === 198 && (parts[1] === 18 || parts[1] === 19);
  }
  if (family === 6) {
    // fc00::/7 —— IPv6 唯一本地地址（ULA），同样不会出现在公网。
    const head = String(ip).toLowerCase();
    return head.startsWith('fc') || head.startsWith('fd');
  }
  return false;
}

/** dns.lookup 的 Promise 版，拿全部地址。 */
function systemLookup(host) {
  return new Promise((ok, no) => {
    dns.lookup(host, { all: true, verbatim: true }, (err, addrs) => {
      if (err) no(err);
      else ok(addrs || []);
    });
  });
}

/** 用公共 DNS 查 A / AAAA 记录，任一成功即返回。 */
function publicLookup(host) {
  const r = getResolver();
  if (!r) return Promise.resolve([]);
  const one4 = new Promise((ok) => {
    r.resolve4(host, (err, addrs) => ok(err ? [] : addrs || []));
  });
  const one6 = new Promise((ok) => {
    r.resolve6(host, (err, addrs) => ok(err ? [] : addrs || []));
  });
  return Promise.all([one4, one6]).then(([v4, v6]) => [...v4, ...v6]);
}

/**
 * host -> {
 *   real: string[],   真实 A/AAAA 记录（公共 DNS 查出来的，优先用）
 *   fake: string[],   系统 DNS 给的假地址（只有 fake-IP 模式下才会同时有）
 *   idx: number,      real 数组的轮转游标
 *   useFake: boolean, 真地址全试过了、连不通 -> 回到系统地址走代理
 *   exp: number
 * }
 */
const cache = new Map();
/** host -> Promise：并发同域名只查一次 */
const pending = new Map();

/**
 * 拿一个域名的地址集。
 *
 * 两段式降级是这里的核心设计，也是上一版输过的地方：
 *
 *   上一版「一律用真地址」对 NVIDIA 是对的（它国内可直连，
 *   198.18 假地址只会让 undici 瞎等 10 秒），但对 httpbin 这类
 *   本来就靠 Clash 转发才能出去的站点直接把路封了：
 *   拿到了真 IP，可直连就是不通，反而不如原来。
 *
 *   所以顺序变成：先真 IP（直连，快）-> 真 IP 轮完仍不通
 *   -> 回到系统处理（fake-IP，让 Clash 接手，慢但能出去）。
 *
 *   只有两者都没有时才报错；只要有一边能用，业务就不会因 DNS 而挂。
 */
function resolveHost(host) {
  const hit = cache.get(host);
  if (hit && hit.exp > Date.now()) return Promise.resolve(hit);

  const busy = pending.get(host);
  if (busy) return busy;

  const job = (async () => {
    let sys = [];
    try {
      sys = await systemLookup(host);
    } catch {
      sys = [];
    }

    const sysIps = sys.map((a) => a.address);
    const realSys = sysIps.filter((ip) => !isFakeIp(ip));
    // 系统 DNS 给的全是真地址 -> 这台机器没 fake-IP，不用多查一次
    if (realSys.length) {
      const entry = { real: realSys, fake: [], idx: 0, useFake: false, exp: Date.now() + TTL_MS };
      cache.set(host, entry);
      return entry;
    }

    // 系统 DNS 给了假地址（或儿什么没给）：自己查真的，假的留着当兜底
    let viaPublic = [];
    try {
      viaPublic = await publicLookup(host);
    } catch {
      viaPublic = [];
    }
    const entry = {
      real: viaPublic,
      fake: viaPublic.length ? sysIps : [],
      idx: 0,
      useFake: false,
      exp: Date.now() + (viaPublic.length ? TTL_MS : TTL_MS / 4),
    };
    if (!entry.real.length && !entry.fake.length) throw new Error(`DNS 解析失败：${host}`);
    cache.set(host, entry);
    return entry;
  })().finally(() => pending.delete(host));

  pending.set(host, job);
  return job;
}

/**
 * 给 https.Agent / http.Agent 用的 lookup。
 *
 * 必须按回调形状返回：
 *   - opts.all === true（happy-eyeballs 与 agent 池都用这个）-> 返回数组
 *     [{ address, family }]，返回裸字符串会报 ERR_INVALID_IP_ADDRESS
 *   - 否则 -> cb(null, ip, family)
 */
export function lookup(hostname, options, callback) {
  const opts = typeof options === 'object' && options ? options : { family: options };
  const cb = typeof options === 'function' ? options : callback;

  resolveHost(hostname)
    .then((entry) => {
      const want = Number(opts.family) || 0;
      const pickOf = (arr) => {
        const f = want ? arr.filter((ip) => net.isIP(ip) === want) : arr;
        return f.length ? f : arr;
      };

      // 读取顺序：useFake 时先用系统给的假地址（让代理接手），
      // 否则先真地址、真地址用完了才轮到假地址。
      // 这一行是「国内直连优先、出去不了再走代理」的具体落地。
      let list = pickOf(entry.useFake ? entry.fake : entry.real);
      if (!list.length) list = pickOf(entry.useFake ? entry.real : entry.fake);
      if (!list.length) {
        return cb(new Error(`DNS 无可用地址：${hostname}`));
      }

      // 轮转：每次取一个不同的起点，不把宝全压在一个 IP 上
      const rotated = list.slice(entry.idx % list.length).concat(list.slice(0, entry.idx % list.length));

      if (opts.all) {
        cb(null, rotated.map((address) => ({ address, family: net.isIP(address) })));
      } else {
        const address = rotated[0];
        cb(null, address, net.isIP(address));
      }
    })
    .catch((e) => cb(e));
}

/**
 * 把某个域名的 IP 顺序转一下：本次失败的那个挪到队尾，下次先用别的。
 * 不记「哪个 IP 坏了」是因为拿不到可靠的对端地址，直接轮换效果一样且更简单。
 */
export function rotateHost(host) {
  const hit = cache.get(host);
  if (!hit) return;
  if (!hit.useFake) {
    hit.idx += 1;
    // 真地址轮了一圈还是不通 -> 这个域名本机直连不了，
    // 下次走假地址（Clash TUN 会接）。不能一直真地址上死撞，
    // 否则某个只能走代理的站点会永远连不上。
    if (hit.real.length && hit.idx >= hit.real.length && hit.fake.length) {
      hit.useFake = true;
    }
  } else if (hit.fake.length > 1) {
    hit.idx += 1;
  }
}

/**
 * 共享连接池。
 * keepAlive 在这里是纯收益：抖动主要来自 TCP/TLS 握手（实测 0.4~4.1s），
 * 复用就绕过去了。但要注意它不能和「10 秒硬超时」一起用 —— 复用已死的
 * socket 不会立刻报错，会一直等到自己设的时限。所以 AGENT 配了
 * timeout: 60s，而请求层的总预算交给下面的 timer 管。
 */
export const AGENT = new https.Agent({
  lookup,
  keepAlive: true,
  maxSockets: 8,
  maxFreeSockets: 4,
  timeout: 60_000,
});

/** 造一个带 status / body / url / retriable 的 Error。 */
function fail(message, { status, body, detail, url, code, retriable } = {}) {
  const e = new Error(message);
  e.status = status;
  if (body !== undefined) e.body = body;
  if (detail !== undefined) e.detail = detail;
  if (url !== undefined) e.url = url;
  if (code !== undefined) e.code = code;
  if (retriable !== undefined) e.retriable = retriable;
  return e;
}

const NET_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ECONNABORTED',
  'ETIMEDOUT',
  'EPIPE',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ERR_STREAM_PREMATURE_CLOSE',
]);

/** 把 Node 的网络错误压成一句能懂的话，别只剩 "socket hang up"。 */
function netMsg(e) {
  const code = e?.code || '';
  const msg = e?.message || String(e) || '未知网络错误';
  if (code && NET_CODES.has(code) && !msg.includes(code)) return `${code}：${msg}`;
  return msg;
}

/**
 * 发一个 JSON 请求。
 * @param {string} url
 * @param {object} [opts]
 * @param {string} [opts.method]
 * @param {object} [opts.headers]
 * @param {string|Buffer} [opts.body]
 * @param {number} [opts.timeoutMs] 整个请求（含读响应体）的总预算；0 为不限
 * @param {number} [opts.connectTimeoutMs] TCP 建连 + TLS 握手的预算，默认 8000
 * @param {boolean} [opts.raw] 为 true 时返回 { status, headers, buf }（3xx 也不抛错），
 *                             用于下载图片、需要自己处理跳转的场景
 * @param {import('node:https').Agent} [opts.agent]
 * @returns {Promise<any|null>} 解析后的 JSON（无响应体返回 null）
 */
export function requestJson(url, opts = {}) {
  const {
    method = 'POST',
    headers = {},
    body,
    timeoutMs = 0,
    connectTimeoutMs = 8_000,
    raw = false,
    agent = AGENT,
  } = opts;

  return new Promise((ok, no) => {
    let target;
    try {
      target = new URL(url);
    } catch {
      return no(fail(`非法 URL：${url}`, { status: 'network', url }));
    }
    if (target.protocol !== 'https:' && target.protocol !== 'http:') {
      return no(fail(`不支持的协议：${target.protocol}`, { status: 'network', url }));
    }

    const payload =
      body == null ? null : Buffer.isBuffer(body) ? body : Buffer.from(String(body));
    const h = { Accept: 'application/json', ...headers };
    // 不要压缩：上游回明文，省掉解压，也避免某些网关对 br 支持不一致
    h['Accept-Encoding'] = 'identity';
    if (payload) h['Content-Length'] = String(payload.length);

    const isHttps = target.protocol === 'https:';
    const mod = isHttps ? https : http;

    // 总预算计时器。不用 req.setTimeout：那是 socket 空闲计时，
    // 响应体一点点滴的时候永远不触发，会挂到进程被 OOM 才结束。
    let timer = null;
    let connectTimer = null;
    let timedOut = false;
    let connectTimedOut = false;

    const clearConnect = () => {
      if (connectTimer) {
        clearTimeout(connectTimer);
        connectTimer = null;
      }
    };
    const clearAll = () => {
      clearConnect();
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    };

    const req = mod.request(
      target,
      { method, headers: h, ...(isHttps ? { agent } : {}) },
      (res) => {
        clearConnect();
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          clearAll();
          const buf = Buffer.concat(chunks);
          const status = res.statusCode || 0;

          // raw：调用方（downloadBuffer）自己判断跳转和内容，这里不解析
          if (raw) {
            if (status >= 200 && status < 400) {
              return ok({ status, headers: res.headers, body: buf });
            }
            return no(
              fail(`HTTP ${status}：${url}`, {
                status,
                url,
                retriable: status === 429 || status >= 500,
              })
            );
          }

          const rawText = buf.toString('utf8');
          let data = null;
          try {
            data = rawText ? JSON.parse(rawText) : null;
          } catch {
            data = null;
          }
          if (status >= 200 && status < 300) return ok(data);
          const info = data?.error?.message || data?.message || rawText.slice(0, 300);
          no(
            fail(`HTTP ${status}: ${info}`, {
              status,
              body: data,
              detail: info,
              url,
              retriable: status === 429 || status >= 500,
            })
          );
        });
        res.on('error', (e) => {
          clearAll();
          no(fail(netMsg(e), { status: 'network', code: e.code, url, retriable: true }));
        });
      }
    );

    // 建连阶段单独限时。TLS 握手被 RST 时，TCP 会自己重传好几次（实测拖到
    // 30 秒以上），单靠总预算兜的话，一次坏连接就把整个预算烧光了，
    // 用户看到的是「一条要 34 秒」。这里 8 秒没握上手就直接判死、轮换 IP。
    if (connectTimeoutMs > 0) {
      connectTimer = setTimeout(() => {
        connectTimedOut = true;
        req.destroy(new Error('connect-timeout'));
      }, connectTimeoutMs);
      if (typeof connectTimer.unref === 'function') connectTimer.unref();

      req.once('socket', (sock) => {
        const done = () => clearConnect();
        if (sock.connecting) {
          sock.once(isHttps ? 'secureConnect' : 'connect', done);
          sock.once('close', done);
        } else {
          // 连接池里复用的 socket，早连好了
          done();
        }
      });
    }

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        req.destroy(new Error('timeout'));
      }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
    }

    req.on('error', (e) => {
      clearAll();
      if (timedOut) {
        return no(fail(`超时（${timeoutMs}ms 未完成）`, { status: 'timeout', url }));
      }
      if (connectTimedOut) {
        // 这条 IP 握手不通，下次先换别的（重试由调用方决定）
        rotateHost(target.hostname);
        return no(
          fail(`建连超时（${connectTimeoutMs}ms）：${target.hostname}`, {
            status: 'network',
            code: 'CONNECT_TIMEOUT',
            url,
            retriable: true,
          })
        );
      }
      no(fail(netMsg(e), { status: 'network', code: e.code, url, retriable: true }));
    });

    if (payload) req.write(payload);
    req.end();
  });
}

/**
 * 下载侳二进制（图片等）。自动跟随 3xx 跳转，最多 5 跳。
 *
 * 为什么要有这个：fetch 默认 redirect: 'follow'，
 * 换成 node:https 后这层不在了。图床 URL 几乎必然 302 到 CDN，
 * 不补这一步就是「以前能下，现在拿到一段 302 空 body」。
 *
 * 设计上只做跳转一件事，传输全部交给 requestJson(raw:true)：
 * 建连超时、假地址绕过、错误归一化只需要一份实现，
 * 写两份的代价是两处 bug 要分别修。
 *
 * @param {string} url
 * @param {object} [opts] 同 requestJson，另外支持 maxRedirects
 * @returns {Promise<Buffer>}
 */
export async function downloadBuffer(url, opts = {}) {
  const { maxRedirects = 5, timeoutMs = 60_000, retries = 2, ...rest } = opts;
  const deadline = Date.now() + timeoutMs;
  let current = url;
  let method = rest.method || 'GET';
  let data = rest.body;
  // 建连层失败的重试次数。与跳转数无关：
  // 跳转是「地址换了」，重试是「同一个地址再试一次」。
  // 建连超时时 requestJson 已经把这个域名的 IP 顺序转了一下，
  // 再试就会用到另一个 IP —— 不轮换就重试是白试。
  let transport = retries;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const left = deadline - Date.now();
    if (left <= 0) throw new Error(`下载超时（${timeoutMs}ms）：${url}`);

    let r;
    try {
      r = await requestJson(current, {
        ...rest,
        method,
        body: data,
        raw: true,
        timeoutMs: left,
        connectTimeoutMs: Math.min(rest.connectTimeoutMs || 8_000, left),
      });
    } catch (e) {
      // 只有「连不上」才值得重试：4xx/5xx 已经拿到了对端的明确答复，
      // 再试一次也是同一个答复，纯浪费总预算。
      const connLevel = e.code === 'CONNECT_TIMEOUT'
        || e.code === 'ECONNRESET'
        || e.code === 'ECONNREFUSED'
        || e.code === 'ETIMEDOUT'
        || e.code === 'EPIPE'
        || e.code === 'EAI_AGAIN';
      if (connLevel && transport > 0) {
        transport--;
        continue;
      }
      throw e;
    }

    // 3xx -> 跟 Location（相对路径也要能转）
    if (r.status >= 300 && r.status < 400) {
      const loc = r.headers.location;
      if (!loc) throw new Error(`跳转响应缺 Location：${current}`);
      if (r.status === 303 || ((r.status === 301 || r.status === 302) && method === 'POST')) {
        method = 'GET';
        data = undefined;
      }
      current = new URL(loc, current).toString();
      continue;
    }

    return r.body;
  }

  throw new Error(`跳转超过 ${maxRedirects} 次：${url}`);
}
