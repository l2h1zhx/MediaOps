/**
 * 数据回采与复盘 CLI（P6）
 *
 * 用法：
 *   node scripts/metrics.mjs --list                       列出已发布记录
 *   node scripts/metrics.mjs --collect                    采集全部已发布记录（真实 Chrome）
 *   node scripts/metrics.mjs --collect --mock             用假数据跑通链路（无需 Chrome）
 *   node scripts/metrics.mjs --collect --dry-run          只打印将要写入的数据，不写飞书
 *   node scripts/metrics.mjs --collect-id <publish_id>    采集单条
 *   node scripts/metrics.mjs --manual <publish_id> --views 1000 --likes 50 ...
 *   node scripts/metrics.mjs --review <publish_id> [D1|D3|D7|D30]
 *   node scripts/metrics.mjs --ensure-reviews             给到期作品自动生成复盘
 */

import { createMetricsService } from '../services/metrics-service/index.mjs';
import { createGateway } from '../services/ai-gateway.mjs';

const args = process.argv.slice(2);
const val = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const has = (k) => args.includes(k);

// 延迟构造：--list 等只读命令不该要求 KEY；复盘时注入真实 gateway 走 AI 分析
const getService = () => {
  try { return createMetricsService({ gateway: createGateway() }); }
  catch { return createMetricsService(); }  // 没配 KEY 时退回 mock 复盘
};

async function main() {
  if (has('--list')) {
    const rows = await getService().findPublishedRecords();
    console.log(`已发布记录（${rows.length}）：`);
    for (const r of rows) {
      console.log(`  - ${r.publish_id}  ${r.platform}  ${r.post_url || ''}`);
    }
    return;
  }

  if (has('--collect')) {
    const opts = { mock: has('--mock'), dryRun: has('--dry-run'), force: has('--force') };
    console.log(`采集数据${opts.mock ? '（mock）' : ''}${opts.dryRun ? '（dry-run）' : ''}...`);
    const r = await getService().collectAll(opts);
    console.log(`汇总: 新增=${r.total_created} 更新=${r.total_updated} 错误=${r.errors.length}`);
    for (const item of r.collected) {
      if (item.error) console.log(`  ✗ ${item.publish_id}: ${item.error}`);
      else if (item.skipped) console.log(`  - ${item.publish_id}: ${item.skipped}`);
      else console.log(`  ✓ ${item.publish_id}: ${item.metric_id}`);
    }
    return;
  }

  const collectId = val('--collect-id');
  if (collectId) {
    const opts = { mock: has('--mock'), dryRun: has('--dry-run') };
    const r = await getService().collectForPublish(collectId, opts);
    console.log(JSON.stringify(r, null, 2));
    return;
  }

  const manualId = val('--manual');
  if (manualId) {
    const numKeys = ['views', 'reads', 'likes', 'comments', 'saves', 'shares', 'followers_total'];
    const numbers = {};
    for (const k of numKeys) {
      const v = val(`--${k}`);
      if (v != null) numbers[k] = Number(v);
    }
    const r = await getService().recordManual(manualId, numbers);
    console.log(`人工补录成功：${r.metric_id}`, JSON.stringify(r.fields));
    return;
  }

  const reviewId = val('--review');
  if (reviewId) {
    const period = args.find((a) => ['D1', 'D3', 'D7', 'D30', '周报'].includes(a)) || 'D1';
    const r = await getService().generateReview(reviewId, period);
    console.log(`复盘生成：${r.review_id}`, JSON.stringify(r.fields.performance_summary));
    return;
  }

  if (has('--ensure-reviews')) {
    const r = await getService().ensureDailyReviews();
    console.log(`复盘生成 ${r.generated.length} 条`);
    for (const g of r.generated) {
      console.log(`  ${g.error ? '✗' : '✓'} ${g.publish_id} ${g.period}${g.error ? ': ' + g.error : ''}`);
    }
    return;
  }

  console.log('用法: node scripts/metrics.mjs [--list|--collect|--collect-id <id>|--manual <id>|--review <id>|--ensure-reviews]');
}

main().catch((e) => {
  console.error('失败:', e.message);
  process.exit(1);
});
