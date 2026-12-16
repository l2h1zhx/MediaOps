#!/usr/bin/env node
/**
 * 定时任务查看与自定义（用户按自己的节奏调整，不必改代码）。
 *
 * 用法：
 *   npm run schedule                                      # 查看全部 job 当前定时与下次触发
 *   npm run schedule -- --set metrics-check "30 20 * * *" # 改某个 job 的 5 段 cron
 *   npm run schedule -- --off daily-report                # 停用某个 job
 *   npm run schedule -- --reset metrics-check             # 恢复某个 job 默认
 *   npm run schedule -- --reset                           # 全部恢复默认
 *   npm run schedule -- --init                            # 生成 config/schedules.json（含全部默认，便于手改）
 *
 * 改完重启 Worker 生效（launchd: npm run daemon:install；或 launchctl kickstart -k gui/$(id -u)/com.mediaops.worker）。
 */
import fs from 'node:fs';
import { jobMap } from '../worker/jobs/index.mjs';
import { compileCron, nextRun, describeCron } from '../worker/scheduler/cron.mjs';
import {
  applyJobSchedule, isOff, loadScheduleOverrides, saveScheduleOverrides, validateCron, SCHEDULE_PATH, ROOT,
} from '../worker/scheduler/schedule-config.mjs';

const args = process.argv.slice(2);
const val = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const warn = (m) => console.log(`! ${m}`);
const jobs = [...jobMap().values()];
const overrides = loadScheduleOverrides(warn);

function describe(job) {
  const j = applyJobSchedule(job, overrides, warn);
  const base = j.cron ? j.cron : `every ${j.everySeconds}s`;
  let next = '';
  if (j.enabled) {
    try {
      const c = compileCron(j.cron || '0 0 1 1 *');
      const times = [];
      let t = new Date();
      for (let i = 0; i < 3 && j.cron; i++) { t = nextRun(c, t); times.push(fmt(t)); }
      next = times.join(' / ') || '';
    } catch { next = ''; }
  }
  return { ...j, base, next };
}
function fmt(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
function printTable() {
  console.log('\n== 定时任务（cron 为 5 段：分 时 日 月 周，本机时区）==\n');
  console.log('job'.padEnd(16), 'cron'.padEnd(18), '说明'.padEnd(16), '下次触发');
  for (const job of jobs) {
    const d = describe(job);
    const desc = job.desc ? String(job.desc).slice(0, 14) : (d.cron ? describeCron(d.cron).slice(0, 14) : '');
    console.log(
      job.name.padEnd(16),
      String(d.enabled ? d.base : `${d.base} (已停用)`).padEnd(18),
      desc.padEnd(16),
      d.enabled ? (d.next || '-') : '—'
    );
  }
  console.log(`\n覆盖文件：${overrides && Object.keys(overrides).length ? SCHEDULE_PATH : '(未配置，使用代码默认)'}`);
  console.log('修改：npm run schedule -- --set <job> "<分 时 日 月 周>"  停用：--off <job>  恢复：--reset [job]');
  console.log('改完重启 Worker 生效：npm run daemon:install\n');
}

if (args.includes('--off')) {
  const name = val('--off');
  if (!jobMap().has(name)) { console.error(`未知 job：${name}；可选：${jobs.map((j) => j.name).join(', ')}`); process.exit(1); }
  saveScheduleOverrides({ ...overrides, [name]: 'off' });
  console.log(`✓ 已停用 ${name}（保存到 ${SCHEDULE_PATH}；重启 Worker 生效）`);
} else if (args.includes('--set')) {
  const i = args.indexOf('--set');
  const name = args[i + 1];
  const expr = args[i + 2];
  if (!jobMap().has(name)) { console.error(`未知 job：${name}；可选：${jobs.map((j) => j.name).join(', ')}`); process.exit(1); }
  if (!expr) { console.error('用法：npm run schedule -- --set <job> "<分 时 日 月 周>"'); process.exit(1); }
  try { validateCron(expr); } catch (e) { console.error(`✗ cron 无效：${e.message}`); process.exit(1); }
  saveScheduleOverrides({ ...overrides, [name]: String(expr).trim() });
  const c = compileCron(expr);
  console.log(`✓ ${name} 已设为 ${expr.trim()}（下次：${fmt(nextRun(c))}）`);
  console.log(`  已保存 ${SCHEDULE_PATH}；重启 Worker 生效：npm run daemon:install`);
} else if (args.includes('--reset')) {
  const name = val('--reset');
  if (name) {
    if (!jobMap().has(name)) { console.error(`未知 job：${name}`); process.exit(1); }
    delete overrides[name];
  } else {
    for (const k of Object.keys(overrides)) delete overrides[k];
  }
  saveScheduleOverrides(overrides);
  console.log(name ? `✓ 已恢复 ${name} 默认定时` : '✓ 已恢复全部默认定时');
} else if (args.includes('--init')) {
  const map = {};
  for (const job of jobs) { const d = describe(job); map[job.name] = d.enabled ? (d.cron || String(d.everySeconds)) : 'off'; }
  saveScheduleOverrides({ ...map, ...overrides });
  console.log(`✓ 已写入 ${SCHEDULE_PATH}（保留已有覆盖）`);
  console.log(`  直接编辑它，或使用 --set / --off / --reset；改完重启 Worker 生效`);
} else {
  printTable();
}
