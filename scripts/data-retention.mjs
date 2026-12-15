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
 *   ⑤ 本地工程目录（local/publish/<task>/）的配图与封面 —— 发布完就没用了。
 *              图片已经上传到平台和飞书，本地这份是纯冗余（实测 13 个工程 12MB）。
 *              publish.json（1KB）保留：syncLinks 回读链接、metrics 采集都要靠它，
 *              没有它回读直接 skip。图删了不影响回读，要重发会从飞书重新下。
 *   ⑥ 可再生目录（overlay / cache / cards / logs）按天数清：
 *              图片类 7 天（都已传过飞书，本地是中间产物）；
 *              日志 14 天（排查上周问题要翻日志，但只增不减会一直长）。
 *   ⑦ launchd.out.log / launchd.err.log 超 2MB 截断：
 *              它们和 worker-*.log 是同一批日志的两份拷贝，且永不轮转。
 *              用 truncate 不用 unlink —— launchd 持有句柄，删了会写到已删 inode。
 *
 * 用法：
 *   node scripts/data-retention.mjs           # dry-run，只预览
 *   node scripts/data-retention.mjs --write   # 真正删除
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { list, remove, F, where } from '../adapters/feishu/records.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLISH_DIR = path.join(ROOT, 'local', 'publish');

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

// ---- ⑤ 本地工程目录：删配图/封面（保留 publish.json）----
// 只删图片，不删整个目录：syncLinks 靠 publish.json 判断「这条有没有工程」，
// 目录没了回读就 skip，链接永远回不来。图删了不影响回读，重发会从飞书重下。
function dirSize(p) {
  let total = 0;
  try {
    for (const n of fs.readdirSync(p)) {
      const f = path.join(p, n);
      const st = fs.statSync(f);
      total += st.isDirectory() ? dirSize(f) : st.size;
    }
  } catch { /* 读不到算 0 */ }
  return total;
}

let localBytes = 0;
const localTargets = [];
// 只保留 publish.json（回读链接与指标采集都要读它），其余媒体文件都是冗余：
// 配图/ 封面/ 目录整体清，根下的 成片.mp4 这类大文件单独摘（旧目录里的 素材.md 一并清）。
const KEEP_FILES = new Set(['publish.json']);
if (fs.existsSync(PUBLISH_DIR)) {
  for (const taskDir of fs.readdirSync(PUBLISH_DIR)) {
    const full = path.join(PUBLISH_DIR, taskDir);
    if (!fs.statSync(full).isDirectory()) continue;
    for (const sub of ['配图', '封面']) {
      const p = path.join(full, sub);
      if (!fs.existsSync(p)) continue;
      const sz = dirSize(p);
      if (sz > 0) { localTargets.push(p); localBytes += sz; }
    }
    // 根下的成片/视频/图片（旧测试遗留，每个 2MB+，源在飞书）
    for (const n of fs.readdirSync(full)) {
      const f = path.join(full, n);
      const st = fs.statSync(f);
      if (st.isFile() && !KEEP_FILES.has(n)) { localTargets.push(f); localBytes += st.size; }
    }
  }
}
console.log(`⑤ 本地工程图：${localTargets.length} 个目录 ${(localBytes / 1048576).toFixed(1)}MB`);

// ---- ⑥ 本地可再生目录：按天数清（overlay / cache / cards / logs）----
// 前三者的共同点：里面每一张图都已经上传过飞书（cover_file_token / image_file_tokens
// 存的是飞书链接），本地这份只是生成时的中间文件。要重发会从飞书重新下。
// 保留 7 天是为了「昨天生成的图想再看一眼」还能找到，不是必需。
//
// logs 单独给 14 天：排查「上周三那批任务为什么失败」要翻日志，7 天太短；
// 但日志只增不减（实测 boss 攒了 19 个 / 4MB，launchd.out.log 单个就 1.3MB），
// 不设上限会一直长。14 天是「够排查」和「不占地」的平衡点。
const REGEN_DIRS = [
  { dir: 'overlay', days: KEEP_DAYS },
  { dir: 'cache', days: KEEP_DAYS },
  { dir: 'cards', days: KEEP_DAYS },
  { dir: 'preview', days: KEEP_DAYS },
  { dir: 'runs', days: KEEP_DAYS },
  { dir: 'logs', days: Math.max(KEEP_DAYS, 14) },
].map((o) => ({ ...o, path: path.join(ROOT, 'local', o.dir) }));
let cacheFiles = 0;
let cacheBytes = 0;
const cacheTargets = [];
for (const { path: dir, days } of REGEN_DIRS) {
  if (!fs.existsSync(dir)) continue;
  const cutoff = Date.now() - days * 86400e3;
  // ⚠️ launchd 正在写的两个文件不能删：删了 launchd 句柄还在原 inode 上追加，
  // 磁盘不释放、新日志又看不到，比不删更糟。它们是唯一需要跳过的。
  const SKIP = new Set(['launchd.out.log', 'launchd.err.log']);
  for (const n of fs.readdirSync(dir)) {
    if (SKIP.has(n)) continue;
    const f = path.join(dir, n);
    try {
      const st = fs.statSync(f);
      if (!st.isFile() || st.mtimeMs >= cutoff) continue;
      cacheTargets.push(f);
      cacheFiles += 1;
      cacheBytes += st.size;
    } catch { /* 单个读不到不影响其余 */ }
  }
}
console.log(`⑥ 可再生目录：${cacheFiles} 个文件 ${(cacheBytes / 1048576).toFixed(1)}MB`
  + `（图片 ${KEEP_DAYS} 天 / 日志 ${Math.max(KEEP_DAYS, 14)} 天）`);

// ---- ⑦ launchd 重定向日志：截断而不是删除 ----
// launchd 的 StandardOutPath 把 worker 的 stdout 原样落到 launchd.out.log，
// 而 logger 已经写过一份 worker-YYYY-MM-DD.log —— 同一批日志存了两份，
// 且 launchd 那份**永不轮转**（实测 1.3MB 全历史）。
//
// ⚠️ 必须用 truncate（写空）而不是 unlink：launchd 一直持有文件句柄，
//    删掉文件后它继续往原 inode 追加 —— 磁盘不释放、新日志又看不见。
//    截断保留 inode，句柄照常可写。
// 只在超过阈值时截断，避免每次跑都把「刚才那几行」抹掉。
const LAUNCHD_LOGS = ['launchd.out.log', 'launchd.err.log'].map((n) => path.join(ROOT, 'local', 'logs', n));
const TRUNCATE_AT = 2 * 1024 * 1024;   // 2MB
let truncatedBytes = 0;
const truncTargets = [];
for (const f of LAUNCHD_LOGS) {
  try {
    const st = fs.statSync(f);
    if (st.size > TRUNCATE_AT) { truncTargets.push(f); truncatedBytes += st.size; }
  } catch { /* 文件不存在就跳过 */ }
}
console.log(`⑦ launchd 日志：${truncTargets.length} 个超过 2MB，可截断 ${(truncatedBytes / 1048576).toFixed(1)}MB`);

// ---- 执行 ----
if (WRITE) {
  if (plan.topics.length) { await remove('topics', plan.topics); del.topics = plan.topics.length; }
  if (plan.contents.length) { await remove('contents', plan.contents); del.contents = plan.contents.length; }
  for (const p of localTargets) {
    try { fs.rmSync(p, { recursive: true, force: true }); } catch { /* 单个删不掉不影响其余 */ }
  }
  for (const f of cacheTargets) {
    try { fs.unlinkSync(f); } catch { /* 同上 */ }
  }
  for (const f of truncTargets) {
    try { fs.truncateSync(f, 0); } catch { /* 同上 */ }
  }
  console.log('已删除:', JSON.stringify({
    ...del, localDirs: localTargets.length, cacheFiles: cacheTargets.length, truncated: truncTargets.length,
  }));
} else {
  console.log(`（dry-run 预览，共将删 topics ${plan.topics.length} + contents ${plan.contents.length}`
    + ` + 本地图 ${localTargets.length} 个目录 + 缓存 ${cacheTargets.length} 个文件`
    + ` + 截断 ${truncTargets.length} 个 launchd 日志；加 --write 执行）`);
}
