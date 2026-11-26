/**
 * 任务队列 · 数据库层
 *
 * 用 Node 内置 node:sqlite（Node 22.5+），不引入外部依赖。
 * 本地 SQLite 只存「队列、运行记录」，不是正式业务数据源——业务数据在飞书。
 */

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tasks (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  task_key      TEXT    NOT NULL UNIQUE,
  job           TEXT    NOT NULL,
  payload       TEXT    NOT NULL DEFAULT '{}',
  status        TEXT    NOT NULL DEFAULT 'pending',
  priority      INTEGER NOT NULL DEFAULT 0,
  attempts      INTEGER NOT NULL DEFAULT 0,
  max_attempts  INTEGER NOT NULL DEFAULT 3,
  available_at  TEXT    NOT NULL,
  locked_by     TEXT,
  locked_at     TEXT,
  last_error    TEXT,
  result        TEXT,
  created_at    TEXT    NOT NULL,
  updated_at    TEXT    NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tasks_ready
  ON tasks(status, available_at, priority DESC, id ASC);

CREATE INDEX IF NOT EXISTS idx_tasks_job ON tasks(job, status);

CREATE TABLE IF NOT EXISTS runs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id     INTEGER,
  job         TEXT    NOT NULL,
  status      TEXT    NOT NULL,
  started_at  TEXT    NOT NULL,
  finished_at TEXT,
  duration_ms INTEGER,
  error       TEXT,
  FOREIGN KEY (task_id) REFERENCES tasks(id)
);

CREATE INDEX IF NOT EXISTS idx_runs_started ON runs(started_at DESC);

CREATE TABLE IF NOT EXISTS kv (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`;

/**
 * 打开（必要时创建）队列数据库。
 * @param {string} filePath 绝对路径
 */
export function openDb(filePath) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const db = new DatabaseSync(filePath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  return db;
}

/** ISO 时间字符串（统一用这个，方便字符串比较排序） */
export const nowIso = () => new Date().toISOString();

/** 当前时间 + n 秒 */
export function plusSeconds(sec) {
  return new Date(Date.now() + sec * 1000).toISOString();
}
