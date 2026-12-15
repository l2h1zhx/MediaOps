#!/usr/bin/env node
/**
 * 手动自检（不启动 Worker）
 *
 * 检查四件事：
 *   1. 飞书授权是否可用、还剩几天
 *   2. config.json 里的 base_token / 全部 table_id 是否齐
 *   3. 所有业务表是否都能读，以及里面有多少条记录
 *   4. 本地队列状态
 *
 * 用法：
 *   npm run health
 *   node scripts/health-check.mjs --quiet   只输出结论
 */

import path from 'node:path';
import { ROOT, authStatus, diagnose } from '../adapters/feishu/client.mjs';
import { list, loadConfig } from '../adapters/feishu/records.mjs';
import { TABLE_KEYS, TABLES } from '../adapters/feishu/schema.mjs';
import { openDb } from '../worker/queue/db.mjs';
import { Queue } from '../worker/queue/queue.mjs';
import { lockStatus } from '../worker/runtime/lock.mjs';

const QUIET = process.argv.includes('--quiet');
const C = {
  g: (s) => `\x1b[32m${s}\x1b[0m`,
  r: (s) => `\x1b[31m${s}\x1b[0m`,
  y: (s) => `\x1b[33m${s}\x1b[0m`,
  gray: (s) => `\x1b[90m${s}\x1b[0m`,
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
  try {
    const a = await authStatus();
    if (!a.available) {
      bad('用户身份不可用 → lark-cli auth login --recommend');
      failed++;
    } else {
      ok(`身份可用：${a.userName || a.openId}`);
      if (a.expiresInDays !== null) {
        const d = a.expiresInDays;
        const msg = `授权还剩 ${d.toFixed(1)} 天（${a.refreshExpiresAt}）`;
        if (d < 2) {
          bad(`${msg} → 立刻执行 lark-cli auth login --recommend`);
          failed++;
        } else if (d < 3) {
          warn(`${msg} → 尽快续期`);
        } else if (!QUIET) info(msg);
      }
    }
  } catch (e) {
    bad(`授权检查失败：${e.message}`);
    diagnose(e).forEach((t) => info(`→ ${t}`));
    failed++;
  }

  // 2. 配置
  if (!QUIET) console.log(`\n${C.b('[2/5] 配置文件')}`);
  let cfg = null;
  try {
    cfg = loadConfig();
    const bt = cfg?.feishu?.base_app_token;
    if (!bt) {
      bad('缺 feishu.base_app_token → 跑 node scripts/setup-feishu.mjs');
      failed++;
    } else {
      ok(`Base：${bt}`);
      if (!QUIET) info(`https://my.feishu.cn/base/${bt}`);
    }
    const missing = TABLE_KEYS.filter((k) => !cfg?.feishu?.tables?.[k]);
    if (missing.length) {
      bad(`缺 ${missing.length} 个 table_id：${missing.join(', ')} → 跑 verify 脚本同步`);
      failed++;
    } else {
      ok(`${TABLE_KEYS.length} 个 table_id 齐备`);
    }
  } catch (e) {
    bad(e.message);
    failed++;
  }

  // 3. 表可读 + 记录数
  if (!QUIET) console.log(`\n${C.b('[3/5] 数据表连通性')}`);
  if (cfg?.feishu?.base_app_token) {
    for (const key of TABLE_KEYS) {
      if (!cfg.feishu.tables?.[key]) continue;
      const cn = TABLES[key]?.cn || '';
      try {
        const rows = await list(key, { all: true, limit: 200 });
        ok(`${key}（${cn}）：${rows.length} 条记录`);
      } catch (e) {
        bad(`${key}（${cn}）：${e.message.slice(0, 80)}`);
        failed++;
      }
    }
  } else {
    warn('跳过（没有 base_token）');
  }

  // 4. 队列
  if (!QUIET) console.log(`\n${C.b('[4/5] 本地队列')}`);
  const dbFile = path.join(ROOT, 'local', 'queue.db');
  try {
    const db = openDb(dbFile);
    const q = new Queue(db);
    const stats = q.stats();
    const dead = stats.dead || 0;
    const pending = stats.pending || 0;

    if (!Object.keys(stats).length) {
      info('队列为空（还没跑过 Worker，正常）');
    } else {
      ok(
        `任务：${Object.entries(stats)
          .map(([k, v]) => `${k} ${v}`)
          .join(' / ')}`
      );
    }
    if (dead > 0) {
      bad(`有 ${dead} 个 dead 任务 → npm run dead 查看，npm run retry <id> 重试`);
      failed++;
    }
    if (pending > 50) {
      warn(`待执行任务堆积 ${pending} 个，检查 Worker 是否在跑`);
    }
    db.close();
  } catch (e) {
    warn(`读队列失败：${e.message}`);
  }

  // 5. Worker 进程是否真在跑
  //
  // 2026-12-11 事故：worker 停了 16 小时，而 `npm run health` 全程报「通过」——
  // 因为它只查「表能不能读、队列有几条」，**从不查那个该干活的进程还在不在**。
  // 队列里有 done 3716 条、授权有效、表全绿，看着一切正常，
  // 实际上没有任何东西在消费队列。
  //
  // 所以这一项必须查，而且必须查**心跳**而不是只查 PID
  //（PID 会被系统复用，见 worker/runtime/lock.mjs 文件头）。
  if (!QUIET) console.log(`\n${C.b('[5/5] Worker 进程')}`);
  try {
    const st = lockStatus(path.join(ROOT, 'local', 'worker.lock'));
    if (st.locked) {
      const age = st.heartbeatAgeMs >= 0 ? `心跳 ${Math.round(st.heartbeatAgeMs / 1000)} 秒前` : '心跳未启用';
      const legacy = String(st.heartbeatSource || '').startsWith('none');
      ok(`运行中 PID ${st.pid}（${age}）`);
      if (legacy) {
        // 旧代码写的锁没有 heartbeatAt，此时僵尸锁识别能力没生效 —— 必须说清
        warn('这个锁是旧版代码写的（无心跳字段），僵尸锁识别还没生效，建议重启一次 Worker');
      }
    } else if (st.zombie) {
      bad(`僵尸锁：PID ${st.pid} 的号仍被占用但心跳已停 → 重启 Worker：npm run daemon:install`);
      failed++;
    } else {
      bad('Worker 没在运行 → 队列不会有人消费，采集/选题/发布全停。处置：npm run daemon:install（launchd 自启 + KeepAlive）');
      failed++;
    }
  } catch (e) {
    warn(`查 Worker 状态失败：${e.message}`);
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
