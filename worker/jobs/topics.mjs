/**
 * job: topics —— 选题流水线（评估 + 闸门分流）
 *
 * 合并原来的两个每小时 job，保留全部行为：
 *   1. topic-plan：评估新采集的热点 → 七维打分 → 新选题落「待拍板」
 *   2. topic-review：按 8 道确定性闸门把「待拍板」分流为 已通过 / 已放弃
 *
 * 原来 topic-plan 在 :00、topic-review 在 :20，中间空 20 分钟；合并后每小时
 * 一次先评估再立刻分流，新选题当轮就能进入「已通过」等 autoproduce 生产。
 * 单轮仍受 topic-plan 的 limit 50、480s 预算与 topic-review 的每轮 50 条限制。
 *
 * 子 job 文件保留：scripts/topic-review.mjs 直接 import topic-review.mjs 做手动审核。
 */
import topicPlan from './topic-plan.mjs';
import topicReview from './topic-review.mjs';

export default {
  name: 'topics',
  cron: '0 * * * *',
  priority: 5,
  maxAttempts: 1,

  async run(ctx) {
    const plan = await topicPlan.run(ctx);
    const review = await topicReview.run(ctx);
    return { plan, review };
  },
};
