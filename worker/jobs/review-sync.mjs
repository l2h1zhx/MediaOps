/**
 * 审核同步 job
 *
 * 补上流程里断掉的一环：内容生成后状态是「待审核」，人在飞书里改了
 * 「审核状态」→ 通过/退回，但**没有任何代码把这个结果同步到发布日历**，
 * 结果就是必须人工再去日历里改一次状态，否则 publish-check 永远扫不到。
 *
 * 本 job 每 10 分钟扫一遍：
 *   内容资产库 review_status = 通过  → 对应日历任务 status 待审核/待修改 → 待发布
 *   内容资产库 review_status = 退回  → 对应日历任务 status 待审核       → 待修改
 *
 * 只碰「待审核 / 待修改」这两个中间态，已发布、已完成、失败的一律不动，
 * 避免把已发出去的任务拉回队列重复发。
 */

import { list, update, encSelect, where, F } from '../../adapters/feishu/records.mjs';

/** 日历里允许被推进的状态（已排到发布队列或被打回） */
const ADVANCEABLE = ['待审核', '待修改'];

const pick = (v) => (Array.isArray(v) ? v[0] : v);

export default {
  name: 'review-sync',
  // 每 10 分钟。审核是人工动作，没有秒级要求；频率太低会让人改完状态后
  // 干等 publish-check 扫不到任务。
  cron: '*/10 * * * *',
  priority: 22,
  maxAttempts: 1,

  async run(ctx) {
    const { log: jlog } = ctx;

    // 1) 取审核已通过 / 已退回的内容（服务端筛选，别拉全表）
    //    分两次查：records.mjs 的 where() 只组 and，没有 or。
    //    单选字段的筛选值**必须过 encSelect**（→ 数组），传裸字符串服务端不报错、
    //    但一条也匹配不到 —— 这是本 job 初版静默失效的原因。
    let reviewed = [];
    for (const verdict of ['通过', '退回']) {
      try {
        const rows = await list('contents', {
          filter: where(F.eq('review_status', encSelect(verdict))),
          all: true,
        });
        reviewed = reviewed.concat(rows);
      } catch (e) {
        jlog.warn(`取审核=${verdict} 的内容失败：${e.message}`);
      }
    }
    if (!reviewed.length) {
      return { advanced: 0, rejected: 0, note: '没有审核通过或退回的内容' };
    }

    // 2) 建 content_id → 审核结果的映射（只关心平台版本，母版不发布）
    const byContent = new Map();
    for (const c of reviewed) {
      const cid = String(c.content_id || '');
      if (!cid) continue;
      const ct = pick(c.content_type);
      if (ct && ct !== '平台版本') continue;
      byContent.set(cid, pick(c.review_status));
    }
    if (!byContent.size) return { advanced: 0, rejected: 0, note: '没有平台版本需要同步' };

    // 3) 取日历里还在中间态的任务
    let tasks = [];
    try {
      tasks = await list('content_calendar', { all: true });
    } catch (e) {
      jlog.warn(`取发布日历失败：${e.message}`);
      return { skipped: true, error: e.message };
    }

    let advanced = 0;
    let rejected = 0;
    let unchanged = 0;

    for (const t of tasks) {
      const st = pick(t.status);
      if (!ADVANCEABLE.includes(st)) continue;

      const cid = String(t.content_id || '');
      if (!cid) continue;
      const review = byContent.get(cid);
      if (!review) continue;

      if (review === '通过') {
        // 已经是待发布就别重复写
        if (st === '待发布') { unchanged++; continue; }
        try {
          await update('content_calendar', t._record_id, { status: encSelect('待发布') });
          advanced++;
          jlog.info(`审核通过 → 日历任务进发布队列`, { task_id: t.task_id, content_id: cid });
        } catch (e) {
          jlog.warn(`任务 ${t.task_id} 推进失败：${e.message}`);
        }
      } else if (review === '退回') {
        if (st === '待修改') { unchanged++; continue; }
        try {
          await update('content_calendar', t._record_id, { status: encSelect('待修改') });
          rejected++;
          jlog.info(`审核退回 → 日历任务转待修改`, { task_id: t.task_id, content_id: cid });
        } catch (e) {
          jlog.warn(`任务 ${t.task_id} 转待修改失败：${e.message}`);
        }
      }
    }

    jlog.info(`审核同步完成：进队列 ${advanced} / 转待修改 ${rejected} / 无需变 ${unchanged}`);
    return { advanced, rejected, unchanged, scanned: tasks.length };
  },
};
