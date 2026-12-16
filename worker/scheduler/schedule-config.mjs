/**
 * 用户自定义定时：config/schedules.json 覆盖各 job 代码里的默认 cron。
 *
 * 文件格式（可复制 config/schedules.example.json）：
 *   { "schedules": { "metrics-check": "30 20 * * *", "topic-plan": "off" } }
 * 值为标准 5 段 cron（分 时 日 月 周）；写 "off" / false 可停用该 job；
 * 未列的 job 用代码默认值。改完需重启 Worker 生效。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileCron } from './cron.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const SCHEDULE_PATH = path.join(ROOT, 'config', 'schedules.json');

/** 读取用户覆盖（文件不存在/损坏 → 空对象，不阻断启动） */
export function loadScheduleOverrides(warn) {
  if (!fs.existsSync(SCHEDULE_PATH)) return {};
  try {
    const raw = JSON.parse(fs.readFileSync(SCHEDULE_PATH, 'utf8'));
    const map = raw?.schedules ?? raw ?? {};
    if (!map || typeof map !== 'object' || Array.isArray(map)) {
      warn?.('config/schedules.json 格式不对（应为 { schedules: { 任务名: cron } }），改用默认定时');
      return {};
    }
    return map;
  } catch (e) {
    warn?.(`config/schedules.json 解析失败，改用默认定时：${e.message}`);
    return {};
  }
}

/** 保存用户覆盖（覆盖已有同名字段） */
export function saveScheduleOverrides(map) {
  fs.mkdirSync(path.dirname(SCHEDULE_PATH), { recursive: true });
  const tmp = `${SCHEDULE_PATH}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ schedules: map }, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, SCHEDULE_PATH);
}

/** 校验一个 cron 表达式（非法抛错） */
export function validateCron(expr) {
  compileCron(String(expr || '').trim());
  return true;
}

export const isOff = (v) => v === false || /^(off|disabled|false|停用)$/i.test(String(v || '').trim());

/**
 * 把用户覆盖应用到单个 job；非法覆盖回退默认并 warn，不阻断 Worker 启动。
 * @returns {{cron?:string, everySeconds?:number, enabled:boolean, scheduleSource:'custom'|'default'}}
 */
export function applyJobSchedule(job, overrides = {}, warn) {
  const ov = overrides?.[job.name];
  if (ov === undefined || ov === null || ov === '') {
    return { ...job, enabled: job.enabled !== false, scheduleSource: 'default' };
  }
  if (isOff(ov)) {
    return { ...job, enabled: false, scheduleSource: 'custom' };
  }
  if (typeof ov !== 'string') {
    warn?.(`定时覆盖 ${job.name} 不是字符串，已忽略`);
    return { ...job, enabled: job.enabled !== false, scheduleSource: 'default' };
  }
  try {
    validateCron(ov);
    const { everySeconds: _drop, ...rest } = job;
    return { ...rest, cron: ov.trim(), enabled: job.enabled !== false, scheduleSource: 'custom' };
  } catch (e) {
    warn?.(`定时覆盖 ${job.name} 无效（${ov}）：${e.message}；改用默认定时`);
    return { ...job, enabled: job.enabled !== false, scheduleSource: 'default' };
  }
}
