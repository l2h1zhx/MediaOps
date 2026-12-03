/**
 * 任务队列 · 操作层
 *
 * 设计要点：
 *   1. task_key 唯一 —— 同一个业务动作只会有一条队列记录，天然幂等
 *   2. claim 用「带条件的 UPDATE + changes()」做原子抢锁，不靠先查后改
 *   3. 失败按指数退避重排，超过 max_attempts 落 dead 状态等人工处理
 *   4. reapExpired 回收「拿了锁但进程死了」的任务（租约超时）
 */

import { nowIso, plusSeconds } from './db.mjs';

export class Queue {
  /**
   * @param {import('node:sqlite').DatabaseSync} db
   * @param {object} [opts]
   * @param {number} [opts.retryDelaySeconds] 首次重试间隔基准，默认 60
   * @param {number} [opts.maxRetryDelaySeconds] 退避上限，默认 3600
   */
  constructor(db, opts = {}) {
    this.db = db;
    this.retryDelay = opts.retryDelaySeconds ?? 60;
    this.maxRetryDelay = opts.maxRetryDelaySeconds ?? 3600;

    this.stmt = {
      insert: db.prepare(`
        INSERT INTO tasks
          (task_key, job, payload, status, priority, max_attempts, available_at, created_at, updated_at)
        VALUES (?, ?, ?, 'pending', ?, ?, ?, ?, ?)
        ON CONFLICT(task_key) DO NOTHING
      `),
      pickable: db.prepare(`
        SELECT * FROM tasks
        WHERE status = 'pending' AND available_at <= ?
        ORDER BY priority DESC, id ASC
        LIMIT 1
      `),
      claim: db.prepare(`
        UPDATE tasks
        SET status = 'running', locked_by = ?, locked_at = ?, updated_at = ?
        WHERE id = ? AND status = 'pending'
      `),
      done: db.prepare(`
        UPDATE tasks
        SET status = 'done', result = ?, locked_by = NULL, locked_at = NULL, updated_at = ?
        WHERE id = ?
      `),
      reschedule: db.prepare(`
        UPDATE tasks
        SET status = 'pending', attempts = ?, available_at = ?, last_error = ?,
            locked_by = NULL, locked_at = NULL, updated_at = ?
        WHERE id = ?
      `),
      dead: db.prepare(`
        UPDATE tasks
        SET status = 'dead', attempts = ?, last_error = ?, locked_by = NULL,
            locked_at = NULL, updated_at = ?
        WHERE id = ?
      `),
      reap: db.prepare(`
        UPDATE tasks
        SET status = 'pending', locked_by = NULL, locked_at = NULL,
            attempts = attempts, updated_at = ?
        WHERE status = 'running' AND locked_at < ?
      `),
      byKey: db.prepare('SELECT * FROM tasks WHERE task_key = ?'),
      byId: db.prepare('SELECT * FROM tasks WHERE id = ?'),
      running: db.prepare("SELECT * FROM tasks WHERE status = 'running'"),
      countByStatus: db.prepare(
        'SELECT status, COUNT(*) AS n FROM tasks GROUP BY status'
      ),
      logRun: db.prepare(`
        INSERT INTO runs (task_id, job, status, started_at, finished_at, duration_ms, error)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `),
      recentRuns: db.prepare(
        'SELECT * FROM runs ORDER BY id DESC LIMIT ?'
      ),
      deadList: db.prepare(
        "SELECT * FROM tasks WHERE status = 'dead' ORDER BY id DESC LIMIT ?"
      ),
      revive: db.prepare(`
        UPDATE tasks
        SET status = 'pending', attempts = 0, available_at = ?, last_error = NULL, updated_at = ?
        WHERE id = ?
      `),
      // runs.task_id 是外键引用 tasks.id，直接删 tasks 会 FOREIGN KEY constraint failed。
      // 先删该任务的执行历史（那是日志，不是资产），再删任务本体。
      dropRuns: db.prepare('DELETE FROM runs WHERE task_id = ?'),
      drop: db.prepare('DELETE FROM tasks WHERE id = ?'),
    };
  }

  /**
   * 入队。同一 task_key 重复入队会被忽略（返回 {enqueued:false}）。
   *
   * @param {object} t
   * @param {string} t.job 任务类型（job 名）
   * @param {string} t.key 幂等键，建议 `${job}:${业务ID}:${时间片}`
   * @param {object} [t.payload]
   * @param {number} [t.priority] 越大越先跑
   * @param {number} [t.delaySeconds]
   * @param {number} [t.maxAttempts]
   */
  enqueue({ job, key, payload = {}, priority = 0, delaySeconds = 0, maxAttempts = 3 }) {
    if (!job || !key) throw new Error('enqueue 需要 job 和 key');
    const now = nowIso();
    const at = delaySeconds > 0 ? plusSeconds(delaySeconds) : now;
    const r = this.stmt.insert.run(
      key, job, JSON.stringify(payload), priority, maxAttempts, at, now, now
    );
    return { enqueued: r.changes > 0, key, id: r.lastInsertRowid ?? null };
  }

  /** 回收租约过期的任务（进程崩溃后遗留的 running） */
  reapExpired(lockTimeoutSeconds = 600) {
    const cutoff = new Date(Date.now() - lockTimeoutSeconds * 1000).toISOString();
    const r = this.stmt.reap.run(nowIso(), cutoff);
    return r.changes || 0;
  }

  /**
   * 原子抢一个待执行任务。
   * @param {string} workerId
   * @returns {object|null} 任务行（payload 已解析）
   */
  claim(workerId) {
    const now = nowIso();
    const row = this.stmt.pickable.get(now);
    if (!row) return null;

    const r = this.stmt.claim.run(workerId, now, now, row.id);
    if (!r.changes) return null; // 被别人抢走了

    return { ...row, payload: safeParse(row.payload) };
  }

  /** 标记成功 */
  complete(taskId, result) {
    const now = nowIso();
    this.stmt.done.run(JSON.stringify(result ?? null), now, taskId);
    this.stmt.logRun.run(
      taskId, this.stmt.byId.get(taskId)?.job || '?', 'done',
      now, now, null, null
    );
  }

  /**
   * 标记失败。未超次数则按指数退避重排，超了落 dead。
   * @returns {{retry:boolean, attempts:number, nextAt?:string}}
   */
  fail(taskId, error) {
    const row = this.stmt.byId.get(taskId);
    if (!row) throw new Error(`任务不存在：${taskId}`);

    const attempts = row.attempts + 1;
    const msg = String(error?.message || error || '').slice(0, 2000);
    const now = nowIso();

    if (attempts >= row.max_attempts) {
      this.stmt.dead.run(attempts, msg, now, taskId);
      this.stmt.logRun.run(taskId, row.job, 'dead', now, now, null, msg);
      return { retry: false, attempts };
    }

    // 指数退避：base * 2^(attempts-1)，封顶
    const delay = Math.min(this.retryDelay * 2 ** (attempts - 1), this.maxRetryDelay);
    const nextAt = plusSeconds(delay);
    this.stmt.reschedule.run(attempts, nextAt, msg, now, taskId);
    this.stmt.logRun.run(taskId, row.job, 'retry', now, now, null, msg);
    return { retry: true, attempts, nextAt, delaySeconds: delay };
  }

  /** 记一条无队列的独立运行（定时触发直接跑的场景） */
  logRun(job, status, startedAt, durationMs, error) {
    this.stmt.logRun.run(
      null, job, status, startedAt, nowIso(), durationMs, error || null
    );
  }

  getByKey(key) {
    const r = this.stmt.byKey.get(key);
    return r ? { ...r, payload: safeParse(r.payload) } : null;
  }

  getById(id) {
    const r = this.stmt.byId.get(id);
    return r ? { ...r, payload: safeParse(r.payload) } : null;
  }

  stats() {
    const out = {};
    for (const r of this.stmt.countByStatus.all()) out[r.status] = r.n;
    return out;
  }

  running(lockTimeoutSeconds = 600) {
    const cutoff = new Date(Date.now() - lockTimeoutSeconds * 1000).toISOString();
    return this.stmt.running.all().map((r) => ({
      ...r,
      expired: r.locked_at < cutoff,
      payload: safeParse(r.payload),
    }));
  }

  recentRuns(n = 20) {
    return this.stmt.recentRuns.all(n);
  }

  dead(n = 50) {
    return this.stmt.deadList.all(n).map((r) => ({ ...r, payload: safeParse(r.payload) }));
  }

  /** 把 dead 任务复活成 pending，用于人工重跑 */
  revive(id) {
    const now = nowIso();
    const r = this.stmt.revive.run(now, now, id);
    return r.changes > 0;
  }

  /** 彻底删除一条队列记录 */
  drop(id) {
    this.stmt.dropRuns.run(id);
    return this.stmt.drop.run(id).changes > 0;
  }

  /**
   * 清理过期的已完成任务。
   *
   * 为什么需要：done 状态的任务永不清理 —— 每次调度都插一行，一天 1488 行，
   * 一个月 4.5 万行。实测跑了几天已经 1846 条 done / 1849 条 runs，
   * queue.db 涨到 1MB、WAL 1.3MB。这些是执行日志不是业务资产，
   * 留 7 天足够排查「昨天那个任务到底跑没跑」，再往前没有任何用途。
   *
   * 只删 done 和 failed。pending / running 一律不动 —— running 可能正在跑，
   * failed 要留给 retry 命令重试。
   *
   * @param {number} keepDays 保留天数，默认 7
   * @returns {{tasks:number, runs:number}} 实际删除条数
   */
  prune(keepDays = 7) {
    const cutoff = new Date(Date.now() - keepDays * 86400 * 1000).toISOString();
    // 先删 runs（外键指向 tasks），再删 tasks，顺序不能反
    const runs = this.db
      .prepare(`DELETE FROM runs WHERE task_id IN (SELECT id FROM tasks WHERE status = 'done' AND updated_at < ?)`)
      .run(cutoff).changes;
    const tasks = this.db
      .prepare(`DELETE FROM tasks WHERE status = 'done' AND updated_at < ?`)
      .run(cutoff).changes;
    return { tasks, runs };
  }
}

function safeParse(s) {
  try {
    return JSON.parse(s);
  } catch {
    return {};
  }
}
