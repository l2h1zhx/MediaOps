// 流量采集：只读自己创作者后台的数据，每天一次。按作品 ID 匹配（标题在平台上可能改过）。
import { evaluate, withTab, sleep, send, onEvent } from './driver.mjs';
import { SITE } from './site.mjs';

const J = JSON.stringify;
// "1.2万" "578.3 萬" "6,017" "5.3K" → 数字
export function num(s) {
  if (s == null) return null; s = String(s).replace(/,/g, '').trim();
  const m = s.match(/^([\d.]+)\s*(万|萬|亿|K|M|w)?/i); if (!m) return null;
  const k = { '万': 1e4, '萬': 1e4, 'w': 1e4, '亿': 1e8, 'k': 1e3, 'm': 1e6 }[(m[2] || '').toLowerCase()] || 1;
  return Math.round(parseFloat(m[1]) * k);
}
const idOf = (url, re) => ((url || '').match(re) || [])[1] || '';

// Threads 网页的文案跟界面语言走。繁体界面的赞是「讚」（台湾）或「讚好」（香港），转发是「轉發」。
// 繁体界面的评论按钮和「取消赞」要登录后才看得到，还没有验证，先不加。
export const TH_ACTIONS = {
  likes: ['赞', '取消赞', '讚', '讚好', 'Like', 'Unlike'],
  comments: ['回复', 'Reply'],
  reposts: ['转发', '轉發', 'Repost'],
  shares: ['分享', 'Share'],
};
// 主页上的粉丝数：「578.3 万位粉丝」「578.3 萬位粉絲」「5.7M followers」
export const TH_FOLLOWERS = /([\d,.]+\s*[万萬KM]?)\s*(?:位粉丝|粉丝|位粉絲|followers)/i;
// 在串文页里跑：按标签找到四个按钮，读旁边的数字（数字为 0 时不显示）
export const thActionsJs = `(()=>{const L=${J(TH_ACTIONS)};const o={};let hit=0;
      for(const [k,ls] of Object.entries(L)){const s=[...document.querySelectorAll('svg')].find(s=>ls.includes(s.getAttribute('aria-label')||(s.querySelector('title')||{}).textContent||''));const b=s&&s.closest('[role=button],button');if(!b){o[k]=null;continue}hit++;o[k]=b.innerText.trim()||'0'}
      return hit?o:null})()`;

export const collectors = {
  async bilibili({ url, p }) {
    const bvid = idOf(url, /video\/(BV\w+)/);
    const st = await withTab('https://member.bilibili.com/platform/upload-manager/article', (t) => evaluate(t, `fetch('/x/web/archives?status=is_pubing%2Cpubed%2Cnot_pubed&pn=1&ps=50&coop=1',{credentials:'include'}).then(r=>r.json()).then(x=>{const a=(x.data&&x.data.arc_audits||[]).find(a=>a.Archive.bvid===${J(bvid)}||a.Archive.title===${J(p.title)});return a?a.stat:null})`));
    return st && { views: st.view, likes: st.like, comments: st.reply, favorites: st.favorite, shares: st.share, extra: { 投币: st.coin, 弹幕: st.danmaku } };
  },
  async xhs({ url, p }) {
    const id = idOf(url, /explore\/(\w+)/);
    // ✅ 拦截流（2026-12-10 改）：让页面自己去请求，我只把它的响应抄下来。
    //
    // 为什么不直接 fetch 那个接口：
    //   `/api/galaxy/v2/creator/note/user/posted` 带 `X-S-Common` / `X-t` 动态签名，
    //   签名由页面 JS 现算。我在控制台里直接 fetch 同一个地址，返回 `{code, success}` 但没有 data
    //   —— 缺签名头被服务端判为无效请求。自己复现签名算法 = 逆向，平台一改就废，不碰。
    //
    // 为什么不用原来的 DOM 抓法（`.note-card` 里按顺序读 5 个 stat 图标）：
    //   - 图标没有文字标签，靠「页面顺序」猜哪个是播放/哪个是赞，版式一调整就读串
    //   - class 名可能带构建 hash，发版就失效（抖音就是这么坏的：改版后 `video-card-info` 页面上 0 个）
    //   - 万级数字要走「1.2万」这种文案解析，接口直接给数字
    //
    // 拦截拿的是平台自己的响应体：字段名（view_count/likes/collected_count）是接口契约，
    // 不随样式改版变；数字是原始整数，不经格式化文案。
    //
    // 顺序很关键：**必须先 Network.enable，再 navigate**，否则请求在监听装上之前就发完了。
    const n = await withTab('https://creator.xiaohongshu.com/new/note-manager', async (t) => {
      // 事件表：requestWillBeSent 里记 requestId，responseReceived 到达表示响应体可读
      const seen = new Map();   // requestId -> url
      let off = null;
      try {
        off = await onEvent(t, (m) => {
          const p2 = m.params || {};
          if (m.method === 'Network.requestWillBeSent' && /note\/user\/posted/.test(p2.request?.url || '')) {
            seen.set(p2.requestId, p2.request.url);
          } else if (m.method === 'Network.responseReceived' && seen.has(p2.requestId)) {
            seen.set(p2.requestId, seen.get(p2.requestId) + '\0ready');
          }
        });
        await send(t, 'Network.enable', {});
      } catch (e) {
        // 老驱动 / 插件模式没有事件分发：直接放弃拦截，走 DOM 兜底
        if (off) off();
        return null;
      }

      try {
        // 等页面自己发出并完成 posted 请求（最多 25 秒）
        let reqId = '';
        for (let i = 0; i < 25 && !reqId; i++) {
          await sleep(1000);
          for (const [rid, url] of seen) {
            if (url.endsWith('\0ready')) { reqId = rid; break; }
          }
          // 页面若已加载完但没自动请求，主动刷一次（仍是页面自己发，签名由它算）
          if (!reqId && i === 8) {
            await evaluate(t, `(location.href = location.href, 1)`).catch(() => {});
          }
        }
        if (!reqId) return null;

        const body = await send(t, 'Network.getResponseBody', { requestId: reqId }).catch(() => null);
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
    const d = await withTab('https://creator.xiaohongshu.com/new/note-manager', (t) => evaluate(t, `(()=>{const c=[...document.querySelectorAll('.note-card')].find(c=>{let i='';try{i=JSON.parse(c.getAttribute('data-impression')).noteTarget.value.noteId}catch(e){};return (${J(id)}&&i===${J(id)})||((c.querySelector('.note-card__title')||{}).innerText||'').trim()===${J(p.title)}});return c?[...c.querySelectorAll('.note-card__stat')].map(e=>e.innerText.trim()):null})()`), { wait: 12000 });
    // 图标没有文字标签，按页面顺序：浏览、评论、点赞、收藏、分享
    return d && d.length >= 5 && { views: num(d[0]), comments: num(d[1]), likes: num(d[2]), favorites: num(d[3]), shares: num(d[4]) };
  },
  async douyin({ url, p }) {
    const id = idOf(url, /video\/(\d+)/);
    // ✅ 接口流（2026-12-10 改成这个，替代原来的 DOM 抓取）
    //
    // 为什么换（这轮最大的教训）：
    //   原来的做法是遍历 `[class*=video-card-info]`，再从 React fiber 里捞 statistics。
    //   抖音改版后那个 class **页面上 0 个**，采集器空等 30 秒 → 返回 null → 报「抖音：没读到」。
    //   而且 class 名带构建 hash（`manage-v2-card-MbTCsG` / `creator-work-card-iYKGor`），
    //   每次发版都可能变 —— 这条路每改版一次就要修一次，是**结构性脆弱**。
    //
    //   接口流不依赖任何 DOM：页面自己就是靠 `/janus/douyin/creator/pc/work_list` 拿列表的。
    //   在页面上下文里 fetch 这个地址（带 credentials），签名/cookie 由浏览器自己带，
    //   拿回的是结构化 JSON，字段名（aweme_id / statistics.play_count）是平台契约，不随样式改版变。
    //
    //   实测优于 DOM：同一时刻 DOM 显示播放 41，接口返回 42 —— 接口是数据源，DOM 是渲染结果。
    //
    // 与 B 站采集器同一套思路（bilibili 早就是 fetch('/x/web/archives')），保持一致。
    //
    // 兜底：接口挂了（改路径 / 加校验）就回落到 DOM 抓取，不至于整条链路全瞎。
    const byApi = await withTab('https://creator.douyin.com/creator-micro/content/manage', async (t) => {
      // 等页面自身完成一次 work_list 请求，确保 cookie/上下文就绪
      for (let i = 0; i < 10; i++) {
        const hit = await evaluate(t, `performance.getEntriesByType('resource')
          .some(e => e.name.includes('/janus/douyin/creator/pc/work_list'))`).catch(() => false);
        if (hit) break;
        await sleep(1500);
      }
      return evaluate(t, `fetch('/janus/douyin/creator/pc/work_list?status=0&count=20&max_cursor=0&scene=star_atlas&device_platform=android&aid=1128', {credentials:'include'})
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

    // 兜底：DOM（选择器同时兼容新旧两套，见下）
    const CARD_SEL = 'article[class*=creator-work-card], [class*=creator-work-card], [class*=video-card-info]';
    const st = await withTab('https://creator.douyin.com/creator-micro/content/manage', async (t) => {
      for (let i = 0; i < 10 && !(await evaluate(t, `document.querySelectorAll('${CARD_SEL}').length`).catch(() => 0)); i++) await sleep(2000);
      await sleep(1500);
      return evaluate(t, `(()=>{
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
    const n = await withTab('https://channels.weixin.qq.com/platform/post/list', (t) => evaluate(t, `(()=>{const R=document.querySelector('wujie-app')&&document.querySelector('wujie-app').shadowRoot;if(!R)return null;const c=[...R.querySelectorAll('.post-feed-item')].find(c=>c.innerText.trim().startsWith(${J(first)}));if(!c)return null;const o={};for(const d of c.querySelectorAll('.data-item')){const k=/eyes/.test(d.innerHTML)?'views':/outlined-like/.test(d.innerHTML)?'likes':/comment/.test(d.innerHTML)?'comments':/icon-share/.test(d.innerHTML)?'shares':/thumb/.test(d.innerHTML)?'recommend':'';if(k)o[k]=d.innerText.trim()}return o})()`), { wait: 14000 });
    return n && { views: num(n.views), likes: num(n.likes), comments: num(n.comments), shares: num(n.shares), extra: { 推荐: num(n.recommend) } };
  },
  async youtube({ url, p }) {
    const id = idOf(url, /youtu\.be\/([\w-]+)/);
    const c = await withTab('https://studio.youtube.com/', async (t) => {
      await evaluate(t, `(location.href = location.href.replace(/(\\/channel\\/[^/]+).*/, '$1/videos/upload'), 1)`); await sleep(10000);
      return evaluate(t, `(()=>{const r=[...document.querySelectorAll('ytcp-video-row')].find(r=>{const a=r.querySelector('a[href*="/video/"]');return (${J(id)}&&a&&a.href.includes(${J(id)}))||((r.querySelector('#video-title')||{}).innerText||'').trim()===${J(p.title)}});if(!r)return null;const g=(k)=>((r.querySelector('.tablecell-'+k)||{}).innerText||'').trim();return {views:g('views'),comments:g('comments'),likes:g('likes')}})()`);
    }, { wait: 9000 });
    return c && { views: num(c.views), comments: num(c.comments), likes: num(c.likes) };
  },
  // X：视频帖 + 它引用的长文帖子一起算（长文链接记在任务备注里「长文 https://x.com/…/status/…」）
  async x({ url, detail }) {
    const one = async (u) => {
      if (!/status\/\d+/.test(u || '')) return null;
      const label = await withTab(u, (t) => evaluate(t, `(()=>{const a=document.querySelector('article');const g=a&&a.querySelector('[role=group][aria-label]');return g?g.getAttribute('aria-label'):null})()`), { wait: 10000 });
      if (!label) return null;
      const g = (k) => num((label.match(new RegExp('([\\d,.]+[KM]?)\\s+' + k, 'i')) || [])[1]) ?? 0;
      return { views: g('views?'), likes: g('likes?'), comments: g('repl(?:y|ies)'), favorites: g('bookmarks?'), shares: g('reposts?') };
    };
    const v = await one(url);
    const art = ((detail || '').match(/长文\s*(https:\/\/x\.com\/[^\s（）()]+?\/status\/\d+)/) || [])[1];
    if (!art || art === url) return v;
    await sleep(2000);
    const a = await one(art);
    if (!v && !a) return null;
    const sum = (k) => (v?.[k] ?? 0) + (a?.[k] ?? 0);
    return { views: sum('views'), likes: sum('likes'), comments: sum('comments'), favorites: sum('favorites'), shares: sum('shares'),
      extra: { 视频帖播放: v?.views ?? null, 长文播放: a?.views ?? null } };
  },
  async instagram({ url }) {   // 在自己登录的页面里读这条 Reels 的作品信息（播放、赞、评论、转发）
    const sc = idOf(url, /\/reel\/([\w-]+)/); if (!sc) return null;
    const m = await withTab(url, (t) => evaluate(t, `(async()=>{const A='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';let pk=0n;for(const c of ${J(sc)})pk=pk*64n+BigInt(A.indexOf(c));
      const r=await fetch('/api/v1/media/'+pk+'/info/',{credentials:'include',headers:{'X-IG-App-ID':'936619743392459'}});if(!r.ok)return null;const it=((await r.json()).items||[])[0];
      return it?{views:it.play_count??it.ig_play_count,likes:it.like_count,comments:it.comment_count,shares:it.reshare_count}:null})()`), { wait: 6000 });
    return m && { views: m.views ?? null, likes: m.likes ?? null, comments: m.comments ?? null, shares: m.shares ?? null };
  },
  async threads({ url }) {   // 串文页底部的赞、回复、转发、分享（数字为 0 时不显示）；网页上看不到播放数，留空
    if (!/\/post\//.test(url || '')) return null;
    const m = await withTab(url, (t) => evaluate(t, thActionsJs), { wait: 8000 });
    if (!m) return null;
    return { views: null, likes: num(m.likes), comments: num(m.comments), shares: num(m.reposts), extra: { 分享: num(m.shares) } };
  },
  async zsz({ url, p }) {
    const id = idOf(url, /courseId=(\w+)/);
    if (!SITE || SITE.salesOnly) return null;
    const c = await withTab(SITE.admin, (t) => evaluate(t, `fetch(${J(SITE.coursesApi)},{credentials:'include'}).then(r=>r.json()).then(x=>{const c=(x.courses||[]).find(c=>c._id===${J(id)}||c.title===${J(p.title)});return c?{views:c.viewCount||0}:null})`));
    return c && { views: c.views };
  },
};
