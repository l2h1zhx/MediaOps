/**
 * 数据回采 job（P6）
 *
 * 每天 20:30 一次（发布结束后）：更新一帖一行的最新指标 + D1/D3/D7/D30 节点 + 运营日汇总（账号×平台×天）+ 最新复盘。
 * 采集由 metrics-service 自己起无头 Chrome（端口空闲时），采完关掉；失败写 warn，下一轮重试。
 */

import { createMetricsService } from '../../services/metrics-service/index.mjs';
import { list } from '../../adapters/feishu/records.mjs';
import { first } from '../../adapters/feishu/labels.mjs';
import { updateTextBlock } from '../../services/dashboard-note.mjs';

export default {
  name: 'metrics-check',
  cron: '30 20 * * *',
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
    if (collect.follower_sync) {
      log.info(`粉丝快照：同步 ${collect.follower_sync.synced} 个账号 / 失败 ${collect.follower_sync.errors.length} 个`);
      for (const e of collect.follower_sync.errors) log.warn(`粉丝采集 ${e.platform} 失败：${e.error}`);
    }
    if (collect.summary_sync) log.info(`作品表现派生：${collect.summary_sync.updated} 条`);

    const reviews = await ms.ensureDailyReviews();
    const failed = reviews.generated.filter((r) => r.error);
    log.info(`复盘生成 ${reviews.generated.length - failed.length}/${reviews.generated.length} 条`);
    for (const r of failed) {
      log.warn(`复盘 ${r.publish_id} ${r.period} 失败：${r.error}`);
    }

    // 盯盘状态条：把动态口径写进文本块（仪表盘日期筛选是静态的，做不了「今日」）
    try {
      const cal = await list('content_calendar', { all: true }).catch(() => []);
      const pubs = await list('publish_records', { all: true }).catch(() => []);
      const now = Date.now();
      const OPEN = ['待发布', '去发布'];
      const due = cal.filter((c) => OPEN.includes(first(c.status)) && c.scheduled_at && new Date(c.scheduled_at).getTime() < now + 15 * 60000).length;
      const overdue = cal.filter((c) => OPEN.includes(first(c.status)) && c.scheduled_at && new Date(c.scheduled_at).getTime() < now).length;
      const attention = pubs.filter((p) => p.need_attention === true).length;
      const roll = await list('content_metrics', { all: true }).catch(() => []);
      const accs = await list('accounts', { all: true }).catch(() => []);
      const sum = (flag, col) => roll.filter((r) => r[flag] === true).reduce((n, r) => n + (Number(r[col]) || 0), 0);
      const totalFans = accs.reduce((n, a) => n + (Number(a.followers) || 0), 0);
      const text = `数据截至 ${new Date().toLocaleString('zh-CN')}｜今日待发 ${due}｜逾期 ${overdue}｜需关注作品 ${attention}｜当日新增播放 ${sum('is_today', 'new_views')}｜近7日 ${sum('is_7d', 'new_views')}｜近30日 ${sum('is_30d', 'new_views')}｜粉丝总数 ${totalFans}`;
      if (!updateTextBlock('运营看板', '状态条', text)) log.warn('盯盘状态条更新失败（不影响采集）');
    } catch (e) {
      log.warn(`盯盘状态条更新异常：${e.message}`);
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
