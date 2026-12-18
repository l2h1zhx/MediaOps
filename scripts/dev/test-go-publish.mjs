// 「去发布」表驱动发布链路回归（离线：纯静态断言，不碰飞书 / Chrome）。
//
// 钉住的东西：
//   1. 日历状态枚举含「去发布」，顺序 待发布 → 去发布 → 已完成/放弃/失败
//   2. publish-service：findGoTasks / goTask 存在；真实执行按立即发布（schedule=null）；
//      失败会推日历「失败」；准备中占位 + 宽限期防重
//   3. publish-check job 接到去发布分支（findGoTasks + goTask）
//   4. 状态口径：metrics-service 回读链接把「去发布」也算 PENDING；日报/指标把去发布算待发
//   5. 真实执行前检查端口上是不是无头 Chrome（复用无头浏览器让人点不了发布）
//
// 为什么用静态断言而不是真跑：goTask 会真起有头 Chrome、真操作平台账号 ——
// 那是发布动作，不应该出现在离线测试里。函数签名/调用关系不成立却没人发现，
// 是靠这里钉住的（历史踩过：state 名写错、abi 缺失只在真跑才暴露）。
import fs from 'node:fs';
import path from 'node:path';
import { CALENDAR_STATUS } from '../../adapters/feishu/schema.mjs';

let pass = 0, fail = 0;
const say = (ok, msg) => { if (ok) { pass++; console.log('  ok   ' + msg); } else { fail++; console.log('  FAIL ' + msg); } };

const pubSvc = fs.readFileSync('services/publish-service/index.mjs', 'utf8');
const publishJob = fs.readFileSync('worker/jobs/publish-check.mjs', 'utf8');
const metricsSvc = fs.readFileSync('services/metrics-service/index.mjs', 'utf8');
const dailySvc = fs.readFileSync('services/daily-report-service.mjs', 'utf8');
const metricsJob = fs.readFileSync('worker/jobs/metrics-check.mjs', 'utf8');

console.log('[A] 状态枚举（唯一真相源 schema.mjs）');
say(Array.isArray(CALENDAR_STATUS), 'CALENDAR_STATUS 是数组');
say(CALENDAR_STATUS.includes('去发布'), '枚举含「去发布」');
say(
  CALENDAR_STATUS.indexOf('待发布') < CALENDAR_STATUS.indexOf('去发布')
  && CALENDAR_STATUS.indexOf('去发布') < CALENDAR_STATUS.indexOf('已完成'),
  '顺序：待发布 → 去发布 → 已完成（下拉顺序 = 流转顺序）',
);
say(CALENDAR_STATUS.length === 5, `共 5 个状态（实际 ${CALENDAR_STATUS.length}）`);

console.log('\n[B] publish-service：去发布执行入口');
say(/const GO = '去发布'/.test(pubSvc), 'GO 常量 = 去发布');
say(/async findGoTasks\(\)/.test(pubSvc), 'findGoTasks() 存在');
say(/F\.eq\('status', encSelect\(GO\)\)/.test(pubSvc), 'findGoTasks 按 status=去发布 过滤');
say(/async goTask\(task\)/.test(pubSvc), 'goTask(task) 存在');
say(/await this\.publishTask\(task, \{ force: true \}\)/.test(pubSvc), 'goTask 真实执行（force 越过上次失败）');
say(/await this\.syncResult\(task, result\)/.test(pubSvc), 'goTask 写回 publish_records');
say(/status: encSelect\('失败'\)/.test(pubSvc), 'goTask 失败推日历「失败」');
say(/const INFLIGHT_MIN = \d+/.test(pubSvc), '准备中占位有宽限期（INFLIGHT_MIN）');
say(/publish_status: encSelect\('准备中'\)/.test(pubSvc), '执行前先写准备中占位');
say(/headlessAlive\(\)/.test(pubSvc), '执行前检查是否有无头 Chrome 占用端口');
say(/opts\.real \? realSchedule\(\) : planned/.test(pubSvc), '真实执行 schedule 置 null（立即发布）');
say(!/scheduleAt/.test(pubSvc), '旧的 dead 变量 scheduleAt 已清掉');
say(/nativeRes\?\.stage === 'invalid'/.test(pubSvc), 'invalid 校验失败按 failed 处理');

console.log('\n[C] publish-check job：去发布分支');
say(/findGoTasks\(\)/.test(publishJob), '调用 findGoTasks');
say(/ps\.goTask\(task\)/.test(publishJob), '调用 goTask');
say(/只处理最早的/.test(publishJob), '多条去发布每轮只处理一条（注释写明）');
say(!/绝不自动发布/.test(publishJob), '旧口径「绝不自动发布」已改掉（真实准备已可由表格触发）');

console.log('\n[D] 状态口径：去发布算待办 / 待回读');
say(/const PENDING = \['待发布', '去发布'\]/.test(metricsSvc), 'metrics-service 回读链接把去发布算 PENDING');
say(/const OPEN = \['待发布', '去发布'\]/.test(dailySvc), '日报把去发布计入待发布');
say(/const OPEN = \['待发布', '去发布'\]/.test(metricsJob), 'metrics-check 状态条把去发布算今日待发/逾期');

console.log(`\n通过 ${pass} / 共 ${pass + fail}`);
process.exit(fail ? 1 : 0);
