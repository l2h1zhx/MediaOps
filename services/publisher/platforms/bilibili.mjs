// B 站适配器 —— 只有 video 一条通道（专栏/动态不做，同理由插件或其他通道兜）。
//
// 搬运自插件 lib/platforms/bilibili.js，接口对齐新的 native 底座。
// 实测确认（2026-12-07，账号已登录）：
//   · 上传框  .bcc-upload-wrapper input[type=file]
//   · 标题    input[placeholder="请输入稿件标题"]，上限 80
//   · 标签    input[placeholder="按回车键Enter创建标签"]，已选的读 .tag-pre-wrp .label-item-v2-content
//   · 简介    Quill，必须走 .ql-container.__quill.setText()，模拟输入会被吞
//   · 封面    弹窗里的 input[accept*=image/png]；**要渲染画布，后台标签页做不成**，必须 withFocus
//   · 分区    .video-human-type 下拉，默认给「人工智能」，p.category 可覆盖
//   · 定时    .time-container 日历点选（不是输入框），时区要确认是 UTC+08:00
//   · 上传完成 正文出现「上传完成」
//
// 与插件原版的差异（都是本轮定的约束）：
//   1. 传文件前先 fs.existsSync —— DOM.setFileInputFiles 对不存在的路径静默忽略，
//      不先查就会「没传上去也出现表单」，最后报出假的「待你发布」
//   2. 不用 input.files.length 判断文件是否挂上（CDP 注入不回填 JS 可见的 files，恒为 0）

import fs from 'node:fs';
import {
  evaluate, setFiles, insertText, pressKey, sleep, waitFor, setValue, click, fire,
} from '../core/cdp.mjs';
import { checkTitle, byText } from './common.mjs';

const UPLOAD_URL = 'https://member.bilibili.com/platform/upload/video/frame';

const UPLOAD_INPUT = `document.querySelector('.bcc-upload-wrapper input[type=file]')`;
const TITLE = `document.querySelector('input[placeholder="请输入稿件标题"]')`;
const TAG_INPUT = `document.querySelector('input[placeholder="按回车键Enter创建标签"]')`;
const TAGS = `[...document.querySelectorAll('.tag-pre-wrp .label-item-v2-content')].map(e=>e.innerText.trim())`;

// 主封面槽里放的是**我上传的**那张图，不是系统推荐的那几张
//
// ⚠️ 两条实测结论（2026-12-07），原插件的判据两条都踩中：
//
//   1. 原判据「.cover-empty 不在了就是设好了」是错的。新投稿页默认就带 5 张系统
//      推荐封面，`.cover-empty` 从一开始就不存在 → 判据恒为 true，封面整段失败
//      也会记一条「封面：4:3」的成功日志，实际发出去的是平台推荐的随机图。
//
//   2. 封面图不在 `<img>` 里，是 `.cover-img` 的 CSS background-image。
//      只查 img 会永远拿不到图（实测 imgSrcs 为空，bgUrls 有一条）。
//
// 区分办法：用户上传的封面落在 bfs/archive/ 桶，系统推荐落在 bfs/creative/ 桶。
const COVER_SET = `(()=>{
  const m = document.querySelector('.cover-module-main');
  if (!m) return false;
  const urls = [
    ...[...m.querySelectorAll('img')].map(i => i.src || ''),
    ...[...m.querySelectorAll('*')].map(e => {
      const s = getComputedStyle(e).backgroundImage;
      return s && s !== 'none' ? s : '';
    }),
  ].filter(Boolean);
  return urls.some(s => /bfs\\/archive\\//.test(s)) && !urls.some(s => /bfs\\/creative\\//.test(s));
})()`;
const IMG_INPUT = `[...document.querySelectorAll('input[type=file]')].find(i=>/image\\/png/.test(i.accept))`;
// 关掉封面弹窗。同样不能用「封面制作」文字定位 —— 标题不在弹窗容器里。
// 直接点 .bcc-dialog 右上角的关闭按钮，找不到就退回「取消」按钮。
const CLOSE_MODAL = `(()=>{
  const dlg = document.querySelector('.bcc-dialog__body');
  if (!dlg) return 'no-dialog';
  const wrap = dlg.closest('.bcc-dialog') || dlg.parentElement;
  const x = wrap && wrap.querySelector('[class*=close]');
  if (x) { x.click(); return 'x' }
  const cancel = [...dlg.querySelectorAll('button,[class*=btn]')].find(e => (e.innerText||'').trim() === '取消');
  if (cancel) { cancel.click(); return 'cancel' }
  return 'not-found';
})()`;

const STEP_GAP_MS = 800;

/**
 * 封面：点开「封面制作」→ 勾同步 → 上传 4:3 → 完成。后台做不成，调用方要包 withFocus。
 *
 * ⚠️ 开弹窗必须用真实鼠标点击（cdp.click），不能用 el.click()。
 * 实测（2026-12-07）：`.cover-slot` 对合成 click() 完全无反应 —— 弹窗不出现、
 * 不报错、DOM 也不变；而 `IMG_INPUT` 的等待会因为**别的 input 恰好匹配**而不超时，
 * 整段封面逻辑就这样被静默跳过，最后还报「封面：4:3」的成功日志。
 * 这是本项目踩到的第三种「假成功」，比文件缺失更隐蔽。
 */
async function setCover(ctx, file) {
  const T = ctx.tabId;
  // 开合判据只看结构：弹窗真正的容器是 .cover-editor-panel（在 .bcc-dialog__body 里），
  // **标题「封面制作」不在这个容器内**（实测：往上追 8 层才到 .bcc-dialog__body，
  // 文本只有「两个比例的封面都会被展示给观众…」）。按文字找会永远判定「没打开」。
  const OPEN = `!!document.querySelector('.cover-editor-panel .cover-editor-panel-select')`;
  if (!await evaluate(T, OPEN)) {
    await click(T, `document.querySelector('.cover-module-main .cover-slot, .cover-module-main .cover-empty, .cover-module-main .cover')`);
    if (!await waitFor(T, OPEN, 15000, 500)) throw new Error('封面弹窗没有打开（点了 .cover-slot 没反应）');
  }
  if (!await waitFor(T, `!!${IMG_INPUT}`, 15000)) throw new Error('封面弹窗里没有 png 上传框');
  await sleep(1000);
  // 「双比例同步改动」勾上，一次上传两张封面都齐。
  // ⚠️ 判断「是否已勾上」只能看 input.checked / bcc-checkbox-checked 类 ——
  // B站这套 UI 库的 input.value 恒为字符串 "false"（`<span class="bcc-checkbox-label">false</span>`），
  // 拿 value 判断会在已勾上时误认为没勾，再点一下反而把它取消掉。
  const SYNCED = `(()=>{const i=document.querySelector('.operation .sync input[type=checkbox]');
    return !!i && i.checked})()`;
  if (!await evaluate(T, SYNCED)) {
    await click(T, `document.querySelector('.operation .sync label.sync-checkbox')`);
    await sleep(600);
    if (!await evaluate(T, SYNCED)) ctx.note('「双比例同步改动」没勾上，4:3 与 16:9 封面可能不一致');
  }
  await setFiles(T, IMG_INPUT, [file]);
  await sleep(4500);
  if (!await click(T, byText('完成'))) throw new Error('封面弹窗里找不到「完成」');
  await sleep(2500);
}

/** 定时发布：开开关 → 日历翻到目标月 → 点日期 → 时间面板点小时、分钟 */
async function schedule(ctx) {
  const T = ctx.tabId, s = ctx.schedule;
  const TC = '.time-container';
  const on = await evaluate(T, `(()=>{const w=document.querySelector('${TC} .switch-container');
    if(!w) return false;
    if(!w.classList.contains('switch-container-active')) w.click();
    return true})()`);
  if (!on) { ctx.fail('找不到定时发布的开关'); return; }
  if (!await waitFor(T, `!!document.querySelector('${TC} .date-picker-date')`, 5000)) { ctx.fail('定时发布的开关没打开'); return; }

  const tz = await evaluate(T, `(document.querySelector('${TC} .bcc-select-input-inner')||{}).value||''`);
  if (!/UTC\+08:00/.test(tz)) ctx.note(`B 站定时的时区是「${tz}」，不是北京时间，请检查`);

  await fire(T, `document.querySelector('${TC} .date-picker-date')`); await sleep(500);
  const want = `${s.y}年${s.m}月`;
  for (let i = 0; i < 3; i++) {
    const title = await evaluate(T, `(document.querySelector('${TC} .date-picker-nav-title')||{}).textContent||''`);
    if (title.trim() === want) break;
    await fire(T, `document.querySelector('${TC} .next-btn-day')`); await sleep(400);
  }
  await fire(T, `[...document.querySelectorAll('${TC} .date-wrp .date-item, ${TC} .date-wrp .date-item-selected')].find(e=>e.textContent.trim()==='${s.d}')`);
  await sleep(500);

  await fire(T, `document.querySelector('${TC} .date-picker-timer')`); await sleep(500);
  const col = (i, v) => `[...(document.querySelectorAll('${TC} .time-picker-panel-select-wrp')[${i}]||{children:[]}).children].find(e=>e.textContent.trim()==='${String(v).padStart(2, '0')}')`;
  await fire(T, col(0, s.hh)); await sleep(400);
  await fire(T, col(1, s.mm)); await sleep(400);
  await fire(T, `document.querySelector('${TC} .date-picker-timer')`); await sleep(400);   // 收起时间面板

  const got = await evaluate(T, `[...document.querySelectorAll('${TC} .date-show')].map(e=>e.textContent.trim()).join(' ')`);
  if (got === s.text) ctx.log(`定时发布：${got}`);
  else ctx.fail(`定时没设对：页面上是「${got}」，应该是「${s.text}」`);
}

export default {
  id: 'bilibili',
  name: 'B 站',
  url: UPLOAD_URL,
  supports: ['video'],
  ready: `!!${UPLOAD_INPUT}`,
  // 掉登录会跳 passport；已登录时上传页有「稿件」字样
  loggedIn: `!/passport|登录后投稿|请先登录/.test(document.body.innerText)`,

  async fill(ctx) {
    const T = ctx.tabId, p = ctx.p;
    if (!ctx.video) throw new Error('kind=video 但没有视频文件');
    if (!fs.existsSync(ctx.video)) throw new Error(`找不到视频文件：${ctx.video}`);

    await setFiles(T, UPLOAD_INPUT, [ctx.video]);
    ctx.log('视频开始上传');
    if (!await waitFor(T, `!!${TITLE}`, 60000, 1000)) throw new Error('上传后没有出现稿件表单');
    await sleep(1500);

    // 平台自己报错就立刻抛，别在错页面上继续填出一份「看起来填好了」的表单
    const bad = await evaluate(T, `/上传失败|无视频流|格式不支持|视频格式错误/.test(document.body.innerText)`);
    if (bad) throw new Error('平台提示上传失败（检查文件是否为有效视频）');

    // 封面：B 站封面编辑器要渲染画布，后台标签页做不成 —— 切前台做，失败重试一次，最后回读确认
    const cover = ctx.cover('4x3');
    if (cover) {
      await ctx.withFocus(async () => {
        for (let attempt = 1; attempt <= 2; attempt++) {
          try { await setCover(ctx, cover); } catch (e) {
            if (attempt === 2) throw e;
            await evaluate(T, CLOSE_MODAL); await sleep(800); continue;
          }
          if (await evaluate(T, COVER_SET)) { ctx.log('封面：4:3（16:9 同步）'); return; }
          await evaluate(T, CLOSE_MODAL); await sleep(800);
        }
        ctx.fail('封面没设上，请手动上传 4:3 封面');
      });
    }

    await setValue(T, TITLE, p.title);
    await sleep(400);
    await checkTitle(ctx, `${TITLE}.value`, p.title);

    // 简介走 Quill 实例：模拟键盘输入会被编辑器吞掉，只有 setText 生效
    const desc = p.desc || '';
    if (String(desc).trim()) {
      const n = await evaluate(T, `(()=>{
        const ed=[...document.querySelectorAll('.ql-editor')].find(e=>(e.dataset.placeholder||'').startsWith('填写更全面'));
        const q=ed && ed.closest('.ql-container') && ed.closest('.ql-container').__quill;
        if(!q) return null; q.setText(${JSON.stringify(desc)}); return ed.innerText.length})()`);
      if (n == null) ctx.fail('简介编辑器没找到（Quill），简介没有填');
      else ctx.log(`简介：${desc.length} 字（编辑器 ${n}）`);
    }

    // 标签：先删掉系统自动生成的，再逐个输入；被拒收的（和活动标签冲突等）跳过并记录
    for (let i = 0; i < 12; i++) {
      const n = await evaluate(T, `(()=>{const c=document.querySelector('.tag-pre-wrp .label-item-v2-container svg.close');
        if(!c) return 0; c.dispatchEvent(new MouseEvent('click',{bubbles:true})); return 1})()`);
      if (!n) break; await sleep(300);
    }
    const skipped = [];
    for (const t of p.tags || []) {
      const before = (await evaluate(T, TAGS)).length;
      await evaluate(T, `${TAG_INPUT}.focus()`);
      await insertText(T, t); await sleep(500);
      await pressKey(T, 'Enter'); await sleep(900);
      const after = await evaluate(T, TAGS);
      if (after.length <= before) { skipped.push(t); await setValue(T, TAG_INPUT, ''); }
    }
    const gotTags = await evaluate(T, TAGS);
    ctx.log(`标签：${gotTags.join('、') || '无'}`);
    if (skipped.length) ctx.note(`B 站拒收、已跳过的标签：${skipped.join('、')}`);

    // 分区：固定「人工智能」，publish.json 可用 p.category 覆盖
    const cat = p.category || '人工智能';
    const CUR = `(document.querySelector('.video-human-type .select-item-cont')?.innerText||'').trim()`;
    if (await evaluate(T, CUR) !== cat) {
      await evaluate(T, `document.querySelector('.video-human-type .select-controller')?.click()`); await sleep(800);
      const picked = await evaluate(T, `(()=>{const e=[...document.querySelectorAll('.video-human-type .item-cont-main')]
        .find(x=>x.innerText.trim()===${JSON.stringify(cat)}); if(!e) return false; e.click(); return true})()`);
      await sleep(800);
      if (!picked) ctx.note(`分区列表里没找到「${cat}」，分区请手动选`);
    }
    const gotCat = await evaluate(T, CUR);
    if (gotCat === cat) ctx.log(`分区：${cat}`);
    else ctx.note(`分区现在是「${gotCat || '空'}」，目标是「${cat}」，请在页面上确认`);

    if (ctx.schedule) { await sleep(STEP_GAP_MS); await schedule(ctx); }
    ctx.note('还需要你在页面上选「创作声明」（必填），然后点发布');
  },

  uploadDone: `document.body.innerText.includes('上传完成')`,
  progress: `(()=>{const m=document.body.innerText.match(/上传中[^\\n]{0,20}/); return m?m[0]:''})()`,

  // 发布后回传链接：稿件管理页的接口能直接拿到 BV 号、状态和定时时间
  links: {
    url: 'https://member.bilibili.com/platform/upload-manager/article',
    ready: `location.hostname === 'member.bilibili.com' && document.readyState === 'complete'`,
    async collect(T, p) {
      const list = await evaluate(T, `fetch('/x/web/archives?status=is_pubing%2Cpubed%2Cnot_pubed&pn=1&ps=30&coop=1',{credentials:'include'})
        .then(r=>r.json()).then(d=>(d.data&&d.data.arc_audits||[]).map(a=>a.Archive))`);
      const a = (list || []).find((x) => x.title === p.title);
      if (!a) return null;
      const sched = a.dtime && a.dtime * 1000 > Date.now();
      return {
        status: sched ? '定时' : (a.state === 0 ? '已发布' : a.state_desc),
        id: a.bvid, // BV 号，用于写回「作品 ID」字段
        url: `https://www.bilibili.com/video/${a.bvid}`,
        time: (sched ? a.dtime : a.ptime) * 1000,
      };
    },
  },
};

export const BILIBILI = { url: UPLOAD_URL, TITLE, TAG_INPUT, TAGS, COVER_SET, IMG_INPUT };
