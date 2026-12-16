/**
 * 账号粉丝采集：只读自己账号的创作者后台，每天一次。
 *
 * 从 77b04d0 删除的 adapters/publisher/core/followers.mjs 移植到原生 CDP 底座：
 * 只保留当前启用的 4 个国内平台，不做历史回填（历史由账号日快照 + 压缩任务逐步积累）。
 * 结果形如 { total, follower_gain, following?, total_posts? }，采集失败返回 null/抛错由调用方兜住。
 */
import * as cdp from './core/cdp.mjs';
import { num } from './metrics.mjs';
import fs from 'node:fs';
import path from 'node:path';

const J = JSON.stringify;
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..');
const get = (u) => `fetch(${J(u)},{credentials:'include'}).then(r=>r.json())`;

async function withTab(url, fn, { wait = 9000 } = {}) {
  const tabId = await cdp.openTab(url, cdp.DEFAULT_PORT, { wait });
  try { return await fn(tabId); } finally { await cdp.closeTab(tabId, cdp.DEFAULT_PORT); }
}

// 视频号页面在 wujie-app 的 shadow DOM 里，按文字节点读
const SHADOW_TEXT = `(()=>{const R=document.querySelector('wujie-app')&&document.querySelector('wujie-app').shadowRoot;if(!R)return '';const w=document.createTreeWalker(R,NodeFilter.SHOW_TEXT);let s=[],x;while(x=w.nextNode()){const p=x.parentElement;if(p&&/STYLE|SCRIPT/.test(p.tagName))continue;const v=x.textContent.trim().replace(/\\s+/g,' ');if(v)s.push(v)}return s.join(' | ')})()`;

export const followerCollectors = {
  async bilibili() {
    const r = await withTab('https://member.bilibili.com/platform/home', (t) => cdp.evaluate(t,
      `Promise.all([${get('/x/web/index/stat')},${get('/x/web/data/v2/overview/stat/graph?period=2&s_locale=zh_CN&type=fan')}]).then(([a,b])=>({total:a.data&&a.data.total_fans,gain:a.data&&a.data.incr_fans,tend:(b.data&&b.data.tendency)||[]}))`));
    if (!r || r.total == null) return null;
    return { total: Number(r.total), follower_gain: r.gain == null ? null : Number(r.gain) };
  },

  async douyin() {
    const n = await withTab('https://creator.douyin.com/creator-micro/home', async (t) => {
      await cdp.sleep(3000);
      return cdp.evaluate(t, `${get('/web/api/media/user/info/')}.then(x=>x.user&&x.user.follower_count)`);
    });
    return n == null ? null : { total: Number(n) };
  },

  async xhs() {
    const r = await withTab('https://creator.xiaohongshu.com/statistics/fans-data', async (t) => {
      await cdp.sleep(3000);
      return cdp.evaluate(t, `${get('/api/galaxy/creator/data/fans/overall_new')}.then(x=>{const d=x.data&&x.data.thirty;return d?{total:d.fans_count}:null})`);
    });
    return r && r.total != null ? { total: Number(r.total) } : null;
  },

  async channels() {
    const text = await withTab('https://channels.weixin.qq.com/platform/statistic/follower', async (t) => {
      for (let i = 0; i < 8; i++) {
        await cdp.sleep(2000);
        const s = await cdp.evaluate(t, SHADOW_TEXT).catch(() => '');
        if (/关注者总数 \| [\d,.万]/.test(s)) return s;
      }
      return cdp.evaluate(t, SHADOW_TEXT).catch(() => '');
    });
    const m = (text || '').match(/关注者总数 \| ([\d,.万]+)/);
    const total = m ? num(m[1]) : null;
    return total == null ? null : { total };
  },
};

/** 仅采集当前启用的平台，失败逐个记错不中断整轮 */
export async function collectFollowers(platformKeys = []) {
  const cfgPath = path.join(ROOT, 'config', 'config.json');
  let disabled = [];
  try {
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    disabled = (cfg?.publish?.disabled || []).map((x) => String(x).toLowerCase());
  } catch { /* 配置读不到时按不禁用处理 */ }
  const out = { results: {}, errors: [] };
  for (const key of platformKeys) {
    const k = String(key || '').toLowerCase();
    const fn = followerCollectors[k];
    if (!fn || disabled.includes(k)) continue;
    try {
      const r = await fn();
      if (!r) { out.errors.push({ platform: k, error: '未读到粉丝数据' }); continue; }
      out.results[k] = r;
    } catch (e) {
      out.errors.push({ platform: k, error: String(e.message || e).slice(0, 100) });
    }
  }
  return out;
}
