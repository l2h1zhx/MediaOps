/**
 * job: health-check
 *
 * 每 5 分钟自检一次：飞书授权是否可用、10 张表是否都能读、队列有没有堆积。
 * 任何一项不过就抛错，让队列记一条失败，日志里能看到。
 */

import { authStatus } from '../../adapters/feishu/client.mjs';
import { list, loadConfig } from '../../adapters/feishu/records.mjs';
import { TABLE_KEYS } from '../../adapters/feishu/schema.mjs';

export default {
  name: 'health-check',
  cron: '*/5 * * * *',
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

    const unreadable = [];
    for (const key of TABLE_KEYS) {
      if (!tables[key]) continue;
      try {
        await list(key, { limit: 1 });
      } catch (e) {
        unreadable.push(`${key}(${e.message.slice(0, 60)})`);
      }
    }
    if (unreadable.length) problems.push(`不可读的表：${unreadable.join(', ')}`);

    // 3. 队列
    const stats = queue.stats();
    if ((stats.dead || 0) > 0) {
      problems.push(`有 ${stats.dead} 个任务进入 dead 状态，需人工处理（npm run dead 查看，npm run retry <id> 重试）`);
    }
    if ((stats.pending || 0) > 50) {
      log.warn(`待执行任务堆积 ${stats.pending} 个`);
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
