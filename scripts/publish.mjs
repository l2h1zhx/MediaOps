/**
 * 发布服务 CLI（P5）
 *
 * 用法：
 *   node scripts/publish.mjs --list              列出日历里待发布且到期的任务
 *   node scripts/publish.mjs --dry-run <task_id> 验证编排（生成工程目录+md+publish.json，不碰 Chrome）
 *   node scripts/publish.mjs <task_id>           真实发布（调 hub 操作 Chrome，需装发布助手扩展）
 *   node scripts/publish.mjs --due --dry-run     所有到期任务都 dry-run
 *
 * 安全：真实发布前先 --dry-run 验证；发布操作会真实操作平台账号，务必确认内容。
 */

import { createPublishService } from '../services/publish-service/index.mjs';

const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };

const listOnly = args.includes('--list');
const dryRun = args.includes('--dry-run');
const dueAll = args.includes('--due');
const force = args.includes('--force');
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