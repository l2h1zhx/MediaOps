/**
 * job: trend-archive
 *
 * 每周日凌晨清理热点库：删掉「已忽略 + 无选题引用 + 采集满 14 天」的记录。
 *
 * 为什么必须做：trends 按 180 条/天在涨，飞书单表行数上限是硬墙
 * （免费/商业标准 2000 行，领权益后 2 万，专业 2 万，旗舰与企业版 5 万）。
 * 热点是易腐品，7 天前的热搜对今天做内容没有价值；
 * 真正值钱的沉淀在 topics 与 contents，那两张表涨得慢。
 * 不清理，11 天量级就开始撞墙；清理后稳态压在一两千行，不再随天数线性上涨。
 *
 * 判据三条同时满足才删，宁少删不误删，详见 scripts/trend-archive.mjs 头部注释。
 * 这个 job 只做「真删」那一档，且自己就是定时器，所以永远带 --apply --yes。
 */

import { execFile } from 'node:child_process';
import path from 'node:path';
import { ROOT } from '../../adapters/feishu/client.mjs';

const ARCHIVE = path.join(ROOT, 'scripts', 'trend-archive.mjs');

/** 保留天数。调大只会更保守；调小前先确认 topics 那边确实没在用。 */
const KEEP_DAYS = 14;

function runArchive(args, log) {
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      ['--no-warnings', ARCHIVE, ...args],
      { cwd: ROOT, maxBuffer: 32 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          if (stderr) log.warn(`归档脚本 stderr：${stderr.slice(0, 400)}`);
          reject(new Error(err.message));
          return;
        }
        resolve(stdout);
      }
    );
  });
}

export default {
  name: 'trend-archive',
  // 每周日 03:30（北京）—— 凌晨低峰，且这时没人正在看视图
  cron: '30 3 * * 0',
  priority: 3,
  maxAttempts: 2,

  async run(ctx) {
    const { log } = ctx;
    const out = await runArchive(['--days', String(KEEP_DAYS), '--apply', '--yes'], log);
    const lines = out.trim().split('\n');
    const tail = lines.slice(-2).join(' / ');
    log.info(`热点库归档完成：${tail}`);
    return { ok: true, keep_days: KEEP_DAYS, tail };
  },
};
