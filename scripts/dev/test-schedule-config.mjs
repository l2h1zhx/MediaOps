// 用户自定义定时：覆盖/停用/非法值回退/间隔任务覆盖（离线，不读写 config/schedules.json）
import { applyJobSchedule, isOff, validateCron } from '../../worker/scheduler/schedule-config.mjs';

let pass = 0, fail = 0;
const say = (ok, msg) => { console.log(`${ok ? '✓' : '✗'} ${msg}`); ok ? pass++ : fail++; };

const base = { name: 'demo', cron: '30 20 * * *', enabled: true, run: () => {} };

const d1 = applyJobSchedule(base, {});
say(d1.cron === '30 20 * * *' && d1.enabled && d1.scheduleSource === 'default', '无覆盖 → 用代码默认');

const d2 = applyJobSchedule(base, { demo: '0 9 * * 1-5' });
say(d2.cron === '0 9 * * 1-5' && d2.enabled && d2.scheduleSource === 'custom', '自定义 cron 生效（工作日 9 点）');

const d3 = applyJobSchedule(base, { demo: 'off' });
say(d3.enabled === false && d3.scheduleSource === 'custom', 'off 停用该 job');
const d4 = applyJobSchedule(base, { demo: false });
say(d4.enabled === false && isOff(false), 'false 也可停用');

let warned = '';
const d5 = applyJobSchedule(base, { demo: 'not a cron' }, (m) => { warned += m; });
say(d5.cron === '30 20 * * *' && d5.enabled && warned.includes('无效'), '非法 cron 回退默认并告警');

const d6 = applyJobSchedule({ name: 'tick', everySeconds: 300, run: () => {} }, { tick: '*/10 * * * *' });
say(d6.cron === '*/10 * * * *' && d6.everySeconds === undefined, '间隔任务可改成 cron 覆盖');

let threw = false;
try { validateCron('61 * * * *'); } catch { threw = true; }
say(threw, 'validateCron 拒绝越界分钟');

console.log(`\n结论: ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
