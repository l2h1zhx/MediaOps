/**
 * 热点采集 CLI（P4）
 *
 * 用法：
 *   node scripts/trend-collect.mjs                    采集全部启用来源
 *   node scripts/trend-collect.mjs --source weibo    只采集指定来源
 *   node scripts/trend-collect.mjs --summary         采集后给无摘要热点补 AI 摘要
 *   node scripts/trend-collect.mjs --list            列出可用来源
 *
 * 说明：
 *   - 内置 6 平台（微博/抖音/知乎/B站/百度/头条）走 trend_collector 的 builtin.py（需要上游源可达）
 *   - 自定义源在 config/trend-sources.json 配置
 *   - 结果写入飞书 trends 表（按 dedup_key 幂等）
 *   - 加 MEDIAOPS_AI_MOCK=1 可不开 AI 摘要也不花额度跑链路
 */

import { TrendService, createTrendService } from '../services/trend-service/index.mjs';

const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };

const source = opt('--source');
const withSummary = args.includes('--summary');
const listOnly = args.includes('--list');

async function main() {
  const ts = createTrendService();

  if (listOnly) {
    const { sources } = await ts.readSourcesConfig();
    console.log('可用来源（enabled）:');
    for (const s of sources) {
      console.log(`  - ${s.id}（${s.label}）${s.script === '__builtin__' ? ' [内置]' : ''}`);
    }
    return;
  }

  if (source) {
    console.log(`采集来源: ${source}`);
    const r = await ts.collectSource(source);
    console.log(`结果: created=${r.created} updated=${r.updated} items=${r.items}`);
    return;
  }

  console.log('采集全部启用来源...');
  const r = await ts.collectAll({ withSummary });
  console.log(`汇总: 新增=${r.total_created} 更新=${r.total_updated} 错误=${r.errors.length}`);
  for (const item of r.collected) {
    if (item.error) console.log(`  ✗ ${item.source}: ${item.error}`);
    else console.log(`  ✓ ${item.source}: created=${item.created} updated=${item.updated}`);
  }
  if (r.errors.length) process.exitCode = 1;
}

main().catch((e) => {
  console.error('采集失败:', e.message);
  process.exit(1);
});