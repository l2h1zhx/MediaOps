/**
 * 发布服务 CLI（P5）
 *
 * 用法：
 *   node scripts/publish.mjs --list              列出日历里待发布且到期的任务
 *   node scripts/publish.mjs --dry-run <task_id> 验证编排（生成工程目录+md+publish.json，不碰 Chrome）
 *   node scripts/publish.mjs <task_id>           真实发布（五平台走 native 驱动，不开插件）
 *   node scripts/publish.mjs --due --dry-run     所有到期任务都 dry-run
 *   node scripts/publish.mjs --links <task_id>   回读已发布作品的链接，写回飞书「链接」字段
 *
 * native 已覆盖：小红书 / 抖音 / B站 / 视频号 / 快手。
 * 海外平台（YouTube / X / IG / Threads）按平台粒度回落插件，需装发布助手扩展。
 *
 * 安全：真实发布前先 --dry-run 验证；发布操作会真实操作平台账号，务必确认内容。
 * --links 只读不写平台：它打开作品管理页找同名作品，取到 url 才写回，取不到不动已有链接。
 */

import { createPublishService } from '../services/publish-service/index.mjs';

const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };

const listOnly = args.includes('--list');
const dryRun = args.includes('--dry-run');
const dueAll = args.includes('--due');
const force = args.includes('--force');
const linksMode = args.includes('--links');
const only = opt('--only');
// --only 的值不是 task_id：先把它从候选里剔除，否则 `--only xhs <task_id>` 会认错任务
const VALUE_FLAGS = new Set(['--only']);
const taskId = args.find((a, i) => !a.startsWith('-') && !VALUE_FLAGS.has(args[i - 1]));

async function main() {
  const ps = createPublishService();

  if (listOnly) {
    const due = await ps.findDueTasks();
    console.log(`待发布且到期任务：${due.length} 个`);
    for (const t of due) {
      console.log(`  - ${t.task_id} | ${t.platform} | ${t.task_title}`);
    }
    return;
  }

  // --links 单独一条路径：已发布的任务不在「到期待发布」里，必须直接从日历表按 task_id 查。
  // 用 findDueTasks 过滤会永远查不到 —— 那正是「回读链接」这个场景最常踩的坑。
  if (linksMode) {
    if (!taskId) {
      console.log('用法：node scripts/publish.mjs --links <task_id>');
      process.exit(1);
    }
    const { list, F, where } = await import('../adapters/feishu/records.mjs');
    const rows = await list('content_calendar', { filter: where(F.eq('task_id', taskId)), limit: 1 });
    if (!rows.length) {
      console.log(`日历里没有任务 ${taskId}`);
      process.exit(1);
    }
    const task = rows[0];
    console.log(`\n=== 回读链接 ${taskId}（${task.platform}）===`);
    const r = await ps.syncLinks(task);
    console.log('结果:', JSON.stringify(r, null, 2));
    if (r.skipped) console.log('跳过原因:', r.reason);
    else if (r.written) console.log(`已写回飞书：${r.link.url}`);
    else if (r.link && r.link.matched === false) console.log(`平台上没找到这篇：${r.link.reason || ''}`);
    else console.log('没取到链接，飞书里已有的链接保持不变。');
    return;
  }

  let tasks = [];
  if (dueAll) {
    tasks = await ps.findDueTasks();
  } else if (taskId) {
    const all = await ps.findDueTasks();
    tasks = all.filter((t) => (t.task_id || t._record_id) === taskId);
    if (!tasks.length) {
      // 也允许发布指定的未到期任务（手动提前发）
      const { list, F, where } = await import('../adapters/feishu/records.mjs');
      const rows = await list('content_calendar', { filter: where(F.eq('task_id', taskId)), limit: 1 });
      if (rows.length) tasks = rows;
    }
  }
  if (!tasks.length) {
    console.log('没有匹配的任务。先跑 --list 看有哪些，或用 --due 处理所有到期任务。');
    process.exit(1);
  }

  for (const task of tasks) {
    const id = task.task_id || task._record_id;
    console.log(`\n=== 任务 ${id}（${task.platform}）===`);
    try {
      const result = await ps.publishTask(task, { dryRun, force, only });
      console.log('结果:', JSON.stringify(result, null, 2));
      // skipped 不是一次发布：不要写回，否则把「等待人工确认」刷成「准备中」
      if (!dryRun && result.stage !== 'skipped') {
        const synced = await ps.syncResult(task, result);
        console.log('已写回飞书:', synced.publishId, '| 状态:', synced.publish_status);
      }
    } catch (e) {
      console.error(`任务 ${id} 失败:`, e.message);
      process.exitCode = 1;
    }
  }
}
main().catch((e) => {
  console.error('发布失败:', e.message);
  process.exit(1);
});