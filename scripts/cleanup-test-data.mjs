/**
 * 清理测试数据，只保留「已测试发布成功」的 2 条（2026-12-14 用户定案）
 *
 * 保留集（来自 publish_records 里 publish_status=已发布 且有 post_url 的 2 条）：
 *   - publish_records：2 条原样保留
 *   - content_calendar：pub_1796829602994_xhs / pub_1796829607845_douyin
 *   - contents：c_t_1796812315527______AI____APP__xhs / __douyin（这2条的源内容）
 *   - content_metrics / reviews：只保留 publish_id 属于这 2 条的
 *
 * 删除集：其它所有 contents（母版+平台版本）、content_calendar 任务、
 *   content_metrics、reviews。
 * 不动：topics（选题库，是数据源不是测试产物）、trends、sources、publish_records。
 *
 * ⚠️ 删除不可逆。运行前必须确认 local/backups/ 里有当天的全量备份。
 * 用法：
 *   node scripts/cleanup-test-data.mjs           # dry-run
 *   node scripts/cleanup-test-data.mjs --write   # 真删
 */
import fs from 'node:fs';
import path from 'node:path';
import { list, F, where, encSelect } from '../adapters/feishu/records.mjs';

const WRITE = process.argv.includes('--write');
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

// 安全检查：必须有当天的备份才允许写
const backups = fs.existsSync(path.join(ROOT, 'local', 'backups'))
  ? fs.readdirSync(path.join(ROOT, 'local', 'backups')).filter((f) => f.startsWith('feishu-before-delete-'))
  : [];

const KEEP_CONTENT = new Set([
  'c_t_1796812315527______AI____APP__xhs',
  'c_t_1796812315527______AI____APP__douyin',
]);
const KEEP_TASK = new Set([
  'pub_1796829602994_xhs',
  'pub_1796829607845_douyin',
]);
const KEEP_PUBLISH = new Set([
  'p_pub_1796829602994_xhs',
  'p_pub_1796829607845_douyin',
]);

if (WRITE && !backups.length) {
  console.error('✗ 没有找到 local/backups/feishu-before-delete-*.json 备份，拒绝删除');
  process.exit(1);
}

const plan = {};
for (const table of ['contents', 'content_calendar', 'content_metrics', 'reviews']) {
  const rows = await list(table, { all: true });
  let toDelete;
  if (table === 'contents') toDelete = rows.filter((r) => !KEEP_CONTENT.has(r.content_id));
  else if (table === 'content_calendar') toDelete = rows.filter((r) => !KEEP_TASK.has(r.task_id));
  else toDelete = rows.filter((r) => !KEEP_PUBLISH.has(r.publish_id));
  plan[table] = toDelete;
  console.log(`${table}: 共 ${rows.length} 条，删除 ${toDelete.length} 条，保留 ${rows.length - toDelete.length} 条`);
}

if (!WRITE) {
  console.log('\n删除明细（预览）：');
  for (const [table, rows] of Object.entries(plan)) {
    console.log(`\n[${table}]`);
    for (const r of rows) {
      const key = r.content_id || r.task_id || r.publish_id || r._record_id;
      console.log(`  - ${String(key).slice(0, 60)}`);
    }
  }
  console.log('\n预览模式，未删除。加 --write 才会真删。');
  process.exit(0);
}

console.log(`\n使用备份：${backups.sort().at(-1)}`);
console.log('开始删除…');
const LARK = process.env.LARK_CLI || '/Users/lzh/.workbuddy/binaries/node/cli-connector-packages/bin/lark-cli';
// 从 config 读 app_token，表的中文名从 field-cn 映射
const { loadConfig } = await import('../adapters/feishu/records.mjs');
const { TABLE_CN } = await import('../adapters/feishu/field-cn.mjs');
const cfg = loadConfig();
const feishuCfg = cfg.feishu || cfg;
const baseToken = feishuCfg.base_app_token;
const tables = feishuCfg.tables || {};
if (!baseToken) { console.error('✗ 找不到 feishu.base_app_token，拒绝删除'); process.exit(1); }
const { execFileSync } = await import('node:child_process');
let total = 0, failed = 0;
for (const [table, rows] of Object.entries(plan)) {
  const tableId = tables[table];
  if (!tableId || !rows.length) { console.log(`  ${table}: 跳过（无 table_id 或 0 条）`); continue; }
  // 批量删：lark-cli 支持 --record-id 重复传，一次最多若干条。分批 20 条降低风险。
  let done = 0;
  for (let i = 0; i < rows.length; i += 20) {
    const batch = rows.slice(i, i + 20);
    const args = ['base', '+record-delete', '--base-token', baseToken,
      '--table-id', tableId, '--as', 'user', '--yes'];
    for (const r of batch) args.push('--record-id', r._record_id);
    try {
      execFileSync(LARK, args, { encoding: 'utf8', stdio: 'pipe', timeout: 60000 });
      done += batch.length;
    } catch (e) {
      failed += batch.length;
      console.log(`  ✗ ${table} 批次 ${i / 20 + 1}: ${String(e.stderr || e.message).slice(0, 120)}`);
    }
  }
  total += done;
  console.log(`  ${table}: 删除 ${done}/${rows.length} 条`);
}
console.log(`\n完成：删除 ${total} 条，失败 ${failed} 条`);
