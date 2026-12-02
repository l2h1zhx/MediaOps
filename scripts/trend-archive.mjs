/**
 * 热点库归档（trends 表瘦身）
 *
 * 一句话判据：**判过的、没留下东西的、已经过期的 -> 删。没判过的一律不删。**
 *
 * 分两档：
 *   1. 已判定（已忽略 / 已分析）
 *      且没有任何 topics 引用它，且没有摘要
 *      且采集时间超过 48 小时
 *      -> 删
 *   2. 未判定（新采集）
 *      只有超过 7 天还没轮到评估才删 —— 那种情况说明评估链路已经卡死一周，
 *      而一周前的热搜本身也确实没有价值了。
 *      但这类会单独计数报出来，不会混在第一档里静默消失。
 *
 * 为什么「未判定的不动」是核心约束：
 *   热点过时即死，48 小时删掉是合理的。但合理的只有那一半 ——
 *   真正会出事的是「还没被用过就删了」。
 *   你机器不是 24 小时开的，早上 10 点才开机。周五晚上采的那批，
 *   如果整个周末都没开机，到周一早上已经过去 60 小时：
 *   照 48 小时砍下去，它们连一次评估都没进过就被删了。
 *   所以删除门槛必须按【状态】先分层，按【时间】再收口。
 *   状态是「用没用过」的唯一凭证，时间只是「用完了还值不值留」的尺度。
 *
 * 永远不删：
 *   - 被任何 topics 引用的（断了溯源，复盘时说不清这个选题当时从哪条热搜来的）
 *   - 有摘要的（摘要 = 进过内容生产初筛，是候选素材）
 *   - 状态已采用的（人主动决定用它）
 *
 * 用法：
 *   node scripts/trend-archive.mjs                      只报告，不删（默认）
 *   node scripts/trend-archive.mjs --hours 24           放宽到 24 小时
 *   node scripts/trend-archive.mjs --apply              真删（会列清单再确认）
 *   node scripts/trend-archive.mjs --apply --yes        真删且不二次确认
 *
 * 默认 dry-run 是有意的：删的是飞书里的真实记录，本机无法恢复
 * （本地只存队列和执行记录，不存业务数据）。
 */

import { list, remove } from '../adapters/feishu/records.mjs';

const ARGV = process.argv.slice(2);
const APPLY = ARGV.includes('--apply');
const YES = ARGV.includes('--yes');

/**
 * 读数字参数。
 *
 * 不能用 `Number(x) || 默认值`：0 是合法值（--hours 0 = 判过的全删），
 * 会被 || 静默吞成默认值，配了等于没配。本项目已经踩过这个坑两次，
 * 这里统一用 Number.isFinite 判，不用 ||。
 */
function numArg(flag, dflt, { min = 0 } = {}) {
  const i = ARGV.indexOf(flag);
  const hit = ARGV.find((a) => a.startsWith(flag + '='));
  const raw = i >= 0 ? ARGV[i + 1] : hit ? hit.slice(flag.length + 1) : undefined;
  if (raw === undefined || raw === null || raw === '') return dflt;
  const n = Number(raw);
  return Number.isFinite(n) && n >= min ? n : dflt;
}

/** 判过的热点保留多久（小时） */
const KEEP_HOURS = numArg('--hours', 48);
/** 未判定的热点最多积压多久（天）—— 超过认为评估链路已卡死 */
const UNDECIDED_DAYS = numArg('--undecided-days', 7, { min: 1 });
/** 单批删除条数，出问题好收手 */
const CHUNK = 100;

/** 采集时间 -> 毫秒。飞书返回可能是 ISO 字符串，也可能是数字时间戳 */
function toMs(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return v;
  const s = String(v).trim();
  if (/^\d+$/.test(s)) return Number(s);
  const t = Date.parse(s.replace(' ', 'T'));
  return Number.isNaN(t) ? null : t;
}

/** 单选字段读回来可能是数组 */
function firstOf(v) {
  return Array.isArray(v) ? v[0] : v;
}

const fmt = (ms) => (ms == null ? '?' : new Date(ms).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }));

async function main() {
  const now = Date.now();

  console.log('热点库归档');
  console.log(`  已忽略 / 已分析 + 无引用 + 无摘要 + 满 ${KEEP_HOURS} 小时  -> 删`);
  console.log(`  新采集 超过 ${UNDECIDED_DAYS} 天仍未评估                -> 删（并报异常）`);
  console.log(`  已采用 / 被选题引用 / 有摘要                  -> 永远不删`);
  console.log(`  模式：${APPLY ? '实际删除' : '仅报告（加 --apply 才动手）'}`);
  console.log('');

  console.log('读取 trends / topics ...');
  const trends = await list('trends', { all: true });
  const topics = await list('topics', { all: true });
  console.log(`  trends = ${trends.length} 条，topics = ${topics.length} 条`);

  // ---- 1. 被选题引用的 trend_id 全集 ----
  // 宁可多留不可误删：trend_ids 是多选字段，读回值可能是字符串，
  // 也可能被包成 {text} / {name} 形状，三种都收。
  const referenced = new Set();
  for (const t of topics) {
    if (t.trend_ids == null) continue;
    const flat = Array.isArray(t.trend_ids) ? t.trend_ids : [t.trend_ids];
    for (const v of flat) {
      if (typeof v === 'string') referenced.add(v);
      else if (v && typeof v === 'object') {
        if (v.text) referenced.add(String(v.text));
        if (v.name) referenced.add(String(v.name));
      }
    }
  }
  console.log(`  被选题引用的 trend_id 共 ${referenced.size} 个`);

  // ---- 2. 状态分布（先数清楚，再做保留判定）----
  // 顺序很重要：若先判「被引用 -> continue」再数状态，大部分已分析热点都挂在
  // 选题上，会被提前算进"被引用"而不算进"已分析"，报告看起来像库里一条都没
  // 分析过。状态真相与保留原因必须分开统计，两段各自自洽。
  const dist = new Map();
  for (const r of trends) {
    const st = firstOf(r.trend_status) || '(空)';
    dist.set(st, (dist.get(st) || 0) + 1);
  }

  // ---- 3. 逐个判 ----
  const doomed = [];
  let keepRef = 0;
  let keepSummary = 0;
  let keepAdopted = 0;
  let keepNoTime = 0;
  let keepUndecided = 0;
  let staleUndecided = 0;

  for (const r of trends) {
    const st = firstOf(r.trend_status) || '(空)';
    const id = String(r.trend_id || '');
    const ms = toMs(r.collected_at);

    // 永远不删：被引用 / 有摘要 / 已采用
    if (id && referenced.has(id)) {
      keepRef++;
      continue;
    }
    if (String(r.summary || '').trim()) {
      keepSummary++;
      continue;
    }
    if (st === '已采用') {
      keepAdopted++;
      continue;
    }
    if (ms == null) {
      keepNoTime++;
      continue;
    }

    const ageH = (now - ms) / 3600000;
    const row = {
      recordId: r._record_id,
      trendId: id,
      state: st,
      collectedAt: String(r.collected_at),
      ageH: Math.round(ageH),
      title: String(r.title || '').slice(0, 34),
    };

    // 档一：判过、没留下东西、过期了
    if ((st === '已忽略' || st === '已分析') && ageH >= KEEP_HOURS) {
      doomed.push(row);
      continue;
    }

    // 档二：一直没轮到评估（评估链路卡死才可能发生）
    if (st === '新采集' && ageH >= UNDECIDED_DAYS * 24) {
      staleUndecided++;
      doomed.push(row);
      continue;
    }

    keepUndecided++;
  }

  doomed.sort((a, b) => String(a.collectedAt).localeCompare(String(b.collectedAt)));

  console.log('');
  console.log(`=== 状态分布（全表 ${trends.length} 条）===`);
  for (const [st, n] of [...dist.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${st}  ${n}`);
  }

  console.log('');
  console.log(`=== 处理结果：可删 ${doomed.length} / 保留 ${trends.length - doomed.length} ===`);
  console.log(`  保留 - 被选题引用     ${keepRef}`);
  console.log(`  保留 - 有摘要         ${keepSummary}`);
  console.log(`  保留 - 已采用         ${keepAdopted}`);
  console.log(`  保留 - 无采集时间      ${keepNoTime}`);
  console.log(`  保留 - 未判定未过期    ${keepUndecided}`);
  if (doomed.length) {
    const by = new Map();
    for (const d of doomed) by.set(d.state, (by.get(d.state) || 0) + 1);
    for (const [st, n] of by) console.log(`  可删 - ${st}  ${n}`);
  }
  console.log('');
  if (staleUndecided) {
    console.log(`  注意：其中 ${staleUndecided} 条是超过 ${UNDECIDED_DAYS} 天仍未评估的新采集，`);
    console.log('        说明 topic-plan 已经很久没跑通，先查它再删。');
    console.log('');
  }

  for (const d of doomed.slice(0, 30)) {
    console.log(`  [${d.state}] ${d.collectedAt.slice(0, 16)}  ${String(d.ageH).padStart(4)}h  ${d.title}`);
  }
  if (doomed.length > 30) console.log(`  ... 还有 ${doomed.length - 30} 条`);
  console.log('');
  console.log(`删除后：trends ${trends.length} -> ${trends.length - doomed.length} 条`);

  if (!doomed.length) {
    console.log('没有可删的，收工。');
    return;
  }
  if (!APPLY) {
    console.log('');
    console.log('这是报告模式，没有删任何东西。确认清单无误后加 --apply：');
    console.log('  node scripts/trend-archive.mjs --apply');
    return;
  }
  if (!YES && process.stdin.isTTY) {
    console.log('');
    console.log(`即将真删 ${doomed.length} 条飞书记录，本机无法恢复。`);
    const rl = (await import('node:readline/promises')).createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    const answer = await rl.question(`输入 yes 继续（${doomed.length} 条），其它输入取消：`);
    rl.close();
    if (answer.trim().toLowerCase() !== 'yes') {
      console.log('已取消，什么都没有删。');
      return;
    }
  }

  let done = 0;
  for (let i = 0; i < doomed.length; i += CHUNK) {
    const batch = doomed.slice(i, i + CHUNK);
    await remove('trends', batch.map((d) => d.recordId));
    done += batch.length;
    console.log(`  已删 ${done}/${doomed.length}`);
  }
  console.log('');
  console.log(`归档完成，删掉 ${done} 条，trends 剩 ${trends.length - done} 条`);
}

main().catch((e) => {
  console.error('归档失败：' + e.message);
  process.exit(1);
});
