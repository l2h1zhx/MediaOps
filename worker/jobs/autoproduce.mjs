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
import { execFileSync } from 'node:child_process';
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

/**
 * 每日发布上限（2026-12-14 用户定：暂定 2~3 条）——生产侧节流阀。
 * 为什么必须有：闸门放开后一天能过十几条，全排到今晚 20:00 = 一次点 17 次发布，
 * 也远超账号正常节奏。取 3：宁可少产不积压，剩余选题排队（已通过状态），明天继续。
 */
const MAX_PUBLISH_PER_DAY = Number(process.env.MEDIAOPS_DAILY_PUBLISH || 3);

/**
 * 排期错峰（学麦田 stagger 的时间槽思路，用在排期侧）：
 * 当天第 1 条 20:00、第 2 条 20:15、第 3 条 20:30 —— 基于日历里当天
 * 已排的任务数顺延。发布侧的 publish-service.staggeredAt 是「发布动作」错峰
 * （防同 IP 同时操作多账号），这里是「排期时刻」错峰（防一晚全堆同刻），
 * 两层各管各的。
 */
async function scheduledSlotForToday() {
  const { list, F, where } = await import('../../adapters/feishu/records.mjs');
  const todayPrefix = new Date().toISOString().slice(0, 10);
  const cal = await list('content_calendar', {
    filter: where(F.eq('status', encSelect('待发布'))),
    all: true,
  }).catch(() => []);
  const todayCount = cal.filter((c) => String(c.scheduled_at || '').slice(0, 10) === todayPrefix).length;
  const slot = new Date();
  slot.setHours(20, Math.min(todayCount * 15, 120), 0, 0);
  // 超过 8 个槽（22:00）顺延到明天 20:00 —— 让「每日上限」自然兜底，
  // 而不是排到深夜没人看。
  if (todayCount >= MAX_PUBLISH_PER_DAY + 5) {
    slot.setDate(slot.getDate() + 1);
    slot.setHours(20, 0, 0, 0);
  }
  return slot;
}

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
 * 封面灰区仲裁：对本选题的全部版本（母版 + 平台版本）做一次批量判定。
 *
 * 只处理规则判成「大字型兜底」的条目 —— 其余模板是正则强信号，AI 不许碰。
 * 升级结果写 contents.cover_template，card-set 渲染时读（只升不降守卫在那边）。
 * fail-open：AI 失败/超时/返回不合规 → 不写任何东西，维持大字型。
 */
async function arbitrateCover(ai, versions, master, log) {
  try {
    const { pickCoverTemplate, arbitrateStatement } = await import('../../services/card/cover-template.mjs');
    const items = [];
    const all = [...(master ? [master] : []), ...versions];
    for (const v of all) {
      const c = v.content || v;
      const title = String(c.platform_title || c.content_title || '');
      const body = String(c.platform_body || '');
      if (!title) continue;
      if (pickCoverTemplate({ title, body }).template.id === 'statement') {
        // recordId 在顶层（generateForTopic 返回 {recordId, content}），不在 content 里
        items.push({ contentId: c.content_id, title, body, recordId: v.recordId || c._record_id });
      }
    }
    if (!items.length) return;

    const upgraded = await arbitrateStatement(ai, items);
    const hit = Object.keys(upgraded).length;
    if (!hit) {
      log.info(`封面仲裁：${items.length} 条灰区，AI 维持大字型（或不可用）`);
      return;
    }
    for (const [contentId, dec] of Object.entries(upgraded)) {
      const rec = items.find((x) => x.contentId === contentId);
      if (!rec || !rec.recordId) continue;
      await update('contents', rec.recordId, { cover_template: dec.template });
      log.info(`封面仲裁升级 ${contentId} → ${dec.template}：${dec.reason}`);
    }
  } catch (e) {
    // fail-open：仲裁失败绝不阻断生产
    log.warn(`封面仲裁失败（维持大字型，不阻断）：${String(e.message).slice(0, 80)}`);
  }
}

/**
 * 给已生产好的内容建发布日历任务。
 *
 * 为什么必须有这一步：内容生产完只写进「内容资产库」，而 publish-check 扫的是
 * 「发布日历」。两边不搭桥的话，发布日历永远 0 条、publish-check 每轮都是
 * 「没有到期待发布任务」，最后一个环节形同虚设。
 *
 * 幂等：用「内容编号 + 平台」拼幂等键，同一份内容重复跑不会建出两条任务。
 *
 * 状态（2026-12-14 用户定案「人工只做发布」）：
 *   内容审核取消——生成后直接待发布，不再停「待审核」等人改状态。
 *   日历任务建出来就是 `待发布`，同时把 contents.review_status 提到 `通过`，
 *   下一轮 publish-check 就能准备。人只在最后发布时过一遍内容再点发布按钮。
 *
 * @returns {Promise<number>} 新建任务数
 */
async function scheduleCalendar(versions, master, topic, log) {
  if (!versions.length) return 0;

  let existingKeys = new Set();
  let pendingToday = 0;
  try {
    const rows = await list('content_calendar', { all: true });
    existingKeys = new Set(rows.map((r) => String(r.idempotency_key || '')).filter(Boolean));
    // 每日发布节流（2026-12-14 用户定 2~3 条/天）：当天「待发布」已满额就不再建任务，
    // 内容留着（review_status=通过），明天 autoproduce 再排 —— 细水长流不积压。
    const today = new Date().toISOString().slice(0, 10);
    pendingToday = rows.filter((r) => {
      const st = Array.isArray(r.status) ? r.status[0] : r.status;
      return st === '待发布' && String(r.scheduled_at || '').slice(0, 10) >= today;
    }).length;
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

    // 每日上限检查（在生产动作之前拦，省掉一次白做的配图）
    if (pendingToday >= MAX_PUBLISH_PER_DAY) {
      log.info(`今日已排 ${pendingToday}/${MAX_PUBLISH_PER_DAY} 条，${idem} 排队明天再排（内容已是「通过」状态）`);
      continue;
    }

    const slot = await scheduledSlotForToday();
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
      // 2026-12-14 起内容审核全自动：直接进发布队列，不等人改状态。
      status: encSelect('待发布'),
      priority: encSelect(
        Array.isArray(topic.priority) ? topic.priority[0] : topic.priority || '中'
      ),
      // 注意：日历表**没有 created_at 字段**（只有 开始时间/截止时间/定时时间/
      // 实际发布时间/审核通过时间）。早先在这里传 created_at 直接报 not_found，
      // 因为 +record-create 对未知字段是整条拒绝，不是忽略。要加就加开始时间。
      start_at: encDatetime(new Date()),
      // 截止/定时：schema 里这两个是 core=true（必填）。给一个可用的默认排期 ——
      // 错峰：当天第 1 条 20:00、第 2 条 20:15…（排期槽位见 scheduledSlotForToday）。
      // 人可以在日历里改；不给默认值建记录会被服务端拒。
      due_at: encDatetime(slot),
      scheduled_at: encDatetime(slot),
    };
    pendingToday++;   // 本轮内也要计数，同轮建多条不会都拿到同一个槽

    try {
      // 自动配图（2026-12-14 补齐全链路缺口）：内容生成后立刻出图+上传飞书，
      // 否则发布时小红书图文没有配图。复用 CLI（card-set.mjs --png --write），
      // 不重写渲染/上传逻辑。失败不阻断建任务——配图可以事后补，发布任务不能丢。
      // 设 MEDIAOPS_SKIP_CARDS=1 可跳过（本地调试省时间）。
      if (process.env.MEDIAOPS_SKIP_CARDS !== '1') {
        try {
          const CARD_SET = path.join(ROOT, 'scripts', 'card-set.mjs');
          // 画幅默认 universal（2026-12-14）：9:16 满幅 + 内容压在 3:4 安全区，
          // 一份设计两用 —— 抖音直接用 9:16，小红书裁掉上下 240px 即得 3:4。
          // 裁切版落在 png/3x4/ 子目录，不进 image_file_tokens（否则同图发两遍）。
          const out = execFileSync(process.execPath, ['--no-warnings', CARD_SET, contentId, '--size', 'universal', '--png', '--write'], {
            cwd: ROOT, encoding: 'utf8', timeout: 180_000, stdio: ['ignore', 'pipe', 'pipe'],
          });
          log.info(`自动配图完成 ${contentId}：${(out.match(/已上传云空间「MediaOps 配图」(\d+) 张/) || [])[1] || '?'} 张`);

          // 底图封面（2026-12-14）：按内容类型决定要不要走「AI 底图 + 叠字」。
          //
          // 为什么不是所有稿子都生图（实测依据）：
          //   14 条内容里只有 2 条真的需要底图，其余是数字型/截图型/大字型 ——
          //   强行生图会得到「笔记本+咖啡」这种和内容无关的通用办公桌，
          //   反而比纯文字卡差。所以这里先问模板决策，需要才生。
          //
          // 全链路失败不阻断：底图是加分项，文字卡已经能发。
          if (process.env.MEDIAOPS_SKIP_PHOTO_COVER !== '1') {
            try {
              const { pickCoverTemplate, applyArbitration } = await import('../../services/card/cover-template.mjs');
              const { list: listRec, F, where } = await import('../../adapters/feishu/records.mjs');
              const rows = await listRec('contents', { filter: where(F.eq('content_id', contentId)), all: true });
              const c = rows[0];
              // 生图判断也要吃仲裁结果：statement 被升级成 emotion/scene/conflict
              // 后 needPhoto 变 true —— 否则仲裁升了级、图却没生，两边脱节。
              const wantPhoto = c && applyArbitration(
                pickCoverTemplate({
                  title: String(c.platform_title || c.content_title || ''),
                  body: String(c.platform_body || ''),
                }),
                c.cover_template
              ).needPhoto;
              if (wantPhoto) {
                const IMAGE = path.join(ROOT, 'scripts', 'image.mjs');
                const bt = execFileSync(process.execPath, ['--no-warnings', IMAGE, '--cover', contentId, '--auto', '--crop'], {
                  cwd: ROOT, encoding: 'utf8', timeout: 300_000, stdio: ['ignore', 'pipe', 'pipe'],
                });
                const bg = (bt.match(/本地底图：(.+\.(?:png|jpg))/) || [])[1];
                if (bg) {
                  const OVERLAY = path.join(ROOT, 'scripts', 'overlay.mjs');
                  execFileSync(process.execPath, ['--no-warnings', OVERLAY, '--content', contentId, '--bg', bg], {
                    cwd: ROOT, encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe'],
                  });
                  log.info(`底图封面完成 ${contentId}（该内容类型需要真实场景）`);
                }
              } else {
                log.info(`跳过底图封面 ${contentId}：${(c && c.platform_title || '').slice(0, 20)} 不需要 AI 底图`);
              }
            } catch (e) {
              log.warn(`底图封面失败 ${contentId}（文字卡已可用，不阻断）：${String(e.stderr || e.message).slice(0, 100)}`);
            }
          }
        } catch (e) {
          log.warn(`自动配图失败 ${contentId}（不阻断发布排期）：${String(e.stderr || e.message).slice(0, 120)}`);
        }
      }

      await create('content_calendar', fields);
      // 内容审核取消：审核状态直接提到「通过」，与日历待发布对齐。
      // （原 review-sync job 已退役：它推进的「待审核→待发布」中间态在新流程里不再产生）
      const contentRid = v.recordId || v._record_id;
      if (contentRid) {
        try {
          await update('contents', contentRid, { review_status: encSelect('通过') });
        } catch (e) {
          log.warn(`内容审核状态同步失败 ${contentId}：${e.message}`);
        }
      }
      created++;
    } catch (e) {
      log.warn(`建发布任务失败 ${idem}：${e.message}`);
    }
  }
  return created;
}

export default {
  name: 'autoproduce',  // 每 10 分钟。比 topic-sync（5 分钟）慢，保证它先完成 决策→已通过 的同步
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

        // 灰区批量仲裁（2026-12-14）：规则判成「大字型兜底」的条目是灰区 ——
        // 它的意思是「规则没看出来」，不是「确定没图可生」。对本选题全部版本
        // 1 次 AI 调用批量仲裁，升级结果写 contents.cover_template，
        // card-set 渲染时读它（只升不降守卫在 card-set 侧）。
        // fail-open：AI 挂了什么都不写，维持大字型，不阻断。
        await arbitrateCover(svc.ai, versions, r.master, log);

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
