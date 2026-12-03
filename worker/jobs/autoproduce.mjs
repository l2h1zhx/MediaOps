/**
 * 选题自动生产 job
 *
 * 解决的问题：
 *   原流程是「人把选题决策改成通过 → 状态变成已通过 → 然后**人工**去跑
 *   `npm run content -- --all <选题编号>`」。最后这一步没有任何代码接管，
 *   所以小节板上「已通过」会一直堆着，内容资产库一直是空的。
 *
 * 现在：人在选题库把「决策」改成「通过」，这里每 10 分钟扫一次，
 *   自己把内容生产跑完，全程不需要人再敲命令。
 *
 * 扫描条件：decision = 通过 且 status = 已通过
 *   - status 用「已通过」而不是「待分析/待确认」，是因为 topic-sync（每 5 分钟）
 *     已经把 decision=通过 的条目提到「已通过」了。这里只接 ready 的。
 *   - 挑「已通过」也天然避开了还在评估中的条目，不会抢跑。
 *
 * 三种结果分别落到不同的 status：
 *   生产成功        → status = 已完成
 *   生产失败        → status 不动（留在已通过），记 error，下轮重试
 *   连续失败 3 次   → status = 待确认，等人看（避免无限重试烧额度）
 *
 * 重试计数存在 job 自己的状态文件里（local/autoproduce-state.json），
 * 不往飞书表加字段 —— 表结构是给人看的，不该被机器内部状态塞满。
 */

import fs from 'node:fs';
import path from 'node:path';
import { list, update, encSelect } from '../../adapters/feishu/records.mjs';
import { createContentService } from '../../services/content-service/index.mjs';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const STATE_FILE = path.join(ROOT, 'local', 'autoproduce-state.json');

/** 单轮最多生产几条：内容生产调 AI，单条 30~60 秒，一轮太多会顶到 job 超时 */
const MAX_PER_RUN = 3;

/** 连续失败多少次后转「待确认」，交给人判断 */
const MAX_FAILS = 3;

/** 默认产出的平台：先只做小红书，跑通后再加抖音等（一个选题多平台 = 多次 AI 调用） */
const DEFAULT_PLATFORMS = (process.env.MEDIAOPS_AUTOPRODUCE_PLATFORMS || 'xhs')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

function readState() {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch {
    return {};
  }
}

function writeState(state) {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf8');
}

export default {
  name: 'autoproduce',
  // 每 10 分钟。比 topic-sync（5 分钟）慢，保证它先完成 决策→已通过 的同步
  cron: '*/10 * * * *',
  // priority 必须**小于** topic-sync 的 30：队列是 priority DESC 串行 drain，
  // 数值大的先跑。本 job 依赖 topic-sync 先把 status 提到「已通过」，
  // 排在它后面（数值更小）才不会整轮空转。
  priority: 25,
  // 生产要调 AI，单条 30~60 秒；不重试（重试交给 loop 里的失败计数逻辑）
  maxAttempts: 1,

  async run(ctx) {
    const { log } = ctx;

    const all = await list('topics', { all: true });
    const ready = all.filter((t) => {
      const d = Array.isArray(t.decision) ? t.decision[0] : t.decision;
      const s = Array.isArray(t.status) ? t.status[0] : t.status;
      return d === '通过' && s === '已通过';
    });

    if (!ready.length) {
      return { scanned: all.length, ready: 0, produced: 0, failed: 0 };
    }

    log.info(`自动生产：发现 ${ready.length} 条待生产选题，本轮处理 ${Math.min(ready.length, MAX_PER_RUN)} 条`);

    const state = readState();
    const svc = createContentService();
    let produced = 0;
    let failed = 0;

    for (const t of ready.slice(0, MAX_PER_RUN)) {
      const tid = t.topic_id || t._record_id;

      // 先标「创作中」：一是让人在表里能看到正在跑，二是万一这轮被强杀，
      // 这一条不会被当成「已通过」重复消费
      try {
        await update('topics', t._record_id, { status: encSelect('创作中') });
      } catch (e) {
        log.warn(`选题 ${tid} 标记创作中失败：${e.message}`);
      }

      try {
        // generateForTopic 需要 topic_id（表内业务编号），不是 record_id
        const r = await svc.generateForTopic(t.topic_id, DEFAULT_PLATFORMS);
        const versions = (r.versions || []).filter((v) => v && !v.error);
        if (!versions.length && !r.master) {
          throw new Error('母版与平台版本均未生成');
        }

        await update('topics', t._record_id, { status: encSelect('已完成') });
        delete state[tid];
        produced++;
        log.info(
          `自动生产完成 ${tid}：母版=${r.master ? r.master.content_id || 'ok' : '无'} ` +
            `平台版本=${versions.length}`
        );
      } catch (e) {
        failed++;
        state[tid] = (state[tid] || 0) + 1;
        const n = state[tid];

        // 失败后状态留在「已通过」，下轮重试；连续失败太多次就转人工
        if (n >= MAX_FAILS) {
          try {
            await update('topics', t._record_id, { status: encSelect('待确认') });
            delete state[tid];
            log.warn(`自动生产失败 ${tid}（已连续 ${n} 次），转「待确认」等人工处理：${e.message}`);
          } catch (e2) {
            log.warn(`选题 ${tid} 转待确认失败：${e2.message}`);
          }
        } else {
          try {
            await update('topics', t._record_id, { status: encSelect('已通过') });
          } catch {
            // 回退状态失败不影响下轮重试 —— 停在「创作中」也会被下轮重新挑中吗？
            // 不会：下轮只挑「已通过」。所以这里必须记日志，不能静默。
            log.warn(`选题 ${tid} 状态回退失败，可能卡在「创作中」，需要手工改回`);
          }
          log.warn(`自动生产失败 ${tid}（第 ${n}/${MAX_FAILS} 次）：${e.message}`);
        }
      }
    }

    writeState(state);
    return { scanned: all.length, ready: ready.length, produced, failed };
  },
};
