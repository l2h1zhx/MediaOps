/**
 * 热点采集 job（P4）
 *
 * 定时把启用的热点源采集进飞书 trends 表（按 dedup_key 幂等）。
 * 内置 6 平台走 trend_collector 的 builtin.py；自定义源走 config/trend-sources.json。
 *
 * 失败处理：单个源失败不中断整轮（collectAll 已容错），job 本身不重试（maxAttempts=1），
 * 下一轮会自动补。上游源（v2.xxapi.cn 等）不可达时是环境问题，job 正常跑但报 warn。
 */

import { TrendService, createTrendService } from '../../services/trend-service/index.mjs';

export default {
  name: 'collect-trends',
  cron: '*/30 * * * *',
  priority: 10,
  maxAttempts: 1,

  async run(ctx) {
    const { log } = ctx;
    const ts = createTrendService();

    let sources;
    try {
      sources = ts.readSourcesConfig().sources;
    } catch (e) {
      log.warn(`热点源配置不可用：${e.message}`);
      return { collected: 0, config_error: e.message };
    }

    const enabled = sources.filter((s) => s.enabled !== false);
    if (!enabled.length) {
      log.info('没有启用的热点源，跳过');
      return { collected: 0, skipped: true };
    }

    const r = await ts.collectAll({ withSummary: false });
    log.info(
      `热点采集完成：新增=${r.total_created} 更新=${r.total_updated} 错误=${r.errors.length}/${enabled.length} 源`
    );

    for (const err of r.errors) {
      log.warn(`热点源 ${err.source} 采集失败：${err.error}`);
    }

    return {
      collected: r.collected.length,
      total_created: r.total_created,
      total_updated: r.total_updated,
      errors: r.errors,
    };
  },
};