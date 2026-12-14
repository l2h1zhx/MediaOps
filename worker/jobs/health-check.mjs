/**
 * job: health-check
 *
 * 每 5 分钟自检一次：飞书授权是否可用、10 张表是否都能读、队列有没有堆积。
 * 任何一项不过就抛错，让队列记一条失败，日志里能看到。
 */

import { authStatus, pruneTmp } from '../../adapters/feishu/client.mjs';
import { list, loadConfig } from '../../adapters/feishu/records.mjs';
import { TABLE_KEYS } from '../../adapters/feishu/schema.mjs';

export default {
  name: 'health-check',
  // 每小时一次，不再每 5 分钟。
  //
  // 原来 5 分钟一轮、每轮读 10 张表：单轮均 17.4 秒（最坏 149 秒），
  // 一天 288 轮 ≈ 84 分钟纯开销，全都是为了一张「表还在不在」的确认。
  // 飞书授权过期是 7 天一次的事件、表被删是零次事件，5 分钟查一遍
  // 毫无收益，只是把 Mac 的时间花在 ping 飞书上。
  //
  // 真正需要秒级发现的故障（任务失败、队列堆积）由各自 job 的失败日志
  // 和 worker-ctl 承担，不靠这个自检。这里退回「每小时体检」的定位。
  cron: '17 * * * *',
  priority: 10,
  maxAttempts: 1,

  async run(ctx) {
    const { log, queue, config } = ctx;
    const problems = [];

    // 1. 授权
    const auth = await authStatus();
    if (!auth.available) problems.push('飞书用户身份不可用，执行 lark-cli auth login --recommend');
    if (auth.expiresInDays !== null && auth.expiresInDays < 3) {
      log.warn(`飞书授权 ${auth.expiresInDays.toFixed(1)} 天后过期，记得续期`);
    }

    // 2. 逐表可读（只取 1 条，轻量）
    const tables = loadConfig()?.feishu?.tables || {};
    const missing = TABLE_KEYS.filter((k) => !tables[k]);
    if (missing.length) problems.push(`config.json 缺 table_id：${missing.join(', ')}`);

    // 只探 3 张：一张核心业务表（topics）、一张空表可能存在的表（sources）、
    // 一张高频写的表（trends）。10 张全读没有必要 —— table_id 缺失已经由上面
    // 的 missing 检查覆盖，而「表存在但读不到」几乎只可能是授权/权限问题，
    // 授权挂了第一张就会报。用 3 次往返换掉 10 次，单轮从 17 秒降到 5 秒左右。
    const PROBE = ['topics', 'sources', 'trends'];
    const unreadable = [];
    for (const key of PROBE) {
      if (!tables[key]) continue;
      try {
        await list(key, { limit: 1 });
      } catch (e) {
        unreadable.push(`${key}(${e.message.slice(0, 60)})`);
      }
    }
    if (unreadable.length) problems.push(`不可读的表：${unreadable.join(', ')}`);

    // 3. 队列
    // dead 任务只报告，不计入 problems。
    //
    // 原来这里 push 进 problems 然后抛错，结果是告警器自己变成了故障源：
    // 只要历史上有 1 条 dead 永远不清，health-check 每 5 分钟就会失败一次、
    // 自己也进 dead，dead 数 +1，下一轮必然再失败 —— 精确的自我放大循环，
    // 一晚上能从 1 条滚到十几条，把「真的出事了」的告警彻底淹没。
    // dead 的处置走人工通道（npm run dead / npm run retry），不该反过来
    // 让定时自检来承担，所以这里只记日志。
    const stats = queue.stats();
    if ((stats.dead || 0) > 0) {
      log.warn(`有 ${stats.dead} 个任务进入 dead 状态，需人工处理（npm run dead 查看，npm run retry <id> 重试）`);
    }
    if ((stats.pending || 0) > 50) {
      log.warn(`待执行任务堆积 ${stats.pending} 个`);
    }

    // 4. 队列清理（2026-12-14 从 daily-report 移过来：系统维护归系统自检）。
    // 队列每次调度插一行，一天 1488 行，永不清理会无限膨胀。
    // 留 7 天足够回查「昨天那个任务跑没跑」。清理失败不影响自检本身。
    try {
      const pruned = queue.prune(7);
      if (pruned.tasks) log.info(`队列清理：删 ${pruned.tasks} 条已完成任务 / ${pruned.runs} 条执行记录`);
    } catch (e) {
      log.warn(`队列清理失败：${e.message}`);
    }

    // 5. .tmp 载荷清理（同上：系统维护归自检）。
    // 每次飞书写操作落一份 `--json @` 载荷，没人删会无限涨 —— 实测攒了 4949 个 / 22MB。
    // 留 1 小时，避开并发写入中的载荷。
    try {
      const n = pruneTmp();
      if (n) log.info(`.tmp 清理：删 ${n} 个过期载荷`);
    } catch (e) {
      log.warn(`.tmp 清理失败：${e.message}`);
    }

    const report = {
      user: auth.userName,
      authExpiresInDays: auth.expiresInDays === null ? null : Number(auth.expiresInDays.toFixed(1)),
      tables: TABLE_KEYS.length,
      queue: stats,
      problems,
    };

    if (problems.length) {
      log.warn('自检发现异常', report);
      throw new Error(`自检异常：${problems.join(' | ')}`);
    }

    log.info('自检通过', report);
    return report;
  },
};
