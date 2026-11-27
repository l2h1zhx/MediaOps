/**
 * 数据回采 job（P6）
 *
 * 每天一次：把「已发布」记录的数据采集进 content_metrics，并给到期作品生成复盘。
 * 真实采集依赖专用 Chrome + 发布助手扩展（与发布执行同前置）；
 * 无 Chrome 时 job 仍正常跑，采集失败写 warn，下一轮重试。
 */

import { createMetricsService } from '../../services/metrics-service/index.mjs';

export default {
  name: 'metrics-check',
  cron: '0 9 * * *', // 每天 09:00（北京）
  priority: 20,
  maxAttempts: 1,

  async run(ctx) {
    const { log } = ctx;
    const ms = createMetricsService();

    const collect = await ms.collectAll({});
    log.info(
      `数据回采完成：新增=${collect.total_created} 更新=${collect.total_updated} 错误=${collect.errors.length}`
    );
    for (const err of collect.errors) {
      log.warn(`采集 ${err.publish_id} 失败：${err.error}`);
    }

    const reviews = await ms.ensureDailyReviews();
    const failed = reviews.generated.filter((r) => r.error);
    log.info(`复盘生成 ${reviews.generated.length - failed.length}/${reviews.generated.length} 条`);
    for (const r of failed) {
      log.warn(`复盘 ${r.publish_id} ${r.period} 失败：${r.error}`);
    }

    return {
      collected: collect.collected.length,
      total_created: collect.total_created,
      total_updated: collect.total_updated,
      errors: collect.errors.length,
      reviews: reviews.generated.length,
    };
  },
};
