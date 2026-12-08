/**
 * AI 选题策划 CLI（吸收 Easel）
 *
 * 用法：
 *   node scripts/topic.mjs --evaluate              评估新热点 → 打分选题（写飞书）
 *   node scripts/topic.mjs --evaluate --dry-run    只预览打分，不写
 *   node scripts/topic.mjs --evaluate --limit 5    限制热点数
 *   node scripts/topic.mjs --matrix                生成内容矩阵（写飞书）
 *   node scripts/topic.mjs --matrix --dry-run      只预览矩阵
 *   node scripts/topic.mjs --competitors           竞品规律+内容缺口（写飞书）
 *   node scripts/topic.mjs --competitors --dry-run 只预览分析
 *   node scripts/topic.mjs --check-dup            选题撞车检测（精确+语义）
 *   node scripts/topic.mjs --pick                 批量初筛：一题材一条，带理由（只读）
 *   node scripts/topic.mjs --pick --write         把推荐结果写回飞书（改 decision）
 *   node scripts/topic.mjs --cluster              只看题材簇分布，不推荐
 */

import { createTopicService } from '../services/topic-service/index.mjs';
import { quotaPick, clusterTopics } from '../services/topic-service/cluster.mjs';

const args = process.argv.slice(2);
const val = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const has = (k) => args.includes(k);
const ts = createTopicService();

async function main() {
  if (has('--evaluate')) {
    const opts = {
      dryRun: has('--dry-run'),
      limit: Number(val('--limit') || 20),
      accountId: val('--account') || '',
      // 默认 7，与服务层 evaluateTrends 的默认值保持一致（只有「做」档才落选题）
      minScore: Number(val('--min-score') || 7),
    };
    console.log(`评估热点${opts.dryRun ? '（预览）' : ''}...`);
    const r = await ts.evaluateTrends(opts);
    console.log(`评估=${r.evaluated} 新建选题=${r.created} 跳过=${r.skipped}`);
    for (const t of r.topics) {
      if (t.error) { console.log(`  ✗ ${t.trend}: ${t.error}`); continue; }
      // 不稳定的单独标出来：模型两次评分相差 ≥2 档，自己都不确定，
      // 既不该静默丢也不该自动进库 —— 交人看一眼。原来没这分支，
      // 打成「undefined 0」既看不出是什么，也没写回热点状态，下次会重评再烧一遍额度。
      if (t.unstable) { console.log(`  ? 待人工 ${t.trend} —— ${t.reason || '评分不稳定'}`); continue; }
      const tier = t.tierLabel ? `【${t.tierLabel}】` : '';
      const src = t.sourceTier ? `${t.sourceTier} ` : '';
      console.log(`  ${t.decision} ${src}${tier}${t.total ?? ''} ${t.topic_title || t.trend}${t.skipped ? `（跳过：${t.reason || ''}）` : ''}`);
    }
    return;
  }

  if (has('--matrix')) {
    const r = await ts.buildMatrix({ dryRun: has('--dry-run'), accountId: val('--account') || '' });
    if (r.error) { console.log(r.error); return; }
    console.log(`内容矩阵 ${r.matrix.length} 条，写入 ${r.created}`);
    for (const m of r.matrix) {
      console.log(`  [${m['蓝海程度']}] ${m['支柱']} × ${m['格式']}: ${m['选题']}`);
    }
    return;
  }

  if (has('--pick') || has('--cluster')) {
    // 批量初筛：把库里所有「待决策」选题按题材簇配额筛一遍，只留每题材一条。
    // 这是「人一次能认真看的量」与「库里 168 条」之间唯一的收敛手段。
    const rows = await ts.getAllTopics();
    const items = rows.map((r) => {
      let total = 0;
      try { total = Number(JSON.parse(r.topic_angle || '{}')['加权总分'] || 0); } catch { /* 老记录没有 */ }
      return {
        title: String(r.topic_title || ''),
        score: total,
        topic_id: r.topic_id || '',
        priority: Array.isArray(r.priority) ? r.priority[0] : r.priority || '',
        decision: Array.isArray(r.decision) ? r.decision[0] : r.decision || '',
      };
    }).filter((x) => x.title);

    if (has('--cluster')) {
      const c = clusterTopics(items);
      console.log(`共 ${items.length} 条，${c.stats.clusters} 个题材簇，簇内疑似撞车 ${c.stats.dupPairs} 对，认不出题材 ${c.stats.unrecognized} 条\n`);
      for (const cl of c.clusters) {
        console.log(`${String(cl.items.length).padStart(3)} 条  ${cl.label}`);
        for (const it of cl.items.slice(0, 3)) console.log(`        · ${it.title.slice(0, 46)}`);
      }
      if (c.stats.unrecognized) {
        console.log(`\n${c.stats.unrecognized} 条认不出题材（不代表不值得做，只是无法比撞车）：`);
        for (const u of c.unrecognized.slice(0, 8)) console.log(`        · ${String(u.title).slice(0, 46)}`);
      }
      return;
    }

    const perCluster = Number(val('--per-cluster') || 1);
    const maxTotal = Number(val('--max') || 12);
    const minScore = Number(val('--min-score') || 7);
    const q = quotaPick(items, { perCluster, maxTotal, minScore });
    console.log(`输入 ${q.stats.input} 条 → 推荐 ${q.picked.length} 条`);
    console.log(`规则：每题材 ${perCluster} 条，总量封顶 ${maxTotal}，分数门槛 ${minScore}`);
    console.log(`题材簇 ${q.stats.clusters} 个，簇内撞车 ${q.stats.dupPairs} 对，未识别 ${q.stats.unrecognized} 条（其中 ${q.stats.pickedUnrecognized} 条进了推荐）\n`);
    console.log('=== 推荐清单 ===');
    q.picked.forEach((p, i) => {
      console.log(`${String(i + 1).padStart(2)}. [${p.clusterLabel}] ${Number(p.score).toFixed(2)}  ${p.title}`);
      if (p.dupWith && p.dupWith.length) {
        for (const d of p.dupWith) console.log(`      撞车：${String(d).slice(0, 50)}`);
      }
      if (p.pendingClassify) console.log('      题材待判：词表认不出，建议人工看一眼并补词');
    });
    console.log('\n=== 未进推荐的主要原因 ===');
    const byReason = new Map();
    for (const s of q.skipped) {
      const key = String(s.reason || '').replace(/\d+/g, 'N');
      byReason.set(key, (byReason.get(key) || 0) + 1);
    }
    for (const [k, n] of [...byReason.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6)) {
      console.log(`  ${String(n).padStart(3)} 条  ${k}`);
    }
    return;
  }

  if (has('--check-dup')) {
    const r = await ts.checkDuplicates({ threshold: Number(val('--threshold') || 0.5), limit: Number(val('--limit') || 200) });
    console.log(`检查 ${r.checked} 条选题：精确撞车 ${r.exact.length} 条，语义疑似 ${r.similar.length} 条，安全 ${r.safe.length} 条`);
    for (const e of r.exact) console.log(`  [精确撞车] ${e.title} ← ${e.hit}`);
    for (const s of r.similar) {
      console.log(`  [疑似撞车] ${s.title}`);
      for (const m of s.matches) console.log(`      ≈${Math.round(m.score * 100)}%  ${m.title}`);
    }
    return;
  }

  if (has('--competitors')) {
    const r = await ts.analyzeCompetitors({ dryRun: has('--dry-run'), limit: Number(val('--limit') || 50) });
    if (r.error) { console.log(r.error); return; }
    for (const [k, v] of Object.entries(r)) {
      if (k === 'written') continue;
      console.log(`\n${k}:`);
      if (Array.isArray(v)) v.forEach((x) => console.log(`  - ${x}`));
      else console.log(`  ${JSON.stringify(v)}`);
    }
    return;
  }

  console.log('用法: node scripts/topic.mjs [--evaluate|--matrix|--competitors] [--dry-run]');
}

main().catch((e) => { console.error('失败:', e.message); process.exit(1); });
