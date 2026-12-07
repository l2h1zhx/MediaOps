// 快手适配器 —— 只有 video 一条通道。
//
// 状态：**已在真实账号上跑通**（2026-12-07，登录号「快手用户1710744126093」）。
// 实测结果：stage=待你发布，回读页面 pickerVal="2026-12-13 20:00"、描述 130 字、
// 封面为上传的自定义封面（与右侧「智能推荐封面」抽帧并存，区分清晰）。
// 但只跑过一轮，且是视频单通道 —— 首次上线仍需盯日志。
//
// 快手页面特征（已实测）：
//   · 用 antd（ant-picker / ant-modal / ant-radio-wrapper）
//   · 视频发布页**没有独立标题框**，只有「作品描述」—— 所以 title 填不进去是正常现象
//   · 「定时发布」不是 ant-radio-wrapper，是旁边一个独立 `<span>`；
//     那几个 ant-radio 是可见性选项（所有人可见 / 好友可见 / 仅自己可见）
//   · 定时是 ant-picker 日历点选：翻月 → 点 cell[title=YYYY-MM-DD] → 时/分(/秒) → 确定
//   · 点「定时发布」后面板**自己展开**，不要再补点 .ant-picker（会把动画中的面板关掉）
//   · 封面要点开 [class*=default-cover] → 弹层里切到「上传封面」→ 传图 → 选 4:3 → 确认
//
// 与插件原版的差异：
//   1. 传文件前先 fs.existsSync（DOM.setFileInputFiles 对不存在的路径静默忽略）
//   2. 封面失败记 fail 而不是只 log，且不再假设「弹层消失」就一定成功
//   3. 标题找不到记 note（不判失败），符合快手真实结构
//   4. 把插件里的「候选选择器」保留成显式探测，便于首跑定位
//   5. 「定时发布」改按文字 TreeWalker 找 span（插件按 ant-radio-wrapper 找是错的）

import fs from 'node:fs';
import {
  evaluate, setFiles, sleep, waitFor, insertText, typeLines, click,
} from '../core/cdp.mjs';

const UPLOAD_URL = 'https://cp.kuaishou.com/article/publish/video';

const VIDEO_INPUT = `[...document.querySelectorAll('input[type=file]')].find(i=>/video/i.test(i.accept))||document.querySelector('input[type=file]')`;

// 快手视频发布页通常没有独立标题框（只有作品描述），这里保留候选是为了专栏/其他形态
const TITLE_CANDIDATES = [
  `input[placeholder*="标题"]`,
  `textarea[placeholder*="标题"]`,
  `[contenteditable=true][placeholder*="标题"]`,
];
const CAPTION_CANDIDATES = [
  `textarea[placeholder*="描述"]`,
  `textarea[placeholder*="文案"]`,
  `[contenteditable=true][placeholder*="描述"]`,
  `[contenteditable=true][placeholder*="文案"]`,
];

/** 按候选列表找第一个可见元素 */
function firstExisting(candidates) {
  return `(()=>{for(const s of ${JSON.stringify(candidates)}){
    const e=document.querySelector(s); if(e&&e.getClientRects().length) return e}
    return null})()`;
}

/**
 * 定时发布：先点「定时发布」，再在 ant-picker 里点日期和时分。
 *
 * ⚠️ 插件原版找的是 `label.ant-radio-wrapper` 里含「定时发布」的那个 —— **错**。
 * 实测（2026-12-07 已登录）：那几个 ant-radio 是**可见性**选项
 * （所有人可见 / 好友可见 / 仅自己可见），「定时发布」是旁边一个独立的 `<span>`，
 * 外层不是 ant-radio-wrapper。照原版找必然超时，然后报「找不到定时发布选项」。
 * 点完这个 span 之后 `.ant-picker` 和 `.ant-picker-dropdown` 会自动出现，
 * 不需要再额外点输入框去展开。
 */
async function schedule(ctx) {
  const T = ctx.tabId, s = ctx.schedule;

  const SPAN = `(()=>{const w=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
    let n;const h=[];
    while((n=w.nextNode())) if(n.nodeValue.trim()==='定时发布') h.push(n.parentElement);
    return h.filter(e=>e.getClientRects().length).at(-1)||null})()`;
  if (!await waitFor(T, `!!${SPAN}`, 8000, 500)) { ctx.fail('找不到快手「定时发布」选项，请手动设置'); return; }
  await click(T, SPAN);
  await sleep(1200);

  const inputExpr = `document.querySelector('.ant-picker input')`;
  if (!await waitFor(T, `!!${inputExpr}`, 8000, 500)) { ctx.fail('点「定时发布」后没出现时间选择器，请手动设置'); return; }

  // ⚠️ 不要在这里「如果没开就再点一下 .ant-picker」。
  // 点完「定时发布」后面板会**自己展开**，而关闭/重开是有动画的：
  // 多点这一下会把正在打开的面板关掉，接着 waitFor 又匹配到动画残留的节点，
  // 之后读年月就永远是空的 —— 表现就是「翻不到 X 年 Y 月」的假失败（实测踩过）。
  // 正确做法：只等年月按钮出现（那是面板真正渲染完的标志），不去点 toggle。
  const READ_YM = `(()=>{
    const b=document.querySelector('.ant-picker-year-btn');
    if(!b || !b.getClientRects().length) return { y:0, m:0 };
    const y=(b.innerText||''), m=(document.querySelector('.ant-picker-month-btn')||{}).innerText||'';
    return { y:+(String(y).replace(/\\D/g,'')), m:+(String(m).replace(/\\D/g,'')) };
  })()`;

  // 面板渲染完的标志是「年月按钮可见且有数字」，不是 dropdown 节点存在
  let cur = await evaluate(T, READ_YM);
  for (let k = 0; k < 20 && !(cur && cur.y && cur.m); k++) {
    await sleep(500);
    cur = await evaluate(T, READ_YM);
  }
  if (!cur || !cur.y || !cur.m) { ctx.fail('快手定时面板没打开（年月按钮读不到），请手动设置'); return; }

  // 翻到目标年月（一次点一格，够跨 3 年）
  let monthOk = cur.y === s.y && cur.m === s.m;
  for (let i = 0; i < 36 && !monthOk; i++) {
    const diff = (s.y - cur.y) * 12 + (s.m - cur.m);
    await click(T, `document.querySelector('${diff > 0 ? '.ant-picker-header-next-btn' : '.ant-picker-header-prev-btn'}')`);
    await sleep(400);
    const next = await evaluate(T, READ_YM);
    if (!next || !next.y || !next.m) break;
    cur = next;
    if (cur.y === s.y && cur.m === s.m) monthOk = true;
  }
  if (!monthOk) { ctx.fail(`快手定时翻不到 ${s.y} 年 ${s.m} 月（当前 ${cur.y}-${cur.m}），请手动设置`); return; }

  // 用 title 属性精确定位日期（ant-picker 的 cell 带完整日期）
  const dayOk = await evaluate(T, `(()=>{
    const c=document.querySelector('.ant-picker-date-panel .ant-picker-cell[title=${JSON.stringify(s.ymd)}]:not(.ant-picker-cell-disabled)');
    if(!c) return false; c.click(); return true})()`);
  if (!dayOk) { ctx.fail(`快手定时找不到可选的 ${s.ymd}，请手动设置`); return; }
  await sleep(400);

  const hh = String(s.hh).padStart(2, '0'), mm = String(s.mm).padStart(2, '0');
  const pick = (idx, val) => evaluate(T, `(()=>{
    const c=document.querySelectorAll('.ant-picker-time-panel-column')[${idx}];
    if(!c) return false;
    const li=[...c.querySelectorAll('li')].find(x=>x.innerText.trim()===${JSON.stringify(val)});
    if(!li) return false; li.click(); return true})()`);
  await pick(0, hh); await sleep(300);
  await pick(1, mm); await sleep(300);
  const ncols = await evaluate(T, `document.querySelectorAll('.ant-picker-time-panel-column').length`);
  if (ncols >= 3) { await pick(2, '00'); await sleep(300); }

  // 必须是「确定」，不是「确认」—— antd 的默认文案是确定
  const okBtn = `(()=>{const b=[...document.querySelectorAll('.ant-picker-dropdown button')]
    .find(x=>x.innerText.trim()==='确定'); if(!b) return false; b.click(); return true})()`;
  if (!await evaluate(T, okBtn)) { ctx.fail('快手定时找不到「确定」按钮，请手动设置'); return; }
  await sleep(700);

  const got = await evaluate(T, `document.querySelector('.ant-picker input')?.value || ''`);
  if ((got || '').includes(s.text)) ctx.log(`定时发布：${s.text}`);
  else ctx.fail(`定时没设对：页面上是「${got}」，应该是「${s.text}」`);
}

/** 封面：点开封面入口 → 弹层切「上传封面」→ 传图 → 选 4:3 → 确认 */
async function setCover(ctx) {
  const T = ctx.tabId;
  const cover = ctx.cover('4x3') || ctx.cover('3x4');
  if (!cover) return;

  const opener = `document.querySelector('[class*=default-cover]')`;
  if (!await waitFor(T, `!!${opener}`, 20000, 1000)) { ctx.fail('找不到快手封面入口，请手动设置'); return; }
  if (!await click(T, opener)) { ctx.fail('封面设置没点开，请手动设置'); return; }

  // ⚠️ 点开之后必须等弹层动画走完再点任何东西。
  // ant-modal 是缩放淡入的，动画中元素 rect 还没到最终位置 —— cdp.click 用的是
  // 元素中心坐标，动画中算出来会偏，点到空白处：弹层不切页签、也不报错，
  // 8 秒后就是「封面弹层没有上传框」。实测踩过（等待 0ms 必失败，等 2s 稳过）。
  await sleep(2000);

  // 弹层里切到「上传封面」页签（不是「智能推荐」那一栏）
  // 必须要求可见：弹层里 header-title-item 有多个，隐藏的那个 rect 是全 0
  const uploadTab = `(()=>{const m=document.querySelector('.ant-modal'); if(!m) return null;
    return [...m.querySelectorAll('div')].find(x=>String(x.className).includes('header-title-item')
      &&(x.innerText||'').trim()==='上传封面' && x.getClientRects().length)||null})()`;
  if (!await waitFor(T, `!!${uploadTab}`, 8000)) { ctx.fail('快手封面弹层没有「上传封面」，请手动设置'); return; }
  await click(T, uploadTab);
  await sleep(1500);

  // 弹层里的上传 input。切页签后要重新渲染，给两次机会；仍没有就再点一次页签
  // （第一次可能点在动画中间，没生效）。
  const modalInput = `document.querySelector('.ant-modal input[type=file]')`;
  if (!await waitFor(T, `!!${modalInput}`, 5000, 500)) {
    await click(T, uploadTab);
    await sleep(1500);
  }
  if (!await waitFor(T, `!!${modalInput}`, 6000, 500)) { ctx.fail('快手封面弹层没有上传框，请手动设置'); return; }
  await setFiles(T, modalInput, [cover]);
  await sleep(2000);

  // 有 4:3 比例选项就选（快手的封面比例跟视频比例走，选了更稳）
  const ratio = `(()=>{const m=document.querySelector('.ant-modal'); if(!m) return null;
    return [...m.querySelectorAll('span,div')].find(x=>x.children.length===0&&(x.innerText||'').trim()==='4:3')||null})()`;
  if (await waitFor(T, `!!${ratio}`, 4000, 500)) await click(T, ratio);

  const confirm = `(()=>{const m=document.querySelector('.ant-modal'); if(!m) return null;
    return [...m.querySelectorAll('span,div,button')]
      .filter(x=>x.children.length===0&&['确认','确定'].includes((x.innerText||'').trim())&&x.getClientRects().length).at(-1)||null})()`;
  if (!await waitFor(T, `!!${confirm}`, 8000) || !await click(T, confirm)) {
    ctx.fail('封面上传后没点上「确认」，请手动确认'); return;
  }

  // 等弹层真的关掉。
  //
  // 原判据是 `!!document.querySelector('.ant-modal')` —— 太糙：antd 的弹层关闭后
  // DOM 节点会留一小会儿（淡出动画），而且页面上随时可能存在别的隐藏 modal，
  // 这样判会误报「封面弹层还开着」。改成「可见」才算开着，并给 12 秒等动画走完。
  const MODAL_OPEN = `(()=>[...document.querySelectorAll('.ant-modal')].some(m=>{
    if(!m.getClientRects().length) return false;
    const w=m.closest('.ant-modal-wrap');
    return !w || getComputedStyle(w).display!=='none';
  }))()`;
  const closed = await waitFor(T, `!(${MODAL_OPEN})`, 12000, 600);
  if (!closed) { ctx.fail('封面弹层还开着，请手动确认'); return; }

  // 回读：封面区必须出现 blob: 图（本地上传的证据），否则「点过确认」不等于设上了
  const SET = `(()=>{
    const box=document.querySelector('[class*=default-cover]')||document.querySelector('[class*=cover-module]');
    if(!box) return false;
    return [...box.querySelectorAll('img')].some(i=>(i.src||'').startsWith('blob:'));
  })()`;
  if (!await waitFor(T, SET, 8000, 600)) { ctx.fail('点过确认但封面区没出现上传的图，请手动检查'); return; }
  ctx.log('封面：已设置（请在发布前目视检查）');
}

export default {
  id: 'kuaishou',
  name: '快手',
  url: UPLOAD_URL,
  supports: ['video'],
  ready: `!!document.querySelector('input[type=file]')`,
  // 掉登录会跳 passport；已登录时页面有「发布」相关字样
  loggedIn: `!/立即登录|扫码登录|登录后/.test(document.body.innerText)`,

  async fill(ctx) {
    const T = ctx.tabId, p = ctx.p;
    if (!ctx.video) throw new Error('kind=video 但没有视频文件');
    if (!fs.existsSync(ctx.video)) throw new Error(`找不到视频文件：${ctx.video}`);
    if (!await evaluate(T, `!!${VIDEO_INPUT}`)) throw new Error('上传页没有视频上传框（可能没登录）');

    await setFiles(T, VIDEO_INPUT, [ctx.video]);
    ctx.log('视频开始上传');
    if (!await waitFor(T, `!!document.querySelector('input,textarea,[contenteditable=true]')`, 60000, 1000)) {
      throw new Error('上传后没有出现作品表单');
    }
    await sleep(1500);

    const bad = await evaluate(T, `/上传失败|格式不支持|解析失败/.test(document.body.innerText)`);
    if (bad) throw new Error('平台提示上传失败（检查文件是否为有效视频）');

    // 标题：快手视频页通常只有「作品描述」，没有独立标题框 —— 找不到记 note，不判失败
    if (p.title) {
      const tSel = firstExisting(TITLE_CANDIDATES);
      if (await waitFor(T, `!!${tSel}`, 5000, 500)) {
        await evaluate(T, `(()=>{const e=${tSel}; if(!e) return false; e.focus();
          if(e.isContentEditable) e.innerText=${JSON.stringify(p.title)}; return true})()`);
        await sleep(300);
        const got = await evaluate(T, `(()=>{const e=${tSel}; if(!e) return '';
          return e.isContentEditable ? (e.innerText||'') : (e.value||'')})()`);
        if ((got || '').trim() === String(p.title).trim()) ctx.log(`标题：${p.title}`);
        else ctx.fail(`标题异常：期望「${p.title}」，页面上是「${got || '空'}」`);
      } else {
        ctx.note('快手页面没有独立标题框，跳过标题（只填作品描述）');
      }
    }

    // 作品描述
    const cSel = firstExisting(CAPTION_CANDIDATES);
    if (!await waitFor(T, `!!${cSel}`, 8000, 500)) {
      ctx.fail('快手没有找到作品描述框，请手动填写'); 
    } else {
      await evaluate(T, `(()=>{const e=${cSel}; if(!e) return false; e.focus();
        if(e.isContentEditable) e.innerHTML=''; else e.value=''; return true})()`);
      await typeLines(T, p.body || '');
      ctx.log(`文案：${(p.body || '').length} 字`);

      // 话题必须写成「标签 DOM」，不能是纯文本。
      //
      // 踩过的坑：原来直接 insertText('#话题 ') —— 页面上看着是「#副业」，其实是
      // 普通文字，颜色和正文一样，发布后也不会挂到话题下。实测（2026-12-07）：
      //   · 输入 # 不会弹任何联想（快手这个编辑器没有 # 联想，真实按键也不弹）
      //   · 只有点平台给的「推荐话题」才会生成标签：
      //     <span is-tag="true"><span class="at-tag-item" data-tag-name="X">#X</span></span>
      //   · 该结构没有任何 topicId，只有 data-tag-name —— 所以可以自己构造
      //   · execCommand('insertHTML') 插入后 5 秒仍在（不会被 React 清掉），
      //     且 .at-tag-item 的 CSS 生效（颜色 rgb(56,80,128)、14px），与原生点击完全一致
      // 用 insertHTML 而不是改 innerHTML：前者走完整原生输入链路，React 的 onInput
      // 能收到，受控组件不会把内容回滚。改 innerHTML 则有可能 state 没更新。
      if (p.topics && p.topics.length) {
        const added = [];
        for (const t of p.topics) {
          const name = String(t).replace(/^#/, '').trim();
          if (!name) continue;
          const r = await evaluate(T, `(()=>{
            const e=${cSel}; if(!e) return false;
            e.focus();
            // 先把光标移到末尾，否则 insertHTML 插到开头
            const sel=window.getSelection();
            const range=document.createRange();
            range.selectNodeContents(e); range.collapse(false);
            sel.removeAllRanges(); sel.addRange(range);
            // 用 DOM 构造再取 outerHTML —— 属性引号交给浏览器序列化。
            // 手拼字符串时 data-tag-name=&quot;X&quot; 会被解析成带引号的值，
            // 和原生的 data-tag-name="X" 不一致（原生值里没有引号）。
            const name=${JSON.stringify(name)};
            const outer=document.createElement('span');
            outer.setAttribute('is-tag','true');
            const inner=document.createElement('span');
            inner.className='at-tag-item';
            inner.setAttribute('data-tag-name', name);
            inner.textContent='#'+name;
            outer.appendChild(inner);
            return document.execCommand('insertHTML', false, outer.outerHTML+'&nbsp;');
          })()`);
          if (r) added.push('#' + name);
          await sleep(450);
        }

        // 回读：标签必须真的在 DOM 里（纯文本也算失败，那就是回到老问题）
        const back = await evaluate(T, `(()=>{
          const e=${cSel}; if(!e) return {tags:[], names:[]};
          const els=[...e.querySelectorAll('[is-tag=true] .at-tag-item, .at-tag-item')];
          return {
            tags: els.length,
            names: els.map(x=>x.getAttribute('data-tag-name')||'').filter(Boolean),
            text: e.innerText||'',
          };
        })()`);
        if (back.tags >= added.length) {
          ctx.log(`话题：${back.names.join('、') || added.join('、')}（真标签 ${back.tags} 个）`);
        } else {
          ctx.fail(`话题没写成标签：期望 ${added.length} 个，页面上只有 ${back.tags} 个（文字是「${String(back.text || '').slice(-40)}」）`);
        }
      }
    }

    if (ctx.schedule) await schedule(ctx);
    ctx.note('封面要等视频上传完才能设置，传完会自动补上');
  },

  uploadDone: `!!document.querySelector('input,textarea,[contenteditable=true]') && !/上传中|正在上传|取消上传/.test(document.body.innerText)`,
  progress: `(()=>{const m=document.body.innerText.match(/(上传中|正在上传)[^\\n]{0,20}/); return m?m[0]:''})()`,

  async afterUpload(ctx) {
    await setCover(ctx);
  },

  // 发布后回传链接：管理页 .video-item 的 Vue 组件里带 workId，它才是短链 id
  links: {
    url: 'https://cp.kuaishou.com/article/manage/video',
    ready: `document.readyState === 'complete' && document.body.innerText.length > 0`,
    async collect(T, p) {
      if (!p.title && !p.body) return null;
      const CARDS = `(()=>{
        const idFromSrc = (src) => {
          const m = String(src || '').match(/[?&]clientCacheKey=([^&#]+)/);
          if (!m) return '';
          let raw = m[1];
          try { raw = decodeURIComponent(raw); } catch (e) { raw = m[1]; }
          raw = raw.replace(/_cccev2\\.jpg$/, '');
          return /^3x[a-z0-9]+$/i.test(raw) ? raw : '';
        };
        return [...document.querySelectorAll('.video-item')].map((el) => {
          const vue = el.__vue__;
          const info = (vue && (vue.videoInfo || (vue.$props && vue.$props.videoInfo))) || null;
          const img = el.querySelector('img.video-item__cover__img');
          const workId = (info && info.workId) || idFromSrc(img && (img.getAttribute('src') || img.src)) || '';
          const statusEl = el.querySelector('.video-item__detail__row__status');
          const titleEl = el.querySelector('.video-item__detail__row__title');
          return {
            workId: String(workId || ''),
            caption: String((info && info.title) || (titleEl && titleEl.innerText) || ''),
            statusText: String((statusEl && statusEl.innerText) || '').trim(),
            text: el.innerText || '',
            publishStatus: info && info.publishStatus != null ? info.publishStatus : null,
          };
        });
      })()`;

      let cards = null;
      for (let i = 0; i < 8 && !(cards && cards.length); i++) {
        cards = await evaluate(T, CARDS);
        if (cards && cards.length) break;
        await sleep(1000);
      }
      if (!Array.isArray(cards) || !cards.length) return null;

      const title = String(p.title || '').trim();
      const body = String(p.body || '').trim().slice(0, 40);
      const textOf = (c) => `${c.caption || ''}\n${c.text || ''}`;
      const usable = cards.filter((c) => c && /^[0-9A-Za-z_-]{6,}$/.test(String(c.workId || '')));

      let hits = [];
      if (title) {
        const byTitle = usable.filter((c) => textOf(c).includes(title));
        if (byTitle.length > 1) return null;    // 标题重复，不敢认
        if (byTitle.length === 1) hits = byTitle;
      }
      if (hits.length !== 1 && body) {
        const byBody = usable.filter((c) => textOf(c).includes(body));
        if (byBody.length !== 1) return null;
        hits = byBody;
      }
      if (hits.length !== 1) return null;

      const c = hits[0];
      const label = String(c.statusText || '').replace(/\s+/g, '');
      // publishStatus 是兜底：状态文案读不到时按数字判
      const S = Number(c.publishStatus);
      const status = /审核/.test(label) ? '审核中'
        : /定时|待发布/.test(label) ? '定时'
        : /转码/.test(label) ? '转码中'
        : /已发布/.test(label) ? '已发布'
        : S === 10 ? '审核中'
        : S === 1 ? '定时'
        : S === 2 || S === 8 ? '转码中'
        : '已发布';
      return { status, id: c.workId, url: `https://www.kuaishou.com/short-video/${c.workId}` };
    },
  },
};

export const KUAISHOU = { url: UPLOAD_URL, VIDEO_INPUT };
