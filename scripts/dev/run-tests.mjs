/**
 * 测试聚合 runner：npm test 一键跑全部离线测试。
 *
 * 为什么要有这个（2026-12-14）：24 个测试文件没有统一入口，
 * 改完规则要手敲一长串 for 循环——漏跑是迟早的事。
 *
 * 分两组：
 *   npm test          离线组（18 个）：零外部依赖，任何机器几秒跑完，CI/回归都用它
 *   npm test:live     浏览器组（9 个）：需要 Chrome 登录态 + CDP 9333 与 local/publish 工程夹具，
 *                     平台 DOM 探针，只在真发布环境跑
 *
 * 判定规则：任何一个测试失败 → 退出码 1。输出每个测试一行结果 + 失败摘要。
 */
import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEV = path.dirname(fileURLToPath(import.meta.url));

const OFFLINE = [
  'test-card-plan', 'test-copy-audit', 'test-cover-template', 'test-crop-top',
  'test-go-publish', 'test-overlay', 'test-presets',
  'test-scene', 'test-schedule-config', 'test-scheduler-catchup', 'test-service-native',
  'test-strip-meta', 'test-syncresult-keeps-link', 'test-title-angles',
  'test-topic-dup', 'test-topic-gate', 'test-topic-score', 'test-worker-lock',
];
const LIVE = [
  'test-all-login', 'test-bilibili', 'test-channels', 'test-dy-links-live',
  'test-kuaishou', 'test-links-empty', 'test-links', 'test-links-write', 'test-xhs',
];

const group = process.argv.includes('--live') ? LIVE : OFFLINE;
const results = [];
let failed = 0;

console.log(`\n== MediaOps 测试（${process.argv.includes('--live') ? '浏览器组' : '离线组'} ${group.length} 项） ==\n`);
for (const name of group) {
  const file = path.join(DEV, name + '.mjs');
  const t0 = Date.now();
  const r = spawnSync(process.execPath, ['--no-warnings', file], { encoding: 'utf8', timeout: 120_000 });
  const ms = Date.now() - t0;
  const ok = r.status === 0;
  if (!ok) failed++;
  // 摘测试自己的结论行（「N 通过」/「通过」），没有就显示耗时
  const out = (r.stdout || '').trim().split('\n');
  const verdict = out.filter((l) => /通过|OK|结论/.test(l)).pop() || '';
  console.log(` ${ok ? '✓' : '✗'} ${name.padEnd(28)} ${(ms / 1000).toFixed(1)}s  ${verdict.slice(0, 40)}`);
  if (!ok) results.push({ name, tail: out.slice(-8).join('\n'), stderr: (r.stderr || '').slice(-400) });
}

console.log(`\n结论: ${group.length - failed}/${group.length} 通过${failed ? `（${failed} 失败，明细见下）` : ''}`);
if (failed) {
  for (const f of results) {
    console.log(`\n--- ${f.name} ---\n${f.tail}\n${f.stderr}`);
  }
}
process.exit(failed ? 1 : 0);
