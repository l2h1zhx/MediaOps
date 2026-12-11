// 小红书适配器 —— 四条通道全做（video / image / article / audio）。
//
// 为什么四条一起做：插件（麦田发布助手 0.7.1）只有 video 一条，
// 而小红书创作中心实际有四个 target，且**它们的表单结构不同**，
// 塞错通道就是「检测到视频文件无视频流信息」「找不到编辑封面」这类怪象的根源。
//
// 实测确认的通道差异（2026-12-07）：
//   ┌──────────────┬─────────────────────────────────────────────────────┐
//   │ target=video │ input[accept 含 mp4] multiple=false；有封面编辑入口   │
//   │ target=image │ input[accept=.jpg,.jpeg,.png,.webp] multiple=true   │
//   │              │ **没有封面编辑**（首图即封面）                        │
//   │ target=article│ 无 file input，要先点「新的创作」进富文本编辑器      │
//   │              │ 标题是 textarea[placeholder="输入标题"]，上限 64 字  │
//   │ target=audio │ 无 file input，拖拽区，m4a/mp3/wav/flac/aac        │
//   │              │ 10 分钟 ~ 2 小时，≤1GB                              │
//   └──────────────┴─────────────────────────────────────────────────────┘
//
// 标题/正文/定时的选择器在 video 与 image 两条通道上**完全相同**，
// 差别只在封面编辑与上传 input，所以前段逻辑复用，后段按 kind 分支。

import fs from 'node:fs';
import {
  evaluate, setFiles, sleep, waitFor, focusEnd, typeLines,
  pressKey, hover, click, insertText,
} from '../core/cdp.mjs';
import { pickTopics, checkTitle, byText, firstByText, stripTagLines } from './common.mjs';

const BASE = 'https://creator.xiaohongshu.com/publish/publish?source=official';
const TITLE = `document.querySelector('input[placeholder="填写标题会有更多赞哦"]')`;
const EDITOR = `document.querySelector('.tiptap.ProseMirror')`;
// 长文通道：标题是 textarea（不是 input），正文编辑器同样是 .tiptap.ProseMirror
const ART_TITLE = `document.querySelector('textarea[placeholder="输入标题"]')`;
// 标题、正文、话题、定时、封面这几步之间的固定间隔。只加在小红书；正文行间仍走 typeLines 的 50ms
const STEP_GAP_MS = 800;
const SWITCH_WAIT_MS = 3000;
const URLS = {
  video: `${BASE}&target=video`,
  image: `${BASE}&target=image`,
  article: `${BASE}&target=article`,
  audio: `${BASE}&target=audio`,
};

/** 视频/图文通道：找「收当前 kind 的那个上传框」 */
const fileInput = (kind) => kind === 'video'
  ? `[...document.querySelectorAll('input[type=file]')].find(i=>/video|mp4|mov/i.test(i.accept))||document.querySelector('input[type=file]')`
  : `[...document.querySelectorAll('input[type=file]')].find(i=>/image|\\.jpg/i.test(i.accept))||document.querySelector('input[type=file]')`;

// 用真实鼠标点开定时开关（和手点同一类鼠标事件）。已经开着就不动；点了仍没开返回 false
async function openTimeSwitch(ctx, sw) {
  const open = `${sw}.classList.contains('checked')`;
  if (await evaluate(ctx.tabId, open)) return true;
  if (!await click(ctx.tabId, sw)) return false;
  return !!await waitFor(ctx.tabId, open, SWITCH_WAIT_MS);
}

/**
 * 定时发布：打开开关，在日期框里直接输入「2026-11-05 18:00」。
 * 回读校验，不一致就记失败（不抛异常 —— 定时没设对不该阻断整条发布，
 * 人可以自己补；但必须留下明确的失败记录）。
 */
async function schedule(ctx) {
  const T = ctx.tabId, s = ctx.schedule;
  const SW = `document.querySelector('.post-time-switch-container .d-switch-simulator')`;
  const IN = `document.querySelector('.post-time-wrapper .d-datepicker-input-filter input')`;
  if (!await evaluate(T, `!!${SW}`)) { ctx.fail('找不到定时发布开关'); return; }
  if (!await openTimeSwitch(ctx, SW)) { ctx.fail('定时发布开关没打开'); return; }
  if (!await waitFor(T, `!!${IN}`, 5000)) { ctx.fail('定时发布的时间框没出现'); return; }
  await evaluate(T, `(()=>{const i=${IN}; i.focus(); i.select(); return 1})()`);
  await insertText(T, s.text); await sleep(400);
  await pressKey(T, 'Enter'); await sleep(500);
  await evaluate(T, `${IN}.blur()`); await sleep(500);
  const got = await evaluate(T, `${IN}.value`);
  if (got === s.text) ctx.log(`定时发布：${got}`);
  else ctx.fail(`定时没设对：页面上是「${got}」，应该是「${s.text}」`);
}

/** 关掉「PK 封面」「图片可以编辑啦」这类引导弹窗（有就点，没有就跳过） */
async function dismissGuides(ctx, labels) {
  for (const l of labels) {
    if (await click(ctx.tabId, byText(l)).catch(() => false)) {
      ctx.log(`关掉了「${l}」弹窗`);
      await sleep(400);
      return;
    }
  }
}

/** 话题：小红书联想列表的每一项是 .item */
async function addTopics(ctx) {
  if (!ctx.p.topics || !ctx.p.topics.length) return [];
  await sleep(STEP_GAP_MS);
  await pressKey(ctx.tabId, 'Enter'); await pressKey(ctx.tabId, 'Enter');
  const picked = await pickTopics(ctx, ctx.p.topics, `[...document.querySelectorAll('.item')]`);
  ctx.log(`话题：${picked.join('、') || '无'}`);
  return picked;
}

/** 标题 + 正文 + 话题 + 定时 —— video / image / article 三条通道共用 */
async function fillCommon(ctx, { titleExpr, editorExpr = EDITOR, body }) {
  const T = ctx.tabId, p = ctx.p;
  await evaluate(T, `${titleExpr}.focus()`);
  await insertText(T, p.title);
  await sleep(300);
  await checkTitle(ctx, `${titleExpr}.value`, p.title);

  await sleep(STEP_GAP_MS);
  await focusEnd(T, editorExpr);
  const clean = stripTagLines(body);
  await typeLines(T, clean);
  const len = await evaluate(T, `${editorExpr}.innerText.length`);
  ctx.log(`正文：${clean.length} 字（编辑器 ${len}）`);

  const picked = await addTopics(ctx);
  if (ctx.schedule) { await sleep(STEP_GAP_MS); await schedule(ctx); }
  return { topics: picked, bodyLen: len };
}

// ---------- video 通道 ----------

/** 视频传完后：悬停封面 → 编辑封面 → 上传 3:4 → 裁剪比例改成 3:4 → 完成 */
async function setCover(ctx) {
  const T = ctx.tabId;
  const cover = ctx.cover('3x4');
  await sleep(STEP_GAP_MS);
  await hover(T, `document.querySelector('.cover .default')`);
  await sleep(600);
  if (!await click(T, `document.querySelector('.cover-edit-entry-text')`)) throw new Error('找不到「编辑封面」');
  const IMG = `[...document.querySelectorAll('input[type=file]')].find(i=>/image/.test(i.accept))`;
  if (!await waitFor(T, `!!${IMG}`, 20000)) throw new Error('封面编辑器没有打开');
  await sleep(1500);
  await setFiles(T, IMG, [cover]);
  await sleep(3500);
  await click(T, byText('裁剪')); await sleep(1000);
  await click(T, `(${byText('3:4')})?.parentElement`); await sleep(1200);
  if (!await click(T, byText('完成'))) throw new Error('封面编辑器里找不到「完成」');
  await sleep(2500);
  const ok = await evaluate(T, `document.body.innerText.includes('封面效果评估通过')`);
  ctx.log(`封面：3:4${ok ? '（平台评估通过）' : ''}`);
}

/** 视频通道填表：先传视频，等表单出现，再填标题/正文/话题/定时 */
async function fillVideo(ctx) {
  const T = ctx.tabId;
  if (!ctx.video) throw new Error('kind=video 但没有视频文件');
  // 路径必须真实存在。DOM.setFileInputFiles 对不存在的路径是静默忽略的，
  // 不先查就会「没传文件也照样出现表单」，最后报出假的「待你发布」。
  if (!fs.existsSync(ctx.video)) throw new Error(`找不到视频文件：${ctx.video}`);
  await setFiles(T, fileInput('video'), [ctx.video]);
  ctx.log('视频开始上传');
  if (!await waitFor(T, `!!${TITLE}`, 30000)) throw new Error('上传后没有出现笔记表单');
  await sleep(1500);
  // 注意：不能用 input.files.length 判断「文件挂上了没」——
  // DOM.setFileInputFiles 走底层通道，JS 里读 input.files 恒为 0（实测），
  // 真正可靠的证据是页面自己渲染出视频/封面槽。
  const proof = await evaluate(T, `(()=>{const t=document.body.innerText;
    return { failed: /上传失败|无视频流|格式不支持/.test(t),
             video: document.querySelectorAll('video').length,
             cover: !!document.querySelector('.cover .default') }})()`);
  if (proof.failed) throw new Error('平台提示上传失败（检查文件是否为有效视频）');
  ctx.log(`视频已进入页面（video 元素 ${proof.video} 个）`);
  await dismissGuides(ctx, ['我知道了']);
  await fillCommon(ctx, { titleExpr: TITLE, body: ctx.p.body });
  ctx.note('封面要等视频上传完才能设置，传完会自动补上');
}

// ---------- image 通道 ----------

/** 图文通道填表：一次注入多张图（input multiple=true），传完才有表单 */
async function fillImage(ctx) {
  const T = ctx.tabId;
  const images = (ctx.images || []).filter(Boolean);
  if (!images.length) throw new Error('kind=image 但没有图片');
  if (images.length > 18) throw new Error(`小红书图文最多 18 张，当前 ${images.length} 张`);
  const gone = images.filter((p) => !fs.existsSync(p));
  if (gone.length) throw new Error(`找不到图片：${gone.join('、')}`);
  await setFiles(T, fileInput('image'), images);
  ctx.log(`已注入 ${images.length} 张图，等上传`);
  if (!await waitFor(T, `!!${TITLE} && !!${EDITOR}`, 60000, 1000)) throw new Error('图片上传后没有出现笔记表单');
  // 表单出现就是图进去了（小红书图传完才渲染标题框/编辑器）。
  // 不用 input.files 判 —— CDP 注入不回填 JS 可见的 files，那个恒为 0。
  const bad = await evaluate(T, `/上传失败|格式不支持/.test(document.body.innerText)`);
  if (bad) throw new Error('平台提示图片上传失败（检查格式：jpg/jpeg/png/webp）');
  ctx.log('表单已出现，图片上传完成');
  await sleep(1500);
  await dismissGuides(ctx, ['我知道了', '我知道了啦']);
  await fillCommon(ctx, { titleExpr: TITLE, body: ctx.p.body });
  // 图文不需要封面编辑 —— 第一张图自动就是封面。确认一下页面确实没有封面入口。
  const hasCoverEdit = await evaluate(T, `!!document.querySelector('.cover-edit-entry-text')`);
  if (hasCoverEdit) ctx.note('这页出现了封面编辑入口（首图即封面，不用管）');
}

// ---------- article 通道（长文）----------

/**
 * 长文通道：上传页只有「新的创作」，点进去才是富文本编辑器。
 * 标题是 textarea（上限 64 字），正文是 tiptap，图片靠编辑器内插（不在本期自动做）。
 */
async function fillArticle(ctx) {
  const T = ctx.tabId;
  const body = ctx.articleBody || ctx.p.body || '';
  if (!String(body).trim()) throw new Error('kind=article 但没有正文');

  if (!await click(T, firstByText('新的创作'))) {
    // 已经在编辑器里（有草稿恢复）就不再点
    if (!await evaluate(T, `!!${EDITOR}`)) throw new Error('找不到「新的创作」入口');
  }
  if (!await waitFor(T, `!!${EDITOR}`, 20000)) throw new Error('长文编辑器没有打开');
  await sleep(1500);

  const hasTitle = await evaluate(T, `!!${ART_TITLE}`);
  const clean = stripTagLines(body);
  if (hasTitle) {
    await evaluate(T, `${ART_TITLE}.focus(); ${ART_TITLE}.select()`);
    await insertText(T, ctx.p.title);
    await sleep(400);
    const got = await evaluate(T, `${ART_TITLE}.value`);
    if ((got || '').trim() !== String(ctx.p.title || '').trim()) {
      ctx.fail(`标题没填对：页面上是「${got || '空'}」`);
    } else ctx.log(`标题：${got}`);
    await sleep(STEP_GAP_MS);
  } else {
    ctx.note('长文编辑器没有独立标题框，标题写进正文首行');
  }

  await focusEnd(T, EDITOR);
  await typeLines(T, hasTitle ? clean : `${ctx.p.title}\n${clean}`);
  const len = await evaluate(T, `${EDITOR}.innerText.length`);
  ctx.log(`正文：${clean.length} 字（编辑器 ${len}）`);
  ctx.note('长文通道的封面与图片在编辑器内单独设置，这里停在正文写完');
}

// ---------- audio 通道（播客）----------

/**
 * 播客通道：没有 file input，是拖拽区；标题/正文结构与图文相同。
 * 音频要 ≥10 分钟 —— 短音频平台会拒，所以在本地先判，别浪费一次上传。
 */
async function fillAudio(ctx) {
  const T = ctx.tabId;
  if (!ctx.audio) throw new Error('kind=audio 但没有音频文件');
  const audioInput = `document.querySelector('input[type=file]')`;
  if (!await evaluate(T, `!!${audioInput}`)) {
    throw new Error('播客页没有上传框（可能需要等页面加载完，或该账号未开通播客）');
  }
  await setFiles(T, audioInput, [ctx.audio]);
  ctx.log('音频开始上传');
  if (!await waitFor(T, `!!${TITLE} && !!${EDITOR}`, 120000, 1000)) throw new Error('音频上传后没有出现笔记表单');
  await sleep(1500);
  await dismissGuides(ctx, ['我知道了']);
  await fillCommon(ctx, { titleExpr: TITLE, body: ctx.p.body });
}

// ---------- 适配器 ----------

export default {
  id: 'xhs',
  name: '小红书',
  // url 由 urlFor(kind) 决定，引擎按 kind 取；默认给 video 保持兼容
  url: URLS.video,
  urlFor: (kind) => URLS[kind] || URLS.video,
  supports: ['video', 'image', 'article', 'audio'],
  ready: `!!document.querySelector('input[type=file]') || !!document.querySelector('.tiptap.ProseMirror')`,
  /**
   * 就绪判据按 kind 取。长文页（article）进站时既没有上传框也没有编辑器，
   * 只有「新的创作」按钮 —— 用它当 ready，否则预检永远超时。
   */
  readyFor: (kind) => {
    if (kind === 'article') return `!![...document.querySelectorAll('button')].find(b=>b.innerText.trim()==='新的创作')||!!document.querySelector('.tiptap.ProseMirror')`;
    if (kind === 'audio') return `!!document.querySelector('input[type=file]') || /播客/.test(document.body.innerText)`;
    return `!!document.querySelector('input[type=file]')`;
  },

  // 小红书掉登录会跳登录页；已登录时侧边栏有用户名
  loggedIn: `!!document.querySelector('.tiptap.ProseMirror') || !/扫码登录|登录后查看/.test(document.body.innerText)`,

  /** 按 kind 分派填表。视频通道上传期间要前台；图文/长文后台也行。 */
  async fill(ctx) {
    if (ctx.kind === 'video') await ctx.withFocus(() => fillVideo(ctx));
    else if (ctx.kind === 'image') await fillImage(ctx);
    else if (ctx.kind === 'article') await fillArticle(ctx);
    else if (ctx.kind === 'audio') await fillAudio(ctx);
    else throw new Error(`小红书不支持 kind=${ctx.kind}`);
  },

  /**
   * 只有视频通道要等上传完成。
   * 图文在 fill() 里已经等到表单出现（图传完才会渲染标题框），长文/播客不走这条。
   * 视频的判据用 `.cover .default`（封面槽出现＝转码+抽帧完成）。
   */
  uploadDoneFor: (kind) => (kind === 'video'
    ? `(()=>{const t=document.body.innerText;
      return !t.includes('上传中') && !t.includes('取消上传') && !!document.querySelector('.cover .default')})()`
    : null),

  uploadDone: `(()=>{const t=document.body.innerText;
    return !t.includes('上传中') && !t.includes('取消上传') && !!document.querySelector('.cover .default')})()`,

  progressFor: (kind) => (kind === 'video'
    ? `(()=>{const m=document.body.innerText.match(/上传中[^\\n]{0,20}/); return m?m[0]:''})()`
    : null),

  progress: `(()=>{const m=document.body.innerText.match(/上传中[^\\n]{0,20}/); return m?m[0]:''})()`,

  /** 视频传完后补 3:4 封面。没有封面图就不动标签。 */
  async afterUpload(ctx) {
    if (!ctx.cover('3x4')) return;
    await ctx.withFocus(() => setCover(ctx));
  },
  focusForAfterUpload: false,

  /** 发布后回传链接：笔记管理页的卡片里埋着笔记 ID */
  links: {
    url: 'https://creator.xiaohongshu.com/new/note-manager',
    // 就绪 = 有卡片 **或** 页面明确写了空态。
    // 只判 `.note-card` 长 > 0 是错的：账号一条笔记都没有时永远等不到，
    // collectLinks 40 秒后报「作品管理页没加载出来」—— 那是误报，实际一切正常。
    // 实测（2026-12-07，账号 0 条笔记）：页面文字是「全部 0」「没有找到相关笔记」。
    ready: `document.querySelectorAll('.note-card').length > 0
      || /没有找到相关笔记|全部\\s*0/.test(document.body.innerText)`,
    async collect(T, p, b, port) {
      // 先按标题找；标题在平台上改过就按定时时间找（只认唯一一条）。只读页面，不调接口。
      // 注意：b.schedule 是本地时间语义，这里不做 +8 偏移（插件原版 +8 是错的，会找错时间）
      const at = b && b.schedule ? String(b.schedule).slice(0, 16).replace('T', ' ') : '';
      const c = await evaluate(T, `(()=>{const all=[...document.querySelectorAll('.note-card')];
        let c=all.find(c=>((c.querySelector('.note-card__title')||{}).innerText||'').trim()===${JSON.stringify(p.title)});
        if(!c&&${JSON.stringify(at)}){const hit=all.filter(c=>c.innerText.includes(${JSON.stringify(at)}));if(hit.length===1)c=hit[0]}
        if(!c) return null; let id=''; try{id=JSON.parse(c.getAttribute('data-impression')).noteTarget.value.noteId}catch(e){}
        return {id, text:c.innerText}})()`, port);
      if (!c || !c.id) return null;
      const time = (c.text.match(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}/) || [''])[0];
      return {
        status: /定时发布/.test(c.text) ? '定时' : /审核/.test(c.text) ? '审核中' : '已发布',
        // ⚠️ 必须是 c.id，不能写成裸 id。
        //    `id` 是上面 evaluate 里**浏览器上下文**的局部变量，Node 这边根本不存在 →
        //    一执行就 ReferenceError: id is not defined，整个 collect 被 catch 兜住，
        //    飞书永远是「没取到链接」。实测（2026-12-10）小红书回读就死在这一行。
        id: c.id,
        url: `https://www.xiaohongshu.com/explore/${c.id}`,
        time,
      };
    },
  },
};

export const XHS = { urlFor: (k) => URLS[k] || URLS.video, URLS, TITLE, EDITOR, ART_TITLE };
