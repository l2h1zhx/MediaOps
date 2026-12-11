/**
 * 选题自动审核 CLI（手动触发版，与 worker 里的 topic-review job 同一套逻辑）
 *
 *   node scripts/topic-review.mjs                 预览：只打印分流结果，不写飞书
 *   node scripts/topic-review.mjs --write         真写：放弃/通过改 decision，人看的补理由
 *   node scripts/topic-review.mjs --quota 5       本轮自动通过上限（默认 3）
 *   node scripts/topic-review.mjs --limit 20      本轮最多处理几条（默认 50）
 *   node scripts/topic-review.mjs --all           不按创建时间取前 N，处理全部待决策
 *
 * 为什么默认 dry-run：
 *   这个命令会**真的改飞书里的决策**，进而让 autoproduce 自动生产内容。
 *   默认只读是最后一道人为保险 —— 跟 publish 的 --force、topic 的 --write 同一约定。
 */
import job from '../worker/jobs/topic-review.mjs';
import { judgeTopics, parseAngle } from '../services/topic-service/topic-gate.mjs';
import { list } from '../adapters/feishu/records.mjs';
import { F, where, encSelect } from '../adapters/feishu/records.mjs';

const argv = process.argv.slice(2);
const has = (k) => argv.includes(k);
const num = (k, d) => {
  const i = argv.indexOf(k);
  return i >= 0 && argv[i + 1] ? Number(argv[i + 1]) : d;
};

const WRITE = has('--write');
const QUOTA = num('--quota', Number(process.env.MEDIAOPS_AUTO_PASS_QUOTA) || 3);
const LIMIT = num('--limit', 50);
const ALL = has('--all');

const C = {
  b: (s) => `\x1b[1m${s}\x1b[0m`,
  g: (s) => `\x1b[32m${s}\x1b[0m`,
  r: (s) => `\x1b[31m${s}\x1b[0m`,
  y: (s) => `\x1b[33m${s}\x1b[0m`,
  d: (s) => `\x1b[2m${s}\x1b[0m`,
};

function toMs(v) {
  if (typeof v === 'number') return v;
  const s = String(v || '');
  if (/^\d+$/.test(s)) return Number(s);
  const d = Date.parse(s);
  return isFinite(d) ? d : 0;
}

const pending = await list('topics', {
  filter: where(F.eq('decision', encSelect('待决策'))),
  all: true,
});

console.log(C.b(`待决策 ${pending.length} 条`) + C.d(`（配额 ${QUOTA}，上限 ${LIMIT}${ALL ? '，处理全部' : ''}）`));
if (!pending.length) process.exit(0);

const sorted = [...pending].sort((a, b) => toMs(a.created_at) - toMs(b.created_at));
const batch = ALL ? sorted : sorted.slice(0, LIMIT);
const r = judgeTopics(batch, { quota: QUOTA });

console.log(`\n${C.b('分流结果')}  扫描 ${r.summary.scanned} 条`);
console.log(`  ${C.g('自动通过')} ${r.summary.auto_pass}`);
console.log(`  ${C.r('自动放弃')} ${r.summary.auto_reject}`);
console.log(`  ${C.y('必须人看')} ${r.summary.human}`);
console.log(C.d('  各闸门：' + Object.entries(r.summary.by_gate).map(([k, n]) => `${k}=${n}`).join(' ')));
if (r.summary.with_note) {
  console.log(C.d(`  含收益/省时数字留痕 ${r.summary.with_note} 条（放行，但发布前核对正文有依据）`));
}

const gateName = {
  pass: '八道闸门全过',
  topic_rules: '题材禁区',
  detect: '需确认边界',
  no_flags: '旧口径无判据',
  flags_incomplete: '判据未全立',
  unstable: '两评不一致',
  duplicate: '疑似撞车',
  self_disqualified: 'AI 自认做不了',
  no_own_proof: '无第一人称实操',
  no_score: '无分数',
  quota: '超本轮配额',
};

console.log(`\n${C.g('■ 自动通过')}`);
r.auto_pass.forEach((v) => console.log(`  ✓ ${v.score}  ${v.topic.topic_title}`));

console.log(`\n${C.r('■ 自动放弃')}`);
r.auto_reject.forEach((v) => console.log(`  ✗ ${v.score}  ${v.topic.topic_title}\n      ${C.d(v.reason)}`));

console.log(`\n${C.y('■ 必须人看')}（按闸门分组）`);
const groups = {};
r.human.forEach((v) => { (groups[v.gate] = groups[v.gate] || []).push(v); });
for (const [g, arr] of Object.entries(groups)) {
  console.log(`\n  ${C.b(`[${gateName[g] || g}]`)} ${arr.length} 条`);
  arr.sort((a, b) => b.score - a.score)
    .forEach((v) => console.log(`    ${v.score}  ${v.topic.topic_title}\n        ${C.d(v.reason)}`));
}

if (!WRITE) {
  console.log(`\n${C.y('预览模式，未写入飞书。')}加 --write 才会真的改决策。`);
  process.exit(0);
}

// ---- 真写 ----
console.log(`\n${C.b('写回飞书…')}`);
const ctx = {
  log: {
    info: (m) => console.log('  ' + m),
    warn: (m) => console.log('  ' + C.y(m)),
    error: (m) => console.log('  ' + C.r(m)),
  },
};
const out = await job.run(ctx);
console.log(`\n完成：通过 ${out.auto_pass} / 放弃 ${out.auto_reject} / 人看备注 ${out.noted}`
  + `  （写回成功 ${out.written}，失败 ${out.failed}）`);
if (out.failed) console.log(C.r('有写回失败，看上面 warn 行'));
