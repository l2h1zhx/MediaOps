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
 */

import { createTopicService } from '../services/topic-service/index.mjs';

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
      if (t.error) console.log(`  ✗ ${t.trend}: ${t.error}`);
      else console.log(`  ${t.decision} ${t.total ?? ''} ${t.topic_title || t.trend}${t.skipped ? '（跳过）' : ''}`);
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
