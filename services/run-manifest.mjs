/**
 * 断点续跑 manifest（吸收 Easel .easel.json 的 steps[] 薄索引）
 *
 * 每次 job 运行写一个 manifest 到 local/runs/<job>-<时间>.json：
 *   { job, startedAt, steps: [{name, status, at, result?}], status }
 * 中途失败时，下次可从 last completed step 之后续跑（skip 已完成步骤）。
 *
 * 设计：薄索引，不存大产物；产物仍在飞书/local 工程目录。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RUN_DIR = path.join(ROOT, 'local', 'runs');

export class RunManifest {
  constructor(job, opts = {}) {
    this.job = job;
    this.resumeFrom = opts.resumeFrom || null;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    this.path = path.join(RUN_DIR, `${job}-${stamp}.json`);
    this.data = {
      job,
      startedAt: new Date().toISOString(),
      status: 'running',
      steps: [],
      resumedFrom: this.resumeFrom,
    };
    this.completed = new Set(
      this.resumeFrom ? this._loadSteps(this.resumeFrom) : []
    );
  }

  _loadSteps(file) {
    try {
      const d = JSON.parse(fs.readFileSync(file, 'utf8'));
      return (d.steps || []).filter((s) => s.status === 'done').map((s) => s.name);
    } catch { return []; }
  }

  /** 步骤是否已完成（续跑时跳过） */
  isDone(name) { return this.completed.has(name); }

  /** 记录步骤完成 */
  step(name, result = null) {
    this.data.steps.push({ name, status: 'done', at: new Date().toISOString(), result });
    this.completed.add(name);
    this.save();
  }

  /** 记录步骤失败并结束 */
  fail(name, error) {
    this.data.steps.push({ name, status: 'failed', at: new Date().toISOString(), error: String(error).slice(0, 500) });
    this.data.status = 'failed';
    this.data.finishedAt = new Date().toISOString();
    this.save();
  }

  /** 正常结束 */
  finish() {
    this.data.status = 'done';
    this.data.finishedAt = new Date().toISOString();
    this.save();
  }

  save() {
    fs.mkdirSync(RUN_DIR, { recursive: true });
    fs.writeFileSync(this.path, JSON.stringify(this.data, null, 2), 'utf8');
  }

  /** 找某 job 最近一次失败/中断的 manifest（用于续跑） */
  static latestIncomplete(job) {
    try {
      const files = fs.readdirSync(RUN_DIR).filter((f) => f.startsWith(`${job}-`) && f.endsWith('.json')).sort().reverse();
      for (const f of files) {
        const d = JSON.parse(fs.readFileSync(path.join(RUN_DIR, f), 'utf8'));
        if (d.status !== 'done') return path.join(RUN_DIR, f);
      }
    } catch { /* 无目录 */ }
    return null;
  }
}

export function createRunManifest(job, opts) { return new RunManifest(job, opts); }
