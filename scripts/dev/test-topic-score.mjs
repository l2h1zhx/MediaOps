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

console.log(`\n${fail ? '有失败：' : '全部通过：'}${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
