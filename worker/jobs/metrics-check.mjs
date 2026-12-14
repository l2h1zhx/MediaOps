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
  cron: '15 10 * * *',
  priority: 20,
  maxAttempts: 1,

  async run(ctx) {
    const { log } = ctx;
    const ms = createMetricsService();

    const collect = await ms.collectAll({});
    // 浏览器没开是**正常且预期**的状态：专用 Chrome 只在人工发布时打开，
    // 采集蹭它的登录态。开机补跑时浏览器当然没开——这时静默跳过，不刷错误、
    // 也不去拉浏览器（拉了就是开机弹一堆页面的事故）。
    // ⚠️ 但只跳过「采集」，不能连复盘一起跳过：ensureDailyReviews() 只读飞书里的
    //    content_metrics/reviews，不碰浏览器，浏览器开着还是关着都照常生成。
    if (collect.browser_off) {
      log.info('专用 Chrome 未运行，跳过数据回采（未打开浏览器）；发布时打开后再采集');
    } else {
      log.info(
        `数据回采完成：新增=${collect.total_created} 更新=${collect.total_updated} 错误=${collect.errors.length}`
      );
      for (const err of collect.errors) {
        log.warn(`采集 ${err.publish_id} 失败：${err.error}`);
      }
    }

    const reviews = await ms.ensureDailyReviews();
    const failed = reviews.generated.filter((r) => r.error);
    log.info(`复盘生成 ${reviews.generated.length - failed.length}/${reviews.generated.length} 条`);
    for (const r of failed) {
      log.warn(`复盘 ${r.publish_id} ${r.period} 失败：${r.error}`);
    }

    return {
      collected: collect.browser_off ? 0 : collect.collected.length,
      total_created: collect.total_created,
      total_updated: collect.total_updated,
      errors: collect.errors.length,
      reviews: reviews.generated.length,
      ...(collect.browser_off ? { browser_off: true } : {}),
    };
  },
};
