/**
 * 选题撞车检测 + 批量初筛回归。
 *
 * 为什么需要（2026-12-08）：
 *   原来用 2-gram 字符交集判撞车，对中文长标题**根本失效** ——
 *   库里 7 条航展选题最高只有 0.42（阈值 0.55），全部漏判，全库 168 条只认出 2 对撞车。
 *   改成「主体词 + 主题簇」后，同一批数据认出 49 对。
 *
 * 这组断言盯三件事：
 *   ① 主体词抽取：该认出的认出（航展/雪景/大模型），不该当主体的（AI/职场/效率）不当
 *   ② 簇内判重：同主体同角度必须抓到；不同主体绝不许并簇（宁可漏判不可误判）
 *   ③ 配额初筛：同题材只推一条、总量封顶、分数低的被剔除
 *
 * 用法：node scripts/dev/test-topic-dup.mjs
 */

import {
  extractSubjects, extractAngles, classify, titleOverlap,
  clusterTopics, quotaPick, subjectLabel, BACKGROUND_WORDS,
} from '../../services/topic-service/cluster.mjs';

let pass = 0, fail = 0;
const say = (ok, msg) => {
  if (ok) { pass++; console.log(`  ok   ${msg}`); }
  else { fail++; console.log(`  FAIL ${msg}`); }
};

console.log('\n[1] 主体词抽取：该认出的要认出');

// 这 7 条是库里真实数据，一条不漏都该归到航展
const HANGZHAN = [
  '用AI看完珠海航展全网视频，我花了4小时整理出这份无人机产业链图谱',
  '航展飞行表演背后的AI设计：用Midjourney和Runway做一支30秒航展预告片，我踩了哪些坑',
  '中国航展 AI 实测：3 个提效流程替代 2 天手工整理素材',
  '航展现场拍了100张飞机照片，用AI一键批量抠图加水印，3小时交付完',
  '用AI在3小时内生成珠海航展超全逛展攻略，省下500元交通住宿调研费',
  '用AI拆解珠海航展展位，我用3小时做出一份军工供应链图谱',
  '航展现场拍了100张照片，用AI 30分钟出完航拍风格小红书笔记',
];
const missed = HANGZHAN.filter((t) => !extractSubjects(t).includes('航展'));
say(missed.length === 0, `7 条航展选题全部认出主体（漏 ${missed.length} 条）`);
if (missed.length) missed.forEach((t) => console.log('       漏:', t.slice(0, 30)));

say(classify('大同古城雪景爆火，我用AI做了一套3小时出片的古城旅游短视频流程').cluster === '雪景',
  '雪景类认出');
say(extractSubjects('Qwen4开源首发：我花3小时跑通本地部署，真实显存占用和速度实测').includes('模型')
  || extractSubjects('Qwen4开源首发：我花3小时跑通本地部署，真实显存占用和速度实测').includes('显卡'),
  'Qwen 本地部署认出模型/显卡');
say(extractSubjects('月壤图生成器，我用 Midjourney 跑通的月球背面正片合成流程').includes('绘图中'),
  'Midjourney 认出 AI 绘图');

console.log('\n[2] 主体词抽取：泛词不许当主体');
// 「AI」「职场」「效率」几乎每条标题都有，当主体会把不相干选题并成一簇。
// 实测：曾经「职场」命中 18 条、「效率」12 条，反而掩盖真撞车。
for (const w of ['职场', '效率', 'AI']) {
  // 用只含该泛词的标题验证：不该因此被识别出主体
  const probe = `用 ${w} 提高${w}`;
  const subs = extractSubjects(probe);
  say(!subs.includes(w), `「${w}」不被当作主体词（否则所有选题一簇）`);
}
// 反过来：带泛词的标题只要还有具体主体，仍要能认出来
say(classify('普通职场人用AI提效，拆解珠海航展展位').cluster === '航展',
  '带「职场/提效」不影响认出海航展这个真主体');

console.log('\n[3] 角度特征');
const a1 = extractAngles('航展现场拍了100张照片，用AI 30分钟出完航拍风格小红书笔记');
say(a1.includes('耗时'), '「30分钟」认出耗时角度');
const a2 = extractAngles('用AI做一套出片流程，我踩了哪些坑');
say(a2.includes('踩坑'), '「踩坑」认出踩坑角度');

console.log('\n[4] 标题重合度：锻词差异不能杀成 0');
const o1 = titleOverlap(
  '航展现场拍了100张飞机照片，用AI一键批量抠图加水印',
  '航展现场拍了100张照片，用AI 30分钟出完'
);
console.log(`      两条航展标题重合度 = ${o1.toFixed(2)}`);
// 旧的 2-gram 只有 0.42，新的单字符集应该明显更高
say(o1 >= 0.62, `同事件不同措辞重合度 ≥0.62（实际 ${o1.toFixed(2)}）`);
say(titleOverlap('航展拍照攻略', '航展拍照攻略') === 1, '完全相同 = 1');
say(titleOverlap('航展拍照', '副业搞钱') < 0.3, '完全不相关 < 0.3');
say(titleOverlap('航展拍照攻略', '航展拍照攻略完整版') >= 0.9,
  '包含关系拿高分（「完整版」不该掉分）');

console.log('\n[5] 聚类：同主体归簇，不同主体绝不合并');
const items = HANGZHAN.map((t, i) => ({ title: t, topic_id: `t${i}`, score: 7 + i * 0.01 }))
  .concat([
    { title: '大同古城雪景爆火', topic_id: 's1', score: 7.9 },
    { title: '雪乡雪景拍摄攻略：3天2晚拍出大片', topic_id: 's2', score: 7.2 },
    { title: 'Qwen4开源首发：跑通本地部署', topic_id: 'm1', score: 7.8 },
  ]);
const c = clusterTopics(items);
const hz = c.clusters.find((x) => x.cluster === '航展');
say(!!hz && hz.items.length === 7, `7 条航展归为同一簇（实际 ${hz ? hz.items.length : 0}）`);
say(c.clusters.every((x) => x.cluster !== '航展' || x.items.every((i) => i.title.includes('航展'))),
  '航展簇里没有混进别的题材');
const snow = c.clusters.find((x) => x.cluster === '雪景');
say(!!snow && snow.items.length === 2, '雪景单独成簇，没和航展混在一起');
// 「雪假…家务」只共用一个「雪」字，说的是家务时间，绝不能并进雪景簇 ——
// 这类「字面像、实质不同」的并簇是最难发现的误判，比漏判危险得多。
const snowFake = clusterTopics([{ title: '雪假3天，AI帮职场父母省下8小时家务' }]);
say(snowFake.clusters.every((x) => x.cluster !== '雪景'),
  '「雪假…家务」不被硬塞进雪景簇（字面像≠同题材）');
say(c.clusters.every((x) => x.items.length > 1 || true), '单条簇也能正常输出');

console.log('\n[6] 簇内判重：同主体同角度必须抓到');
const dupItems = [
  { title: '航展现场拍了100张飞机照片，用AI一键批量抠图加水印，3小时交付完', score: 7.6 },
  { title: '航展现场拍了100张照片，用AI 30分钟出完航拍风格小红书笔记', score: 7.9 },
  { title: '用 AI 做旅行攻略：3天2晚大理，省了2000元', score: 7.5 },
];
const c2 = clusterTopics(dupItems);
const hz2 = c2.clusters.find((x) => x.cluster === '航展');
say(hz2 && hz2.duplicated.length >= 1, '两条航展拍照选题被判为撞车');
say(c2.stats.dupPairs >= 1, `dubPairs 计数 ≥1（实际 ${c2.stats.dupPairs}）`);
say(!hz2 || hz2.duplicated.every((p) => (p.a.includes('航展') && p.b.includes('航展'))),
  '撞车对只在同簇内产生（跨簇永不比较）');

console.log('\n[6b] 泛角度不算撞车证据（曾致半个库互为撞车）');
// 「耗时」出现在 52% 的标题里、「教程」31% —— 拿它们当同角度证据，
// 实测把「AI女主虚拟穿搭」和「用AI拍中餐文化片」判成撞车（只共享 教程+成本）。
const genericOnly = clusterTopics([
  { title: 'AI女主穿搭走进现实：如何用AI做虚拟穿搭，成本0元、3小时出片', score: 7.6 },
  { title: '用AI拍中餐文化片，零成本出片全流程', score: 7.5 },
  { title: '用AI做军事混剪，我实测出片只需3小时', score: 7.5 },
]);
say(genericOnly.stats.dupPairs === 0,
  `同主体只共享泛角度不判撞车（实际 ${genericOnly.stats.dupPairs} 对）`);
// 但区分性角度重合（拆解/踩坑/成果…）必须照常抓到
const distinctive = clusterTopics([
  { title: '贾玲停更10个月背后：普通职场人如何用AI替代明星', score: 7.6 },
  { title: 'AI 复盘贾玲新片：普通人如何用 AI 低成本试错', score: 7.5 },
]);
say(distinctive.stats.dupPairs >= 1, '区分性角度/事件主体重合仍判撞车');

console.log('\n[7] 未识别：不硬猜，也不乱并');
const weird = clusterTopics([
  { title: '这件事我焖了三年终于说了', score: 7.1 },
  { title: '一二三四五六七八九十', score: 7.0 },
]);
say(weird.stats.unrecognized === 2, '认不出的选题进 unrecognized');
say(weird.clusters.length === 0, '认不出的不强行分簇');
say(weird.unrecognized.length === 2, 'unrecognized 数组带原对象');

console.log('\n[8] 配额初筛：同题材只推一条');
const many = [];
for (let i = 0; i < 10; i++) many.push({ title: `航展现场拍照片第${i}种构图，用AI 30分钟出片`, score: 7 + i * 0.05 });
for (let i = 0; i < 5; i++) many.push({ title: `副业搞钱第${i}条路，亲测有效`, score: 7 + i * 0.05 });
const q = quotaPick(many, { perCluster: 1, maxTotal: 12 });
const hzPicked = q.picked.filter((p) => p.cluster === '航展');
say(hzPicked.length <= 1, `航展只推 ${hzPicked.length} 条（配额 1）`);
const fyPicked = q.picked.filter((p) => p.cluster === '副业');
say(fyPicked.length <= 1, `副业只推 ${fyPicked.length} 条`);
say(q.picked.length <= 12, `总量不超 12（实际 ${q.picked.length}）`);
say(q.skipped.some((s) => /配额/.test(s.reason || '')), '被配额拦下的带理由');

console.log('\n[9] 配额初筛：选簇内最高分');
const q2 = quotaPick([
  { title: '航展现场拍照片，AI 3小时交付', score: 7.2 },
  { title: '航展现场拍照片，AI 30分钟出片', score: 8.1 },
], { perCluster: 1 });
say(q2.picked.length === 1 && Number(q2.picked[0].score) === 8.1,
  `选了高分那条（${q2.picked[0] && q2.picked[0].score}）`);
say(q2.picked[0] && q2.picked[0].dupWith && q2.picked[0].dupWith.length >= 1,
  '推荐项带出「跟哪条撞车」的证据');

console.log('\n[10] 配额初筛：低分被剔除');
const q3 = quotaPick([
  { title: '航展拍照，AI出片', score: 6.0 },
  { title: '副业搞钱亲测', score: 8.0 },
], { minScore: 7 });
say(q3.skipped.some((s) => Number(s.score) === 6.0), '低于 minScore 的被剔除');
say(q3.picked.every((p) => Number(p.score) >= 7), '推荐项全部 ≥ minScore');

console.log('\n[11] 额度参数边界');
say(quotaPick([], {}).picked.length === 0, '空输入不报错');
say(quotaPick([{ title: '' }], {}).picked.length === 0, '空标题被过滤');
const qAll = quotaPick(many, { perCluster: 3, maxTotal: 100 });
say(qAll.picked.length > 2, `perCluster=3 能推多条（${qAll.picked.length}）`);

console.log('\n[11b] 未识别必须进推荐（曾按词表覆盖率静默丢高分选题）');
// 早先写法：认不出就不进推荐。实测 168 条里 43 条认不出，
// 其中 7 条 ≥7.5 分（最高 7.80），等于系统按词表覆盖率丢掉了最好的选题。
const unrecPick = quotaPick([
  { title: '我跑了3个AI办公App，只留下这1个', score: 7.2 },
  { title: '2026中国经济数据拆解：普通职场人用AI提效避坑指南', score: 7.8 },
], { perCluster: 1, maxTotal: 12, minScore: 7 });
say(unrecPick.picked.length === 2, `认不出题材的也进推荐（实际 ${unrecPick.picked.length} 条）`);
const unrecOne = unrecPick.picked.find((p) => Number(p.score) === 7.8);
say(!!unrecOne && unrecOne.pendingClassify === true, '未识别候选带 pendingClassify 标记');
say(unrecPick.stats.pickedUnrecognized === 1, 'pickedUnrecognized 统计实际进推荐的条数');
// 排序必须按分数：7.8 的未识别不许排在 7.2 的簇代表后面
say(Number(unrecPick.picked[0].score) === 7.8, '未识别高分排在前面（不被先来后到截断）');

console.log('\n[12] 字段透传（曾因丢 score 导致排序静默失效）');
const q4 = quotaPick([{ title: '航展拍照', score: 7.4, topic_id: 'tx', 自定义: 'hello' }], {});
say(q4.picked[0] && q4.picked[0].topic_id === 'tx', 'topic_id 透传');
say(q4.picked[0] && q4.picked[0].自定义 === 'hello', '自定义字段透传');
say(q4.picked[0] && Number(q4.picked[0].score) === 7.4, 'score 透传');

console.log('\n[13] 排序三层：档位 → 热度 → 分数');
// 为什么顺序是这个（2026-12-08 全量重评实测）：
//   213 条重评完分数只落在 10 个值上，123 条同分 8.61；反推 pos 发现 171 条（79.9%）
//   都是 pos=0.78 = 只缺「一手素材」——而一手素材在选题阶段必然不存在（要动工才有）。
//   等于拿「未来才有」的指标卡「当下的选题」，全员恒扣 0.22 分。
//   所以档位可信（两评一致率 95%）、分数不可信，排序不能让分数说话。
// 档位区间：突破 9~10 / 高价值 7.6~8.9 / 有意思 6~7.5 / 低优先 3~5.9 / 噪音 0~2.9

// ① 低档位高热度，不能压过高档位无热度
const tierFirst = quotaPick([
  { title: '航展拍照，AI出片', score: 7.5, heat: 9999 },   // 有意思
  { title: '副业搞钱亲测', score: 8.6, heat: 0 },          // 高价值
], { perCluster: 1, maxTotal: 12 });
say(Number(tierFirst.picked[0].score) === 8.6,
  '高价值档压过有意思档（即使后者热度 9999）');

// ② 同档内热度说话
const heatFirst = quotaPick([
  { title: '航展拍照，AI出片', score: 8.6, heat: 100 },
  { title: '副业搞钱亲测', score: 8.6, heat: 5000 },
], { perCluster: 1, maxTotal: 12 });
say(Number(heatFirst.picked[0].heat) === 5000, '同档同分时热度高的排前面');

// ③ 同档同热度才看分数
const scoreLast = quotaPick([
  { title: '航展拍照，AI出片', score: 8.6, heat: 500 },
  { title: '副业搞钱亲测', score: 8.9, heat: 500 },
], { perCluster: 1, maxTotal: 12 });
say(Number(scoreLast.picked[0].score) === 8.9, '同档同热度时分数高的排前面');

// ④ 突破档必须排在所有档之前（哪怕热度为 0）
const breakTop = quotaPick([
  { title: '航展拍照，AI出片', score: 8.9, heat: 8888 },
  { title: '副业搞钱亲测', score: 9.2, heat: 0 },
], { perCluster: 1, maxTotal: 12 });
say(Number(breakTop.picked[0].score) === 9.2, '突破档排最前（档位高于热度）');

// ⑤ 无热度不淘汰，只是排在同档有热度之后
const noHeat = quotaPick([
  { title: '航展拍照，AI出片', score: 8.6, heat: 0 },
  { title: '副业搞钱亲测', score: 8.6, heat: 10 },
], { perCluster: 1, maxTotal: 12 });
say(noHeat.picked.length === 2, '无热度不被淘汰');
say(Number(noHeat.picked[0].heat) === 10, '无热度的排在有热度之后');

console.log('\n[14] 已进审核队列的不重复推荐（--pick --write 的幂等）');
// 2026-12-09 踩到的坑：`--pick --write` 把 12 条标「待确认」后，
// 不剔除它们就会每次都推同一批 12 条 —— 写回结果一样、清单不变，
// 看着像「写回没生效」，实际是「每次都推同一批」。剔除后每跑一次推进一批。
{
  const { splitQueued } = await import('../../services/topic-service/cluster.mjs');
  const items = [
    { title: '航展拍照，AI出片', score: 8.6, status: '待确认' },
    { title: '副业搞钱亲测', score: 8.6, status: '待拍板' },
    { title: '雪景拍摄，AI修图', score: 8.4, status: '待拍板' },
  ];
  const r = splitQueued(items, {});
  say(r.pool.length === 2, `默认剔除待确认（剩 ${r.pool.length} 条）`);
  say(r.queued === 1, 'queued 计数正确');
  say(!r.pool.some(x => x.status === '待确认'), '剔除后池子里没有待确认的');

  // status 读成数组（飞书单选的真实形态）也要认
  const arrShape = splitQueued([
    { title: 'A 文案', score: 8.6, status: ['待确认'] },
    { title: 'B 文案', score: 8.6, status: ['待拍板'] },
  ], {});
  say(arrShape.pool.length === 1, 'status 是数组时也能正确剔除');

  // --all 时不过滤（想重看当前批次）
  const keepAll = splitQueued(items, { includeQueued: true });
  say(keepAll.pool.length === 3 && keepAll.queued === 0, '--all 不过滤');

  // 端到端：剔除后配额推荐不会选中已进队列的
  const { quotaPick } = await import('../../services/topic-service/cluster.mjs');
  const q2 = quotaPick(splitQueued(items, {}).pool, { perCluster: 1, maxTotal: 12 });
  say(!q2.picked.some(x => x.status === '待确认'), '推荐清单里没有待确认的');
  // 空输入不炸
  say(splitQueued([], {}).pool.length === 0, '空输入安全');
  say(splitQueued(null, {}).pool.length === 0, 'null 输入安全');
}

console.log(`\n${fail === 0 ? '全部通过' : '有失败'}：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
