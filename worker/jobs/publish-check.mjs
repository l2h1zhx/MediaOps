/**
 * 发布轮询 job（P5）
 *
 * 每小时扫一次发布日历：
 *   1. 找「待发布」且 scheduled_at 已到的任务
 *   2. 对每个到期任务做 dry-run 准备（生成工程目录 + publish.json），不碰 Chrome、不发帖
 *   3. 报告哪些任务待人工发布（人工用 scripts/publish.mjs <task_id> 真实发布）
 *
 * 安全设计：绝不自动点发布。真实发布必须人工用 CLI 触发（scripts/publish.mjs <task_id>），
 * 走 services/publisher 原生底座填表，人在浏览器里核对后点发布。
 */

import { createPublishService } from '../../services/publish-service/index.mjs';

export default {
  name: 'publish-check',
  cron: '0 * * * *',
  priority: 8,
  maxAttempts: 2,

  async run(ctx) {
    const { log } = ctx;
    const ps = createPublishService();

    let due;
    try {
      due = await ps.findDueTasks();
    } catch (e) {
      log.warn(`发布日历扫描失败：${e.message}`);
      return { prepared: 0, error: e.message };
    }

    if (!due.length) {
      log.info('没有到期待发布任务');
      return { prepared: 0 };
    }

    log.info(`发现 ${due.length} 个到期待发布任务，开始 dry-run 准备`, {
      tasks: due.map((t) => t.task_id),
    });

    const prepared = [];
    for (const task of due) {
      const id = task.task_id || task._record_id;
      try {
        const r = await ps.publishTask(task, { dryRun: true });
        prepared.push({ task_id: id, stage: r.stage, dir: r.dir });
      } catch (e) {
        log.warn(`任务 ${id} 准备失败：${e.message}`);
      }
    }

    log.info(`已准备 ${prepared.length}/${due.length} 个任务，待人工点发布`, {
      prepared: prepared.map((p) => p.task_id),
      hint: '用 scripts/publish.mjs <task_id> 真实发布',
    });

    return { due: due.length, prepared: prepared.length, items: prepared };
  },
};