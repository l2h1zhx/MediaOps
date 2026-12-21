/**
 * AI 选题策划 job（吸收 Easel）
 *
 * 每小时：评估新采集的热点 → 七维打分 → 产出选题写飞书 topics 表（待拍板）。
 * AI 只给建议，新选题落 status=待拍板；topic-review 分流为已通过/已放弃。
 *
 * priority=5：必须低于 collect-trends 的 10。
 * 队列是 priority DESC 串行 drain，同级或更高级会先跑 —— 若本 job 高于采集，
 * `--once` 那一轮就会「先评旧热点、再采新热点」，新采的这轮白等一小时。
 */
import { createTopicService } from '../../services/topic-service/index.mjs';

export default {
  name: 'topic-plan',
  cron: '0 * * * *',
  priority: 5,
  maxAttempts: 1,

  async run(ctx) {
    const { log } = ctx;
    const ts = createTopicService();
    // limit 50：原来 8 是给「常驻每小时」节流用的，怕一次跑太久。
    // 但 once 跑完就退出，积压的热点必须一次评完 —— 8 条会让
    // 90 条积压永远排不到队，实测 24h 后才轮到第 9 条。
    const r = await ts.evaluateTrends({ limit: 50 });
    log.info(`选题评估：取回=${r.fetched} 已评=${r.evaluated} 新选题=${r.created} 跳过=${r.skipped}`);
    for (const t of r.topics) {
      if (t.deferred) log.info(t.reason);
      else if (t.error) log.warn(`热点评估失败：${t.trend} — ${t.error}`);
    }
    return { fetched: r.fetched, evaluated: r.evaluated, created: r.created, skipped: r.skipped };
  },
};
