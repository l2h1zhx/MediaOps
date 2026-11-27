/**
 * 运营日报 job（每天 09:10 生成运营日报和今日计划）
 *
 * 每天 09:10：聚合昨日成果 + 今日待办 + 选题建议 + 撞车提醒 + 热点速览，
 * 生成 Markdown 日报到 local/reports/。数据全来自飞书，无需 Chrome。
 * 定在 09:10 是为了等 09:00 的数据回采跑完，日报能读到最新数据。
 */
import { createDailyReportService } from '../../services/daily-report-service.mjs';

export default {
  name: 'daily-report',
  cron: '10 9 * * *', // 每天 09:10（北京），比 metrics-check 晚 10 分钟读最新数据
  priority: 10,
  maxAttempts: 1,

  async run(ctx) {
    const { log } = ctx;
    const svc = createDailyReportService();
    const r = await svc.generate();
    const s = r.data.summary;
    log.info(`运营日报已生成：${r.path}`);
    log.info(`昨日：发布${s.yPub} 播放${s.yViews} 互动${s.yInter} | 新选题${s.newTopics} 新热点${s.newHot} 新复盘${s.newReviews}`);
    log.info(`待办：到期${r.data.todos.overdue} 待审核${r.data.todos.pendingReview.length} | 选题建议${r.data.suggestions.length} 撞车提醒${r.data.dupAlerts.length}`);
    return {
      path: r.path,
      summary: s,
      overdue: r.data.todos.overdue,
      pendingReview: r.data.todos.pendingReview.length,
      suggestions: r.data.suggestions.length,
    };
  },
};
