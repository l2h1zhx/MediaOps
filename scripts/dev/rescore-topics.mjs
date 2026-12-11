/**
 * 用新的档内位置算法重算已有选题的 trend_score。
 *
 * 为什么需要这个脚本：
 *   `evaluateTrends` 只处理「新采集」的热点，库里已有的选题不会自动重算。
 *   2026-12-10 修了档内位置算法（热度分位按源分池 + 无热度源按新鲜度排），
 *   但库里 34 条选题仍是旧算法的坍缩分（只有 4 个不同值、8.9 占 10 条），
 *   排序毫无信息。必须离线重算一次。
 *
 * 关键约束：**不重新调 AI**。
 *   档位（priority）是既有判断结果，重算只改「档内位置」。
 *   重新跑 AI 会花钱、会漂移，而且这里要验证的只是位置算法本身。
 *
 * 用法：
 *   node --no-warnings scripts/dev/rescore-topics.mjs            # dry-run，只打印
 *   node --no-warnings scripts/dev/rescore-topics.mjs --write    # 写回飞书
 */

import fs from 'node:fs';
import path from 'node:path';
import { list, update, encNumber } from '../../adapters/feishu/records.mjs';
import { first } from '../../adapters/feishu/labels.mjs';
import {
  scoreInTier, positionFromHeat, positionFromRecency, blendPosition,
} from '../../services/topic-service/score-spec.mjs';

const WRITE = process.argv.includes('--write');
const ROOT = path.resolve(import.meta.dirname, '..', '..');

// priority（高/中/低）→ 档位 id。飞书 priority 是 SELECT，读回是数组，必须 first()。
// ⚠️ 这里是从 priority 反推档位，只因老数据只存了 priority。
//    正常流程是 tier → priority（见 topic-service 的 PRIORITY_BY_TIER），方向不能反：
//    priority 只有 3 档，反推会把 breakthrough 和 high 都还原成 'high'，
//    重算时会按 high 的区间（7.6~8.9）算分，而 breakthrough 是 9.0~10 —— 分会被压低。
const PRIORITY_TO_TIER = { 高: 'high', 中: 'interesting', 低: 'low' };

/** 从 topic_angle 的 JSON 里取可做度；取不到按门槛值处理（不抬高也不压低） */
function usabilityOf(topic) {
  const raw = topic.topic_angle;
  const text = Array.isArray(raw) ? raw.join('') : String(raw || '');
  if (!text) return 0.85;
  try {
    const j = JSON.parse(text);
    const v = Number(j['可做度'] ?? j.usability);
    return isFinite(v) ? v : 0.85;
  } catch {
    return 0.85;
  }
}

async function main() {
  const [topics, trends] = await Promise.all([
    list('topics', { all: true }),
    list('trends', { all: true }),
  ]);
  const trendById = new Map(trends.map((t) => [String(t.trend_id || ''), t]));

  // 分池：与 evaluateTrends 的口径保持一致（同源热度池 / 同源新鲜度池）
  const heatPools = new Map();
  const freshPools = new Map();
  for (const t of trends) {
    const src = String(t.source_id || '');
    const h = Number(t.heat_score);
    if (isFinite(h) && h > 0) {
      if (!heatPools.has(src)) heatPools.set(src, []);
      heatPools.get(src).push(h);
    }
    if (t.published_at) {
      if (!freshPools.has(src)) freshPools.set(src, []);
      freshPools.get(src).push(t.published_at);
    }
  }

  const plan = [];
  for (const topic of topics) {
    const ids = Array.isArray(topic.trend_ids)
      ? topic.trend_ids
      : (topic.trend_ids ? [topic.trend_ids] : []);
    const trend = ids.length ? trendById.get(String(ids[0])) : null;

    const tierId = PRIORITY_TO_TIER[first(topic.priority)] || 'interesting';
    const oldScore = Number(topic.trend_score);
    let pos = 0.5, by = 'none', poolSize = 2, heat = 0, src = '';

    if (trend) {
      src = String(trend.source_id || '');
      heat = Number(trend.heat_score) || 0;
      const hp = heatPools.get(src) || [];
      const fp = freshPools.get(src) || [];
      if (heat > 0 && hp.length >= 2) {
        pos = positionFromHeat(heat, hp); by = 'heat'; poolSize = hp.length;
      } else if (trend.published_at && fp.length >= 2) {
        pos = positionFromRecency(trend.published_at, fp); by = 'recency'; poolSize = fp.length;
      }
    }

    const finalPos = blendPosition(pos, usabilityOf(topic), poolSize);
    const score = scoreInTier(tierId, finalPos);
    plan.push({
      record_id: topic._record_id,
      topic_id: topic.topic_id,
      title: String(topic.topic_title || '').slice(0, 30),
      tierId, by, src, heat, pos, finalPos,
      oldScore: isFinite(oldScore) ? oldScore : null,
      score,
      changed: !isFinite(oldScore) || Math.abs(oldScore - score) > 0.001,
    });
  }

  plan.sort((a, b) => b.score - a.score);
  console.log('新分 | 旧分 | 依据    | 源          | 热度      | 标题');
  for (const p of plan) {
    console.log(
      String(p.score).padStart(4), '|',
      String(p.oldScore ?? '-').padStart(4), '|',
      p.by.padEnd(7), '|',
      (p.src || '-').padEnd(11), '|',
      String(p.heat || '-').padStart(9), '|',
      p.title,
    );
  }

  const changed = plan.filter((p) => p.changed);
  const newVals = new Set(plan.map((p) => p.score));
  const oldVals = new Set(plan.filter((p) => p.oldScore != null).map((p) => p.oldScore));
  console.log(`\n共 ${plan.length} 条，需更新 ${changed.length} 条`);
  console.log(`分数不同值：旧 ${oldVals.size} 个 → 新 ${newVals.size} 个`);

  if (!WRITE) {
    console.log('\n（dry-run，未写飞书。加 --write 落库）');
    return;
  }

  // 写前先备份，便于回滚
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backup = path.join(ROOT, 'local', 'backup', `topics-score-${stamp}.json`);
  fs.mkdirSync(path.dirname(backup), { recursive: true });
  fs.writeFileSync(backup, JSON.stringify(
    plan.map((p) => ({ topic_id: p.topic_id, trend_score: p.oldScore })), null, 1));
  console.log(`\n备份已写：${backup}`);

  let ok = 0, fail = 0;
  for (const p of changed) {
    try {
      await update('topics', p.record_id, { trend_score: encNumber(p.score) });
      ok++;
    } catch (e) {
      fail++;
      console.log(`  ✗ ${p.topic_id}: ${e.message}`);
    }
  }
  console.log(`写回完成：成功 ${ok} / 失败 ${fail}`);
  if (fail) process.exitCode = 1;
}

main().catch((e) => { console.error('失败:', e.message); process.exit(1); });
