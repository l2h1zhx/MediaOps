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
 *   - status 用「已通过」而不是「待拍板/待确认」，是因为 topic-sync（每 5 分钟）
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
import { list, update, create, encSelect, encDatetime } from '../../adapters/feishu/records.mjs';
import { createContentService } from '../../services/content-service/index.mjs';
import { platformCN } from '../../adapters/feishu/labels.mjs';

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

/**
 * 今天的某个时刻（本地时区）。排期默认值用：AI 初稿当天晚上发，
 * 给人留出白天审稿改稿的时间。
 */
function scheduleAt(hour, minute) {
  const d = new Date();
  d.setHours(hour, minute, 0, 0);
  return d;
}

/**
 * 给已生产好的内容建发布日历任务。
 *
 * 为什么必须有这一步：内容生产完只写进「内容资产库」，而 publish-check 扫的是
 * 「发布日历」。两边不搭桥的话，发布日历永远 0 条、publish-check 每轮都是
 * 「没有到期待发布任务」，最后一个环节形同虚设。
 *
 * 幂等：用「内容编号 + 平台」拼幂等键，同一份内容重复跑不会建出两条任务。
 * 状态给「待审核」而不是「待发布」—— AI 初稿不该直接进发布队列，
 * 人要看过、改过、点过审核，才轮到 publish-check 去准备。
 *
 * @returns {Promise<number>} 新建任务数
 */
async function scheduleCalendar(versions, master, topic, log) {
  if (!versions.length) return 0;

  let existingKeys = new Set();
  try {
    const rows = await list('content_calendar', { all: true });
    existingKeys = new Set(rows.map((r) => String(r.idempotency_key || '')).filter(Boolean));
  } catch (e) {
    log.warn(`读发布日历失败，本轮跳过建任务（避免重复建）：${e.message}`);
    return 0;
  }

  let created = 0;
  for (const v of versions) {
    // generatePlatformVersion 返回 { recordId, created, content }，
    // content_id / platform / platform_title 都在 content 里，不在顶层
    const c = v.content || v;
    const contentId = c.content_id;
    const platformKey = Array.isArray(c.platform) ? c.platform[0] : c.platform;
    if (!contentId || !platformKey) continue;

    const idem = `cal_${contentId}`;
    if (existingKeys.has(idem)) continue;

    const fields = {
      task_id: idem,
      idempotency_key: idem,
      task_type: encSelect('发布'),
      task_title: String(c.platform_title || c.content_title || topic.topic_title || '').slice(0, 100),
      topic_id: topic.topic_id || '',
      content_id: contentId,
      account_id: c.account_id || topic.account_id || '',
      // platform 从内容记录读回来已经是中文（写入时过了 platformCN），
      // 这里再转一次是幂等的：platformCN('小红书') 查不到 key 就原样返回
      platform: encSelect(platformCN(platformKey)),
      status: encSelect('待审核'),
      priority: encSelect(
        Array.isArray(topic.priority) ? topic.priority[0] : topic.priority || '中'
      ),
      // 注意：日历表**没有 created_at 字段**（只有 开始时间/截止时间/定时时间/
      // 实际发布时间/审核通过时间）。早先在这里传 created_at 直接报 not_found，
      // 因为 +record-create 对未知字段是整条拒绝，不是忽略。要加就加开始时间。
      start_at: encDatetime(new Date()),
      // 截止/定时：schema 里这两个是 core=true（必填）。给一个可用的默认排期 ——
      // 生产完当天 20:00 发。人可以在日历里改；不给默认值建记录会被服务端拒。
      due_at: encDatetime(scheduleAt(20, 0)),
      scheduled_at: encDatetime(scheduleAt(20, 0)),
    };

    try {
      await create('content_calendar', fields);
      created++;
    } catch (e) {
      log.warn(`建发布任务失败 ${idem}：${e.message}`);
    }
  }
  return created;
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

        // 内容生产完 ≠ 流程结束。原来断在这一步：发布日历永远是空的，
        // publish-check 每小时扫一遍也扫不到任何东西，等于发布环节根本没接上。
        // 这里给每个平台版本建一条「待发布」任务，publish-check 才有时可扫。
        const scheduled = await scheduleCalendar(versions, r.master, t, log);

        log.info(
          `自动生产完成 ${tid}：母版=${r.master ? r.master.content_id || 'ok' : '无'} ` +
            `平台版本=${versions.length} 建发布任务=${scheduled}`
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
