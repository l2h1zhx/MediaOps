/**
 * job: dispatch —— 发布链路统一调度
 *
 * 合并原来的两个高频 job，保留全部行为：
 *   1. scan-calendar：扫发布日历，找出逾期 / 今日待办，并把「放弃」反推选题
 *   2. publish-check：对到期的「待发布」任务做 dry-run 准备（工程目录 + publish.json）
 *
 * 两者都是「读日历 → 按状态分流」的轻量操作，原 cron 分别是每 15 分钟和每小时一次；
 * 合并后每 15 分钟跑一次，发布准备最多提前 15 分钟准备，其余逻辑不变。
 * 真实发布仍需人工执行 `npm run publish -- <task_id>`，并停在提交前等人点按钮。
 *
 * 子 job 文件保留为独立模块（可单独 import / 复用），只是不再各自注册到调度器。
 */
import scanCalendar from './scan-calendar.mjs';
import publishCheck from './publish-check.mjs';

export default {
  name: 'dispatch',
  cron: '*/15 * * * *',
  priority: 8,
  maxAttempts: 2,

  async run(ctx) {
    const calendar = await scanCalendar.run(ctx);
    const publish = await publishCheck.run(ctx);
    return { calendar, publish };
  },
};
