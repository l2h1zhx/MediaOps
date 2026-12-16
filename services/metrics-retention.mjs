/**
 * 运营日汇总压缩：日汇总保留最近 365 天（按天），更早的按「账号×平台×月」合并成一行，原始日行先归档到本地。
 *
 * 日汇总表本身就很小（约 2 行/天 = 730 行/年）；按月合并后表长期 < 1500 行，不碰飞书行数上限。
 * 由 worker/jobs/data-retention.mjs（经 maintenance job 在每周日 03:30 调用）调用，单次限量。
 */
import fs from 'node:fs';
import path from 'node:path';
import { list, remove, upsertByKey, encNumber, encDatetime, encSelect } from '../adapters/feishu/records.mjs';
import { first } from '../adapters/feishu/labels.mjs';
import { ROOT } from '../adapters/feishu/client.mjs';

const ARCHIVE_DIR = path.join(ROOT, 'local', 'backup', 'metrics-archive');
const SUM_COLS = ['new_views', 'new_likes', 'new_comments', 'new_saves', 'new_shares', 'new_interaction_value', 'follower_gain'];

function archive(rows) {
  if (!rows.length) return;
  fs.mkdirSync(ARCHIVE_DIR, { recursive: true });
  const file = path.join(ARCHIVE_DIR, `daily-rollup-${new Date().toISOString().slice(0, 10)}.jsonl`);
  fs.appendFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
}

export async function compactDailyRollups({ maxRows = 300, keepDays = 365 } = {}) {
  const rows = await list('content_metrics', { all: true });
  const cutoff = new Date(Date.now() - keepDays * 86400000).toISOString().slice(0, 10);
  const old = rows.filter((r) => {
    const day = String(r.day || '').slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(day) && day < cutoff && !String(r.metric_id || '').startsWith('mo_');
  }).slice(0, maxRows);
  if (!old.length) return { scanned: rows.length, processed: 0, compacted: 0, archived: false };

  archive(old);
  const groups = new Map();
  for (const r of old) {
    const month = String(r.day).slice(0, 7);
    const key = `${first(r.account_id) || ''}|${first(r.platform) || ''}|${month}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  let compacted = 0;
  for (const [key, group] of groups) {
    const [aid, platformCN, month] = key.split('|');
    const last = [...group].sort((a, b) => String(a.day).localeCompare(String(b.day)))[group.length - 1];
    const fields = {
      metric_id: `mo_${aid}_${month.replace('-', '')}`,
      day: `${month}-01`,
      account_id: aid,
      platform: encSelect(platformCN),
      data_quality: encSelect('月汇总'),
      is_today: false,
      is_7d: false,
      is_30d: false,
      collected_at: last.collected_at || encDatetime(new Date()),
      followers: encNumber(Math.max(...group.map((r) => Number(r.followers) || 0))),
    };
    for (const c of SUM_COLS) fields[c] = encNumber(group.reduce((n, r) => n + (Number(r[c]) || 0), 0));
    await upsertByKey('content_metrics', 'metric_id', fields);
    compacted++;
  }
  await remove('content_metrics', old.map((r) => r._record_id));
  return { scanned: rows.length, processed: old.length, compacted, archived: true };
}
