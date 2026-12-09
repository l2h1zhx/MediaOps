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
} from '../../services/topic-service/score-spec.mjs';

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

console.log(`\n${fail ? '有失败：' : '全部通过：'}${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
