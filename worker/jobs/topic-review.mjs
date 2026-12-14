/**
 * AI 自动审核 job：把「待决策」选题按严格档标准分流。
 *
 * 解决的问题：
 *   167 条选题全躺在「待决策」，人一条都没审 —— 自动化在这里断了。
 *   用户原话：「人审拍板能改成AI审核吗？人工只需要发布即可」。
 *
 * 分流规则见 services/topic-service/topic-gate.mjs（8 道确定性闸门）：
 *   自动放弃 → decision = 放弃（规则能确定性证明不该做）
 *   自动通过 → decision = 通过（八道闸门全过，下游 autoproduce 直接生产）
 *   必须人看 → decision 不动（仍是待决策，等人在选题库点一下）
 *
 * 为什么「必须人看」不改 decision：
 *   飞书的 decision 只有 待决策/通过/放弃 三个选项（docs/feishu-schema.md:122）。
 *   没有「待人工复核」这个值 —— 想写但表里没这个选项，服务端不报错、匹配却是零，
 *   下次照样被当「待决策」捞出来。跟 topic-plan 里 unstable 分支踩的是同一个坑。
 *   所以「必须人看」就等于**保持 待决策 不变**，把理由写进 topic_angle 的「AI审核」字段。
 *
 * 为什么不做成「一次性清库」而做成常驻 job：
 *   新选题每小时还在进来。一次性脚本跑完，明天又堆回 30 条。
 *   常驻后每条新选题产出后 10 分钟内就被分流 —— 人打开库只看到真正需要他判断的。
 *
 * 配额（每轮最多自动通过 3 条）：
 *   一次评 30 条理论上 30 条全过，但一天发不了 3 条。
 *   配额让自动通过变成「过关 + 按分排序取前 N」，
 *   即使标准有漏，实际产出量也是有界的。这是兜底，不是主要手段。
 */

import { list, update, encSelect, F, where } from '../../adapters/feishu/records.mjs';
import { judgeTopics, parseAngle } from '../../services/topic-service/topic-gate.mjs';

/** 每轮最多自动通过几条 —— 与发布节奏对齐，不是越多越好 */
const AUTO_PASS_QUOTA = Number(process.env.MEDIAOPS_AUTO_PASS_QUOTA) || 3;

/**
 * 每轮最多处理几条待决策。
 *
 * 为什么要限：judgeTopics 要读 topic_angle 并逐条过 8 道闸门，纯本地计算很快，
 * 但写回是逐条调飞书接口（放弃/通过各一次 update，人看的不写）。
 * 500 条一口气写会顶到 job 超时，也会触发飞书限流。
 * 50 条/轮 × 每小时 1 次，一天能清完 1200 条，远大于实际堆积速度。
 */
const MAX_PER_RUN = 50;

const DECISION = { 通过: '通过', 放弃: '放弃' };

export default {
  name: 'topic-review',
  // 每小时一次，排在 topic-plan（priority 5）之后：先产新题，再审。
  // priority 4 < 5，所以同轮里 topic-plan 先跑，本 job 能审到刚产出的选题。
  cron: '20 * * * *',
  priority: 4,
  maxAttempts: 2,

  async run(ctx) {
    const { log } = ctx;

    // 只捞「待决策」：已通过/已放弃的是人拍过的板，AI 不该倒车。
    // 用服务端筛选而不是拉全表 —— 库里 168 条里绝大多数是待决策，
    // 但随自动审核跑起来后这个比例会反转，届时服务端筛选省下的就是大部分流量。
    const pending = await list('topics', {
      filter: where(F.eq('decision', encSelect('待决策'))),
      all: true,
    });

    if (!pending.length) {
      log.info('AI 审核：没有待决策选题');
      return { scanned: 0, auto_pass: 0, auto_reject: 0, human: 0 };
    }

    // 按创建时间升序取前 MAX_PER_RUN 条 —— 老的先审，避免新题插队导致老题永远轮不到。
    // 升序必须在 JS 侧做：飞书 list 的排序参数在 records.mjs 里没有封装，
    // 而且 created_at 可能是毫秒数或 ISO 串两种形态（见 score-spec 的 _toMs 注释）。
    const sorted = [...pending].sort((a, b) => toMs(a.created_at) - toMs(b.created_at));
    const batch = sorted.slice(0, MAX_PER_RUN);

    const judged = judgeTopics(batch, { quota: AUTO_PASS_QUOTA });
    log.info(`AI 审核：待决策 ${pending.length} 条，本轮处理 ${batch.length} 条 → `
      + `通过 ${judged.summary.auto_pass} / 放弃 ${judged.summary.auto_reject} / 人看 ${judged.summary.human}`);

    let written = 0, failed = 0;

    // ---- 自动放弃 ----
    for (const v of judged.auto_reject) {
      const ok = await writeVerdict(v, '放弃', log);
      if (ok) written++; else failed++;
    }

    // ---- 自动通过 ----
    // 通过不只改 decision，还要把 status 提到「已通过」——
    // autoproduce 的扫描条件是 `decision=通过 且 status=已通过`。
    // 若只改 decision，要等 topic-sync（每 5 分钟）来补 status，多绕一圈；
    // 而且 topic-sync 只覆盖 status ∈ {待拍板, 待确认}，这里显式写更可靠。
    for (const v of judged.auto_pass) {
      const ok = await writeVerdict(v, '通过', log, { status: '已通过' });
      if (ok) written++; else failed++;
    }

    // ---- 「必须人看」→ 全自动模式下按「放弃」处理（2026-12-14 用户定案）----
    //
    // 用户诉求：人工只做发布，选题审核不留人看。
    // 闸门判不了的题（英文标题/AI 自认做不了/判据不足/撞车…）一律自动放弃——
    // 宁可少产，也不能把 AI 没把握的题放进去。规则本身不动（8 道闸门照旧判），
    // 只改「判不了之后怎么办」：原来留着等人，现在直接放弃。
    //
    // 例外：quota（超配额）是**排队**不是「判不了」，这类题条件达标，
    // 保持待决策等下一轮，不能放弃——否则每轮白白扔掉 3 条之后的好题。
    // 设 MEDIAOPS_KEEP_HUMAN_REVIEW=1 可恢复旧的「留给人看」行为。
    const keepHuman = process.env.MEDIAOPS_KEEP_HUMAN_REVIEW === '1';
    let noted = 0;
    let autoRejectedHuman = 0;
    for (const v of judged.human) {
      if (!keepHuman && v.gate !== 'quota') {
        const ok = await writeVerdict(v, '放弃', log);
        if (ok) { autoRejectedHuman++; written++; } else failed++;
      } else {
        const ok = await writeNote(v, log);
        if (ok) noted++;
      }
    }
    if (autoRejectedHuman) {
      log.info(`全自动审核：判不了的 ${autoRejectedHuman} 条按放弃处理（quota 排队除外）`);
    }

    return {
      scanned: pending.length,
      processed: batch.length,
      auto_pass: judged.summary.auto_pass,
      auto_reject: judged.summary.auto_reject,
      human: judged.summary.human,
      written, failed, noted,
      by_gate: judged.summary.by_gate,
    };
  },
};

/** 把审核结论写回飞书：改 decision（+ 可选 status），并在 topic_angle 里留一句理由 */
async function writeVerdict(v, decision, log, extra) {
  const t = v.topic;
  const angle = parseAngle(t.topic_angle);
  angle['AI审核'] = {
    结论: decision === '通过' ? '自动通过' : '自动放弃',
    理由: v.reason,
    闸门: v.gate,
    分数: v.score,
    时间: new Date().toISOString().slice(0, 19),
  };
  // 收益/省时数字：用户 2026-12-11 定「可以放行」，但发布前要核对正文有依据。
  // 留这一条不是拦，是让人点发布时一眼看到「这条的数字要验一下」。
  if (v.noted && v.noted.length) {
    angle['AI审核'].需核对 = v.noted.map((n) => n.label).join('、') + ' — 正文里要有真实依据，否则删掉数字';
  }
  const fields = {
    decision: encSelect(decision),
    topic_angle: JSON.stringify(angle, null, 0),
  };
  if (extra?.status) fields.status = encSelect(extra.status);
  try {
    await update('topics', t._record_id, fields);
    log.info(`选题 ${t.topic_id} → ${decision}（${v.gate}）：${v.reason}`);
    return true;
  } catch (e) {
    log.warn(`选题 ${t.topic_id} 审核写回失败：${e.message}`);
    return false;
  }
}

/** 「必须人看」：只写理由，不动 decision */
async function writeNote(v, log) {
  const t = v.topic;
  const angle = parseAngle(t.topic_angle);
  angle['AI审核'] = {
    结论: '需人工判断',
    理由: v.reason,
    闸门: v.gate,
    分数: v.score,
    时间: new Date().toISOString().slice(0, 19),
  };
  try {
    await update('topics', t._record_id, { topic_angle: JSON.stringify(angle, null, 0) });
    return true;
  } catch (e) {
    log.warn(`选题 ${t.topic_id} 审核备注写入失败：${e.message}`);
    return false;
  }
}

/** 日期字段可能是毫秒数或 ISO 串，两种都要吃（与 score-spec._toMs 同口径） */
function toMs(v) {
  if (v == null || v === '') return 0;
  if (typeof v === 'number') return v;
  const s = String(v).trim();
  if (/^\d+$/.test(s)) return Number(s);
  const d = Date.parse(s);
  return isFinite(d) ? d : 0;
}
