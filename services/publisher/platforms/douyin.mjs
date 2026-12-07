// 抖音适配器 —— video / image 两条通道。
//
// 为什么能不做 tab 点击：实测 `?default-tab=N` 直接决定落到哪个通道，
// 比插件那样「开页后点 hash 类名的 tab」稳得多（抖音 tab 上的类名
// tab-item-BcCLTS / active-i8Pu0m 里的 hash 每次构建都会变，靠它选元素迟早断）。
//
// 实测映射（2026-12-07）：
//   default-tab=1  → 发布视频     accept 含 mp4/flv/mov...   multiple=false
//   default-tab=3  → 发布图文     accept image/*             multiple=true
//   default-tab=4  → 发布全景视频  （同视频，不做）
//   default-tab=5  → 发布文章     无 file input（不做）
//
// 两条通道的上传后表单**不是同一份 DOM**（实测）：
//   ┌────────────┬──────────────────────────────────────────────┬────────────────────────────┐
//   │            │ video                                        │ image                      │
//   │ 标题 placeholder │ 填写作品标题，为作品获得更多流量        │ 添加作品标题                │
//   │ 标题上限    │ 30                                           │ **20**（实测填 40 截到 20）  │
//   │ 正文编辑器  │ .editor-kit-container[contenteditable=true]  │ 同（placeholder 不同）      │
//   │ 封面        │ 「选择封面」弹窗，横 4:3 / 竖 3:4 两个页签     │ 首图即封面，不设也行         │
//   │ 上传完成    │ 正文里「上传过程中」消失                      │ 「取消上传」消失 + 标题框出现 │
//   └────────────┴──────────────────────────────────────────────┴────────────────────────────┘

import fs from 'node:fs';
import {
  evaluate, setFiles, sleep, waitFor, insertText, focusEnd, typeLines, pressKey, click,
} from '../core/cdp.mjs';
import { pickTopics, checkTitle, byText, firstByText } from './common.mjs';

const UPLOAD = 'https://creator.douyin.com/creator-micro/content/upload';
const URLS = {
  video: `${UPLOAD}?default-tab=1`,
  image: `${UPLOAD}?default-tab=3`,
};

const TITLE_VIDEO = `document.querySelector('input[placeholder="填写作品标题，为作品获得更多流量"]')`;
const TITLE_IMAGE = `document.querySelector('input[placeholder="添加作品标题"]')`;
const EDITOR = `document.querySelector('.editor-kit-container[contenteditable=true]')`;
// 封面弹窗里「上传封面」那个输入框（同一弹窗里还有「生成参考图」的输入框，别传错）
const COVER_INPUT = `[...document.querySelectorAll('input.semi-upload-hidden-input')].find(i=>{let p=i;for(let k=0;k<4;k++)p=p.parentElement;return p.innerText.includes('上传封面')})`;

const STEP_GAP_MS = 700;

/**
 * 定时发布：选「定时发布」，在日期框里直接输入「2026-11-05 18:00」，Esc 收起日历。
 * 回读校验，不一致记失败（不抛异常）。
 */
async function schedule(ctx) {
  const T = ctx.tabId, s = ctx.schedule;
  const IN = `document.querySelector('[class*=schedule-part] input.semi-input')`;
  const ok = await evaluate(T, `(()=>{const l=[...document.querySelectorAll('[class*=schedule-part] label')]
    .find(l=>l.textContent.includes('定时发布')); if(!l) return false; l.click(); return true})()`);
  if (!ok || !await waitFor(T, `!!${IN}`, 5000)) { ctx.fail('找不到定时发布的选项'); return; }
  await evaluate(T, `(()=>{const i=${IN}; i.focus(); i.select(); return 1})()`);
  await insertText(T, s.text); await sleep(500);
  await pressKey(T, 'Enter'); await sleep(400);
  await pressKey(T, 'Escape'); await sleep(400);
  await evaluate(T, `${IN}.blur()`); await sleep(400);
  const got = await evaluate(T, `${IN}.value`);
  if (got === s.text) ctx.log(`定时发布：${got}`);
  else ctx.fail(`定时没设对：页面上是「${got}」，应该是「${s.text}」`);
}

/** 标题 + 正文 + 话题，两条通道共用（编辑器选择器相同） */
async function fillText(ctx, titleExpr) {
  const T = ctx.tabId, p = ctx.p;
  await evaluate(T, `${titleExpr}.focus()`);
  await insertText(T, p.title);
  await sleep(400);
  await checkTitle(ctx, `${titleExpr}.value`, p.title);

  await sleep(STEP_GAP_MS);
  await focusEnd(T, EDITOR);
  await typeLines(T, p.body);
  if (p.topics && p.topics.length) {
    await pressKey(T, 'Enter');
    // 联想下拉里每一项是 [class*=tag-hash]；外层 item-container 包着全部项，不能点它。
    // realClick=true：自 2026-11 起 .click() 不再生成话题，必须真实鼠标点击。
    const picked = await pickTopics(ctx, p.topics,
      `[...document.querySelectorAll('[class*=mention-suggest] [class*=tag-hash]')]`, { realClick: true });
    ctx.log(`话题：${picked.join('、') || '无'}`);
  }
  const len = await evaluate(T, `${EDITOR}.innerText.length`);
  ctx.log(`简介：${p.body.length} 字（编辑器 ${len}）`);
}

/** 视频通道填表 */
async function fillVideo(ctx) {
  const T = ctx.tabId;
  if (!ctx.video) throw new Error('kind=video 但没有视频文件');
  if (!fs.existsSync(ctx.video)) throw new Error(`找不到视频文件：${ctx.video}`);
  await setFiles(T, `document.querySelector('input[type=file]')`, [ctx.video]);
  ctx.log('视频开始上传');
  if (!await waitFor(T, `!!${TITLE_VIDEO}`, 60000)) throw new Error('上传后没有出现作品表单');
  const proof = await evaluate(T, `(()=>{const t=document.body.innerText;
    return { failed: /上传失败|无视频流|格式不支持/.test(t),
             video: document.querySelectorAll('video').length }})()`);
  if (proof.failed) throw new Error('平台提示上传失败（检查文件是否为有效视频）');
  ctx.log(`视频已进入页面（video 元素 ${proof.video} 个）`);
  await sleep(1500);

  await fillText(ctx, TITLE_VIDEO);

  // 封面：横 4:3、竖 3:4 在同一个弹窗的两个页签里
  const h = ctx.cover('4x3'), v = ctx.cover('3x4');
  if (h || v) {
    if (!await click(T, firstByText('选择封面'))) throw new Error('找不到「选择封面」');
    if (!await waitFor(T, `!!${COVER_INPUT}`, 15000)) throw new Error('封面弹窗没有打开');
    await sleep(1500);
    if (h) { await setFiles(T, COVER_INPUT, [h]); await sleep(3000); ctx.log('横封面：4:3'); }
    if (v) {
      if (await click(T, firstByText('设置竖封面'))) {
        await sleep(2000);
        await setFiles(T, COVER_INPUT, [v]); await sleep(3000); ctx.log('竖封面：3:4');
      } else ctx.note('封面弹窗里没有「设置竖封面」，只用了横封面');
    }
    if (!await click(T, byText('完成'))) throw new Error('封面弹窗里找不到「完成」');
    await sleep(2000);
  }
  if (ctx.schedule) await schedule(ctx);
}

/**
 * 图文通道填表。
 * 图文页上传完直接就是同一页的表单（URL 变成 .../content/post/image?media_type=image），
 * 不跳转新页，所以不能像视频那样用「标题框出现」单独判上传 —— 标题框上传前就在。
 */
async function fillImage(ctx) {
  const T = ctx.tabId;
  const images = (ctx.images || []).filter(Boolean);
  if (!images.length) throw new Error('kind=image 但没有图片');
  if (images.length > 35) throw new Error(`抖音图文最多 35 张，当前 ${images.length} 张`);

  const INPUT = `document.querySelector('input[type=file]')`;
  if (!await waitFor(T, `!!${INPUT}`, 20000)) throw new Error('图文上传页没有上传框');
  const gone = images.filter((p) => !fs.existsSync(p));
  if (gone.length) throw new Error(`找不到图片：${gone.join('、')}`);
  await setFiles(T, INPUT, images);
  ctx.log(`已注入 ${images.length} 张图，等上传`);
  // 不用 input.files 判 —— CDP 注入不回填 JS 可见的 files（恒为 0）。
  // 抖音图文的可靠证据是「已添加 N 张图片」和百分比消失。

  // 抖音图文的「上传中」是图卡上的百分比 + 「取消上传」；两个都消失才算完
  const done = await waitFor(T, `(()=>{const t=document.body.innerText;
    return !/取消上传/.test(t) && !/上传中/.test(t) && !/\\d+%/.test(t)})()`, 180000, 1000);
  if (!done) throw new Error('图片上传 3 分钟没完成');
  ctx.log('图片上传完成');
  await sleep(2000);

  await fillText(ctx, TITLE_IMAGE);

  // 图文首图即封面。「编辑封面」不用点 —— 点了反而要多走一步选图。
  const canEditCover = await evaluate(T, `!!${byText('编辑封面')}`);
  if (canEditCover) ctx.note('首图即封面，如需换封面请在页面上手动「编辑封面」');

  if (ctx.schedule) { await sleep(STEP_GAP_MS); await schedule(ctx); }
}

export default {
  id: 'douyin',
  name: '抖音',
  url: URLS.video,
  urlFor: (kind) => URLS[kind] || URLS.video,
  supports: ['video', 'image'],
  ready: `!!document.querySelector('input[type=file]')`,

  async fill(ctx) {
    if (ctx.kind === 'video') await fillVideo(ctx);
    else if (ctx.kind === 'image') await fillImage(ctx);
    else throw new Error(`抖音不支持 kind=${ctx.kind}（只做 video / image）`);
  },

  /** 只有视频通道要等上传完成（图文在 fill 里已经等过）*/
  uploadDoneFor: (kind) => (kind === 'video'
    ? `!document.body.innerText.includes('上传过程中')`
    : null),

  uploadDone: `!document.body.innerText.includes('上传过程中')`,

  progressFor: (kind) => (kind === 'video'
    ? `(()=>{const m=document.body.innerText.match(/上传过程中[^\\n]{0,20}/); return m?m[0]:''})()`
    : null),

  progress: `(()=>{const m=document.body.innerText.match(/上传过程中[^\\n]{0,20}/); return m?m[0]:''})()`,

  /** 发布后回传链接：作品管理页的 React 数据里有作品 ID 和发布时间 */
  links: {
    url: 'https://creator.douyin.com/creator-micro/content/manage',
    // 卡片锚点用 creator-work-card，不是 video-card-info。
    // 实测（2026-12-07，账号有 18 个作品）：卡片类名是
    //   creator-work-card-iYKGor video-card-sfaSzz video-card-v2-AelUxA creator-diagnose-card-sCu88B
    // `[class*=video-card-info]` 一个都匹配不到 —— 而它同时被当作 ready 判据，
    // 所以整条回读会「永远等不到页面就绪」，看起来像平台没作品。
    ready: `document.querySelectorAll('[class*=creator-work-card]').length > 0`,
    async collect(T, p, b, port) {
      const a = await evaluate(T, `(()=>{const out=[];
        // 只取最外层卡片：内层 __main / __body 也带同一个前缀，会重复计数
        const CARD='[class*=creator-work-card]';
        const tops=[...document.querySelectorAll(CARD)].filter(c=>!c.parentElement.closest(CARD));
        for (const c of tops) {
          const k=Object.keys(c).find(k=>k.startsWith('__reactFiber')); let f=c[k];
          for (let i=0;i<30&&f;i++,f=f.return){ const pr=f.memoizedProps; if(!pr) continue;
            const v=Object.values(pr).find(v=>v&&typeof v==='object'&&v.aweme_id&&v.desc!==undefined);
            if(v){ out.push({id:v.aweme_id, title:v.item_title||'', desc:v.desc||'', t:v.publish_time||v.create_time, review:!!(v.status&&v.status.in_reviewing)}); break; } } }
        return out.find(x=>x.title===${JSON.stringify(p.title)} || x.desc.startsWith(${JSON.stringify(p.title)}))||null})()`, port);
      if (!a) return null;
      const sched = a.t * 1000 > Date.now();
      return {
        status: sched ? '定时' : a.review ? '审核中' : '已发布',
        // id 必须回传：调用方（publish-service.syncLinks）用它写「作品 ID」字段。
        // 早先只回 status/url/time，导致 platform_post_id 恒为 null —— 看着发布成功，
        // 台账里却查不到作品号，对账只能靠人眼。
        id: String(a.id),
        url: `https://www.douyin.com/video/${a.id}`,
        time: a.t * 1000,
      };
    },
  },
};

export const DOUYIN = { urlFor: (k) => URLS[k] || URLS.video, URLS, TITLE_VIDEO, TITLE_IMAGE, EDITOR };
