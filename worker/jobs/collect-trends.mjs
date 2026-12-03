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
  // 每天两轮（北京 10:00 / 20:00）：
  // 10:00 上班看白天热榜，20:00 收晚间热点（很多事件晚上才爆，早上那轮已经凉）。
  // 为什么不是 08:00：这台机器不是 24 小时开的，人大约 10 点才开机。
  // 排在开机之前的点，补跑机制（state.mjs）只能事后补一次，补出来的数据
  // 已经偏离"早上刚上班扫一眼"的用途；排 10:00 就稳定命中，不用靠补。
  // 6 平台 × 10 条 = 60 条/轮，两轮 120 条/天，去重后实际新增约 80-100 条。
  // 评估侧每小时 50 条上限 + 480s 预算，实测约 20 条/小时 = 432 条/天，
  // 所以在「两轮 × TOP10」这一档，评估吞吐有 4 倍余量，不会积压。
  // 想再密就不该调这里了 —— 见 docs/trend-archive.md 的「压力上来怎么办」。
  cron: '0 10,20 * * *',
  priority: 10,
  maxAttempts: 1,

  async run(ctx) {
    const { log } = ctx;
    const ts = createTrendService();

    let sources;
    try {
      sources = (await ts.readSourcesConfig()).sources;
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