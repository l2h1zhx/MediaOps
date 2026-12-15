#!/usr/bin/env node
/**
 * 手动自检（不启动 Worker）
 *
 * 共用 services/health.mjs 的探测逻辑（与 worker/jobs/health-check.mjs 同一套），这里只负责打印：
 *   1. 飞书授权是否可用、还剩几天
 *   2. config.json 里的 base_token / 全部 table_id 是否齐
 *   3. 所有业务表是否都能读，以及里面有多少条记录
 *   4. 本地队列状态
 *   5. Worker 进程心跳
 *
 * 用法：
 *   npm run health
 *   node scripts/health-check.mjs --quiet   只输出结论
 */

import path from 'node:path';
import { ROOT, checkAuth, checkConfig, probeTables, checkWorker } from '../services/health.mjs';
import { diagnose } from '../adapters/feishu/client.mjs';
import { TABLE_KEYS, TABLES } from '../adapters/feishu/schema.mjs';
import { openDb } from '../worker/queue/db.mjs';
import { Queue } from '../worker/queue/queue.mjs';

const QUIET = process.argv.includes('--quiet');
const C = {
  g: (s) => `\x1b[32m${s}\x1b[0m`,
  r: (s) => `\x1b[31m${s}\x1b[0m`,
  y: (s) => `\x1b[33m${s}\x1b[0m`,
  b: (s) => `\x1b[1m${s}\x1b[0m`,
};
const ok = (m) => console.log(`${C.g('✓')} ${m}`);
const bad = (m) => console.log(`${C.r('✗')} ${m}`);
const warn = (m) => console.log(`${C.y('!')} ${m}`);
const info = (m) => console.log(`  ${m}`);

let failed = 0;

async function main() {
  if (!QUIET) console.log(`\n${C.b('== MediaOps 自检 ==')}\n`);

  // 1. 授权
  if (!QUIET) console.log(C.b('[1/5] 飞书授权'));
  const a = await checkAuth();
  if (a.error) {
    bad(`授权检查失败：${a.error}`);
    diagnose(new Error(a.error)).forEach((t) => info(`→ ${t}`));
    failed++;
  } else if (!a.ok) {
    bad('用户身份不可用 → lark-cli auth login --recommend');
    failed++;
  } else {
    ok(`身份可用：${a.userName}`);
    if (a.expiresInDays !== null) {
      const msg = `授权还剩 ${a.expiresInDays.toFixed(1)} 天（${a.refreshExpiresAt}）`;
      if (a.expiresInDays < 2) {
        bad(`${msg} → 立刻执行 lark-cli auth login --recommend`);
        failed++;
      } else if (a.expiresInDays < 3) {
        warn(`${msg} → 尽快续期`);
      } else if (!QUIET) info(msg);
    }
  }

  // 2. 配置
  if (!QUIET) console.log(`\n${C.b('[2/5] 配置文件')}`);
  const cfg = checkConfig();
  if (cfg.error) {
    bad(cfg.error);
    failed++;
  } else {
    if (!cfg.baseToken) {
      bad('缺 feishu.base_app_token → 跑 node scripts/setup-feishu.mjs');
      failed++;
    } else {
      ok(`Base：${cfg.baseToken}`);
      if (!QUIET) info(`https://my.feishu.cn/base/${cfg.baseToken}`);
    }
    if (cfg.missing.length) {
      bad(`缺 ${cfg.missing.length} 个 table_id：${cfg.missing.join(', ')} → 跑 verify 脚本同步`);
      failed++;
    } else {
      ok(`${TABLE_KEYS.length} 个 table_id 齐备`);
    }
  }

  // 3. 表可读 + 记录数
  if (!QUIET) console.log(`\n${C.b('[3/5] 数据表连通性')}`);
  if (cfg.baseToken) {
    const checks = await probeTables(TABLE_KEYS.filter((k) => cfg.tables[k]), { withCount: true });
    for (const r of checks) {
      const cn = TABLES[r.key]?.cn || '';
      if (r.ok) ok(`${r.key}（${cn}）：${r.count} 条记录`);
      else {
        bad(`${r.key}（${cn}）：${r.error}`);
        failed++;
      }
    }
  } else {
    warn('跳过（没有 base_token）');
  }

  // 4. 队列
  if (!QUIET) console.log(`\n${C.b('[4/5] 本地队列')}`);
  try {
    const db = openDb(path.join(ROOT, 'local', 'queue.db'));
    const stats = new Queue(db).stats();
    if (!Object.keys(stats).length) info('队列为空（还没跑过 Worker，正常）');
    else ok(`任务：${Object.entries(stats).map(([k, v]) => `${k} ${v}`).join(' / ')}`);
    if ((stats.dead || 0) > 0) {
      bad(`有 ${stats.dead} 个 dead 任务 → npm run dead 查看，npm run retry <id> 重试`);
      failed++;
    }
    if ((stats.pending || 0) > 50) warn(`待执行任务堆积 ${stats.pending} 个，检查 Worker 是否在跑`);
    db.close();
  } catch (e) {
    warn(`读队列失败：${e.message}`);
  }

  // 5. Worker 进程是否真在跑（查心跳而不是只查 PID）
  if (!QUIET) console.log(`\n${C.b('[5/5] Worker 进程')}`);
  const w = checkWorker();
  if (w.state === 'running') {
    ok(`运行中 PID ${w.pid}（${w.ageSec === null ? '心跳未启用' : `心跳 ${w.ageSec} 秒前`}）`);
    if (w.legacy) warn('这个锁是旧版代码写的（无心跳字段），僵尸锁识别还没生效，建议重启一次 Worker');
  } else if (w.state === 'zombie') {
    bad(`僵尸锁：PID ${w.pid} 的号仍被占用但心跳已停 → 重启 Worker：npm run daemon:install`);
    failed++;
  } else if (w.state === 'error') {
    warn(`查 Worker 状态失败：${w.error}`);
  } else {
    bad('Worker 没在运行 → 队列不会有人消费，采集/选题/发布全停。处置：npm run daemon:install（launchd 自启 + KeepAlive）');
    failed++;
  }

  // 结论
  console.log('');
  if (failed) {
    bad(`${failed} 项异常，见上方红字`);
    process.exit(1);
  }
  ok(C.b('自检通过'));
  process.exit(0);
}

main().catch((e) => {
  bad(`未预期错误：${e.message}`);
  if (process.env.DEBUG) console.log(e.stack);
  process.exit(1);
});
