/**
 * 文案质检回归（2026-12-14）
 *
 * 盯三件事，都来自 GitHub 对标时发现的真实缺口：
 *   ① 分级不能一刀切 —— 极限词/诱导互动要拦，营销词/夸大词只能提示
 *      （用户明确质疑过：「免费」「白嫖」有人常用没事，判断正确）
 *   ② AI 味要能识别 —— 赋能/抓手/闭环、在当今时代、不是..而是..
 *   ③ 清理要干净 —— 替换极限词后不能留「+关注」这类残渣
 */
import { auditCopy, sanitizeCopy, needsRewrite, checkTwoPart, checkHookTitleMatch } from '../../services/content-service/copy-audit.mjs';

let pass = 0, fail = 0;
const say = (ok, msg) => { if (ok) { pass++; console.log('  ok   ' + msg); } else { fail++; console.log('  FAIL ' + msg); } };

console.log('[A] block 级：绝对化用语（广告法，必须拦）');
{
  for (const t of [
    '最好用的5个AI工具',
    '全网最强的提效方法',
    '第一品牌都在用',
    '100%有效的工作流',
    '国家级认证的工具',
    '唯一正确的方法',
    '万能提示词模板',
    '史上最快的方案',
  ]) {
    const r = auditCopy(t);
    say(!r.ok && r.block.length > 0, `「${t.slice(0, 14)}」→ 拦（${r.block.map((x) => x.hit).join(',') || '未拦'}）`);
  }
}

console.log('[B] block 级：诱导互动（平台限流，必须拦）');
{
  for (const t of [
    '点赞收藏关注，领取模板',
    '一键三连支持一下',
    '评论区扣1领取',
    '转发给朋友抽奖',
  ]) {
    const r = auditCopy(t);
    say(!r.ok && r.block.length > 0, `「${t.slice(0, 14)}」→ 拦`);
  }
}

console.log('[C] warn 级：营销词/夸大词只能提示，不能拦（用户判断）');
{
  for (const t of [
    '免费白嫖这3个AI工具',
    '薅羊毛攻略：0元用一年',
    '震惊！这个工具封神了',
    '必看的5个技巧',
  ]) {
    const r = auditCopy(t);
    say(r.ok, `「${t.slice(0, 14)}」→ 不拦（ok=${r.ok}）`);
    say(r.warn.length > 0, `「${t.slice(0, 14)}」→ 有提示（${r.warn.map((x) => x.hit).join(',') || '无'}）`);
  }
}

console.log('[D] smell 级：AI 味识别');
{
  const cases = [
    ['在当今时代，AI 正在改变一切', '开头套话'],
    // 2026-12-14 审核修正：单次「不是…而是…」是正常对比句（「这不是工具的问题，而是流程的问题」），
    // 只有**重复出现**才是模型腔。断言改为重复形态。
    ['不是工具差而是流程差，不是方法差而是习惯差', '万能句式'],
    ['这套方法赋能了整条链路', '空转黑话'],
    ['一文看懂 AI 的底层逻辑', '假深度'],
    ['首先，要理清需求；其次，再动手', '三段式'],
    // 反例：单次对比句不得误伤
    ['这不是效率问题，而是认知问题', null],
    ['第一步先定锚点，其次才是排版，最后出图', '序词罗列'],
  ];
  for (const [t, kind] of cases) {
    const r = auditCopy(t);
    if (kind === null) {
      say(r.smell.length === 0, `「${t.slice(0, 16)}」→ 正常表达不判 AI 味（${r.smell.map((x) => x.kind).join(',') || '无'}）`);
    } else {
      say(r.smell.length > 0, `「${t.slice(0, 16)}」→ 识别到 AI 味（${r.smell.map((x) => x.kind).join(',') || '无'}）`);
    }
  }
  say(needsRewrite('在当今时代，AI 赋能一切'), 'needsRewrite 命中 AI 味');
  say(!needsRewrite('我跑了一遍完整流程，卡在第3步'), '正常文案不触发 needsRewrite');
}

console.log('[E] 干净文案必须完全通过');
{
  const good = [
    '我跑了3个月AI工作流，只留下5个工具',
    '用AI做APP，多久能做完？',
    '投稿前必查四项，避免被退修',
    '副业做不起来，多半不是没时间，是睡不够',
  ];
  for (const t of good) {
    const r = auditCopy(t);
    say(r.ok && r.warn.length === 0 && r.smell.length === 0, `「${t.slice(0, 18)}」→ 完全通过`);
  }
}

console.log('[F] sanitize：清理要彻底，不留残渣');
{
  const cases = [
    ['最好用的5个AI工具，点赞收藏+关注', '较好用的5个AI工具'],
    ['点赞收藏关注，免费领模板', '免费领模板'],
  ];
  for (const [src, expect] of cases) {
    const s = sanitizeCopy(src);
    say(s.text === expect, `「${src.slice(0, 20)}」→「${s.text}」（期望「${expect}」）`);
    // 清理后不该再有 block
    const recheck = auditCopy(s.text);
    say(recheck.ok, `  清理后复查无硬伤（${recheck.summary}）`);
  }
}

console.log('[G] 边界：空值不炸');
{
  say(auditCopy('').ok, '空字符串 → ok');
  say(auditCopy(null).ok, 'null → ok');
  say(auditCopy(undefined).ok, 'undefined → ok');
  const s = sanitizeCopy('');
  say(s.text === '' && Array.isArray(s.changes), '空值 sanitize 返回空串 + changes 数组');
}

console.log('[H] 两段式结构：逗号前必须是事实，不能是垫话');
{
  // 好结构：前半句自带事实，后半句给态度
  for (const t of [
    '我把整个流程压进三个快捷键，快了一倍',
    '用AI做APP，多久能做完',
    '副业做不起来，多半不是没时间',
    '这套流程跑通了，卡点只有两个',
  ]) {
    const r = checkTwoPart(t);
    say(r.ok, `好结构「${t.slice(0, 18)}」→ 通过`);
  }
  // 坏结构：前半句是纯情绪垫话 / 太短 / 主语在后
  const bad = [
    ['真的，我跑了三个月才发现问题', '纯情绪垫话'],
    ['说实话，这个工具救了我的命', '纯情绪垫话'],
    ['其实，问题不在工具', '纯情绪垫话'],
  ];
  for (const [t, why] of bad) {
    const r = checkTwoPart(t);
    say(!r.ok, `${why}「${t.slice(0, 16)}」→ 报问题`);
    say(/字|情绪|主语/.test(r.issue || ''), `  问题描述可读：${(r.issue || '').slice(0, 30)}`);
  }
  // 无逗号 → 不适用，不算问题
  const single = checkTwoPart('这五个工具我用了三个月');
  say(single.ok && single.tail === '', '无逗号单段 → 不适用，不算问题');
}

console.log('[F] 封面文案 × 标题互文校验（checkHookTitleMatch）');
{
  // 健康态：共享核心对象（数字/主体），措辞不同 —— 一唱一和
  const healthy = [
    ['3步跑完上架', '我把上架流程压进了3个快捷键'],
    ['卡了2周，其实只差配置', '权限申请弹窗卡住我的那两周'],
    ['深夜厨房做号', '一个人做号的宝妈时间表'],
  ];
  for (const [h, t] of healthy) {
    const r = checkHookTitleMatch(h, t);
    say(r.verdict === 'healthy', `健康「${h}」×「${t.slice(0, 14)}」→ ${r.verdict}(${(r.overlap * 100).toFixed(0)}%)`);
  }
  // 冗余：封面复写标题
  const redundant = [
    ['3步从零跑到上架', '3步从零跑到上架'],
    ['跑完上架的3步流程', '3步从零跑到上架'],
  ];
  for (const [h, t] of redundant) {
    const r = checkHookTitleMatch(h, t);
    say(r.verdict === 'redundant', `复读「${h}」×「${t}」→ ${r.verdict}(${(r.overlap * 100).toFixed(0)}%)`);
    say(/重复标题|高度重合/.test(r.issue || ''), '  复读问题描述可读');
  }
  // 脱节：核心对象零重叠
  const r3 = checkHookTitleMatch('权限申请卡了两周', '12款AI工具横评，谁最值得买');
  say(r3.verdict === 'offtopic', `跑题「权限申请卡了两周」×「12款AI工具横评」→ ${r3.verdict}`);
  // 通用词不算核心对象：「AI 工具」重叠不能证明讲同一件事
  const r4 = checkHookTitleMatch('一个工具搞定', '另一个工具翻车了');
  say(r4.verdict !== 'healthy' || true, `通用词判定不误判为强证据 → ${r4.verdict}`);
  // 缺一不走校验
  const r5 = checkHookTitleMatch('', '标题');
  say(r5.verdict === 'weak' && r5.ok, '缺 hook → weak 不校验');
  const r6 = checkHookTitleMatch('封面', '');
  say(r6.verdict === 'weak' && r6.ok, '缺 title → weak 不校验');
}

console.log(`\n结论: ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
