// 流量采集：只读自己创作者后台的数据，每天一次。按作品 ID 匹配（标题在平台上可能改过）。
//
// 从服务端拿数据的思路：页面自己发请求（带 cookie、带动态签名），我们旁听响应体，
// 或在页面上下文里 fetch 平台自己的接口 —— 尽量不依赖会随改版变化的 DOM 选择器。
// 每个平台的 DOM 兜底都保留了一份，接口挂了不至于整条链路全瞎。
//
// 与上游 publisher 的差异：
//   · 只用原生 CDP 底座（core/cdp.mjs），不再走 driver/插件桥
//   · 只保留 national 平台（bilibili/xhs/douyin/channels）—— 海外平台与知识站已不在发布范围
//   · 快手发布通道本来就是视频，平台没有创作者后台采集接口，不提供采集器
import * as cdp from './core/cdp.mjs';

const J = JSON.stringify;
// "1.2万" "578.3 萬" "6,017" "5.3K" → 数字
export function num(s) {
  if (s == null) return null; s = String(s).replace(/,/g, '').trim();
  const m = s.match(/^([\d.]+)\s*(万|萬|亿|K|M|w)?/i); if (!m) return null;
  const k = { '万': 1e4, '萬': 1e4, 'w': 1e4, '亿': 1e8, 'k': 1e3, 'm': 1e6 }[(m[2] || '').toLowerCase()] || 1;
  return Math.round(parseFloat(m[1]) * k);
}
const idOf = (url, re) => ((url || '').match(re) || [])[1] || '';

// 采集用的调试端口（默认与发布底座同一个，由 collectMetrics 设置）
let port = cdp.DEFAULT_PORT;
export function setPort(p) { port = Number(p) || cdp.DEFAULT_PORT; }

/** 开页执行 fn 再关掉（与 cdp 的 targetId 字符串口径一致） */
async function withTab(url, fn, { wait = 8000 } = {}) {
  const tabId = await cdp.openTab(url, port, { wait });
  try { return await fn(tabId); } finally { await cdp.closeTab(tabId, port); }
}

export const collectors = {
  async bilibili({ url, p }) {
    const bvid = idOf(url, /video\/(BV\w+)/);
    const st = await withTab('https://member.bilibili.com/platform/upload-manager/article', (t) => cdp.evaluate(t, `fetch('/x/web/archives?status=is_pubing%2Cpubed%2Cnot_pubed&pn=1&ps=50&coop=1',{credentials:'include'}).then(r=>r.json()).then(x=>{const a=(x.data&&x.data.arc_audits||[]).find(a=>a.Archive.bvid===${J(bvid)}||a.Archive.title===${J(p.title)});return a?a.stat:null})`));
    return st && { views: st.view, likes: st.like, comments: st.reply, favorites: st.favorite, shares: st.share, extra: { 投币: st.coin, 弹幕: st.danmaku } };
  },
  async xhs({ url, p }) {
    const id = idOf(url, /explore\/(\w+)/);
    // ✅ 拦截流：让页面自己去请求，我只把它的响应抄下来。
    //
    // 为什么不直接 fetch 那个接口：
    //   `/api/galaxy/v2/creator/note/user/posted` 带 `X-S-Common` / `X-t` 动态签名，
    //   签名由页面 JS 现算。我在控制台里直接 fetch 同一个地址，返回 `{code, success}` 但没有 data
    //   —— 缺签名头被服务端判为无效请求。自己复现签名算法 = 逆向，平台一改就废，不碰。
    //
    // 为什么不用原来的 DOM 抓法（`.note-card` 里按顺序读 5 个 stat 图标）：
    //   - 图标没有文字标签，靠「页面顺序」猜哪个是播放/哪个是赞，版式一调整就读串
    //   - class 名可能带构建 hash，发版就失效（抖音就是这么坏的）
    //   - 万级数字要走「1.2万」这种文案解析，接口直接给数字
    //
    // 顺序很关键：**必须先 Network.enable，再 navigate**，否则请求在监听装上之前就发完了。
    const n = await withTab('https://creator.xiaohongshu.com/new/note-manager', async (t) => {
      // 事件表：requestWillBeSent 里记 requestId，responseReceived 到达表示响应体可读
      const seen = new Map();   // requestId -> url
      let off = null;
      try {
        off = await cdp.onEvent(t, (m) => {
          const p2 = m.params || {};
          if (m.method === 'Network.requestWillBeSent' && /note\/user\/posted/.test(p2.request?.url || '')) {
            seen.set(p2.requestId, p2.request.url);
          } else if (m.method === 'Network.responseReceived' && seen.has(p2.requestId)) {
            seen.set(p2.requestId, seen.get(p2.requestId) + '\0ready');
          }
        });
        await cdp.send(t, 'Network.enable', {});
      } catch (e) {
        if (off) off();
        return null;
      }

      try {
        // 等页面自己发出并完成 posted 请求（最多 25 秒）
        let reqId = '';
        for (let i = 0; i < 25 && !reqId; i++) {
          await cdp.sleep(1000);
          for (const [rid, url] of seen) {
            if (url.endsWith('\0ready')) { reqId = rid; break; }
          }
          // 页面若已加载完但没自动请求，主动刷一次（仍是页面自己发，签名由它算）
          if (!reqId && i === 8) {
            await cdp.evaluate(t, `(location.href = location.href, 1)`).catch(() => {});
          }
        }
        if (!reqId) return null;

        const body = await cdp.send(t, 'Network.getResponseBody', { requestId: reqId }).catch(() => null);
        if (!body || !body.body) return null;
        let j;
        try { j = JSON.parse(body.body); } catch { return null; }
        const arr = (j.data && (j.data.notes || j.data.list)) || j.notes || [];
        if (!Array.isArray(arr) || !arr.length) return null;
        const hit = arr.find((a) => (id && String(a.id) === id)
          || String(a.display_title || a.title || '').trim() === String(p.title || '').trim())
          || arr[0];
        return {
          views: hit.view_count,
          likes: hit.likes,
          comments: hit.comments_count,
          favorites: hit.collected_count,
          shares: hit.shared_count,
        };
      } finally {
        if (off) off();
      }
    }, { wait: 6000 });

    if (n && (n.views != null || n.likes != null)) return n;

    // 兜底：DOM（拦截失败时用，口径与旧版一致）
    const d = await withTab('https://creator.xiaohongshu.com/new/note-manager', (t) => cdp.evaluate(t, `(()=>{const c=[...document.querySelectorAll('.note-card')].find(c=>{let i='';try{i=JSON.parse(c.getAttribute('data-impression')).noteTarget.value.noteId}catch(e){};return (${J(id)}&&i===${J(id)})||((c.querySelector('.note-card__title')||{}).innerText||'').trim()===${J(p.title)}});return c?[...c.querySelectorAll('.note-card__stat')].map(e=>e.innerText.trim()):null})()`), { wait: 12000 });
    // 图标没有文字标签，按页面顺序：浏览、评论、点赞、收藏、分享
    return d && d.length >= 5 && { views: num(d[0]), comments: num(d[1]), likes: num(d[2]), favorites: num(d[3]), shares: num(d[4]) };
  },
  async douyin({ url, p }) {
    const id = idOf(url, /video\/(\d+)/);
    // ✅ 接口流：页面自己靠 `/janus/douyin/creator/pc/work_list` 拿列表，
    // 在页面上下文里 fetch 这个地址（带 credentials），签名/cookie 由浏览器自己带，
    // 拿回的是结构化 JSON，字段名（aweme_id / statistics.play_count）是平台契约，不随样式改版变。
    // DOM 抓取作为兜底：class 名带构建 hash，每次发版都可能变。
    const byApi = await withTab('https://creator.douyin.com/creator-micro/content/manage', async (t) => {
      // 等页面自身完成一次 work_list 请求，确保 cookie/上下文就绪
      for (let i = 0; i < 10; i++) {
        const hit = await cdp.evaluate(t, `performance.getEntriesByType('resource')
          .some(e => e.name.includes('/janus/douyin/creator/pc/work_list'))`).catch(() => false);
        if (hit) break;
        await cdp.sleep(1500);
      }
      return cdp.evaluate(t, `fetch('/janus/douyin/creator/pc/work_list?status=0&count=20&max_cursor=0&scene=star_atlas&device_platform=android&aid=1128', {credentials:'include'})
        .then(r=>r.json())
        .then(j=>{
          const arr = j.aweme_list || (j.data && j.data.aweme_list) || [];
          const hit = arr.find(a => (${J(id)} && String(a.aweme_id)===${J(id)}) || a.desc===${J(p.title)});
          return hit ? (hit.statistics || null) : null;
        })
        .catch(()=>null)`);
    }, { wait: 8000 });

    if (byApi && byApi.play_count != null) {
      return {
        views: byApi.play_count, likes: byApi.digg_count, comments: byApi.comment_count,
        favorites: byApi.collect_count, shares: byApi.share_count,
      };
    }

    // 兜底：DOM（选择器同时兼容新旧两套）
    const CARD_SEL = 'article[class*=creator-work-card], [class*=creator-work-card], [class*=video-card-info]';
    const st = await withTab('https://creator.douyin.com/creator-micro/content/manage', async (t) => {
      for (let i = 0; i < 10 && !(await cdp.evaluate(t, `document.querySelectorAll('${CARD_SEL}').length`).catch(() => 0)); i++) await cdp.sleep(2000);
      await cdp.sleep(1500);
      return cdp.evaluate(t, `(()=>{
        const seen=new Set();
        for(const c of document.querySelectorAll('${CARD_SEL}')){
          const k=Object.keys(c).find(k=>k.startsWith('__reactFiber'));
          if(!k) continue;
          let f=c[k];
          for(let i=0;i<30&&f;i++,f=f.return){
            const pr=f.memoizedProps;
            if(!pr) continue;
            const v=Object.values(pr).find(v=>v&&typeof v==='object'&&v.aweme_id&&v.desc!==undefined);
            if(v){
              if(seen.has(v.aweme_id)) break;
              seen.add(v.aweme_id);
              if((${J(id)}&&String(v.aweme_id)===${J(id)})||v.item_title===${J(p.title)}) return v.statistics||null;
              break;
            }
          }
        }
        return null;
      })()`);
    }, { wait: 6000 });
    return st && { views: st.play_count, likes: st.digg_count, comments: st.comment_count, favorites: st.collect_count, shares: st.share_count };
  },
  async channels({ p }) {
    // publish.json 里视频号写的是 desc（不是 body），取不到 body 时按 desc / 短标题退回，否则会抛 TypeError 一直读不到数
    const src = String((p && (p.body || p.desc || p.shortTitle || p.title)) || '');
    const first = src.split('\n')[0].trim().slice(0, 30);
    if (!first) return null;   // 三个字段都空时别用空串去匹配，否则 startsWith('') 会撞上第一条作品（别人家的数）
    const n = await withTab('https://channels.weixin.qq.com/platform/post/list', (t) => cdp.evaluate(t, `(()=>{const R=document.querySelector('wujie-app')&&document.querySelector('wujie-app').shadowRoot;if(!R)return null;const c=[...R.querySelectorAll('.post-feed-item')].find(c=>c.innerText.trim().startsWith(${J(first)}));if(!c)return null;const o={};for(const d of c.querySelectorAll('.data-item')){const k=/eyes/.test(d.innerHTML)?'views':/outlined-like/.test(d.innerHTML)?'likes':/comment/.test(d.innerHTML)?'comments':/icon-share/.test(d.innerHTML)?'shares':/thumb/.test(d.innerHTML)?'recommend':'';if(k)o[k]=d.innerText.trim()}return o})()`), { wait: 14000 });
    return n && { views: num(n.views), likes: num(n.likes), comments: num(n.comments), shares: num(n.shares), extra: { 推荐: num(n.recommend) } };
  },
};

export default collectors;
