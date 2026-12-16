/**
 * 快照压缩：把飞书里的日快照控制在有用规模，历史不丢（先归档到 local/backup，再删行）。
 *
 * 作品日快照规则：
 *   - 发布 7 天内：每天一行（看起量）
 *   - D1/D3/D7/D30：永久保留（复盘锚点）
 *   - 每个作品最近一行：永久保留（当前值）
 *   - 8–90 天：按周压缩成一行（取该周各字段 MAX/最后采集时间）
 *   - 91–365 天：按月压缩成一行
 *   - >365 天：归档到 local/backup/metrics-archive/ 后删除
 * 账号日快照规则：30 天内日快照，之后按月；>365 天归档后删除。
 *
 * 在 worker/jobs/data-retention.mjs（每周日 03:45）里调用，单次限量，跑几周自然追平。
 */
import fs from 'node:fs';
import path from 'node:path';
import { list, remove, upsertByKey, encNumber, encDatetime, encSelect, parseDatetime, fmtDate } from '../adapters/feishu/records.mjs';
import { first } from '../adapters/feishu/labels.mjs';
import { ROOT } from '../adapters/feishu/client.mjs';

const ARCHIVE_DIR = path.join(ROOT, 'local', 'backup', 'metrics-archive');
const NUM_FIELDS = ['views', 'likes', 'comments', 'saves', 'shares', 'engagement_rate', 'views_delta'];

const dayOf = (v) => fmtDate(parseDatetime(v) || new Date(0));
const ageDays = (v, now = Date.now()) => {
  const t = parseDatetime(v);
  return t ? (now - t.getTime()) / 86400000 : -1;
};
const weekKey = (d) => {
  const start = new Date(`${d.slice(0, 4)}-01-01`);
  const week = Math.floor((new Date(d) - start) / 86400000 / 7) + 1;
  return `${d.slice(0, 4)}W${String(week).padStart(2, '0')}`;
};
const monthKey = (d) => d.slice(0, 7).replace('-', 'M');

function archive(table, rows) {
  if (!rows.length) return;
  fs.mkdirSync(ARCHIVE_DIR, { recursive: true });
  const file = path.join(ARCHIVE_DIR, `${table}-${fmtDate(new Date())}.jsonl`);
  fs.appendFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
}

/** 聚合一组旧快照：数值取 MAX，采集时间取组内最后 */
function aggregate(rows, metricId, source = '历史压缩') {
  const sorted = [...rows].sort((a, b) => (parseDatetime(a.collected_at) || 0) - (parseDatetime(b.collected_at) || 0));
  const last = sorted[sorted.length - 1];
  const out = {
    metric_id: metricId,
    publish_id: last.publish_id || '',
    account_id: last.account_id || '',
    platform: last.platform,
    post_url: last.post_url || '',
    collected_at: last.collected_at,
    data_source: encSelect(source),
    data_quality: last.data_quality,
  };
  for (const f of NUM_FIELDS) {
    const vals = sorted.map((r) => Number(r[f])).filter((n) => Number.isFinite(n));
    out[f] = vals.length ? encNumber(Math.max(...vals)) : null;
  }
  return out;
}

export async function compactPostSnapshots({ maxRows = 300 } = {}) {
  const rows = await list('content_metrics', { all: true });
  const pubs = await list('publish_records', { all: true }).catch(() => []);
  const pubById = new Map(pubs.map((p) => [p.publish_id, p]));
  const latest = new Map();
  for (const r of rows) {
    const id = r.publish_id;
    if (!latest.has(id) || (parseDatetime(r.collected_at) || 0) > (parseDatetime(latest.get(id).collected_at) || 0)) latest.set(id, r);
  }
  const keepLatest = new Set([...latest.values()].map((r) => r._record_id));
  const candidates = [];
  for (const r of rows) {
    if (keepLatest.has(r._record_id)) continue;
    const aggregated = /_(W|M)\d{6}$/.test(String(r.metric_id || ''));
    const pub = pubById.get(r.publish_id);
    const age = ageDays(pub?.published_at || r.collected_at);
    const rounded = Math.round(age);
    if (age <= 7 || [1, 3, 7, 30].includes(rounded)) continue; // 近 7 天 + D1/D3/D7/D30
    if (aggregated) { if (age > 365) candidates.push({ row: r, action: 'drop' }); continue; }
    candidates.push({ row: r, action: age > 90 ? 'month' : 'week' });
  }
  const batch = candidates.slice(0, maxRows);
  const byAgg = new Map();
  const toDrop = [];
  for (const c of batch) {
    if (c.action === 'drop') { toDrop.push(c.row); continue; }
    const day = dayOf(c.row.collected_at);
    const key = `${c.row.publish_id}|${c.action === 'month' ? monthKey(day) : weekKey(day)}`;
    if (!byAgg.has(key)) byAgg.set(key, []);
    byAgg.get(key).push(c.row);
  }
  archive('content_metrics', batch.map((c) => c.row));
  let compacted = 0;
  for (const [key, group] of byAgg) {
    const [pid, period] = key.split('|');
    await upsertByKey('content_metrics', 'metric_id', aggregate(group, `m_${pid}_${period}`));
    compacted++;
  }
  if (toDrop.length) await remove('content_metrics', toDrop.map((r) => r._record_id));
  return { scanned: rows.length, candidates: candidates.length, processed: batch.length, compacted, deleted: batch.length, archived: batch.length > 0 };
}

export async function compactAccountSnapshots({ maxRows = 100 } = {}) {
  const rows = await list('account_metrics', { all: true });
  const latest = new Map();
  for (const r of rows) {
    const id = r.account_id;
    if (!latest.has(id) || (parseDatetime(r.collected_at) || 0) > (parseDatetime(latest.get(id).collected_at) || 0)) latest.set(id, r);
  }
  const keepLatest = new Set([...latest.values()].map((r) => r._record_id));
  const candidates = rows.filter((r) => !keepLatest.has(r._record_id) && ageDays(r.collected_at) > 30).slice(0, maxRows);
  const byMonth = new Map();
  const toDrop = [];
  for (const r of candidates) {
    if (ageDays(r.collected_at) > 365) { toDrop.push(r); continue; }
    const key = `${r.account_id}|${r.platform}|${monthKey(dayOf(r.collected_at))}`;
    if (!byMonth.has(key)) byMonth.set(key, []);
    byMonth.get(key).push(r);
  }
  archive('account_metrics', candidates);
  let compacted = 0;
  for (const [key, group] of byMonth) {
    const [aid, platform, period] = key.split('|');
    const sorted = [...group].sort((a, b) => (parseDatetime(a.collected_at) || 0) - (parseDatetime(b.collected_at) || 0));
    const last = sorted[sorted.length - 1];
    await upsertByKey('account_metrics', 'metric_id', {
      metric_id: `f_${aid}_${period}`,
      account_id: aid,
      platform: last.platform,
      day: period,
      followers: encNumber(Math.max(...sorted.map((r) => Number(r.followers) || 0))),
      follower_gain: encNumber(sorted.reduce((n, r) => n + (Number(r.follower_gain) || 0), 0)),
      collected_at: last.collected_at,
      source: encSelect('历史压缩'),
    });
    compacted++;
  }
  if (toDrop.length) await remove('account_metrics', toDrop.map((r) => r._record_id));
  return { scanned: rows.length, processed: candidates.length, compacted, deleted: candidates.length, archived: candidates.length > 0 };
}

export async function compactAll() {
  const posts = await compactPostSnapshots();
  const accounts = await compactAccountSnapshots();
  return { posts, accounts };
}
