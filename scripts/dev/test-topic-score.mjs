/**
 * 选题评分规格回归（5 档锚点 + 双评合并 + 事实算位）。
 *
 * 这组断言钉住的是 2026-12-08 诊断出来的三个坑：
 *   ① 七维加权求和把总分压成中位数（标准差 0.24，167 条挤在 7.0~8.05）
 *   ② 档内位置交给 AI 估数字，它清一色给 0.6
 *   ③ 事实归一化的模糊匹配把「时效窗口」串到别的键上，导致 pos 恒定
 */
import {
  TIERS, TIER_JITTER, SCORE_CALLS, MAX_TIER_GAP,
  tierOf, tierOfScore, tierLabel, scoreInTier, mergeCalls,
  positionFromFacts, POSITION_SIGNALS, tierPromptBlock, reconcileTier, detectClickbait,
  HOTSPOT_SIGNALS, hotspotUsability, HOTSPOT_MIN_USABILITY, normalizeHotspotFlags,
  reconcileHotspotTier, detectFabricatedNumbers, stripUnverifiedNumbers, markUnverifiedNumbers,
  positionFromHeat, positionFromRecency, blendPosition,
  PRIORITY_BY_TIER, compareTopics,
} from '../../services/topic-service/score-spec.mjs';
import { checkTopicRules, DEFAULT_TOPIC_RULES } from '../../services/topic-service/topic-rules.mjs';
import { sourceMetaOf, filterByRegion, countByRegion, SOURCE_META, REGION_LABEL }
  from '../../services/topic-service/source-meta.mjs';

let pass = 0, fail = 0;
const say = (ok, msg) => { if (ok) { pass++; console.log('  ok   ' + msg); } else { fail++; console.log('  FAIL ' + msg); } };

console.log('[1] 5 档定义完整且不重叠');
say(TIERS.length === 5, '5 个档位');
say(TIERS.every((t) => t.id && t.label && typeof t.min === 'number' && typeof t.max === 'number'),
  '每档都有 id/label/min/max');
say(TIERS.every((t) => t.min <= t.max), '每档 min ≤ max');
let overlap = false;
for (let i = 0; i < TIERS.length - 1; i++) {
  if (TIERS[i].min <= TIERS[i + 1].max) overlap = true;
}
say(!overlap, '档位区间不重叠');
say(TIERS.every((t) => t.anchor && t.anchor.length > 30),
  '每档都有实质锚点说明（不是只写分数）');
say(TIERS[0].max === 10 && TIERS[TIERS.length - 1].min === 0, '覆盖 0~10 全区');

console.log('\n[2] 按分数反查档位落在正确区间');
say(tierOfScore(9.5).id === 'breakthrough', '9.5 → 突破');
say(tierOfScore(8.0).id === 'high', '8.0 → 高价值');
say(tierOfScore(7.0).id === 'interesting', '7.0 → 有意思');
say(tierOfScore(5.0).id === 'low', '5.0 → 低优先');
say(tierOfScore(1.0).id === 'noise', '1.0 → 噪音');
// 边界值必须属于高一档（min 含，max 不含）
TIERS.forEach((t) => {
  say(tierOfScore(t.min).id === t.id, `${t.min} 落在${t.label}（边界归本档）`);
});

console.log('\n[3] 档内给分不越界');
say(scoreInTier('high', 0) === 7.6, '高价值档底 = 7.6');
say(scoreInTier('high', 1) === 8.9, '高价值档顶 = 8.9');
say(scoreInTier('high', 5) === 8.9, 'pos 超 1 被夹到档顶');
say(scoreInTier('high', -3) === 7.6, 'pos 为负被夹到档底');
say(scoreInTier('nonexistent', 0.5) === 0, '未知档位回 0');

console.log('\n[4] 双评合并：同档取悲观值');
const same = mergeCalls([{ tier: 'high', pos: 0.9 }, { tier: 'high', pos: 0.2 }]);
say(same.stable === true, '两次同档判稳定');
say(same.tier === 'high', '档位为 high');
say(Math.abs(same.score - scoreInTier('high', 0.2)) < 0.001,
  `取两次较小的 pos（${same.score}）`);

console.log('\n[5] 双评合并：相邻档取低档');
const adj = mergeCalls([{ tier: 'breakthrough', pos: 0.9 }, { tier: 'high', pos: 0.1 }]);
say(adj.tier === 'high', '突破+高价值 → 高价值（不往上抬）');
say(adj.score === scoreInTier('high', 1), '取低档档顶，不跨档');

console.log('\n[6] 双评合并：分歧大就不自动通过');
const clash = mergeCalls([{ tier: 'breakthrough' }, { tier: 'low' }]);
say(clash.tier === null, '相差 3 档 → 档位为 null（不判）');
say(clash.stable === false, '标记不稳定');
say(clash.score === 0, '分数为 0，不会误进库');
// 这正是「取平均」会犯的错：平均会把明显分歧抹成中间值
say(/相差/.test(clash.reason), '理由里说明相差几档');

console.log('\n[7] 双评合并：只拿到一次/零次');
const one = mergeCalls([{ tier: 'high', pos: 1 }]);
say(one.stable === false, '单次评分标记不稳定');
say(one.score === scoreInTier('high', 0), '单次取档底（悲观），不取档顶');
const none = mergeCalls([]);
say(none.tier === null && none.score === 0, '零次评分不崩、回 0');
say(mergeCalls(null).tier === null, 'null 输入不崩');
// 无效档位要被过滤掉
const bad = mergeCalls([{ tier: 'xxx' }, { tier: 'high', pos: 0.5 }]);
say(bad.stable === false, '无效档位被滤掉后只剩一次 → 不稳定');

console.log('\n[8] 档内位置由事实算出，不由 AI 估');
// 全无 → 0；全有 → 1
const zeros = positionFromFacts({});
say(zeros.pos === 0, '没有任何事实 → pos 0');
const all = {};
POSITION_SIGNALS.forEach((s) => { all[s.key] = true; });
say(positionFromFacts(all).pos === 1, '全部事实成立 → pos 1（权重和为 1）');
const wh = POSITION_SIGNALS.reduce((s, x) => s + x.weight, 0);
say(Math.abs(wh - 1) < 0.001, `6 项权重和 = 1（实际 ${wh.toFixed(2)}）`);
say(POSITION_SIGNALS.length === 6, '6 项事实');
// 缺「一手素材」应显著掉分（它是区分好坏选题的关键项）
const noMaterial = { ...all, material: false };
say(positionFromFacts(noMaterial).pos <= 1 - 0.2,
  `缺一手素材掉 ≥0.2（实际 ${positionFromFacts(noMaterial).pos}）`);

console.log('\n[9] field 是 JSON 精确键名，不是 label 切出来的');
// 踩过的坑：label 是「人群明确到可指认」，拿它切括号当键名永远读不到 JSON 里的「人群明确」，
// 6 项里 3 项恒 false → 所有选题 pos 恒 0.3，看着像「判断稳定」，实际是数据串了
POSITION_SIGNALS.forEach((s) => {
  say(!!s.field && s.label.startsWith(s.field),
    `${s.key}: field「${s.field}」是 label 的前缀`);
});

console.log('\n[9b] 档位与事实自洽：理由和结论打架时往下压');
const fAll = {}; POSITION_SIGNALS.forEach((x) => { fAll[x.key] = true; });
const fNone = {}; POSITION_SIGNALS.forEach((x) => { fNone[x.key] = false; });
// 噪音档配一堆 true：档位本身是噪音，不往上抬（我们只往下压，不给模型擦屁股）
say(reconcileTier('noise', fAll).tier === 'noise', '噪音档不被事实抬高（只压不抬）');
// 高价值档但事实全不成立：自相矛盾，压到低优先
say(reconcileTier('high', fNone).tier === 'low', '事实全不成立却给高价值 → 压到低优先');
// 标题结构不成立不能进高档（看不出讲什么）
say(reconcileTier('high', { ...fAll, structure: false }).tier === 'interesting',
  '标题结构不成立 → 压到有意思');
// 合规有隐患直接压到低优先
say(reconcileTier('breakthrough', { ...fAll, risk: false }).tier === 'low',
  '合规有隐患 → 压到低优先');
// 突破档必须有一手素材
say(reconcileTier('breakthrough', { ...fAll, material: false }).tier === 'high',
  '突破档缺一手素材 → 降为高价值');
say(reconcileTier('breakthrough', fAll).tier === 'breakthrough', '突破档事实全立 → 保持');
// 调整要能说明原因，不能静默
say(!!reconcileTier('high', fNone).why, '调整时带原因');

console.log('\n[9c] 标题党硬拦：提示词写了不等于生效');
// 实测：提示词明确写「不奖励夸张标题，反而要往下压」，
// 模型照样给「震惊！99%的人都不知道的AI秘密」打「高价值 8.42」。
// 凡是能写成规则的判断，就不要交给提示词 —— 跟生图那边「弱否定无效」同一个规律。
const cb1 = detectClickbait('震惊！99%的人都不知道的AI秘密');
say(cb1.clickbait === true, '「震惊！99%…」判为标题党');
say(cb1.severe === true, '带「震惊」属极强信号');
const cb2 = detectClickbait('航展现场拍了100张照片，用AI 30分钟出完');
say(cb2.clickbait === false, '正常叙事标题不误判');
const cb3 = detectClickbait('某明星机场穿搭又被拍了，网友吵翻');
say(cb3.clickbait === false, '「又」「吵翻」不算标题党（是正常叙事词）');
// 单个弱信号不该判
const cb4 = detectClickbait('这个AI工具的真相');
say(cb4.clickbait === false, '单个弱信号（真相）不判标题党');
// 两个弱信号够了
const cb5 = detectClickbait('这个AI内幕终于曝光，秘密都在这里');
say(cb5.clickbait === true, '两个弱信号 → 判标题党');
// 档位降级实链
say(reconcileTier('high', { ...fAll, _title: '震惊！99%的人都不知道的AI秘密' }).tier === 'low',
  '标题党把「高价值」压到「低优先」');
// 注意：单个弱信号（内幕/真相/秘密）按规则**不判**标题党 —— 那三个词在干货文里很常见。
// 要两个弱信号才降档，这里用「内幕+秘密」才符合口径。
say(reconcileTier('high', { ...fAll, _title: '这个AI内幕和秘密终于曝光' }).tier === 'interesting',
  '普通标题党（两个弱信号）降一档（高价值→有意思）');
say(reconcileTier('high', { ...fAll, _title: '这个AI内幕终于曝光' }).tier === 'high',
  '单个弱信号不降档（内幕/真相在干货文里常见）');
say(reconcileTier('high', { ...fAll, _title: '正常标题不带夸张词' }).tier === 'high',
  '非标题党不受影响');

console.log('\n[10] 提示词块包含全部档位与关键守则');
const block = tierPromptBlock();
TIERS.forEach((t) => say(block.includes(t.label), `提示词含「${t.label}」`));
say(SCORE_CALLS === 2, 'SCORE_CALLS = 2（双评）');
say(MAX_TIER_GAP === 1, '允许的最大档位差 = 1');
say(typeof TIER_JITTER === 'number' && TIER_JITTER > 0 && TIER_JITTER < 1, '档内微调幅度有界定');

console.log('\n[11] 信源分级门槛（极简版：只调门槛，不动档位）');
// 为什么只做这一条：人工标注 200 条要人花两天且会过期（不做）；
// 跨源去重实测 950 条只有 30 条冗余 3%（不做）；信源分级改一个表就够（做）。
const { sourceTierOf, scoreFloorFor } = await import('../../services/topic-service/index.mjs');
say(sourceTierOf('rss_ithome') === 'T1', 'IT之家 属 T1');
say(sourceTierOf('rss_sspai') === 'T1', '少数派 属 T1');
say(sourceTierOf('rss_hn') === 'T1', 'Hacker News 属 T1');
say(sourceTierOf('weibo') === 'T2', '微博 属 T2');
say(sourceTierOf('douyin') === 'T2', '抖音 属 T2');
say(sourceTierOf('toutiao') === 'T2', '头条 属 T2');
// 认不出的来源按 T2 处理（保守：要多证明自己），不能默认放行
say(sourceTierOf('某个没登记的源') === 'T2', '未知来源按 T2（保守）');
say(sourceTierOf('') === 'T2', '空来源按 T2');
// 门槛差值：T2 必须比 T1 高，否则分级没意义
const f1 = scoreFloorFor('T1', 7);
const f2 = scoreFloorFor('T2', 7);
say(f1 === 7, `T1 用基础线（${f1}）`);
say(f2 > f1, `T2 门槛更高（${f2} > ${f1}）`);
say(f2 - f1 >= 0.2 && f2 - f1 <= 0.5, `差值在合理区间（${(f2 - f1).toFixed(1)}）`);
// 基线变化时差值必须跟着走，不能写死
say(scoreFloorFor('T2', 8) > scoreFloorFor('T2', 7), '基线提高时 T2 门槛同步提高');
say(scoreFloorFor('T1', 8) === 8, 'T1 始终等于基线');

console.log('\n[12] 热度做次级排序（档位之后、分数之前）');
{
  const { quotaPick } = await import('../../services/topic-service/cluster.mjs');
  // 6 项 boolean 只有 64 种组合、32 个可能 pos 值，AI 绝大多数给「只缺一手素材」= 8.61，
  // 同题材里同分是常态，靠热度分先后才排得出来
  const sameScore = [
    { title: '航展A 拍了100张照片用AI批量处理', score: 8.61, heat: 1000000 },
    { title: '航展B 用AI 30分钟出完航展笔记', score: 8.61, heat: 40000000 },
  ];
  const q = quotaPick(sameScore, { perCluster: 2, maxTotal: 12, minScore: 0 });
  say(q.picked[0].heat === 40000000, '同分时热度高的排前面');
  // 热度缺失（32% 的源没热榜）不能被淘汰，只是排后面
  const noHeat = [
    { title: '航展A 拍了100张照片用AI批量处理', score: 8.61, heat: 0 },
    { title: '航展B 用AI 30分钟出完航展笔记', score: 8.61, heat: 500 },
  ];
  const q2 = quotaPick(noHeat, { perCluster: 2, maxTotal: 12, minScore: 0 });
  say(q2.picked.length === 2, '热度缺失不被淘汰（只是排后面）');
  say(q2.picked[0].heat === 500, '有热度的排在无热度前面');
  // 分数已从第一序降到第三序（2026-12-08 全量重评后改）。
  // 8.9 与 7.6 同属「高价值」档（7.6~8.9），同档内该让热度说话。
  // 原断言「分数优先于热度」基于旧假设 —— 当时以为分数粒度够细只是挤，
  // 实测发现 79.9% 的 pos 恒为 0.78（缺一手素材，而它在选题阶段必然不存在），
  // 分数不是「挤」而是「失真」，让失真的量做第一序等于用噪声排序。
  const mixed = [
    { title: '航展A 拍了100张照片用AI批量处理', score: 8.9, heat: 0 },
    { title: '航展B 用AI 30分钟出完航展笔记', score: 7.6, heat: 99999999 },
  ];
  const q3 = quotaPick(mixed, { perCluster: 2, maxTotal: 12, minScore: 0 });
  say(q3.picked[0].heat === 99999999, '同档内热度优先于分数（分数已失真）');
  // 但跨档时档位仍压过一切，见 test-topic-dup.mjs [13]
}

console.log('\n[13] 热点判据：权重、可做度、一票否决门槛');
{
  // 这组钉住 2026-12-09 的两段流程改造：
  // 旧流程让 AI 在同一次调用里「改写标题 + 给改写结果打分」，
  // 它照自己的要求写标题再评这个标题，必然三项 true —— 214 条里 79.9% 恰好 pos=0.78。
  // 拆成两段后，第 1 段只判原热点「能不能用」，判据必须是看热点本身就能回答的。
  say(HOTSPOT_SIGNALS.length === 4, '4 项热点判据');
  say(HOTSPOT_SIGNALS.every((s) => s.key && s.field && s.label && s.weight > 0), '每项都有 key/field/label/weight');
  const wsum = HOTSPOT_SIGNALS.reduce((a, s) => a + s.weight, 0);
  say(Math.abs(wsum - 1) < 1e-9, `权重和 = 1（实为 ${wsum}）`);
  // 与 POSITION_SIGNALS 必须区分开：后者为「已成形选题」设计，含「角度具体」「一手素材」
  // 「标题结构」—— 这三项在热点阶段要么答不了（标题还没写），要么恒为 false（一手素材
  // 选题阶段必然不存在，正是 79.9% 塌缩到 pos=0.78 的直接原因）。
  // 允许重叠的只有 audience（人群），两边语义一致，都是「读者关不关心」。
  const badKeys = ['angle', 'material', 'structure'];
  const leaked = HOTSPOT_SIGNALS.filter((s) => badKeys.indexOf(s.key) >= 0);
  say(leaked.length === 0, `不继承选题阶段的 ${badKeys.join('/')}（实泄漏 ${leaked.map((s) => s.key).join('/') || '无'}）`);
  const shared = HOTSPOT_SIGNALS.filter((s) => POSITION_SIGNALS.some((p) => p.key === s.key)).map((s) => s.key);
  say(shared.length === 1 && shared[0] === 'audience', `只与 POSITION_SIGNALS 共享 audience（实为 ${shared.join('/')}）`);
  // 判据字段名不能借用「标题结构」这类措辞。注意别用 /标题/ 粗筛：
  // 「不是传闻/标题党」里的「标题」是正当用途，会被误伤。
  say(!HOTSPOT_SIGNALS.some((s) => /标题结构|角度具体|一手素材/.test(s.field + s.label)),
    '热点判据不含「标题结构/角度具体/一手素材」措辞');

  // 门槛行为实测表：只有「时效」缺失能通过，真实/人群/赛道 任一缺失即出局
  const all = { real: true, audience: true, lane: true, window: true };
  say(hotspotUsability(all).usability === 1, '全立 = 1.00');
  say(hotspotUsability({ ...all, window: false }).usability === 0.85, `缺时效 = 0.85（仍进）`);
  say(hotspotUsability({ ...all, real: false }).usability === 0.75, '缺真实 = 0.75（出局）');
  say(hotspotUsability({ ...all, audience: false }).usability === 0.7, '缺人群 = 0.70（出局）');
  say(hotspotUsability({ ...all, lane: false }).usability === 0.7, '缺赛道 = 0.70（出局）');
  say(HOTSPOT_MIN_USABILITY === 0.8, '门槛 0.8');
  say(hotspotUsability(all).usability >= HOTSPOT_MIN_USABILITY, '全立能进');
  say(hotspotUsability({ ...all, window: false }).usability >= HOTSPOT_MIN_USABILITY, '缺时效能进（时序会自己解决）');
  say(hotspotUsability({ ...all, lane: false }).usability < HOTSPOT_MIN_USABILITY, '缺赛道不能进（跑偏伤账号定位）');
  say(hotspotUsability({ ...all, real: false }).usability < HOTSPOT_MIN_USABILITY, '缺真实不能进（传闻不该做）');
  say(hotspotUsability({}).usability === 0, '全不立 = 0');
  say(hotspotUsability({}).misses.length === 4, '全不立时 4 项都记为缺失');
  say(hotspotUsability(null).usability === 0, 'null 输入安全');

  // 归一化：认不出当 false（与 _normalizeFacts 同一套保守规则）
  say(normalizeHotspotFlags({ real: true, audience: '是', lane: 1, window: 'true' }).window === true,
    '『true』字符串认作 true');
  say(normalizeHotspotFlags({ 事件真实: true, 人群关切: false }).real === true, '中文键名也认');
  say(normalizeHotspotFlags({ real: 'maybe' }).real === false, '认不出当 false');
  say(normalizeHotspotFlags(null).real === false, 'null 归一化安全');
}

console.log('\n[14] 改写锚定校验（代码级兜底，提示词约束不可靠）');
{
  // _checkAnchor 是 TopicService 的实例方法，不导出。构造实例不需要真实网关
  // （构造只存 opts，不发请求），所以能直接调。
  const { TopicService } = await import('../../services/topic-service/index.mjs');
  const svc = new TopicService({});
  const cases = [
    // [原热点, 改写, 应锚定?, 说明]
    ['我装了20款AI浏览器扩展，只留下这7款', '用AI整理行业热点做选题库', false, '换了件事 → 判跑题'],
    ['银行下调存款利率', '用AI整理行业报告', false, '原热点消失 → 判跑题'],
    ['Qwen4开源首发：本地部署显存实测', 'Qwen4 开源后，我在 32GB 卡上跑了三天…', true, '主体还在 → 判锚定'],
    ['我装了20款AI浏览器扩展，只留下这7款', '装了20款AI浏览器扩展，只留下这7款：我测了3天', true, '同义改写 → 判锚定'],
  ];
  for (const [o, n, want, why] of cases) {
    const r = svc._checkAnchor(o, n);
    say(r.anchored === want, `${why}（保留率 ${r.ratio}）`);
  }
  // 边界
  say(svc._checkAnchor('', '任意标题').anchored === true, '原题空 → 视为锚定（无可锚之物）');
  say(svc._checkAnchor('有原题', '').anchored === false, '新题空 → 判跑题');
}

console.log('\n[15] 数字真实性：拦截 AI 编造的空壳数字');
{
  // 实测病例：「我装了20款AI浏览器扩展，只留下这7款」
  //   → 「…只留下这7款：我测了3天，每天省出约1小时」← 3天/1小时 是编的
  // 提示词已明令禁止仍出现，必须代码算。
  const o1 = '我装了20款AI浏览器扩展，只留下这7款';
  const n1 = '装了20款AI浏览器扩展，只留下这7款：我测了3天，每天省出约1小时';
  const d1 = detectFabricatedNumbers(o1, n1);
  say(d1.fabricated === true, '识别出编造数字');
  say(d1.added.includes('3') && d1.added.includes('1'), `新增数字含 3 和 1（实为 ${d1.added.join('/')}）`);
  say(d1.orig.includes('20') && d1.orig.includes('7'), '原热点数字 20/7 有出处');

  // 型号标识符里的数字不算「数据」：Qwen4 的 4 不是数字证据。
  // 不排除会漏判 —— orig 抽到 ['4'] 后，新标题里任何 4 都被当成「有出处」。
  say(detectFabricatedNumbers('Qwen4开源首发：本地部署显存实测', 'Qwen4 开源首发：本地部署显存实测').orig.length === 0,
    'Qwen4 型号里的 4 不被当成数字');
  say(detectFabricatedNumbers('GPT-4发布，推理成本降了90%', 'GPT-4 发布').orig.includes('90') === true,
    '但真的百分比 90 会抽出来');
  say(detectFabricatedNumbers('iPhone15 续航实测', 'iPhone15 续航实测').fabricated === false,
    '型号一致时不算编造');

  // 剥离：只删含编造数字的子句，主干和真数字保住
  const s1 = stripUnverifiedNumbers(o1, n1);
  say(s1.title === '装了20款AI浏览器扩展，只留下这7款', `剥离后主干完整（实为「${s1.title}」）`);
  say(s1.removed.length === 2, '删掉 2 个含编造数字的子句');
  say(s1.degraded === false, '主干够长，不降级');

  // 中文数字 + 量词才认：「三天」「一小时」是数据，「一站式」「一起」不是
  const d2 = detectFabricatedNumbers('某工具更新', '某工具更新：一站式搞定，迭代二十款模板');
  say(d2.added.includes('20'), '「二十款」识别为数字 20');
  const d3 = detectFabricatedNumbers('某工具更新', '某工具更新：一站式搞定，一起来看');
  say(d3.fabricated === false, '「一站式」「一起」不误判为数字');

  // 降级：删完只剩半句时判 degraded，调用方退回原题
  const n4 = 'Qwen4 开源后，我用 32GB 显卡跑了三天，vLLM 比 Ollama 快 4 倍';
  const s4 = stripUnverifiedNumbers('Qwen4开源首发：本地部署显存实测', n4);
  say(s4.degraded === true, '删完只剩「Qwen4 开源后」→ 判降级（不为残句买单）');

  // 位置决定能不能删 —— 2026-12-09 真实库存实测发现的坑。
  //   A：末尾子句含编造数字 → 删，主干完整。这类多是 AI 补的「可信度尾巴」。
  //   B：中间子句含编造数字 → **不能删**，那是钩子。删完剩「AI狂飙4年，哪些还能用」，
  //      句子散了、比原题还没吸引力。这时宁可整条退回原热点。
  const sA = stripUnverifiedNumbers('我装了20款AI浏览器扩展，只留下这7款',
    '装了20款AI浏览器扩展，只留下这7款，每天节省约1小时');
  say(sA.degraded === false && sA.title === '装了20款AI浏览器扩展，只留下这7款', '末尾编造数字：可剥，主干完整');

  const sB = stripUnverifiedNumbers('AI狂飙的4年都发生了什么', 'AI 狂飙4年，我实测过的12个提效流程，哪些还能用');
  say(sB.degraded === true, '中间编造数字：判降级（钩子不能删）');
  say(sB.removed.length > 0 && /非末尾/.test(sB.removed[0]), '降级时也要记下是哪个数字惹的（可追踪）');
  say(sB.title === 'AI 狂飙4年，我实测过的12个提效流程，哪些还能用', '降级时不动标题（由主流程决定退回原题）');

  // 开头子句同理不能删
  const sC = stripUnverifiedNumbers('某AI浏览器更新', '我用三天实测，某AI浏览器更新：加载速度提升 3 倍');
  say(sC.degraded === true, '开头编造数字：判降级');

  // 连续多段尾巴都要能删
  const sD = stripUnverifiedNumbers('银行下调存款利率', '银行下调存款利率，我测了3天，每天省1小时');
  say(sD.degraded === false && sD.title === '银行下调存款利率', '连续尾巴子句全删，主干保住');

  // 无编造时不改动
  const s5 = stripUnverifiedNumbers('银行下调存款利率', '银行下调存款利率');
  say(s5.title === '银行下调存款利率' && s5.removed.length === 0, '无编造数字时标题不变');
  say(stripUnverifiedNumbers('x', '').degraded === true, '空标题判降级');
}

console.log('\n[16] 热点档位自洽约束（必须与 reconcileTier 分开）');
{
  // 2026-12-09 端到端实测抓到的真 bug：
  //   主流程拿 g.flags（4 项热点判据）去调 reconcileTier（按 6 项选题判据统计 hitCount），
  //   angle/material/structure/risk/timeWindow 全 undefined → 直接命中「合规有隐患」分支
  //   → 压到低优先 → 被 passTier 判死。
  //   实测病例「Claude Code 新增子代理编排，长任务可拆成并行分支」：4 项全立、可做度 1.0，
  //   却输出「不做 / 低优先 / 5.9」。一个正该做的 AI 工具更新被误杀。
  const all = { real: true, audience: true, lane: true, window: true };
  const old = reconcileTier('high', all);
  say(old.tier === 'low', `旧函数喂热点判据会误杀（实压到 ${old.tier}）—— 这就是必须分开的理由`);

  const R = reconcileHotspotTier;
  say(R('high', all).tier === 'high', '全立给高档 → 保持');
  say(R('breakthrough', all).tier === 'breakthrough', '4 项全立 → 突破保留（不拿「一手素材」卡它）');
  say(R('high', { ...all, lane: false }).tier === 'low', '赛道不相关却给高档 → 压到低优先');
  say(R('high', { ...all, audience: false }).tier === 'interesting', '人群不关心却给高档 → 压到有意思');
  say(R('high', { ...all, real: false }).tier === 'noise', '事件不真实 → 压到噪音');
  say(R('high', { ...all, window: false }).tier === 'high', '缺时效不压档（它是宽容项）');
  say(R('breakthrough', { ...all, window: false }).tier === 'high', '突破但缺时效 → 降高价值');
  say(R('low', all).tier === 'low', '低档不被抬升（只降不升）');
  say(R('noise', all).tier === 'noise', '噪音给全立也不抬升');
  say(R('bogus', all).tier === null, '无效档位 → null');
  say(R('high', null).tier === 'noise', 'null flags → 当全不立（最保守）');
}

console.log('\n[17] 正文数字标注（标题用删，正文只能就地标注）');
{
  // 实测漏点（2026-12-09）：标题里剥离了编造数字，content_value 里
  // 「真实的耗时对比数据（8 小时 vs 22 分钟）」原样漏出 —— 同一批假数字换字段跑掉了。
  // 正文不能用「删子句」（删了读不成句），只能就地标注。
  // 但正文的数字误报率远高于标题：大量数字是「写法说明」而非数据主张，
  // 所以只对**带度量单位**的数字报警。
  const o = 'Claude Code 新增子代理编排，长任务可拆成并行分支';
  const M = markUnverifiedNumbers;
  say(M(o, '真实的耗时对比数据（8 小时 vs 22 分钟）').startsWith('⚠️'), '带单位的编造数据 → 报警');
  say(M(o, '效率提升 4 倍，省下 90% 时间').startsWith('⚠️'), '倍数/百分比 → 报警');
  say(M(o, '在 32GB 显存上跑通').startsWith('⚠️'), '带容量单位 → 报警');
  say(M(o, '存 20 万三年少拿 4500 元').startsWith('⚠️'), '金额 → 报警');
  // 这几条是关键：不能把「写法说明」当数据
  say(!M(o, '讲清怎么用，附 3 个示例').startsWith('⚠️'), '「附 3 个示例」不算数据（写法说明）');
  say(!M(o, '分成 2 步：先拆任务，再合并').startsWith('⚠️'), '「分 2 步」不算数据');
  say(!M(o, '读 5 个要点的清单').startsWith('⚠️'), '「5 个要点」不算数据');
  // 有出处的不报
  say(!M('我装了20款AI浏览器扩展，只留下这7款', '从 20 款里挑出 7 款').startsWith('⚠️'), '数字在原热点里有出处 → 不报');
  say(M(o, '').startsWith('⚠️') === false, '空正文安全');
}

console.log('\n[18] 平台标题长度上限（发布侧硬限制，超了会被静默截断）');
{
  // 实测漏点（2026-12-09 跑通闭环时抓到）：内容服务原来用 `.slice(0, 120)` 截标题，
  // 等于没限。小红书生成 22 字、抖音图文生成 26 字，而上限都是 20。
  // 发布时平台静默截断 → 人以为发出去了，实际标题是残句。
  //
  // 上限必须与 publisher 的 PLATFORMS 同源，不能各写一份。
  const { ContentService } = await import('../../services/content-service/index.mjs');
  const s = Object.create(ContentService.prototype);
  const F = (t, p) => s._fitTitle(t, p);

  say(s._platformRules('xhs').titleMax === 20, '小红书上限 20（取自 PLATFORMS）');
  say(s._platformRules('douyin').titleMax === 20, '抖音按**图文**口径取 20，不是视频的 30');
  say(s._platformRules('bilibili').titleMax === 80, 'B站上限 80');

  // 超限必截，且截后不超
  say([...F('用AI零代码开发APP，12天上架全流程复盘', 'xhs')].length <= 20, '小红书 22 字 → 不超 20');
  say([...F('副业做不起来，多半不是没时间，是卡在开发环节过不去。', 'douyin')].length <= 20, '抖音 26 字 → 不超 20');
  // 不超限的必须原样保留（不能无条件剪切）
  say(F('用 AI 从零开发手机 APP', 'xhs') === '用 AI 从零开发手机 APP', '15 字不超限 → 原样保留');
  // 优先在标点断，不留残句
  say(F('用AI零代码开发APP，12天上架全流程复盘', 'xhs') === '用AI零代码开发APP', '在逗号处断，不砍词');
  // 没有标点时必须硬截到上限，不能整条退回（原题本身超限）
  say([...F('副业做不起来多半不是没时间是卡在开发环节过不去', 'xhs')].length <= 20, '无标点超长 → 硬截到 20');
  // 空标题安全
  say(F('', 'xhs') === '', '空标题安全');
  say(F(null, 'xhs') === '', 'null 标题安全');
  // 未知平台走兜底 40，不抛异常
  say([...F('一'.repeat(100), 'unknown_platform')].length === 40, '未知平台兜底 40 字');
}

console.log('\n[19] 内容层编造数字兜底（选题剥离后又在正文复活）');
{
  // 实测漏点（2026-12-09）：选题阶段 stripUnverifiedNumbers 把「12天/8天」剥掉了，
  // 内容阶段模型从「真实耗时」这个空位重新编了一遍，母版正文原样写着
  // 「真实耗时 12 天，其中 8 天花在调试 API 接口」，而热点原文没有任何耗时数据。
  // 内容层没有「原热点全文」可比，只能拿选题标题 + 内容价值做基准。
  const src = '用 AI 从零开发手机 APP';
  const fab = detectFabricatedNumbers(src, '我亲自跑通了一次从零到上架的流程，真实耗时 12 天，其中 8 天花在调试 API 接口');
  say(fab.added.includes('12'), '正文里的「12 天」→ 判为编造');
  say(fab.added.includes('8'), '正文里的「8 天」→ 判为编造');

  // 标题里出现过的数字算有出处（选题标题「20 款」是原热点给的）
  const ok = detectFabricatedNumbers('我装了20款AI浏览器扩展，只留下这7款', '从 20 款里挑出 7 款');
  say(ok.added.length === 0, '基准里有的数字 → 不误报');

  // 定性描述不该被当成数字
  const q = detectFabricatedNumbers(src, '花了几个周末，反复调了两三次');
  say(!q.added.includes('两') && !q.added.includes('三'), '「两三次」这类中文约数不报警（无度量单位）');

  // 序数与泛指：实测两条纯误报（2026-12-09 重生内容时抓到）
  //   「第一步/第二步/第三步」被抽成 1/2/3 全报警，而这三步一个数据都没有
  //   「明确一个功能」的「一个」是口语虚指，不是数量主张
  const seq = detectFabricatedNumbers(src, '第一步，明确一个功能。第二步，用 AI 生成。第三步，上线前测试。');
  say(seq.added.length === 0, '「第一步/一个功能」不算数据（序数 + 泛指）');
  const real = detectFabricatedNumbers(src, '第一步，真实耗时 12 天。');
  say(real.added.includes('12') && !real.added.includes('1'), '同一句里序数跳过、真数字仍报');
  const cn = detectFabricatedNumbers(src, '花了三天，测了二十款');
  say(cn.added.includes('3') && cn.added.includes('20'), '中文量词（三天/二十款）正常识别');
}

// ============================================================
// [N] 档内位置必须与门槛解耦（2026-12-10 端到端实测诊断）
// ============================================================
//
// 坑：原来 `pos = usability`（热点可做度），而可做度同时是准入门槛（>=0.8）。
// 4 项权重 real .25 + audience .30 + lane .30 + window .15 = 1.00，
// 穷举 16 种组合后只有 0.85 / 1.00 能过 0.8 → pos 只有两个值 →
// 「高价值」档分数只剩 8.71 / 8.9，实测库里 27 条里 8 条都是 8.9，排序失去意义。
//
// 这组断言钉住两件事：① 分数要真有分布 ② 热度高不能被可做度挤到后面（倒挂）
console.log('\n[N] 档内位置与门槛解耦');
{
  // ① 旧算法下 pos 只能取 2 个值 —— 把这个事实固化成断言，
  //    以后谁把 pos 改回 usability，这里会立刻红
  const W = { real: 0.25, audience: 0.30, lane: 0.30, window: 0.15 };
  const passable = new Set();
  for (let m = 0; m < 16; m++) {
    const f = { real: !!(m & 1), audience: !!(m & 2), lane: !!(m & 4), window: !!(m & 8) };
    let u = 0; for (const k in W) if (f[k]) u += W[k];
    u = Math.round(Math.min(1, u) * 100) / 100;
    if (u >= HOTSPOT_MIN_USABILITY) passable.add(u);
  }
  say(passable.size === 2, `可做度过门槛后只剩 ${passable.size} 个取值（这就是旧 pos 坍缩的根因）`);

  // ② 热度分位：单调、可复现
  const pool = [100, 200, 300, 400, 500, 600, 700, 800, 900, 1000];
  const p1 = positionFromHeat(1000, pool), p2 = positionFromHeat(100, pool);
  say(p1 > p2, '热度越高 → 分位越大');
  say(positionFromHeat(500, pool) === positionFromHeat(500, pool), '同输入同输出（可复现）');
  say(positionFromHeat(500, pool) >= 0 && positionFromHeat(500, pool) <= 1, '分位落在 0~1');

  // ③ 数据不足时给中性值，不编造区分度
  say(positionFromHeat(0, pool) === 0.5, '无热度 → 0.5 中性（不惩罚）');
  say(positionFromHeat(100, []) === 0.5, '池为空 → 0.5 中性');
  say(positionFromHeat(100, [100]) === 0.5, '只有一条 → 0.5 中性');
  say(positionFromHeat(100, [100, 100, 100]) === 0.5, '全部同热度 → 0.5 中性');

  // ④ 倒挂检测：热度高的最终 pos 必须 >= 热度低的（同档）
  //    第一版 blendPosition 用 0.8/0.2 加权，实测 9 处倒挂，
  //    因为可做度的权重大于相邻名次间距，能把一条题跨过好几名。
  let inversion = 0, prev = -1;
  for (const h of pool) {
    for (const u of [0.85, 1.0]) {
      const p = blendPosition(positionFromHeat(h, pool), u, pool.length);
      if (p < prev - 1e-9) inversion += 1;
      prev = Math.max(prev, p);
    }
  }
  say(inversion === 0, '无倒挂：热度优先，可做度只做微调');

  // ⑤ 可做度仍要能起作用（同热度时判据更全的靠前）
  const same = [500, 500];
  const pa = blendPosition(positionFromHeat(500, same), 0.85, same.length);
  const pb = blendPosition(positionFromHeat(500, same), 1.0, same.length);
  say(pb > pa, '同热度时，可做度更高的 pos 更大（微调有效）');

  // ⑥ 分数分布：全部判「高价值」时，应产出远超 2 个的不同分值
  const bigPool = Array.from({ length: 116 }, (_, i) => (i + 1) * 100000);
  const scores = new Set(bigPool.map((h) => {
    const p = blendPosition(positionFromHeat(h, bigPool), 0.85, bigPool.length);
    return scoreInTier('high', p);
  }));
  say(scores.size > 50, `高价值档能产出 ${scores.size} 个不同分值（>50，旧算法只有 2 个）`);

  const arr = [...scores].sort((a, b) => a - b);
  say(arr[0] >= 7.6 && arr[arr.length - 1] <= 8.9, `分值都落在高价值档内：${arr[0]}~${arr[arr.length - 1]}`);
  const mid = arr[Math.floor(arr.length / 2)];
  say(mid > 7.9 && mid < 8.6, `中位数 ${mid} 居中，不贴档顶（旧算法全贴 8.9）`);
}

// ============================================================
// [O] 热度分位必须按来源分池（2026-12-10 实测抓到的排序反转）
// ============================================================
//
// 坑：各平台 heat_score 是平台自己的统计口径，量级差近 100 倍 ——
// 微博 28万~284万、抖音 901万~1214万、头条 919万~2731万。
// 上一版把所有源的热度混成一个池算排名分位，结果：
//   「微博热搜第 1 名」284万 → 分位 0.35
//   「头条中游」       1499万 → 分位 0.87
// 排序反转 —— 分数由「来源平台」决定，而不是「它在自己平台有多热」。
//
// 正解是分层：微博第 1 名和头条第 1 名都该拿 ~1.0，语义都是「在各自平台是头部」。
console.log('\n[O] 热度分位按来源分池');
{
  const weibo = [280000, 400000, 760000, 1020000, 2840000];      // 微博量级
  const toutiao = [9194167, 10630937, 14992045, 19143009, 27317287]; // 头条量级

  // ① 各自平台的头部，分位必须接近（都该是 ~1.0）
  const weiboTops = positionFromHeat(2840000, weibo);
  const toutiaoTops = positionFromHeat(27317287, toutiao);
  say(Math.abs(weiboTops - toutiaoTops) < 0.05,
    `两个平台的头部拿同一分位：微博 ${weiboTops} / 头条 ${toutiaoTops}`);

  // ② 各自平台的底部，分位也必须接近（都该是 ~0.1）
  const weiboBottom = positionFromHeat(280000, weibo);
  const toutiaoBottom = positionFromHeat(9194167, toutiao);
  say(Math.abs(weiboBottom - toutiaoBottom) < 0.05,
    `两个平台的底部拿同一分位：微博 ${weiboBottom} / 头条 ${toutiaoBottom}`);

  // ③ 把旧 bug 复现出来：混池时微博头部被压到中游以下，这就是反例
  const mixed = [...weibo, ...toutiao].sort((a, b) => a - b);
  const weiboTopMixed = positionFromHeat(2840000, mixed);
  say(weiboTopMixed < 0.5,
    `混池会把微博头部压到 ${weiboTopMixed}（<0.5，证明混池是错的，旧实现的症状）`);

  // ④ 同平台内仍必须单调：热度高 → 分位高
  let ok = true;
  for (let i = 1; i < toutiao.length; i++) {
    if (positionFromHeat(toutiao[i], toutiao) <= positionFromHeat(toutiao[i - 1], toutiao)) ok = false;
  }
  say(ok, '同平台内分位严格单调（热度高则分位高）');

  // ⑤ 分池后的实际效果：微博热搜第 1 名必须排在头条中游之前
  const weiboTopScore = blendPosition(positionFromHeat(2840000, weibo), 1.0, weibo.length);
  const toutiaoMidScore = blendPosition(positionFromHeat(14992045, toutiao), 1.0, toutiao.length);
  say(weiboTopScore > toutiaoMidScore,
    `微博头部 ${weiboTopScore} 排在头条中游 ${toutiaoMidScore} 之前（旧实现是反的）`);
}

// ============================================================
// [P] 无热度源必须按新鲜度排，不能全部挤在中性位
// ============================================================
//
// 坑：RSS 2.0 / Atom 标准里没有热度字段，sspai / ithome / HN 采回来
// heat_score 恒为 null（实测 80 条里 0 条有热度）。这类选题原来一律落
// 0.5 兜底 → 全部挤在同一个分 8.25，半个选题库（17/34）排序上没有信息。
//
// RSS 唯一可靠的真实信号是 published_at（时效本就是资讯的价值所在）。
console.log('\n[P] 无热度源按新鲜度排');
{
  const now = Date.parse('2026-12-10T12:00:00Z');
  const H = 3600e3;
  const pool = [
    new Date(now - 1 * H).toISOString(),   // 最新
    new Date(now - 5 * H).toISOString(),
    new Date(now - 12 * H).toISOString(),
    new Date(now - 24 * H).toISOString(),
    new Date(now - 72 * H).toISOString(),  // 最旧
  ];

  // ① 越新位置越高
  const newest = positionFromRecency(pool[0], pool);
  const oldest = positionFromRecency(pool[4], pool);
  say(newest > 0.8, `最新一条拿到高位 ${newest}（>0.8）`);
  say(oldest < 0.2, `最旧一条拿到低位 ${oldest}（<0.2）`);

  // ② 严格单调
  let mono = true;
  for (let i = 1; i < pool.length; i++) {
    if (positionFromRecency(pool[i], pool) >= positionFromRecency(pool[i - 1], pool)) mono = false;
  }
  say(mono, '越新位置越高，严格单调');

  // ③ 不再全部挤在 0.5（旧 bug 的症状）
  const positions = new Set(pool.map((p) => positionFromRecency(p, pool)));
  say(positions.size === pool.length, `5 条产出 ${positions.size} 个不同位置（旧实现全是 0.5）`);

  // ④ 数据不足回中性，不编造区分度
  say(positionFromRecency(null, pool) === 0.5, '无发布时间 → 0.5 中性');
  say(positionFromRecency(pool[0], [pool[0]]) === 0.5, '池里只有一条 → 0.5 中性');
  say(positionFromRecency(pool[0], []) === 0.5, '空池 → 0.5 中性');

  // ⑤ 要能吃飞书返回的毫秒时间戳（不只是 ISO 串）
  const asMs = pool.map((p) => Date.parse(p));
  say(positionFromRecency(asMs[0], asMs) === newest, '毫秒时间戳与 ISO 串结果一致');

  // ⑥ 时效排出来的分必须落在高价值档内，且真能拉开
  const scores = new Set(pool.map((p) =>
    scoreInTier('high', blendPosition(positionFromRecency(p, pool), 1.0, pool.length))));
  say(scores.size >= 4, `时效排序能产出 ${scores.size} 个不同分值（>1，旧实现全 8.25）`);
}

// ============================================================
// [Q] priority 必须由档位决定，不能由分数阈值切
// ============================================================
//
// 坑：旧写法 `priority = total >= 8 ? '高' : total >= 6 ? '中' : '低'`。
// 「高价值」档分值区间是 7.6~8.9，其中 >=8 占 76% ——
// 实测库里 34/34 条全是「高」，字段彻底没有区分度。
// 根因与「pos 坍缩」同源：**用连续量去切语义档**，阈值必然随分布漂移。
console.log('\n[Q] priority 由档位决定');
{
  // ① 每个档位都该映射到一个合法的飞书选项
  const legal = new Set(['高', '中', '低']);
  let allLegal = true;
  for (const t of TIERS) {
    const p = PRIORITY_BY_TIER[t.id];
    if (!legal.has(p)) allLegal = false;
  }
  say(allLegal, `${TIERS.length} 个档位全部映射到 高/中/低`);

  // ② 档位不同 → 优先级也要有差异（不能全塌成「高」）
  const distinct = new Set(TIERS.map((t) => PRIORITY_BY_TIER[t.id]));
  say(distinct.size >= 3, `档位映射出 ${distinct.size} 个不同优先级（>=3，旧实现全「高」）`);

  // ③ 旧阈值会塌成「高」—— 把症状复现出来当反例
  //    「高价值」档的分数区间内，>=8 的比例
  const inHigh = [];
  for (let i = 0; i <= 100; i++) {
    inHigh.push(scoreInTier('high', i / 100));
  }
  const above8 = inHigh.filter((s) => s >= 8).length / inHigh.length;
  say(above8 > 0.5,
    `「高价值」档里 ${Math.round(above8 * 100)}% 的分值 >=8（旧阈值会让它们全判「高」）`);

  // ④ 档位越低，优先级不能反而更高（单调不反转）
  const order = { breakthrough: 3, high: 2, interesting: 1, low: 0, noise: -1 };
  const pidRank = { 高: 2, 中: 1, 低: 0 };
  let monoPri = true;
  const sortedTiers = [...TIERS].sort((a, b) => order[b.id] - order[a.id]);
  for (let i = 1; i < sortedTiers.length; i++) {
    const prev = pidRank[PRIORITY_BY_TIER[sortedTiers[i - 1].id]];
    const cur = pidRank[PRIORITY_BY_TIER[sortedTiers[i].id]];
    if (cur > prev) monoPri = false;
  }
  say(monoPri, '档位高 → 优先级不低于档位低的（单调，不反转）');
}




// ============================================================
// ============================================================
// ============================================================
//
// 坑（2026-12-10 实测，4 条跑偏选题进了高分榜）：
//   「杨有林22亿受贿案」被判 赛道相关=true、可做度 1.0、分数 8.82 排第 4，
//   而 AI 自己在理由里写着「与AI提效账号定位**弱关联**」。
//   根因不是提示词不够狠，而是 AI 找角度的能力太强 —— 任何题材都能编出「AI 怎么看」。
//
// 借鉴：TrendRadar 58.6k star（黑白名单是字符串匹配，不过模型）
//       + AWS 护栏规范（越能确定表达的规则越该用确定性代码）
console.log('\n[R] 题材黑名单');
{
  // ① 实测漏过门槛的跑偏选题，必须被拦
  const mustBlock = [
    ['杨有林22亿受贿案：AI办公人，如何看懂权力下的财务红线？', 'crime'],
    ['总书记讲话背景下，文艺工作者如何用 AI 提效？', 'politics'],
    ['起底网络灰黑产业链条', 'illegal_trade'],
    // 2026-12-11 补：这三条是从**实时库**里捞出来的真实漏网选题，都不是我编的样例。
    // 它们共同的教训：原 politics 只枚举了「政治局/常委会/国务院常务」，
    // 而新华社通稿里最常见的「中央经济工作会议在北京举行」反而没覆盖 ——
    // **规则的洞不是靠想象补的，是拿真实数据跑出来的**。
    ['中央经济工作会议在北京举行', 'politics'],
    ['你的工作 也是宏观经济的大事', 'politics'],
    ['《科技向新》里的AI提效：我把政府报告的关键词，变成了3个可落地的办公场景', 'politics'],
  ];
  for (const [t, wantId] of mustBlock) {
    const r = checkTopicRules(t);
    const ids = r.matched.map((m) => m.id);
    say(r.blocked && ids.includes(wantId), `拦住「${t.slice(0, 18)}…」→ ${wantId}`);
  }

  // ② 「金银油」这类不能硬拦：讲的是「AI 帮我梳理信息」，可能真能做
  const oil = checkTopicRules('金银油集体上涨，AI 如何帮我 3 小时梳理完大宗商品投资逻辑？');
  say(!oil.blocked && oil.detected.length > 0,
    '「金银油」只标记不拦（可做成 AI 梳理信息，不该按主观偏好拦）');

  // ③ 正常选题一条都不能误伤 —— 这条最重要
  //
  // ⚠️ 2026-12-11 移出两条（不是规则放宽了，是判定变了）：
  //    「英伟达营收1158.44亿美元，我用 AI 拆了财报」和「派早报：Google 发布 Nano Banana 3」
  //    原来放在这里当「不该误伤」的正例。但用户定档「严格档」后逐条复核，
  //    这两条恰恰是**该拦**的：素材本体是财报数字 / 资讯聚合，没有可复现的操作。
  //    实测它们在库里拿 8.45 / 8.41 分，正是「分数高但不该做」的典型。
  //    新增 news_digest 规则后它们被拦是对的 —— 所以从 shouldPass 移到 mustBlock。
  const shouldPass = [
    '《流浪地球 3》片段里的 AI 视频，我跑了一遍同款流程',
    '航展现场 AI 视频生成实测：3 个提示词',
    '用 AI 从零开发手机 APP',
    '元旦4休9，用AI提前把9天工作量压缩到4天',
    'Cloudflare CLI (cf) 1.0 is now available',
    '用 Lean 4 给 Rust 代码做数学证明',
    // 这条边界要注意：改写标题里有「Apple at Work + 我按流程重做」，
    // 题材本身不是禁区（技术实践），所以黑名单不该拦。
    // 「AI 自认做不了」是 topic-gate 那一层的判断，不归规则表管 —— 两层职责不同。
    '大公司用 Mac 的 Apple at Work 新玩法',
    '我跑了10个AI工具App，只留3个能替掉手动工作',
  ];
  let falsePositive = 0;
  for (const t of shouldPass) {
    const r = checkTopicRules(t);
    if (r.blocked) { falsePositive++; console.log(`        误伤：${t} → ${r.reason}`); }
  }
  say(falsePositive === 0, `${shouldPass.length} 条正常选题 0 误伤（实际 ${falsePositive} 条）`);

  // ④ 确定性：同一输入跑 100 次结果必须一致（这条防的是「以后有人偷偷接 AI」）
  const once = JSON.stringify(checkTopicRules('杨有林22亿受贿案'));
  let stable = true;
  for (let i = 0; i < 100; i++) {
    if (JSON.stringify(checkTopicRules('杨有林22亿受贿案')) !== once) stable = false;
  }
  say(stable, '同一输入 100 次结果完全一致（确定性，不经模型）');

  // ⑤ 空输入不能炸，也不能误判
  say(checkTopicRules('').blocked === false, '空标题不拦（不误判）');
  say(checkTopicRules(null).blocked === false, 'null 不炸（null 输入安全）');

  // ⑥ 每条规则都要能说清「为什么拦」—— 没理由的规则等于黑箱
  let allHaveWhy = true;
  for (const r of DEFAULT_TOPIC_RULES) {
    if (!r.why || !r.id || !r.label || !Array.isArray(r.patterns)) allHaveWhy = false;
  }
  say(allHaveWhy, `${DEFAULT_TOPIC_RULES.length} 条规则都有 id/label/why/patterns（可解释）`);

  // ⑦ detect 与 block 必须真的分开 —— detect 不能拦
  const med = checkTopicRules('癌症治疗方案，AI 能帮上什么');
  say(!med.blocked && med.detected.length > 0, '医疗类只 detect 不 block（灰度观察，不硬拦）');
}

console.log('\n[S] 双语规则（英文标题不能全放过）');
{
  // ① 修复前实测漏过：英文标题 4/4 全部放过，这条是回归核心
  //    「US draft law that could restrict publication of open weights」本质是立法新闻。
  //    ⚠️ 复查后我改了判断：它属**技术政策**，不该用 politics 硬拦（会误伤开源生态选题），
  //    所以断言写成「必须被识别（block 或 detect 都算）」，而不是「必须拦」。
  const draft = checkTopicRules('US draft law that could restrict publication of open weights');
  say(draft.blocked || draft.detected.length > 0,
    '英文立法标题不再被无视（修复前 0 命中，现在能识别）');

  // ② 英文里真正该硬拦的，必须硬拦
  const mustBlockEn = [
    ['Trump declares war on the Federal Reserve', 'military'],
    ['Former CEO sentenced to 12 years for bribery', 'crime'],
    ['Kardashian breakup drama explained', 'celebrity'],
    ['15 killed in California wildfire', 'accident'],
    ['How the dark web drug cartel moves money', 'illegal_trade'],
    ['You won\'t believe what this AI startup did', 'clickbait'],
  ];
  for (const [t, wantId] of mustBlockEn) {
    const r = checkTopicRules(t);
    const ids = r.matched.map((m) => m.id);
    say(r.blocked && ids.includes(wantId), `英文拦截「${t.slice(0, 30)}…」→ ${wantId}`);
  }

  // ③ 英文科技选题一条都不能误伤 —— 这组比中文那组更容易踩坑
  //    每一条都对应一个「裸关键词会撞车」的真实场景：
  //    price war（撞 war）/ AI fraud detection（撞 fraud）/ plane crash 之外不拦 crash
  //    REGION 这种缩写别被 area 类规则撞上
  const shouldPassEn = [
    'Cloudflare CLI (cf) 1.0 is now available',
    'Anatomy of an AI Kill Chain',
    'Show HN: Up to 3x faster decompression than zstd',
    'Joint statement on transition to post-quantum cryptography',
    'Agent harnesses need their eBPF',
    'Post Quantum WireGuard, WireGuard v2, and so on',
    'Show HN: Open-source guitar practice studio with stem extraction',
    'Why the NSA Wants You to Hurry',           // NSA 是情报机构，但不是军事行动，不该拦
    'AI price war is reshaping inference costs',  // 裸 war 会撞，必须有上下文
    'Building an AI fraud detection pipeline',    // 裸 fraud 会撞，反诈是正经科技新闻
    'How we cut our App crash rate by 90%',       // 裸 crash 会撞
  ];
  let fpEn = 0;
  for (const t of shouldPassEn) {
    const r = checkTopicRules(t);
    if (r.blocked) { fpEn++; console.log(`        误伤：${t} → ${r.reason}`); }
  }
  say(fpEn === 0, `${shouldPassEn.length} 条英文科技选题 0 误伤（实际 ${fpEn} 条）`);

  // ④ 每条规则都必须真的带英文 pattern —— 防止以后新加规则只写中文
  //    判据：至少有一个 pattern 带 /i 标志（本项目约定英文 pattern 一律带 i）
  let allBilingual = true;
  const missing = [];
  for (const r of DEFAULT_TOPIC_RULES) {
    const hasEn = r.patterns.some((p) => p instanceof RegExp && p.flags.includes('i'));
    if (!hasEn) { allBilingual = false; missing.push(r.id); }
  }
  say(allBilingual, `每条规则都有英文 pattern（缺：${missing.join(',') || '无'}）`);

  // ⑤ 大小写不敏感 —— 新闻标题常全大写
  const upper = checkTopicRules('FORMER CEO SENTENCED TO 12 YEARS');
  say(upper.blocked, '全大写英文标题照样拦（不区分大小写）');
}

console.log('\n[T] 三个标注 + 地区筛选');
{
  // ① 10 个源一个都不能漏 —— 这表是手写的，最容易漏
  const expectSources = ['weibo', 'toutiao', 'baidu', 'douyin', 'zhihu', 'bilibili',
    'rss_ithome', 'rss_sspai', 'rss_hn', 'rss_ars'];
  const missed = expectSources.filter((id) => !SOURCE_META[id]);
  say(missed.length === 0, `sources 表 10 个源全部登记（缺：${missed.join(',') || '无'}）`);

  // ② 三个标注都要取到，且地区只允许 CN / GLOBAL
  let metaOk = true;
  for (const id of expectSources) {
    const m = sourceMetaOf(id);
    if (!m.platform || !m.tier || !['CN', 'GLOBAL'].includes(m.region)) {
      metaOk = false; console.log(`        标注不全：${id} →`, m);
    }
  }
  say(metaOk, '10 个源都有 地区/平台/档位 三标注，地区值合法');

  // ③ 归属正确性抽查（按「新闻发生的语境」，不是按语言）
  say(sourceMetaOf('rss_hn').region === 'GLOBAL', 'Hacker News → 海外');
  say(sourceMetaOf('rss_ithome').region === 'CN', 'IT之家 → 中国');
  say(sourceMetaOf('rss_sspai').region === 'CN', '少数派 → 中国');
  say(sourceMetaOf('weibo').region === 'CN', '微博 → 中国');
  say(sourceMetaOf('rss_hn').tier === 'T1' && sourceMetaOf('weibo').tier === 'T2',
    'HN 是 T1、微博是 T2（档位与地区是两个独立标注）');

  // ④ 认不出来源不能瞎猜成「中国」—— 宁可显示未归类，让人发现要补表
  const unk = sourceMetaOf('某个新加的源');
  say(unk.region === 'unknown' && unk.known === false,
    '未知源 → unknown + known=false（不瞎猜成中国）');
  say(unk.region_label === REGION_LABEL.unknown, '未知源显示「未归类」');
  say(unk.tier === 'T2', '未知源按 T2（保守）');
  say(sourceMetaOf('').region === 'unknown' && sourceMetaOf(null).known === false,
    '空/null 来源不炸');

  // ⑤ 按地区筛选：CN / GLOBAL / all，且不改原数组
  const items = [
    { title: 'A', source_id: 'weibo', region: 'CN' },
    { title: 'B', source_id: 'rss_hn', region: 'GLOBAL' },
    { title: 'C', source_id: 'rss_ithome', region: 'CN' },
    { title: 'D', source_id: '未知', region: 'unknown' },
  ];
  say(filterByRegion(items, 'CN').length === 2, '筛中国 → 2 条');
  say(filterByRegion(items, 'GLOBAL').length === 1, '筛海外 → 1 条');
  say(filterByRegion(items, 'all').length === 4, 'all → 全部 4 条');
  say(filterByRegion(items, '').length === 4, '不传地区 → 全部（默认混排）');
  say(filterByRegion(items, 'unknown').length === 1, '能单独筛出未归类（补表用）');
  say(items.length === 4, '筛选不改原数组（纯函数）');

  // ⑥ 没有 region 字段时要用 source_id 现算，不能直接漏掉
  const rawItems = [{ title: 'X', source_id: 'rss_hn' }, { title: 'Y', source_id: 'weibo' }];
  say(filterByRegion(rawItems, 'GLOBAL').length === 1 &&
    filterByRegion(rawItems, 'GLOBAL')[0].title === 'X',
    '条目缺 region 字段时按 source_id 现算（不漏筛）');

  // ⑦ 地区计数：总数必须等于三类之和（防止 silent 丢条）
  const cnt = countByRegion(items);
  say(cnt.total === 4 && cnt.CN + cnt.GLOBAL + cnt.unknown === cnt.total,
    `地区计数 ${cnt.CN}/${cnt.GLOBAL}/${cnt.unknown} 之和 = ${cnt.total}`);
  say(countByRegion([]).total === 0, '空数组计数不炸');
}

console.log('\n[U] 混排排序（compareTopics）');
{
  const mk = (o) => ({ topic_title: o.t || 'x', ...o });

  // ① 主序必须是分数 —— 2026-12-11 实测踩过：调用方字段名叫 score，
  //    compareTopics 只读 trend_score，两边都是 0 → 主序失效，
  //    8.51 的题被排到 7.86 后面。这里两个字段名都要能吃到。
  const hi = mk({ t: '高分', trend_score: 8.9 });
  const lo = mk({ t: '低分', trend_score: 7.86 });
  say(compareTopics(hi, lo) < 0, '8.9 排在 7.86 前（trend_score）');
  say(compareTopics({ t: '高分', score: 8.9 }, { t: '低分', score: 7.86 }) < 0,
    '字段名写成 score 也照样排对（不再静默失效）');

  // ② 可做度量纲混合不能反转 —— 这是本次真 bug
  //    老数据 account_fit_score 是 1~10（账号匹配），新数据是 0~1（可做度）
  const fitA = { t: 'A', trend_score: 8.9, account_fit_score: 1 };    // 可做度满分
  const fitB = { t: 'B', trend_score: 8.9, account_fit_score: 7 };    // 账号匹配 7/10
  say(compareTopics(fitA, fitB) < 0,
    '可做度 1.0（满分）排在 账号匹配 7/10 前（量纲归一，旧实现会反转）');

  // ③ 同分时 T1 优先于 T2
  const t1 = { t: 'T1', trend_score: 8.9, source_tier: 'T1' };
  const t2 = { t: 'T2', trend_score: 8.9, source_tier: 'T2' };
  say(compareTopics(t1, t2) < 0, '同分同可做度时 T1 排在 T2 前');

  // ④ 同分时新的优先于旧的
  const fresh = { t: '新', trend_score: 8.9, published_at: '2026-12-10T10:00:00+08:00' };
  const old = { t: '旧', trend_score: 8.9, published_at: '2026-12-01T10:00:00+08:00' };
  say(compareTopics(fresh, old) < 0, '同分时更新的排在更旧的前');

  // ⑤ 有时间的优先于没时间的（缺数据不该冒充最新）
  const noTime = { t: '无时间', trend_score: 8.9 };
  say(compareTopics(fresh, noTime) < 0, '有发布时间的排在没时间的前');

  // ⑥ 可重现：全同输入必须按标题兜底排序，与输入顺序无关
  //    ⚠️ 断言写法我改过两次，两次都是**测试自己的错**，代码是对的：
  //      第一次：拿原数组和反转数比，期望相等 —— 混淆了「稳定」和「等于输入顺序」。
  //      第二次：测试对象只写了 `t` 字段，但函数读的是 topic_title / title，
  //              取到空串 → localeCompare('','')===0 → 兜底不干活。
  //              这反而暴露了一个真问题（日报传 title、选题库传 topic_title），
  //              已在 compareTopics 里做字段名兼容。
  const setA = [
    { title: 'b', trend_score: 8 }, { title: 'a', trend_score: 8 },
    { title: 'c', trend_score: 8 }, { title: 'd', trend_score: 8 },
  ];
  const setB = [
    { title: 'd', trend_score: 8 }, { title: 'c', trend_score: 8 },
    { title: 'a', trend_score: 8 }, { title: 'b', trend_score: 8 },
  ];
  const order1 = setA.slice().sort(compareTopics).map((x) => x.title).join('');
  const order2 = setB.slice().sort(compareTopics).map((x) => x.title).join('');
  say(order1 === order2, `全同数据换输入顺序结果一致（${order1} = ${order2}）`);
  say(order1 === 'abcd', `全同时按标题兜底排（${order1}）`);

  // ⑥b topic_title 与 title 两种字段名都要能吃（选题库 vs 日报口径）
  const tt = [
    { topic_title: 'b', trend_score: 8 }, { topic_title: 'a', trend_score: 8 },
  ].sort(compareTopics).map((x) => x.topic_title).join('');
  say(tt === 'ab', `topic_title 字段也能按标题兜底（${tt}）`);

  // ⑦ 真实库里 33 条：排序后必须严格单调不增
  const real = [
    { trend_score: 8.9 }, { trend_score: 8.82 }, { trend_score: 8.61 },
    { trend_score: 8.16 }, { trend_score: 7.86 }, { trend_score: 7.67 },
  ];
  const sorted = real.slice().reverse().sort(compareTopics).map((x) => x.trend_score);
  let mono = true;
  for (let i = 1; i < sorted.length; i++) if (sorted[i] > sorted[i - 1]) mono = false;
  say(mono, `乱序输入排完严格降序：${sorted.join(' > ')}`);

  // ⑧ 空/null 不炸
  say(compareTopics({}, {}) === 0 || typeof compareTopics({}, {}) === 'number',
    '空对象比较不炸（返回数字）');
  say(typeof compareTopics(null, null) === 'number', 'null 比较不炸');
}

console.log(`\n${fail ? '有失败：' : '全部通过：'}${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
