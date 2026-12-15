/**
 * 健康探测共用逻辑（被 scripts/health-check.mjs 手动自检 与 worker/jobs/health-check.mjs 定时自检共用）
 *
 * 只做探测与数据整理，不打印、不退出 —— 展示/退出码由调用方决定。
 */
import path from 'node:path';
import { authStatus } from '../adapters/feishu/client.mjs';
import { list, loadConfig } from '../adapters/feishu/records.mjs';
import { TABLE_KEYS } from '../adapters/feishu/schema.mjs';
import { lockStatus } from '../worker/runtime/lock.mjs';

export const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

/** 飞书授权状态 */
export async function checkAuth() {
  try {
    const a = await authStatus();
    return {
      ok: Boolean(a.available),
      userName: a.userName || a.openId || '',
      expiresInDays: a.expiresInDays === null || a.expiresInDays === undefined ? null : Number(a.expiresInDays),
      refreshExpiresAt: a.refreshExpiresAt || '',
      error: '',
    };
  } catch (e) {
    return { ok: false, userName: '', expiresInDays: null, refreshExpiresAt: '', error: e.message };
  }
}

/** config.json 里的 base_token / table_id 是否齐 */
export function checkConfig() {
  try {
    const cfg = loadConfig();
    const baseToken = cfg?.feishu?.base_app_token || '';
    const tables = cfg?.feishu?.tables || {};
    const missing = TABLE_KEYS.filter((k) => !tables[k]);
    return { ok: Boolean(baseToken) && missing.length === 0, baseToken, tables, missing, error: '' };
  } catch (e) {
    return { ok: false, baseToken: '', tables: {}, missing: [...TABLE_KEYS], error: e.message };
  }
}

/**
 * 探测若干表是否可读。默认只数前 1 条（轻量）；withCount=true 时读全表计数（手动自检用）。
 * @returns {Promise<Array<{key:string, ok:boolean, count:number|null, error:string}>>}
 */
export async function probeTables(keys, { withCount = false } = {}) {
  const out = [];
  for (const key of keys) {
    try {
      const rows = await list(key, withCount ? { all: true, limit: 200 } : { limit: 1 });
      out.push({ key, ok: true, count: withCount ? rows.length : null, error: '' });
    } catch (e) {
      out.push({ key, ok: false, count: null, error: String(e.message || e).slice(0, 80) });
    }
  }
  return out;
}

/** Worker 运行锁状态（running / zombie / stopped / corrupt / stale） */
export function checkWorker() {
  try {
    const st = lockStatus(path.join(ROOT, 'local', 'worker.lock'));
    if (st.locked) {
      return {
        state: 'running', pid: st.pid, ageSec: st.heartbeatAgeMs >= 0 ? Math.round(st.heartbeatAgeMs / 1000) : null,
        legacy: String(st.heartbeatSource || '').startsWith('none'),
      };
    }
    if (st.zombie) return { state: 'zombie', pid: st.pid, ageSec: st.heartbeatAgeMs >= 0 ? Math.round(st.heartbeatAgeMs / 1000) : null };
    if (st.corrupt) return { state: 'corrupt', pid: null, ageSec: null };
    return { state: 'stopped', pid: null, ageSec: null };
  } catch (e) {
    return { state: 'error', error: e.message };
  }
}
