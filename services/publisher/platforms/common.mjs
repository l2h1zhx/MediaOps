// 平台适配器共用的小工具。
//
// 对应插件 lib/platforms/common.js，差别只在依赖来源：
// 插件 import '../cdp.js'，这里 import '../core/cdp.mjs'。逻辑逐行对齐 ——
// 这些步骤的时序（等联想列表 8×500ms、行间 50ms 回车）都是实测调出来的，
// 不要"优化"成一次性 insertText。

import {
  evaluate, insertText, sleep, click,
} from '../core/cdp.mjs';

/**
 * 富文本编辑器里输入「#话题」，从联想列表里点「完全同名」的那一项。
 * 没有同名项就保留成普通文字，并记一条提示（不报错 —— 话题没命中不算失败）。
 *
 * @param {object} ctx 适配器上下文
 * @param {string[]} topics 话题名（不带 #）
 * @param {string} itemsExpr 返回联想项元素数组的表达式
 * @param {{realClick?:boolean, port?:number}} [opts] realClick：只认真实鼠标点击（抖音需要）
 * @returns {Promise<string[]>} 真正变成标签的话题
 */
export async function pickTopics(ctx, topics, itemsExpr, opts = {}) {
  const { realClick = false, port } = opts;
  const picked = [], plain = [];
  for (const t of topics) {
    await insertText(ctx.tabId, '#' + t, port);
    // 联想列表会滞后刷新：一直等到出现同名项，最多 8 × 500ms
    let hit = 'none';
    const find = `${itemsExpr}.filter(e=>e.getClientRects().length).find(e=>e.innerText.split('\\n')[0].trim()==='#'+${JSON.stringify(t)})`;
    const pick = realClick ? "return 'found'" : "h.click(); return 'picked'";
    for (let i = 0; i < 8 && hit !== 'picked'; i++) {
      await sleep(500);
      hit = await evaluate(ctx.tabId, `(()=>{const it=${itemsExpr}.filter(e=>e.getClientRects().length);
        const h=it.find(e=>e.innerText.split('\\n')[0].trim()==='#'+${JSON.stringify(t)}); if(h){${pick}}
        return it.length ? 'nomatch' : 'none'})()`, port);
      if (hit === 'found') hit = (await click(ctx.tabId, find, port)) ? 'picked' : 'none';
    }
    if (hit === 'picked') picked.push(t);
    else { plain.push(t); await insertText(ctx.tabId, ' ', port); }
    await sleep(400);
  }
  if (plain.length) ctx.note(`没有同名话题，保留为普通文字：${plain.join('、')}`);
  return picked;
}

/** 读回标题，和期望不一致就记一条失败（不用抛异常 —— 让后续步骤继续跑完） */
export async function checkTitle(ctx, expr, expected, label = '标题', port) {
  const got = await evaluate(ctx.tabId, expr, port);
  if ((got || '').trim() !== String(expected || '').trim()) {
    ctx.fail(`${label}异常：期望「${expected}」，页面上是「${got || '空'}」`);
  } else ctx.log(`${label}：${expected}`);
}

/**
 * 正文里若已带话题行（整行都是 #xxx），要剥掉再由 pickTopics 生成真标签。
 * 否则页面上会出现两处话题：正文自带的纯文本 + 我们加的 [话题]# 真标签。
 * 纯文本那串在平台里不可点击、不算话题，留着只是脏数据。
 * 句中带 # 的不动（只有整行都是话题才剥）。
 */
export function stripTagLines(body) {
  return String(body || '')
    .split('\n')
    .filter((line) => !/^\s*(#[^\s#]+\s*)+$/.test(line))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 按文字找可见元素（最后出现的那个，通常是弹层里的按钮而不是底层同名元素） */
export const byText = (text, root = 'document.body') => `(()=>{const w=document.createTreeWalker(${root},NodeFilter.SHOW_TEXT);let n;const h=[];
  while((n=w.nextNode())) if(n.nodeValue.trim()===${JSON.stringify(text)}) h.push(n.parentElement);
  return h.filter(e=>e.getClientRects().length).at(-1)||null})()`;

/** 同上，取第一个可见元素 */
export const firstByText = (text, root = 'document.body') =>
  byText(text, root).replace('.at(-1)', '[0]');

/** 按文字点按钮。返回是否点到了 */
export const clickText = (ctx, text, root, port) =>
  click(ctx.tabId, byText(text, root), port);

/** 元素可见且没被禁用（可点判定）*/
export const usable = (expr) =>
  `(()=>{const e=${expr}; return !!e && e.getClientRects().length>0 && !e.disabled})()`;

/** 页面上有没有这段文字（弹窗/引导提示的通用判定） */
export const hasText = (ctx, text, port) =>
  evaluate(ctx.tabId, `document.body.innerText.includes(${JSON.stringify(text)})`, port);

/**
 * 「我知道了」「取消」「关闭」这类引导弹窗，出现就点掉，不出现就跳过。
 * 不抛异常 —— 弹窗是概率事件，没有不是错误。
 */
export async function dismissHints(ctx, labels = ['我知道了', '知道了'], port) {
  for (const label of labels) {
    const hit = await click(ctx.tabId, byText(label), port).catch(() => false);
    if (hit) { ctx.log(`关掉了「${label}」弹窗`); await sleep(400); return label; }
  }
  return '';
}
