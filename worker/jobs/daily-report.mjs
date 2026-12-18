/**
 * 运营日报 job（每天 10:25 生成运营日报和今日计划）
 *
 * 每天 10:25：聚合昨日成果 + 今日待办 + 选题建议 + 撞车提醒 + 热点速览，
 * 生成 Markdown 日报到 local/reports/。数据全来自飞书，无需 Chrome。
 * 定在 10:25 是为了等 10:15 的数据回采跑完（也等 10:00 的采集落库），
 * 日报能读到当天的热点和最新数据。原先是 09:10，机器 10 点才开机，
 * 排开机前的点只能靠补跑追，追出来的日报永远是"昨天的旧数据"。
 */
import { createDailyReportService } from '../../services/daily-report-service.mjs';
import { updateTextBlock } from '../../services/dashboard-note.mjs';

export default {
  name: 'daily-report',
  cron: '25 10 * * *', // 每天 10:25（北京），比 metrics-check 晚 10 分钟读最新数据
  priority: 10,
  maxAttempts: 1,

  async run(ctx) {
    const { log } = ctx;
    const svc = createDailyReportService();
    const r = await svc.generate();
    const s = r.data.summary;
    log.info(`运营日报已生成：${r.path}`);
    log.info(`昨日：发布${s.yPub} 播放${s.yViews} 互动${s.yInter} | 新选题${s.newTopics} 新热点${s.newHot} 新复盘${s.newReviews}`);
    log.info(`待办：到期${r.data.todos.overdue} 待发布${r.data.todos.pendingPublish.length} | 选题建议${r.data.suggestions.length} 撞车提醒${r.data.dupAlerts.length}`);
    // 队列清理已移到 health-check（系统维护归系统自检，不挂在业务日报上）。

    return {
      path: r.path,
      summary: s,
      overdue: r.data.todos.overdue,
      pendingPublish: r.data.todos.pendingPublish.length,
      pendingGo: r.data.todos.pendingGo,
      suggestions: r.data.suggestions.length,
    };
  },
};
