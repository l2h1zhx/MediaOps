/**
 * 选题批量重评：把库里「待决策」的老选题用 5 档 + 双评口径重新评一遍。
 *
 * ⚠️ 2026-12-09 状态说明（A 方案上线后，别按旧理解用这个命令）：
 *   主流程已改成**两段**（热点门槛 → 选题改写），第 1 段判原热点、第 2 段写标题。
 *   本文件走的是**旧的单次自评**路径（`_evalOnce`）：拿一条已经写好的选题，
 *   让 AI 在同一调用里给档位 + 6 项事实。它无法判定「这条热点当初该不该做」，
 *   因为存量选题的 topic_angle 里大多没有「热点原文」（只有新版流程才写这个字段）。
 *
 *   所以：
 *   - 对**存量 214 条**做「按 A 重评」→ 不能用本命令。正确做法是重采热点后走
 *     `evaluateTrends`（它会重新过门槛）。本命令只能给出「这条已有选题写得好不好」，
 *     给不出「这条热点本身值不值得做」。
 *   - 本命令仍有用的场景：规则微调后，想快速看存量选题在新档位规则下的分布变化。
 *
 * 为什么需要（2026-12-08 实测）：
 *   评分规则换了两轮（七维加权 → 5 档分档 + 双评），但库里 214 条待决策选题全是**旧口径**
 *   打的分（均值 7.29、标准差 0.24，挤在 7.0~8.1）。规则改了但数据没重算，
 *   等于新规则一条都没上线 —— 这是最大的浪费，比继续调规则重要得多。
 *
 * 设计约束（都很要紧）：
 *   1. **旧分必须原样保留**（存 `旧加权分`），新分另存 → 能新旧并列对比，
 *      而不是覆盖掉证据后自说自话「新口径更好」。
 *   2. **不动 decision / status**：AI 只出分，拍板权归人。重评不是替人决策。
 *   3. **断点续跑**：topic_angle 里已有 `档位id` 就算重评过，跳过。
 *      OAuth 剩 6.9 天、428 次调用，中途断掉要能接着跑，不能重头再来。
 *   4. **--dry-run 默认开启**：214 条要写 214 次飞书，先看结果再落盘。
 *
 * 用法：
 *   node scripts/topic.mjs --rescore                预览（不写飞书）
 *   node scripts/topic.mjs --rescore --write        真实写回
 *   node scripts/topic.mjs --rescore --limit 20     只跑前 20 条（分批）
 *   node scripts/topic.mjs --rescore --write --limit 20
 */

import { list, update, encSelect, encNumber, encDatetime } from '../../adapters/feishu/records.mjs';
import { createTopicService } from './index.mjs';
import {
  mergeCalls, tierLabel, positionFromFacts, reconcileTier, SCORE_CALLS, PRIORITY_BY_TIER,
} from './score-spec.mjs';

/** 解析 topic_angle，拿旧分与旧档位 */
function readAngle(raw) {
  try { return JSON.parse(raw || '{}'); } catch { return {}; }
}

/** decision/status 读回是数组 */
const pick = (v) => (Array.isArray(v) ? v[0] : v || '');

export async function rescoreTopics(opts = {}) {
  const {
    write = false,
    limit = 0,
    minOldScore = 0,
    concurrency = 1,
  } = opts;

  const ts = createTopicService();
  const styles = await ts.getStyles();
  const style = styles[0] || null;
  if (!style) return { error: '账号风格库为空，无法评「账号匹配」，先补一条 account_styles' };

  const all = await list('topics', { all: true });
  // 只重评「待决策」：已通过/已放弃的是人拍过的板，不该被 AI 改动
  const pending = all.filter((t) => pick(t.decision) === '待决策');

  // 断点续跑：已有 档位id 的跳过（上一轮重评过的）
  const todo = [];
  let skippedDone = 0, skippedLow = 0;
  for (const t of pending) {
    const ang = readAngle(t.topic_angle);
    if (ang['档位id']) { skippedDone += 1; continue; }
    const oldScore = Number(ang['加权总分'] || 0);
    if (oldScore < minOldScore) { skippedLow += 1; continue; }
    todo.push({ rec: t, oldScore, ang });
  }

  // 旧的先评（分高的）—— 中途断掉时已经覆盖了最该看的
  todo.sort((a, b) => b.oldScore - a.oldScore);
  const batch = limit > 0 ? todo.slice(0, limit) : todo;

  const out = {
    total: all.length,
    pending: pending.length,
    alreadyRescored: skippedDone,
    belowMinOld: skippedLow,
    batchSize: batch.length,
    results: [],
    written: 0,
    failed: 0,
  };

  for (const { rec, oldScore, ang } of batch) {
    const title = String(rec.topic_title || '');
    // 撞车检测：拿同库其它标题比（同题材簇内才比）
    const others = all.filter((t) => t._record_id !== rec._record_id).map((t) => String(t.topic_title || ''));
    const dup = await ts._closestTitle(title, others);

    // 双评（各自独立走完整重试链）
    const calls = [];
    let lastErr = '';
    for (let i = 0; i < SCORE_CALLS; i++) {
      const r = await ts._evalOnce({
        title,
        trend: { title, platform: [], heat_score: rec.trend_score || '' },
        style,
      });
      if (!r.parsed) { lastErr = r.error || 'AI 未返回可解析结果'; continue; }
      const facts = ts._normalizeFacts(r.parsed['事实']);
      // rawTier 要单独留：reconcileTier 只回「调整后的档」，不回原始档，
      // 而「原始档 vs 调整后」的差值是判断自洽约束是否在干活的关键证据
      const rawTier = ts._normalizeTier(r.parsed['档位']);
      const rec2 = reconcileTier(rawTier, { ...facts, _title: title });
      const posInfo = positionFromFacts(facts);
      calls.push({
        tier: rec2.tier, pos: posInfo.pos,
        hits: posInfo.hits, adjustWhy: rec2.why, rawTier,
        scores: r.parsed['评分'] || {}, reason: r.parsed['理由'] || '',
      });
    }

    if (!calls.length) {
      out.failed += 1;
      out.results.push({ title, error: lastErr });
      continue;
    }

    const merged = mergeCalls(calls.map((c) => ({ tier: c.tier, pos: c.pos })));
    const scores = ts._normalizeScores(calls[0].scores);
    const weighted = ts._weightedTotal(scores);
    const newDecision = merged.tier === 'breakthrough' || merged.tier === 'high' ? '做'
      : merged.tier === 'interesting' ? '改方向' : '不做';

    const row = {
      title, oldScore, newScore: merged.score, tier: merged.tier,
      tierLabel: tierLabel(merged.tier || ''), stable: merged.stable, reason: merged.reason,
      decision: newDecision, dupWith: dup ? dup.hit : '',
    };
    out.results.push(row);

    if (!write) continue;

    // 写回：只改评分相关字段
    // - topic_angle 合并写（保留老字段：七维评分/加权总分→改名旧加权分、理由等）
    const mergedAngle = {
      // 新口径（主）
      档位: tierLabel(merged.tier || ''),
      档位id: merged.tier || '',
      加权总分: merged.score,
      评分稳定: merged.stable,
      合并说明: merged.reason,
      两评: calls.map((c) => ({
        档位: tierLabel(c.tier || '') || '无效', 档内位置: c.pos,
        原始档位: c.rawTier ? tierLabel(c.rawTier) : '', 自洽调整: c.adjustWhy || '',
      })),
      // 旧口径（留证据，不丢）
      旧加权分: oldScore,
      七维评分: scores,
      // 沿用老字段
      决策: newDecision,
      理由: calls[0].reason || ang['理由'] || '',
      重评时间: new Date().toLocaleString('zh-CN', { hour12: false }),
      撞车提醒: dup ? `疑似与「${dup.hit}」相似（${dup.score}），建议差异化角度或跳过` : '',
    };

    try {
      await update('topics', rec._record_id, {
        topic_angle: JSON.stringify(mergedAngle),
        // trend_score 统一存「档位分」（与 evaluateTrends 新流程同口径）。
        // 老代码这里写的是 scores['流量潜力'] —— 那是七维口径的 1~10 分，
        // 和新流程的 7.6~8.9 档位分混在同一列，飞书里排序会完全失真。
        // 七维分不丢，存在 topic_angle.七维评分 里，只作解释用。
        trend_score: encNumber(merged.score),
        account_fit_score: encNumber(scores['账号匹配'] || 0),
        risk_score: encNumber(scores['合规风险'] || 0),
        // ⚠️ 2026-12-11 修：这里原来写的是 `merged.score >= 8.2 ? '高' : >=7.0 ? '中' : '低'`，
        //    和 score-spec.PRIORITY_BY_TIER（按档位映射）是**两套口径**，同一列会互相覆盖。
        //    更要紧的是：8.2 这个切点只是当初随手定的，而 high 档区间是 7.6~8.9 ——
        //    7.6~8.19 会被判「中」，8.2~8.9 判「高」，同属 high 档的选题被切成两半，
        //    看起来有区分，其实是按一条虚构的线切的，不是按「档位」这个真实判断切的。
        //    现在统一走 PRIORITY_BY_TIER，priority 的含义变成「这条属于哪一档」。
        priority: encSelect(PRIORITY_BY_TIER[merged.tier] || '中'),
      });
      out.written += 1;
    } catch (e) {
      out.failed += 1;
      row.writeError = e.message;
    }
  }

  // 汇总：重评后的分布
  const ok = out.results.filter((r) => !r.error);
  if (ok.length) {
    const tierDist = {};
    ok.forEach((r) => { const k = r.tierLabel || '未定'; tierDist[k] = (tierDist[k] || 0) + 1; });
    const scoresArr = ok.map((r) => r.newScore);
    const mean = scoresArr.reduce((s, x) => s + x, 0) / scoresArr.length;
    const sd = Math.sqrt(scoresArr.reduce((s, x) => s + (x - mean) ** 2, 0) / scoresArr.length);
    const passCount = ok.filter((r) => r.decision === '做').length;
    out.summary = {
      tierDist,
      newMean: Math.round(mean * 100) / 100,
      newSd: Math.round(sd * 100) / 100,
      newRange: [Math.min(...scoresArr), Math.max(...scoresArr)],
      passCount,
      passRate: Math.round(passCount / ok.length * 1000) / 10,
      unstable: ok.filter((r) => !r.stable).length,
      dupHits: ok.filter((r) => r.dupWith).length,
    };
  }
  return out;
}
