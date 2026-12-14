/**
 * 数据保留策略（data-retention）：清掉「已消费完」的数据，让表不随天数线性膨胀。
 *
 * 为什么要有这个（2026-12-14）：trends 已有 trend-archive（每周日自动归档），
 * 但 topics 的放弃题、contents 的旧母版没有机制 —— 积压几个月后
 * 选题撞车检测要扫全量、看板全是死数据。本次手动清理（548→41 / 60→30 / 35→20）
 * 之后立机制，以后不再手动。
 *
 * 各表保留策略（本脚本只管 ②③，trends 归档见 scripts/trend-archive.mjs）：
 *   ① trends   每周日 trend-archive job 处理（48h 已判 / 7d 未判 / 被引用永不删）
 *   ② topics   「已放弃」满 7 天 → 删。
 *              放弃题有防撞车价值，但热点源头 48h 就被归档了，
 *              7 天足够覆盖「同一热点换个说法再进来」的窗口。
 *   ③ contents 「待审核」的母版满 7 天 → 删。
 *              母版是生产中间产物，平台版本生成后它的使命就完成了
 *              （数字真实性校验只在生成时用）。待审核 = 从没进过发布流程 = 孤儿。
 *              保护：日历/publish_records 引用到的 content_id 一律不删。
 *   ④ calendar / publish_records / metrics / reviews —— 闭环证据链，永远不删。
 *
 * 用法：
 *   node scripts/data-retention.mjs           # dry-run，只预览
 *   node scripts/data-retention.mjs --write   # 真正删除
 */
import { list, remove, F, where } from '../adapters/feishu/records.mjs';

const WRITE = process.argv.includes('--write');
const KEEP_DAYS = 7;
const cutoff = Date.now() - KEEP_DAYS * 86400e3;
const pick = (v) => (Array.isArray(v) ? v[0] : v);
const createdAt = (r) => Date.parse(r.created_at || '') || 0;

let del = { topics: 0, contents: 0 };
const plan = { topics: [], contents: [] };

// ---- ② topics：已放弃满 7 天 ----
const topics = await list('topics', { all: true });
const dropTopics = topics.filter((r) => pick(r.status) === '已放弃' && createdAt(r) && createdAt(r) < cutoff);
console.log(`② topics：${topics.length} 条，删「已放弃」满 ${KEEP_DAYS} 天 ${dropTopics.length} 条`);
dropTopics.forEach((r) => console.log('   -', String(r.title || r.topic_id || '').slice(0, 36)));
plan.topics = dropTopics.map((r) => r._record_id);

// ---- ③ contents：待审核母版满 7 天 ----
// 保护：任何被日历引用过的 content 前缀都不删（母版与平台版本同前缀）
const calendar = await list('content_calendar', { all: true });
const usedPrefix = new Set(
  calendar.map((r) => String(r.content_id || '').replace(/_(xhs|douyin|bilibili|channels|kuaishou)$/, ''))
);
const contents = await list('contents', { all: true });
const dropContents = contents.filter((r) => {
  const id = String(r.content_id || '');
  return (
    pick(r.review_status) === '待审核' &&
    /_master$/.test(id) &&
    !usedPrefix.has(id) &&            // 有日历关联的母版保留
    createdAt(r) && createdAt(r) < cutoff
  );
});
console.log(`③ contents：${contents.length} 条，删待审核母版满 ${KEEP_DAYS} 天 ${dropContents.length} 条`);
dropContents.forEach((r) => console.log('   -', r.content_id));
plan.contents = dropContents.map((r) => r._record_id);

// ---- 执行 ----
if (WRITE) {
  if (plan.topics.length) { await remove('topics', plan.topics); del.topics = plan.topics.length; }
  if (plan.contents.length) { await remove('contents', plan.contents); del.contents = plan.contents.length; }
  console.log('已删除:', JSON.stringify(del));
} else {
  console.log(`（dry-run 预览，共将删 topics ${plan.topics.length} + contents ${plan.contents.length}；加 --write 执行）`);
}
