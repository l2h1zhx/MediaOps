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
 *   node scripts/topic.mjs --pick --write         把推荐结果标为「待确认」，进入人工审核队列
 *   node scripts/topic.mjs --pick --all           连已「待确认」的一起重看（默认排除）
 *   node scripts/topic.mjs --cluster              只看题材簇分布，不推荐
 *   node scripts/topic.mjs --rescore              ⚠️ 旧路径：只评「已有选题写得好不好」
 *   node scripts/topic.mjs --rescore --write      同上，真实写回飞书
 *   node scripts/topic.mjs --rescore --limit 20   分批跑（断点续跑，已评过的自动跳过）
 *
 * ⚠️ --rescore 判不了「这条热点该不该做」：
 *   它走旧的单次自评路径，给不出 A 方案（两段流程）的热点门槛结论。
 *   要让存量选题按 A 口径重判，得重采热点后跑 --evaluate。
 */

import { createTopicService } from '../services/topic-service/index.mjs';
import { list } from '../adapters/feishu/records.mjs';
import { quotaPick, clusterTopics, splitQueued } from '../services/topic-service/cluster.mjs';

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

  if (has('--rescore')) {
    // 库里有 214 条待决策选题还是旧口径分数（均值 7.29、标准差 0.24），
    // 规则换了两轮但数据没重算 —— 等于新规则一条都没上线。
    // 重评只改分，不动 decision：AI 出分，拍板归人。
    const { rescoreTopics } = await import('../services/topic-service/rescore.mjs');
    const limit = Number(val('--limit') || 0);
    const write = has('--write');
    console.log(`重评待决策选题${write ? '（写回飞书）' : '（预览，不写）'}${limit ? `，本批 ${limit} 条` : ''}...`);
    const t0 = Date.now();
    const r = await rescoreTopics({ write, limit, minOldScore: Number(val('--min-old') || 0) });
    if (r.error) { console.log('✗', r.error); return; }
    console.log(`待决策 ${r.pending} 条：已重评过 ${r.alreadyRescored} 条，本批评 ${r.batchSize} 条，失败 ${r.failed} 条`);
    if (write) console.log(`已写回 ${r.written} 条`);
    console.log('');
    for (const x of r.results) {
      if (x.error) { console.log(`  ✗ ${x.title.slice(0, 30)}: ${x.error}`); continue; }
      const flag = x.decision === '做' ? '✓' : (x.decision === '改方向' ? '~' : '✗');
      const stab = x.stable ? '' : ' (不稳定)';
      const dup = x.dupWith ? ` 撞车:${String(x.dupWith).slice(0, 16)}` : '';
      console.log(`  ${flag} 旧${x.oldScore.toFixed(2)} → 新${String(x.newScore).padEnd(5)} [${x.tierLabel}]${stab}${dup}  ${x.title.slice(0, 26)}`);
    }
    if (r.summary) {
      const m = r.summary;
      console.log('\n=== 重评后分布 ===');
      console.log('档位:', Object.entries(m.tierDist).map(([k, v]) => `${k} ${v}`).join(' / '));
      console.log(`新分：均值 ${m.newMean}  标准差 ${m.newSd}  区间 ${m.newRange[0]}~${m.newRange[1]}`);
      console.log(`「做」档 ${m.passCount} 条（通过率 ${m.passRate}%），不稳定 ${m.unstable} 条，撞车 ${m.dupHits} 条`);
      console.log(`耗时 ${((Date.now() - t0) / 1000).toFixed(0)}s`);
    }
    return;
  }

  if (has('--pick') || has('--cluster')) {
    // 批量初筛：把库里所有「待决策」选题按题材簇配额筛一遍，只留每题材一条。
    // 这是「人一次能认真看的量」与「库里 168 条」之间唯一的收敛手段。
    const rows = await ts.getAllTopics();
    // 热度在 trends 表，要按 trend_ids 关联进来。
    // 为什么不在评分里解决（2026-12-08）：档内位置是 6 项 boolean 算的，只有 32 个可能值，
    // AI 绝大多数时候给「只缺一手素材」→ 21 条同分 8.61。布尔粒度不够，调不出来。
    // 档位管「值不值得做」，热度管「值得做的先做哪条」，两层分工比一个分数硬扛清晰。
    const trends = await list('trends', { all: true });
    const heatOf = new Map();
    for (const t of trends) {
      const id = String(t.trend_id || '');
      if (id) heatOf.set(id, Number(t.heat_score || 0));
    }
    const items = rows.map((r) => {
      let total = 0;
      try { total = Number(JSON.parse(r.topic_angle || '{}')['加权总分'] || 0); } catch { /* 老记录没有 */ }
      // 一条选题可能关联多个热点（同事件多平台），取最高热度 —— 按最好的那个算
      const ids = Array.isArray(r.trend_ids) ? r.trend_ids : (r.trend_ids ? [r.trend_ids] : []);
      let heat = 0;
      for (const id of ids) heat = Math.max(heat, heatOf.get(String(id)) || 0);
      return {
        title: String(r.topic_title || ''),
        score: total,
        heat,
        topic_id: r.topic_id || '',
        priority: Array.isArray(r.priority) ? r.priority[0] : r.priority || '',
        decision: Array.isArray(r.decision) ? r.decision[0] : r.decision || '',
        status: Array.isArray(r.status) ? r.status[0] : r.status || '',
        // 写回要用飞书的记录 ID（topic_id 是业务键，不能当 record-id 传给 update）
        _record_id: r._record_id,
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

    // 幂等：已经标「待确认」的说明上一批还没审完，不再重复推荐。
    // 判据抽在 cluster.mjs 的 splitQueued（纯函数，可回归测试），CLI 不自己写一份。
    const { pool, queued } = splitQueued(items, { includeQueued: has('--all') });

    const q = quotaPick(pool, { perCluster, maxTotal, minScore });
    console.log(`输入 ${q.stats.input} 条 → 推荐 ${q.picked.length} 条`);
    if (queued) console.log(`（已排除 ${queued} 条「待确认」的，它们在等你审；加 --all 可包含）`);
    console.log(`规则：每题材 ${perCluster} 条，总量封顶 ${maxTotal}，分数门槛 ${minScore}`);
    console.log(`题材簇 ${q.stats.clusters} 个，簇内撞车 ${q.stats.dupPairs} 对，未识别 ${q.stats.unrecognized} 条（其中 ${q.stats.pickedUnrecognized} 条进了推荐）\n`);
    console.log('=== 推荐清单 ===');
    q.picked.forEach((p, i) => {
      const heatTxt = p.heat ? `${(p.heat / 10000).toFixed(0)}万` : '—';
      console.log(`${String(i + 1).padStart(2)}. [${p.clusterLabel}] ${Number(p.score).toFixed(2)} 热度${heatTxt.padStart(6)}  ${p.title}`);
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

    // ---- 写回：把推荐结果标成「待确认」，进入人工审核队列 ----
    //
    // 语义边界（很重要，想清楚才动）：
    //   ❌ 不把 decision 改成「通过」 —— AI 只出分，拍板归人。
    //      自动改「通过」等于让模型替人做决定，而且下游 autoproduce 会直接开始做，
    //      做错一条的成本远高于人多看一眼。
    //   ❌ 不把落选的 202 条标「放弃」 —— 它们是下一批的候选，标放弃等于把库清空，
    //      而热点题材会重复出现，清空后下次还得重新采、重新评（428 次调用）。
    //   ✅ 只把选中这 12 条的 status 改成「待确认」，表示"AI 建议这批，等你拍板"。
    //      这是唯一被 schema 允许、且不越权的表达（status 有 待拍板/待确认/已通过/...）。
    //
    // 幂等性：只动 status 已经是「待拍板」的记录。已「待确认」的说明上一批还没审完，
    // 再标一次没有意义，反而会让人分不清哪批是最新的。所以要先把待确认的排除掉再选。
    if (has('--write')) {
      const { update, encSelect } = await import('../adapters/feishu/records.mjs');
      const targets = q.picked.filter((p) => p._record_id);
      let ok = 0, fail = 0;
      for (const p of targets) {
        try {
          await update('topics', p._record_id, { status: encSelect('待确认') });
          ok += 1;
        } catch (e) {
          fail += 1;
          console.log(`  ✗ 写回失败 ${String(p.topic_id).slice(0, 20)}: ${e.message}`);
        }
      }
      console.log(`\n=== 写回完成 ===`);
      console.log(`  标为「待确认」${ok} 条${fail ? `，失败 ${fail} 条` : ''}`);
      console.log(`  decision 一律不动（仍是「待决策」）—— AI 只出分，拍板归人`);
      console.log(`  落选的 ${q.skipped.length} 条原样保留，是下一批候选`);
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
