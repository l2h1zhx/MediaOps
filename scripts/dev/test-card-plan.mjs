/**
 * 卡片分页规划回归（收尾卡 + 封面去重）
 *
 * 两个都是「不报错但图变难看」的问题，人只会说「这图不对」，很难反查：
 *   ① 收尾卡「要点回顾」只列 1 条，页面中间空 55%（原来每页只取 units[0]）
 *   ② 封面 hook 与正文首段一字不差重复（封面说了，正文又说一遍）
 *
 * ② 又有三种边界，缺一个都会退化：
 *   - 首行全被 hook 覆盖 → 删整行
 *   - hook 只覆盖首行前几句 → 只删覆盖部分，剩余小句要留
 *   - 用户手工指定 hook（与首行无关）→ 正文一个字都不能动
 */
import { plan } from '../../services/card/plan.mjs';

let pass = 0, fail = 0;
const say = (ok, msg) => { if (ok) { pass++; console.log('  ok   ' + msg); } else { fail++; console.log('  FAIL ' + msg); } };

console.log('[A] 收尾卡要点：从所有正文单位里取，不再只取每页第一段');
{
  const body = [
    '我亲自跑了一遍从零开发流程，复盘了真实卡点和时间成本。',
    '第一步，用AI工具梳理功能清单，只保留最核心的一个功能。',
    '第二步，让AI生成代码框架，在手机模拟器里跑通。',
    '第三步，处理上架前的权限和隐私设置。',
    '本周末，先选一个你每天都要用的小工具。',
  ].join('\n\n');
  const r = plan({ title: '用AI做APP', body }, {});
  const closing = r.pages.find((p) => p.role === 'closing');
  say(closing.recap.length === 4, `收尾卡有 4 条要点（实测 ${closing.recap.length} 条）`);
  say(closing.recap.every((x) => !/^第[一二三]步/.test(x)), '要点不带「第X步」引导词（卡片自己有编号）');
  say(new Set(closing.recap).size === closing.recap.length, '要点无重复');
  say(closing.recap.every((x) => !/[，,]$/.test(x)), '要点不以逗号结尾（没有半句）');
}

console.log('[B] 封面去重：三种覆盖关系');
{
  // ① 首行全被 hook 覆盖
  const r1 = plan({
    title: '测试',
    body: '我亲自跑了一遍从零开发流程，复盘了真实卡点和时间成本。\n\n第一步，先把需求写清楚。\n\n本周末试一次。',
  }, {});
  say(!r1.pages[1].units[0].text.includes(r1.pages[0].hook), '① 完整覆盖：正文首段不再重复 hook');
  // ⚠️ 2026-12-14 hook 收紧到 14 字后，hook 只覆盖首句前半（「我亲自跑了一遍从零开发流程」），
  //    后半「复盘了真实卡点和时间成本」必须保留 —— 这是有意的：短 hook 不该吃掉整句内容。
  say(r1.pages[1].units[0].text.indexOf('复盘了真实卡点') === 0, '① 短 hook 只剥已覆盖的前半，后半保留');
  say(!r1.pages[1].units[0].text.includes(r1.pages[0].hook), '① 剩余部分不含 hook 原文');

  // ② hook 只覆盖首句前一小段
  const r2 = plan({
    title: '测试',
    body: '设计评审的时候最怕一句话需求，说的人觉得清楚了，做的人却要猜三天，最后返工谁都不开心。\n\n第一步，先把需求写成可验收的句子。\n\n本周末，拿一个你最近做砸的需求重写一遍。',
  }, {});
  say(!r2.pages[1].units[0].text.includes(r2.pages[0].hook), '② 部分覆盖：不重复 hook');
  // hook「设计评审的时候最怕一句话需求」切断在逗号前，后面的「说的人觉得清楚了…」全该保留
  say(r2.pages[1].units[0].text.indexOf('说的人觉得清楚了') === 0, '② 部分覆盖：保留没说过的小句');

  // ③ 手工指定 hook，正文不该被改
  const r3 = plan({
    title: '测试',
    body: '第一段原样保留，不要动。\n\n第二步内容在这里。',
    hook: '我自己写的钩子',
  }, {});
  say(r3.pages[1].units[0].text.indexOf('第一段原样保留') === 0, '③ 手工 hook：正文一个字都不动');
}

console.log('[C] 短句不会被误丢');
{
  const r = plan({
    title: '测试',
    body: '短句也能活下来。\n\n第一步，做点什么。\n\n第二步，再做点什么。\n\n本周末试试看。',
  }, {});
  say(r.pages.length >= 3, `正文没有整段消失（共 ${r.pages.length} 页）`);
  const cl = r.pages.find((p) => p.role === 'closing');
  say(cl.recap.length >= 1, '收尾卡至少 1 条要点');
}

console.log(`\n结论: ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
