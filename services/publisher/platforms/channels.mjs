// 视频号适配器 —— 只有 video 一条通道。
//
// 搬运自插件 lib/platforms/channels.js。它和别的平台最大的不同：
// **整个表单在 wujie 微前端的 Shadow DOM 里**，所有选择器都要先
// `document.querySelector('wujie-app').shadowRoot` 再查。
// 所以本文件里的表达式全部以 `R.` 开头，不能直接用 document.querySelector。
//
// 实测确认（2026-12-07，账号已登录登录）：
//   · 上传框  R.querySelector('input[type=file][accept^=video]')（accept=video/mp4,video/x-m4v,video/*，multiple=true）
//   · 短标题  R.querySelector('input[placeholder="填写短标题有机会获得更多流量"]')  6~16 字
//   · 描述    R.querySelector('.input-editor')
//   · 定时    R.querySelector('.post-time-wrap')，日历点选（weui-desktop-picker）
//   · 封面    R.querySelector('.vertical-cover-wrap') 个人主页卡 3:4
//              R.querySelector('.horizon-cover-wrap') 分享卡 4:3
//              （这两块只在视频传完之后才渲染，上传前查不到是正常的）
//
// 与插件原版的差异（本轮定的约束）：
//   1. 传文件前先 fs.existsSync —— DOM.setFileInputFiles 对不存在的路径静默忽略
//   2. 封面设置失败记失败，不记成功日志
//   3. 短标题为空时不再静默填 undefined（视频号的短标题是必填，6~16 字）

import fs from 'node:fs';
import {
  evaluate, setFiles, sleep, waitFor, insertText, focusEnd, typeLines, pressKey, click,
} from '../core/cdp.mjs';
import { checkTitle, byText } from './common.mjs';

const UPLOAD_URL = 'https://channels.weixin.qq.com/platform/post/create';

// 视频号助手的表单在 wujie 微前端的 Shadow DOM 里
const R = `document.querySelector('wujie-app').shadowRoot`;
const VIDEO_INPUT = `${R}.querySelector('input[type=file][accept^=video]')`;
const SHORT = `${R}.querySelector('input[placeholder="填写短标题有机会获得更多流量"]')`;
const EDITOR = `${R}.querySelector('.input-editor')`;
const IMG = `[...${R}.querySelectorAll('input[type=file]')].find(i=>/image/.test(i.accept))`;

/**
 * 定时发表：选「定时」→ 点开日期框 → 日历里点日期（跨月翻页）→ 时、分两列各点一下。
 * 这里是日历点选，不是输入框直接填 —— 视频号的 picker 是 weui 那套，塞字符串进去不认。
 */
async function schedule(ctx) {
  const T = ctx.tabId, s = ctx.schedule;
  const W = `${R}.querySelector('.post-time-wrap')`;
  const INPUTS = `[...${W}.querySelectorAll('input[type=text]')].map(i=>i.value)`;

  const ok = await evaluate(T, `(()=>{const w=${W}; if(!w) return false;
    const l=[...w.querySelectorAll('label')].find(l=>l.textContent.trim()==='定时');
    if(!l) return false; l.click(); return true})()`);
  if (!ok) { ctx.fail('找不到「定时」这个选项'); return; }
  if (!await waitFor(T, `!!${W}.querySelector('input[placeholder="请选择发表时间"]')`, 5000)) {
    ctx.fail('找不到定时发表的时间框'); return;
  }

  await evaluate(T, `${W}.querySelector('input[placeholder="请选择发表时间"]').focus()`);
  await click(T, `${W}.querySelector('input[placeholder="请选择发表时间"]')`);
  await sleep(600);

  // 日历翻到目标月份，最多翻 3 次
  const want = `${s.y}年${s.m}月`;
  for (let i = 0; i < 3; i++) {
    const title = await evaluate(T, `[...${W}.querySelectorAll('.weui-desktop-picker__panel__label')].map(e=>e.textContent.trim()).join('')`);
    if (title === want) break;
    await click(T, `${W}.querySelector('.weui-desktop-picker__panel__hd .weui-desktop-btn__icon__right')`);
    await sleep(400);
  }
  const dayOk = await evaluate(T, `(()=>{const a=[...${W}.querySelectorAll('.weui-desktop-picker__table a')]
    .find(a=>a.textContent.trim()==='${s.d}' && !/faded|disabled/.test(a.className));
    if(!a) return false; a.click(); return true})()`);
  if (!dayOk) { ctx.fail(`日历里点不到 ${s.d} 号`); return; }
  await sleep(500);

  await click(T, `${W}.querySelector('input[placeholder="请选择时间"]')`);
  await sleep(500);
  const pick = (cls, v) => `(()=>{const e=[...${W}.querySelectorAll('.weui-desktop-picker__time__${cls} li')]
    .find(l=>l.textContent.trim()==='${String(v).padStart(2, '0')}');
    if(!e) return false; e.click(); return true})()`;
  await evaluate(T, pick('hour', s.hh)); await sleep(300);
  await evaluate(T, pick('minute', s.mm)); await sleep(500);
  await click(T, `${W}.querySelector('.label')`); await sleep(300);   // 点别处收起面板

  const got = (await evaluate(T, INPUTS))[0];
  if (got === s.text) ctx.log(`定时发表：${got}`);
  else ctx.fail(`定时没设对：页面上是「${got}」，应该是「${s.text}」`);
}

export default {
  id: 'channels',
  name: '视频号',
  url: UPLOAD_URL,
  supports: ['video'],
  ready: `!!(document.querySelector('wujie-app')?.shadowRoot?.querySelector('input[type=file][accept^=video]'))`,
  // 掉登录会跳 login.html；已登录时 Shadow DOM 里有上传框和「短标题」
  loggedIn: `!!document.querySelector('wujie-app')?.shadowRoot?.querySelector('.input-editor')`,

  async fill(ctx) {
    const T = ctx.tabId, p = ctx.p;
    if (!ctx.video) throw new Error('kind=video 但没有视频文件');
    if (!fs.existsSync(ctx.video)) throw new Error(`找不到视频文件：${ctx.video}`);

    await setFiles(T, VIDEO_INPUT, [ctx.video]);
    ctx.log('视频开始上传');
    if (!await waitFor(T, `!!${SHORT} && !!${EDITOR}`, 60000, 1000)) throw new Error('上传后没有出现表单');
    await sleep(1500);

    const bad = await evaluate(T, `/上传失败|格式不支持|视频解析失败/.test(${R}.textContent)`);
    if (bad) throw new Error('平台提示上传失败（检查文件是否为有效视频）');

    // 短标题：视频号的必填项，6~16 字。为空时直接报错，不要静默填个 undefined 进去
    const short = p.shortTitle || '';
    if (!String(short).trim()) throw new Error('视频号缺 shortTitle（短标题必填，6~16 字）');
    await evaluate(T, `${SHORT}.focus()`);
    await insertText(T, short);
    await sleep(400);
    await checkTitle(ctx, `${SHORT}.value`, short, '短标题');

    await focusEnd(T, EDITOR);
    await typeLines(T, p.body || '');
    // 话题直接输入「#话题 」就会高亮，不用走联想列表（这点和别的平台不同）
    if (p.topics && p.topics.length) {
      await pressKey(T, 'Enter');
      for (const t of p.topics) { await insertText(T, '#' + t + ' '); await sleep(400); }
      const got = await evaluate(T, `[...${EDITOR}.querySelectorAll('.topic, [class*=topic]')].map(e=>e.innerText.trim())`);
      ctx.log(`话题：${got.join(' ') || '（页面未识别为话题）'}`);
    }
    ctx.log(`描述：${(p.body || '').length} 字`);

    if (ctx.schedule) await schedule(ctx);
    ctx.note('封面要等视频上传完才能设置，传完会自动补上');
  },

  uploadDone: `!${R}.textContent.includes('取消上传')`,
  progress: `(()=>{const m=${R}.textContent.match(/上传中[^\\n]{0,20}/); return m?m[0]:''})()`,

  /**
   * 视频传完后设封面。
   *
   * ⚠️ 插件原版假定有两个独立槽位（.vertical-cover-wrap 3:4 / .horizon-cover-wrap 4:3），
   * 实测（2026-12-07 已登录）**不成立**：现在的视频号只有一个封面槽，
   * 文案是「个人主页和分享卡片(3:4)」，类名 `.vertical-cover-wrap`；
   * `.horizon-cover-wrap` 在整棵树里根本不存在（`.video-cover-wrap` 存在但不可见）。
   * 所以按原版逻辑跑，3:4 设完之后必然在 4:3 上抛「找不到编辑」，
   * 一次成功的发布被自己的过时假设判成失败。
   *
   * 现在的做法：优先用 3:4（一个槽就是它），没有 3:4 才退 4:3；
   * 如果哪天平台真的又拆出 horizon 槽，块存在就顺带设一次，不存在就跳过，不报错。
   */
  async afterUpload(ctx) {
    const T = ctx.tabId;
    const set = async (wrap, file, label) => {
      const btn = `${R}.querySelector('${wrap} .edit-btn')`;
      if (!await click(T, btn)) throw new Error(`找不到${label}的「编辑」`);
      await sleep(1500);
      // 可能会先问「使用此素材作为封面？」，点「直接编辑」跳过
      await click(T, byText('直接编辑', R)).catch(() => false);
      if (!await waitFor(T, `!!${IMG}`, 15000)) throw new Error(`${label}编辑框没有打开`);
      await sleep(800);
      await setFiles(T, IMG, [file]);
      await sleep(3500);
      if (!await click(T, byText('确认', R))) throw new Error(`${label}编辑框里找不到「确认」`);
      await sleep(2000);
      ctx.log(`${label}：已设置`);
    };

    const v = ctx.cover('3x4') || ctx.cover('4x3');
    if (!v) { ctx.note('没有 3:4 / 4:3 封面图，封面留空'); return; }

    // 主槽就是 `.vertical-cover-wrap`（名字带 vertical，但它同时管个人主页和分享卡片）
    const hasVertical = await evaluate(T, `!!${R}.querySelector('.vertical-cover-wrap')`);
    if (!hasVertical) { ctx.fail('找不到封面槽 .vertical-cover-wrap'); return; }
    try { await set('.vertical-cover-wrap', v, '封面（个人主页+分享卡片 3:4）'); }
    catch (e) { ctx.fail(e.message); return; }

    // 分享卡片槽：现在没有，将来平台再拆出来时才设
    if (ctx.cover('4x3') && await evaluate(T, `!!${R}.querySelector('.horizon-cover-wrap .edit-btn')`)) {
      try { await set('.horizon-cover-wrap', ctx.cover('4x3'), '分享卡片 4:3'); }
      catch (e) { ctx.note(`分享卡片封面没设上：${e.message}`); }
    }
  },

  // 发布后回传状态：视频号作品没有网页链接，只记状态和时间
  links: {
    url: 'https://channels.weixin.qq.com/platform/post/list',
    // 就绪 = 有卡片 **或** 空态。
    // 只判 `.post-feed-item` 是错的：账号没作品时永远等不到，40 秒后误报
    // 「作品管理页没加载出来」。实测（2026-12-07，0 个作品）Shadow DOM 里写的是
    // 「视频 (0)」「合集 (0)」。注意要走 innerText —— `textContent` 会把 <style>
    // 也算进去（实测 291 万字符，正则随便就误命中）。
    ready: `(()=>{const R=document.querySelector('wujie-app')?.shadowRoot; if(!R) return false;
      if (R.querySelector('.post-feed-item')) return true;
      return /视频\\s*\\(\\s*0\\s*\\)|合集\\s*\\(\\s*0\\s*\\)|暂无/.test(R.innerText||R.textContent||'')})()`,
    async collect(T, p) {
      const first = String(p.body || p.shortTitle || '').split('\n')[0].trim();
      if (!first) return null;
      const text = await evaluate(T, `(()=>{const R=${R};
        const c=[...R.querySelectorAll('.post-feed-item')].find(c=>c.innerText.trim().startsWith(${JSON.stringify(first)}));
        return c?c.innerText:null})()`);
      if (!text) return null;
      const m = text.match(/将于\s*(\d{4}年\d{2}月\d{2}日\s*\d{2}:\d{2})/) || text.match(/(\d{4}年\d{2}月\d{2}日\s*\d{2}:\d{2})/);
      return {
        status: /将于/.test(text) ? '定时' : '已发布',
        // 视频号作品没有网页链接，也没有稳定可取的对外 ID（页面只有描述和时间）。
        // id 留空是**事实**，不是漏写：调用方看到空 id 就不写「作品 ID」字段。
        id: '',
        url: '',
        time: m ? m[1] : '',
        note: '视频号作品没有网页链接',
      };
    },
  },
};

export const CHANNELS = { url: UPLOAD_URL, R, SHORT, EDITOR, VIDEO_INPUT };
