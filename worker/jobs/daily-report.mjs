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
    // 把动态口径的复盘结论写进仪表盘文本块（飞书仪表盘日期筛选是静态的）
    try {
      const top = (r.data.suggestions || []).slice(0, 3).map((x, i) => `${i + 1}. ${x.title}`).join('\n') || '暂无待拍板选题';
      const text = [
        `# 数据复盘 · ${new Date().toLocaleDateString('zh-CN')}`,
        `**昨日**：发布 ${s.yPub} 篇｜播放 ${s.yViews}｜互动 ${s.yInter}`,
        `**今日待办**：到期 ${r.data.todos.overdue}｜待发布 ${r.data.todos.pendingPublish.length}`,
        `**选题建议 P0/P1/P2**：\n${top}`,
        `**行动计划**：对「待发布」逐条核对正文后人工点发布；对「需关注」作品读复盘 next_actions 决定复用/放弃。`,
      ].join('\n');
      if (!updateTextBlock('复盘汇报', '周叙事', text)) log.warn('复盘周叙事块更新失败（不影响日报）');
    } catch (e) {
      log.warn(`复盘周叙事块更新异常：${e.message}`);
    }
    // 队列清理已移到 health-check（系统维护归系统自检，不挂在业务日报上）。

    return {
      path: r.path,
      summary: s,
      overdue: r.data.todos.overdue,
      pendingPublish: r.data.todos.pendingPublish.length,
      suggestions: r.data.suggestions.length,
    };
  },
};
