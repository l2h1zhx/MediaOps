/**
 * AI 选题策划 job（吸收 Easel）
 *
 * 每小时：评估新采集的热点 → 七维打分 → 产出选题写飞书 topics 表（待决策）。
 * AI 只给建议，decision=待决策，人工确认后才进入内容生产。
 */
import { createTopicService } from '../../services/topic-service/index.mjs';

export default {
  name: 'topic-plan',
  cron: '0 * * * *',
  priority: 15,
  maxAttempts: 1,

  async run(ctx) {
    const { log } = ctx;
    const ts = createTopicService();
    // limit 8：NIM 对部分热点会重试/返回空，20 条曾耗时 227s；8 条约 90s 更稳
    const r = await ts.evaluateTrends({ limit: 8 });
    log.info(`选题评估：热点=${r.evaluated} 新选题=${r.created} 跳过=${r.skipped}`);
    for (const t of r.topics) {
      if (t.error) log.warn(`热点评估失败：${t.trend} — ${t.error}`);
    }
    return { evaluated: r.evaluated, created: r.created, skipped: r.skipped };
  },
};
