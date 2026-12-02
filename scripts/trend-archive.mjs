/**
 * 热点库归档（trends 表瘦身）
 *
 * 为什么要它：热点是易腐品。7 天前的微博热搜对今天做内容没有价值，
 * 真正值钱的沉淀在 topics（选题，带七维评分和决策）和 contents（内容资产）里，
 * 那两张表增长速度比 trends 慢一个量级。
 * 但 trends 按 180 条/天在涨，不清理就会撞飞书单表行数上限。
 *
 * 删除判据（三条同时满足才删，宁少删不误删）：
 *   1. 热点状态 ∈ 已忽略          —— AI 判过"不值得做"
 *   2. 没有任何 topics 引用它      —— 被引用的要留，否则选题那边断了溯源
 *   3. 采集时间早于 N 天前          —— 默认 14 天，够回看两周的取舍是否合理
 *
 * 用法：
 *   node scripts/trend-archive.mjs                只看报告，不删（默认）
 *   node scripts/trend-archive.mjs --days 7       看 7 天以上的
 *   node scripts/trend-archive.mjs --apply        真删（会先列清单再删）
 *   node scripts/trend-archive.mjs --apply --yes  真删且不二次确认
 *
 * 默认 dry-run 是有意的：这个脚本删的是飞书里的真实记录，
 * 误删没法从本地恢复（本地只有队列，没有业务数据）。
 */

import { list, remove } from '../adapters/feishu/records.mjs';

const ARGV = process.argv.slice(2);
const APPLY = ARGV.includes('--apply');
const YES = ARGV.includes('--yes');
// 不能用 `Number(x) || 14`：--days 0 是合法用法（"今天之前全删"），
// 会被 || 静默吞成 14，配了等于没配 —— 同一个坑本项目已踩过一次。
const DAYS = (() => {
  const i = ARGV.indexOf('--days');
  if (i < 0) return 14;
  const n = Number(ARGV[i + 1]);
  return Number.isFinite(n) && n >= 0 ? n : 14;
})();
const CHUNK = 100; // 单次删除别太多，出问题好收手

/** 采集时间 -> 毫秒。飞书返回可能是 ISO 字符串，也可能是数字时间戳 */
function toMs(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return v;
  const s = String(v).trim();
  if (/^\d+$/.test(s)) return Number(s);
  const t = Date.parse(s.replace(' ', 'T'));
  return Number.isNaN(t) ? null : t;
}

/** SELECT 字段读回来可能是数组 */
function firstOf(v) {
  return Array.isArray(v) ? v[0] : v;
}

async function main() {
  const cutoff = Date.now() - DAYS * 24 * 3600 * 1000;

  console.log(`热点库归档：判据 = 已忽略 + 无选题引用 + 采集时间早于 ${DAYS} 天前`);
  console.log('模式：' + (APPLY ? '实际删除' : '仅报告（加 --apply 才动手）'));
  console.log('');

  console.log('读取 trends / topics ...');
  const trends = await list('trends', { all: true });
  const topics = await list('topics', { all: true });
  console.log(`  trends = ${trends.length} 条，topics = ${topics.length} 条`);

  // 选题引用到的 trend_id 全集
  const referenced = new Set();
  // trend_ids 是多选字段，读回的值可能是字符串也可能被包成 {text}/{name}；
  // 宁可多留不可误删。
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

  const doomed = [];
  const stat = { 已忽略: 0, 有引用: 0, 太新: 0, 无时间: 0 };

  for (const r of trends) {
    const st = firstOf(r.trend_status);
    if (st !== '已忽略') continue;
    stat.已忽略++;

    const id = String(r.trend_id || '');
    if (id && referenced.has(id)) {
      stat.有引用++;
      continue;
    }

    const ms = toMs(r.collected_at);
    if (ms == null) {
      stat.无时间++;
      continue;
    }
    if (ms >= cutoff) {
      stat.太新++;
      continue;
    }

    doomed.push({ recordId: r._record_id, trendId: id, collectedAt: String(r.collected_at), title: String(r.title || '').slice(0, 30) });
  }

  console.log('');
  console.log('=== 判据分解 ===');
  console.log(`  已是「已忽略」        ${stat.已忽略}`);
  console.log(`  被选题引用（保留）     ${stat.有引用}`);
  console.log(`  还太新（保留）         ${stat.太新}`);
  console.log(`  采集时间读不出（保留）  ${stat.无时间}`);
  console.log('');
  console.log(`=== 可删 ${doomed.length} 条 ===`);
  for (const d of doomed.slice(0, 30)) {
    console.log(`  ${d.collectedAt.slice(0, 16)}  ${d.title}`);
  }
  if (doomed.length > 30) console.log(`  ... 还有 ${doomed.length - 30} 条`);
  console.log('');
  console.log(`删除后：trends ${trends.length} -> ${trends.length - doomed.length} 条`);

  if (!doomed.length) {
    console.log('没有可删的，收工。');
    return;
  }
  if (!APPLY) {
    console.log('这是报告模式，没有删任何东西。确认清单无误后加 --apply：');
    console.log(`  node scripts/trend-archive.mjs --days ${DAYS} --apply`);
    return;
  }
  if (!YES && process.stdin.isTTY) {
    console.log('');
    console.log(`即将真删 ${doomed.length} 条飞书记录，本机无法恢复。`);
    const rl = (await import('node:readline/promises')).createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    const a = await rl.question(`输入 yes 继续（${doomed.length} 条），其它输入取消：`);
    rl.close();
    if (a.trim().toLowerCase() !== 'yes') {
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
  console.log(`✓ 归档完成，删掉 ${done} 条，trends 剩 ${trends.length - done} 条`);
}

main().catch((e) => {
  console.error('归档失败：' + e.message);
  process.exit(1);
});
