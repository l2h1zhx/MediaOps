/**
 * job: trend-archive
 *
 * 每周日凌晨清理热点库，让 trends 表不随天数线性膨胀。
 *
 * 为什么必须做：trends 按 120 条/天在涨，飞书单表行数上限是硬墙
 * （基础版/商业标准 2000 行，领 1.8 万行权益后 2 万；专业 2 万；旗舰与企业版 5 万）。
 * 热点是易腐品，两天前的热搜对今天做内容基本没有价值；
 * 真正值钱的沉淀在 topics 与 contents，那两张表涨得慢。
 * 不清理，基础版 11 天就撞墙；清理后稳态压在一两百行，不再随天数上涨。
 *
 * 判据（详见 scripts/trend-archive.mjs 头部注释）：
 *   - 已忽略 / 已分析 + 无选题引用 + 无摘要 + 采集满 48 小时  -> 删
 *   - 新采集 满 7 天还没轮到评估                              -> 删（并报警）
 *   - 已采用 / 被选题引用 / 有摘要                             -> 永远不删
 *
 * 这个 job 自己就是定时器（且在后台 daemon 里跑），所以永远带 --apply --yes，
 * 不留交互提问 —— 非 TTY 环境下 readline 会把任务挂住直到 600s 超时落 dead。
 *
 * 时间参数为什么和脚本默认值写在一起：脚本默认就是 48h / 7d，job 只显式传一遍，
 * 是为了让「定时任务到底按什么标准删」在这一个文件里就能读出来，
 * 不用跳去脚本里对默认值。改标准必须两边一起改，否则手动跑和定时跑删的不是一批。
 */

import { execFile } from 'node:child_process';
import path from 'node:path';
import { ROOT } from '../../adapters/feishu/client.mjs';

const ARCHIVE = path.join(ROOT, 'scripts', 'trend-archive.mjs');

/** 判过的热点保留多久（小时）。热点 48h 后基本没有内容价值。 */
const KEEP_HOURS = 48;

/** 未判定的热点最多积压几天（天）。超过说明评估链路卡死，要先查 topic-plan。 */
const UNDECIDED_DAYS = 7;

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
  // 每周日 03:30（北京）—— 凌晨低峰，且这时没人正在看视图。
  // 机器早上 10 点才开机也无所谓：错过的那次会由调度器补跑机制
  // （worker/scheduler/state.mjs）在开机后立刻补上，照常执行。
  cron: '30 3 * * 0',
  priority: 3,
  maxAttempts: 2,

  async run(ctx) {
    const { log } = ctx;
    const out = await runArchive(
      [
        `--hours=${KEEP_HOURS}`,
        `--undecided-days=${UNDECIDED_DAYS}`,
        '--apply',
        '--yes',
      ],
      log
    );
    const lines = out.trim().split('\n');
    const tail = lines.slice(-2).join(' / ');
    log.info(`热点库归档完成：${tail}`);
    return {
      ok: true,
      keep_hours: KEEP_HOURS,
      undecided_days: UNDECIDED_DAYS,
      tail,
    };
  },
};
