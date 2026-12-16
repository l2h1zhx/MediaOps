/**
 * job: data-retention
 *
 * 每周日 03:45 跑数据保留策略（紧跟 trend-archive 03:30 之后）。
 * 清理对象见 scripts/data-retention.mjs 头部注释：
 *   topics 已放弃满 7 天 / contents 待审核母版满 7 天（有日历关联的不删）。
 * trends 归档由 trend-archive 负责，这个 job 不碰它。
 *
 * 为什么固定在凌晨低峰：批量删除时撞车检测/看板正在扫全量会变慢。
 * 开机晚错过也没关系，调度器补跑机制会补上。
 */

import { execFile } from 'node:child_process';
import path from 'node:path';
import { ROOT } from '../../adapters/feishu/client.mjs';
import { compactAll } from '../../services/metrics-retention.mjs';

const SCRIPT = path.join(ROOT, 'scripts', 'data-retention.mjs');

function run(args, log) {
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      ['--no-warnings', SCRIPT, ...args],
      { cwd: ROOT, maxBuffer: 32 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          if (stderr) log.warn(`data-retention stderr：${stderr.slice(0, 400)}`);
          reject(new Error(err.message));
          return;
        }
        resolve(stdout);
      }
    );
  });
}

export default {
  name: 'data-retention',
  cron: '45 3 * * 0',   // 每周日 03:45（北京），trend-archive 之后 15 分钟
  priority: 3,
  maxAttempts: 2,

  async run(ctx) {
    const { log } = ctx;
    // 先 dry-run 看范围，再真删 —— 两步都留日志，出问题可回溯删了什么。
    const preview = await run([], log);
    log.info(`保留策略预览：${preview.trim().split('\n').filter((l) => /^[②③]/.test(l)).join(' / ')}`);
    const out = await run(['--write'], log);
    log.info(`保留策略执行：${out.trim().split('\n').slice(-1)[0]}`);
    // 快照压缩：日快照只留近 7 天 + D1/D3/D7/D30 + 每作品最近一行；更早的按周/月聚合，>1 年归档到本地
    const compact = await compactAll();
    log.info(`快照压缩：作品 ${compact.posts.processed} 行（聚合 ${compact.posts.compacted}）/ 账号 ${compact.accounts.processed} 行（聚合 ${compact.accounts.compacted}），已归档到 local/backup/metrics-archive/`);
    return { ok: true, preview: preview.slice(-400), result: out.slice(-400), compact };
  },
};
