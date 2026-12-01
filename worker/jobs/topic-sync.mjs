/**
 * 选题状态联动 job
 *
 * 解决的问题：
 *   「选题库」有两列 —— 决策（待决策/通过/放弃）和 状态（待分析/待确认/已通过/已放弃/创作中/已完成）。
 *   人只改一列是自然的，但两列各改一次很容易漏，漏了 状态 就一直停在「待分析」，
 * 下游永远以为这条选题还没拍板。
 *
 * 所以：人只改「决策」，这里每 5 分钟扫一次，把 状态 跟着改过来。
 *
 *   decision = 通过  →  status 若是 待分析/待确认，改成 已通过
 *   decision = 放弃  →  status 若是 待分析/待确认，改成 已放弃
 *
 * 不碰的：status 已经是 创作中 / 已完成 的（人已经往前推了，别倒车）；
 *         decision 还是 待决策 的（人还没拍板，不动）。
 */

import { list, update, encSelect } from '../../adapters/feishu/records.mjs';

/** 哪些 status 允许被 decision 覆盖 */
const OVERWRITABLE = ['待分析', '待确认'];

/** decision → 对应 status */
const MAP = {
  通过: '已通过',
  放弃: '已放弃',
};

export default {
  name: 'topic-sync',
  // 每 5 分钟一次，足够快，又不至于打爆飞书接口
  cron: '*/5 * * * *',
  priority: 30,
  maxAttempts: 2,

  async run(ctx) {
    const { log } = ctx;
    const topics = await list('topics', { limit: 500 });

    const changed = [];
    const skipped = [];

    for (const t of topics) {
      const decision = Array.isArray(t.decision) ? t.decision[0] : t.decision;
      const status = Array.isArray(t.status) ? t.status[0] : t.status;
      const want = MAP[decision];

      // 决策还没拍板 / 决策不在映射里 → 不动
      if (!want) continue;
      // 状态已经就是目标值 → 不动
      if (status === want) continue;
      // 状态已经被人往前推了（创作中/已完成）或人为放弃 → 不覆盖
      if (OVERWRITABLE.indexOf(status) === -1) {
        skipped.push({ topic_id: t.topic_id, status, decision });
        continue;
      }

      try {
        await update('topics', t._record_id, { status: encSelect(want) });
        changed.push({ topic_id: t.topic_id, from: status, to: want });
      } catch (e) {
        log.warn(`选题 ${t.topic_id || t._record_id} 状态同步失败：${e.message}`);
      }
    }

    for (const c of changed) {
      log.info(`选题联动 ${c.topic_id}：${c.from} → ${c.to}`);
    }
    if (skipped.length) {
      log.info(`跳过 ${skipped.length} 条（状态已前移，不倒退）`);
    }

    return { scanned: topics.length, changed: changed.length, skipped: skipped.length };
  },
};
