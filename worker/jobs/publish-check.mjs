/**
 * 发布轮询 job（P5）
 *
 * 每轮做两件事，都围绕发布日历：
 *   1. 找「待发布」且 scheduled_at 已到的任务 → dry-run 准备（生成工程目录 + publish.json），
 *      不碰 Chrome、不发帖，日志报「预演就绪」
 *   2. 找「去发布」的任务 → 真实执行一条：起专用 Chrome、打开创作页、填好表单，
 *      停在提交前等人点平台「发布」按钮
 *
 * 状态机（表驱动发布）：
 *   待发布 → （到点）dry-run 准备 → 人在飞书里把状态改成「去发布」
 *   → 本 job 看到后真实执行（goTask）→ publish_records=等待人工确认，日历留在「去发布」
 *   → 人在浏览器点发布 → metrics-service 回读链接成功 → 日历推「已完成」
 *
 * 安全设计：
 *   - 程序**绝不点**平台的发布按钮；最后一步永远是人。
 *   - 一次只处理一条「去发布」（goTask 逐个串行，一次一个浏览器会话），
 *     不然多个平台页面同时堆在屏幕上，人分不清哪条是哪个。
 *   - 失败会把日历推「失败」并写 publish_records；人修好后把状态改回「去发布」重试。
 *     （否则日历一直停在「去发布」，每轮都重弹浏览器。）
 *   - 等待人工确认/已发布的任务不重复起浏览器（publishTask 防重 + goTask 前置检查）。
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

    const out = { due: 0, prepared: 0, go: 0, goItems: [] };

    // ---- ① 「待发布」到期的：dry-run 准备 ----
    let due;
    try {
      due = await ps.findDueTasks();
    } catch (e) {
      log.warn(`发布日历扫描失败：${e.message}`);
      due = null;
    }

    if (due === null) {
      out.error = 'findDueTasks failed';
    } else if (!due.length) {
      log.info('没有到期待发布任务');
    } else {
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
      out.due = due.length;
      out.prepared = prepared.length;
      out.items = prepared;
      log.info(`已准备 ${prepared.length}/${due.length} 个任务（dry-run，未碰 Chrome）`, {
        prepared: prepared.map((p) => p.task_id),
        hint: '核对无误后把日历「状态」改成「去发布」，系统会起浏览器填好表单停在提交前',
      });
    }

    // ---- ② 「去发布」的：每轮只真实执行最早的一条 ----
    let go;
    try {
      go = await ps.findGoTasks();
    } catch (e) {
      log.warn(`「去发布」扫描失败：${e.message}`);
      return out;
    }
    if (!go.length) return out;

    // 多条「去发布」排队：只取最早一条，其余留到下一轮（15 分钟后），
    // 避免同时开多个浏览器页面/抢同一个登录态。按「状态」列看，没处理到的还在表里。
    const task = go[0];
    const id = task.task_id || task._record_id;
    if (go.length > 1) {
      log.info(`有 ${go.length} 条「去发布」，本轮只处理最早的 ${id}，其余下轮继续`, {
        pending: go.slice(1).map((t) => t.task_id),
      });
    }
    log.info(`检测到「去发布」：${id}，开始真实准备（起浏览器、填表单、停在提交前）`, {
      platform: task.platform,
      title: task.task_title,
    });

    let r;
    try {
      r = await ps.goTask(task);
    } catch (e) {
      log.warn(`任务 ${id}「去发布」执行抛错：${e.message}`);
      out.go = 1;
      out.goItems = [{ task_id: id, stage: 'error', error: e.message }];
      return out;
    }

    out.go = 1;
    out.goItems = [{ task_id: id, stage: r.stage }];

    if (r.stage === 'awaiting_user') {
      log.info(`✅ 已填好并停在提交前：${id}`, {
        dir: r.dir,
        hint: '在 Chrome 里核对文案/配图后手动点平台「发布」按钮；发完系统会自动回读链接并推「已完成」',
      });
    } else if (r.stage === 'skipped' || r.stage === 'inflight') {
      log.info(`跳过 ${id}：${r.reason}`);
    } else if (r.stage === 'deferred') {
      log.info(`暂缓 ${id}：${r.reason}`);
    } else {
      log.warn(`❌ 任务 ${id} 去发布没成功（stage=${r.stage}）：${r.error || r.reason || ''}`, {
        dir: r.dir,
        hint: '日历已推「失败」，发布记录里写了原因；修好后把日历状态改回「去发布」重试',
      });
    }
    return out;
  },
};
