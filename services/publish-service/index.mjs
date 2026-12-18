/**
 * 发布服务（P5 编排层）
 *
 * 调 services/publisher 原生 CDP 底座做发布执行（Chrome 自动化），本模块只做编排：
 *   1. 从飞书 content_calendar 找「待发布」且到期的任务
 *   2. 从 contents 表取该任务关联的平台版本内容
 *   3. 生成工程目录（封面图等）+ publish.json
 *   4. 调 services/publisher 执行发布（真实 Chrome）
 *   5. 发布结果写回飞书 publish_records + content_calendar
 *
 * 对外接口：
 *   findDueTasks()              日历里「待发布」且 scheduled_at 已到的任务
 *   findGoTasks()               日历里「去发布」的任务（人在表格里发令，允许提前/过期）
 *   prepareProject(task)        生成工程目录 + publish.json（不碰 Chrome）
 *   publishTask(task, {dryRun}) 执行发布（dryRun 只验证编排，不碰 Chrome）
 *   goTask(task)                「去发布」一条任务：真实准备 + 写回（失败推日历「失败」）
 *   syncResult(task, result)    发布结果写回飞书
 *
 * 说明：
 *   - publish.json 由本模块直接生成（与 services/publisher/core/project.mjs 校验同一份规格），
 *     不依赖任何第三方发布助手插件
 *   - dryRun=true 时只走完编排逻辑，最后一步打日志不调 Chrome，用于验证
 *   - 真实执行（dryRun=false）一律按「立即发布」填表（publish.json.schedule=null）：
 *     人就在浏览器前点发布，不把定时开关设成未来时间，也不会被过期排期卡在校验上
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { list, get, update, create, upsertByKey, F, where, encSelect, encNumber, encDatetime, fmtDateTime, fmtDate, parseDatetime } from '../../adapters/feishu/records.mjs';
import { platformCN, platformKey } from '../../adapters/feishu/labels.mjs';
import { loadMatrix, staggeredAt, stepFor } from './stagger.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// lark-cli 路径：飞书云盘图片下载要走 OAuth 身份，不能裸 fetch
const LARK = process.env.LARK_CLI
  || path.join(process.env.HOME || '', '.workbuddy/binaries/node/cli-connector-packages/bin/lark-cli');
const PUBLISH_DIR = path.join(ROOT, 'local', 'publish');

/** 日历里代表「待发布」的状态（content_calendar.status 可选值，需含此状态） */
const READY = '待发布';

/**
 * 日历里「去发布」= 表驱动的发布开关。
 *
 * 流到这里的路径：内容生产完建日历任务 → 状态「待发布」→ 到点 publish-check 只做 dry-run 准备
 * → 人在飞书里把状态改成「去发布」→ dispatch 看到后真实执行（起浏览器、填表单、停在提交前）
 * → 结果写 publish_records（等待人工确认）；链接回读成功后日历推「已完成」。
 * 程序仍**不点**平台的发布按钮，最后一步永远由人在浏览器里点。
 */
const GO = '去发布';

/**
 * 每轮最多准备几条。
 *
 * 为什么要有：prepareProject 每条都要下封面图 + 生成工程目录 + publish.json，
 * 实测 17 条跑 147 秒。若某天积压 50 条过期任务，单轮就会顶到 job 超时
 * （publish-check maxAttempts=2，重试等于再跑一遍，雪上加霜）。
 * 每轮 5 条 × 每小时 1 轮，一天能消化 120 条，远大于实际产出速度。
 */
const MAX_PREPARE_PER_RUN = Number(process.env.MEDIAOPS_MAX_PREPARE_PER_RUN) || 5;

/**
 * 超过这个天数还不准备的，一律跳过（只记日志，不改状态）。
 *
 * 为什么用「跳过」而不是写一个「逾期」状态：
 *   ① 日历状态只有 待发布/去发布/已完成/放弃/失败 五个，逾期不是状态——
 *      再加一个会让状态机重新长出分支，跟「极简」相悖；
 *   ② 逾期识别是 scan-calendar 的职责（它每 15 分钟报 overdue），这里再写一遍
 *      就是两套判据，容易不一致。
 * 跳过是最后一道闸：宁可让人在日历里看到「一直待发布」，也不要机器默默
 * 把一周前的旧稿当成新稿发出去。
 */
const STALE_DAYS = Number(process.env.MEDIAOPS_STALE_PREPARE_DAYS) || 7;

/**
 * 「准备中」认领记录的有效期（分钟）。
 *
 * goTask 执行前先写一条 publish_status=准备中 占住防重闸；正常跑完会被
 * syncResult 改成等待人工确认/失败。若留下「准备中」说明上一轮超时或进程崩了 ——
 * 宽限期内不再起第二个浏览器（前一次的孤儿进程可能还在操作同一份登录态），
 * 超过宽限期才放行重试。
 *
 * 要大于 dispatch 的单任务超时（consumer 的 taskTimeoutSeconds = config.worker
 * .lock_timeout_seconds，默认 600 秒 = 10 分钟）；45 分钟留足视频上传/转码的余量。
 */
const INFLIGHT_MIN = 45;

/** config.publish.disabled 里停用的平台（每次现读，配置向导改完即时生效） */
function disabledPlatforms() {
  try {
    const c = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'config.json'), 'utf8'));
    return (c?.publish?.disabled || []).map((x) => platformKey(x));
  } catch { return []; }
}

/**
 * 平台显示名（与 contents 表 platform 一致）
 *
 * 只列**真正能发布**的平台：`services/publisher/platforms/` 下有适配器的 5 个
 * （与 config.publish.platforms、services/publisher/platforms/index.mjs 的 NATIVE_IDS 一致）。
 *
 * 2026-12-14 删掉了 wechat-mp / youtube / x / instagram / threads / zsz 六个：
 * 它们从来没写过适配器，留着只会让人以为这些平台支持发布。
 *
 * 新增平台要三步同时做：① 这里加条目 ② platforms/<id>.mjs 写适配器
 * ③ config.publish.platforms 加 id。缺一步就会静默失败。
 */
const PLATFORM_SECTION = {
  bilibili: 'B站',
  xhs: '小红书',
  douyin: '抖音',
  channels: '视频号',
  kuaishou: '快手',
};

/**
 * 封面文件名是麦田（发布助手）硬约定的：只扫这三个名字，少一个就当没有封面。
 * 平台 → 用哪个比例；比例 → 文件名。
 */
const COVER_RATIO = {
  xhs: '3x4',
  // 抖音图文首图即封面，用 9:16 而不是 3x4。
  //
  // 早先写 '3x4' 是因为它复用了「视频封面弹窗的竖版页签」——那是视频通道的事。
  // 图文通道没有封面弹窗，首图就是封面，而抖音图文的信息流容器是 9:16，
  // 3:4 的图进去上下会被裁掉，标题常常正好被裁掉一半。
  douyin: '9x16',
  bilibili: '4x3',
  channels: '4x3',
  kuaishou: '4x3',
};
const COVER_NAMES = {
  '3x4': 'cover-3x4.png',
  '9x16': 'cover-9x16.png',
  '4x3': 'cover-4x3.png',
  '16x9': 'cover-16x9.jpg',
};
/** 宽高比目标值，用来判断封面比例是否对得上 */
const COVER_TARGET = {
  'cover-3x4.png': 3 / 4,
  'cover-9x16.png': 9 / 16,
  'cover-4x3.png': 4 / 3,
  'cover-16x9.jpg': 16 / 9,
};

/**
 * cover_file_token 可以存一套三比例：`3x4:路径, 4x3:路径, 16x9:路径`。
 * 也可以还是老的单路径。命中比例前缀就返回那一条，否则返回 null。
 * 注意别用冒号盲切 —— `local:` 前缀本身带冒号。
 */
function pickCoverRef(token, ratio) {
  const s = String(token || '');
  if (!/(^|,)\s*(3x4|9x16|4x3|16x9)\s*:/.test(s)) return null;
  const map = {};
  for (const part of s.split(',')) {
    const m = /^\s*(3x4|9x16|4x3|16x9)\s*:\s*(.+)$/.exec(part);
    if (m) map[m[1]] = m[2].trim();
  }
  return map[ratio] || null;
}

/** 字节像不像 HTML（登录页兜底判断；不能只看后缀，后缀是 .png 也可能是 HTML） */
function looksLikeHtml(buf) {
  if (!buf || buf.length < 8) return false;
  const head = buf.slice(0, 200).toString('utf8').toLowerCase();
  return head.indexOf('<!doctype html') >= 0 || head.indexOf('<html') >= 0;
}

/** 字节像不像图片（看魔数，不信后缀 —— 智谱返回 JPEG 却写 .png 就踩过） */
function looksLikeImage(buf) {
  if (!buf || buf.length < 12) return false;
  const b = buf;
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return true;  // PNG
  if (b[0] === 0xff && b[1] === 0xd8) return true;                                     // JPEG
  if (b.slice(0, 4).toString('ascii') === 'RIFF' &&
      b.slice(8, 12).toString('ascii') === 'WEBP') return true;                        // WebP
  if (b.slice(0, 3).toString('ascii') === 'GIF') return true;                          // GIF
  return false;
}

/**
 * 用飞书 file_token 取真实图片字节。
 *
 * 为什么必须有这条路：cover_file_token 早先存的是「组织内可阅读」页面链接，
 * 机器 fetch 回来是一整页登录 HTML（HTTP 200，看着像成功）。存 token 才是正解，
 * lark drive download 走的是应用/OAuth 鉴权，不依赖浏览器登录态。
 */
function downloadByFileToken(token, outPath) {
  try {
    // ⚠️ 参数是 --output + --overwrite（不是 --out；写错会静默不产出文件）
    execFileSync(LARK, ['drive', '+download', '--file-token', String(token),
      '--output', outPath, '--overwrite', '--format', 'json'], { stdio: 'pipe' });
    if (!fs.existsSync(outPath)) return { ok: false, hint: `飞书下载未产出文件（token=${token}）` };
    const buf = fs.readFileSync(outPath);
    if (!looksLikeImage(buf)) {
      // 留在盘上会一路传到平台，必须删掉并明确报错
      try { fs.unlinkSync(outPath); } catch { /* ignore */ }
      return {
        ok: false,
        hint: `飞书 token ${token} 下载到的不是图片（${buf.length} 字节）：` +
          (looksLikeHtml(buf) ? '内容是 HTML（多半是鉴权失败页）' : '魔数不匹配'),
      };
    }
    return { ok: true, path: outPath };
  } catch (e) {
    const msg = String(e.stderr || e.message || '').slice(0, 200);
    return { ok: false, hint: `飞书下载失败（token=${token}）：${msg}` };
  }
}

export class PublishService {
  // ---------- 查询 ----------

  /**
   * 日历里 status=待发布 且 scheduled_at 已到（或 15 分钟内到期）的任务。
   *
   * 三重闸门（2026-12-14 加后两道）：
   *   ① 到期判据：scheduled_at <= now + 15min（提前 15 分钟准备，上传要时间）
   *   ② 超期跳过：scheduled_at 早于 STALE_DAYS 天的不准备，原因见 STALE_DAYS 注释
   *   ③ 轮次上限：最多 MAX_PREPARE_PER_RUN 条，按定时时间升序取最早的，防止单轮超时
   *
   * @returns {Promise<Array>} 日历记录，按 scheduled_at 升序
   */
  async findDueTasks() {
    const rows = await list('content_calendar', {
      filter: where(F.eq('status', encSelect(READY))),
      all: true,
    });
    const now = Date.now();
    const due = [];
    let skippedStale = 0;
    const disabled = disabledPlatforms();
    for (const r of rows) {
      const sched = parseDatetime(r.scheduled_at);
      if (!sched) continue;
      // ① 提前 15 分钟开始准备（上传需要时间）
      if (sched.getTime() > now + 15 * 60_000) continue;
      // ② 超期太久的不准备：一周前的稿子现在才发，标题/数据多半已经过时
      if (now - sched.getTime() > STALE_DAYS * 86400_000) {
        skippedStale += 1;
        continue;
      }
      // 平台停用（config.publish.disabled）→ 不准备，任务留在日历里等人处理
      if (disabled.includes(platformKey(pickSelect(r.platform)))) continue;
      due.push({ rec: r, at: sched.getTime() });
    }
    // ③ 按定时时间升序 —— 最该发的先发，超出上限的留到下一轮
    due.sort((a, b) => a.at - b.at);
    const picked = due.slice(0, MAX_PREPARE_PER_RUN);
    if (skippedStale) {
      console.log(`[publish] ${skippedStale} 条逾期超过 ${STALE_DAYS} 天，跳过不准备（请在日历里处理或改期）`);
    }
    if (due.length > picked.length) {
      console.log(`[publish] 到期 ${due.length} 条，本轮只准备最早的 ${picked.length} 条（上限 ${MAX_PREPARE_PER_RUN}），其余下轮继续`);
    }
    return picked.map((d) => d.rec);
  }

  /**
   * 日历里 status=去发布 的任务 —— 人在表格里把状态改成「去发布」= 明确授权
   * 现在真实执行（起浏览器、填表、停在提交前）。
   *
   * 与 findDueTasks 的区别（刻意不加的闸门）：
   *   · **不看到期时间**：人改状态就是「现在去」，提前或过期都照样执行；
   *     过期任务的 schedule 在真实执行时会置 null 走立即发布（见 realSchedule）。
   *   · **不设 STALE_DAYS 跳过**：状态是人的明确指令，机器不该替他否决。
   *   · **不限条数**：一个「去发布」= 一次要弹浏览器让人点；一次执行多条会把
   *     多个平台页面堆在一起，人分不清哪条是哪个。dispatch 每轮只取最早的 1 条。
   *
   * 平台停用仍然过滤（config.publish.disabled）—— 停用平台的适配器本身就不该跑。
   *
   * @returns {Promise<Array>} 日历记录，按 scheduled_at 升序（空时间排最后）
   */
  async findGoTasks() {
    const rows = await list('content_calendar', {
      filter: where(F.eq('status', encSelect(GO))),
      all: true,
    });
    const disabled = disabledPlatforms();
    const go = [];
    for (const r of rows) {
      if (disabled.includes(platformKey(pickSelect(r.platform)))) continue;
      const sched = parseDatetime(r.scheduled_at);
      go.push({ rec: r, at: sched ? sched.getTime() : Number.MAX_SAFE_INTEGER });
    }
    go.sort((a, b) => a.at - b.at);
    return go.map((d) => d.rec);
  }

  /** 按 content_id 取内容（平台版本或母版） */
  async getContent(contentId) {
    const rows = await list('contents', {
      filter: where(F.eq('content_id', contentId)),
      limit: 1,
    });
    return rows[0] || null;
  }

  // ---------- 生成工程目录 ----------

  /**
   * 为一条日历任务生成工程目录 + publish.json（不碰 Chrome）。
   * 每次编排都重新生成 publish.json（保留手动加的 skip），避免内容更新后还是旧数据。
   * @param {object} task content_calendar 记录
   * @param {{real?: boolean}} [opts] real=true 表示马上要真实执行（见 realSchedule）
   * @returns {Promise<{dir, publishJson, coverInfo, contentId, schedule}>}
   */
  async prepareProject(task, opts = {}) {
    const taskId = task.task_id || task._record_id;
    const platform = platformKey(pickSelect(task.platform));
    const content = await this.getContent(task.content_id);
    if (!content) throw new Error(`日历任务 ${taskId} 关联的 contents 记录不存在：${task.content_id}`);
    const section = PLATFORM_SECTION[platform];
    // 不在 PLATFORM_SECTION = 没有适配器 = 发不了。原来的 wechat-mp 特判
    // 已被这行统一覆盖（公众号没适配器，跟其他未支持平台同等对待）。
    if (!section) throw new Error(`不支持的平台：${platform}（当前只支持 小红书/抖音/B站/视频号/快手）`);
    if (disabledPlatforms().includes(platform)) throw new Error(`平台已停用：${platform}（config.publish.disabled，可在 npm run config 菜单 3 启用）`);

    const dir = path.join(PUBLISH_DIR, safeId(taskId));
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(path.join(dir, '封面'), { recursive: true });

    // 1) 封面图：contents.cover_file_token 可能是 URL / data URL / token
    //    发布前需真实图，URL 先下载到本地；token 提示用户放图
    const coverRef = content.cover_file_token || '';
    const coverInfo = await this._resolveCover(coverRef, dir, platform);
    if (coverInfo.ratioWarn) console.log('⚠️  ' + coverInfo.ratioWarn);

    // 2) 生成 publish.json（规格校验在 services/publisher/core/project.mjs，与执行层同一份）
    //    账号矩阵错峰：**同日所有任务**一起参与排队分槽，而不是给自己加固定偏移。
    //    老实现（只给本任务加 stagger 分钟）在同组两个账号会算出同一个时间，
    //    20:00 双双变 20:15，还是撞在一起 —— 等于没做错峰。
    const sched = await this._resolvedSchedule(task);
    task._stagger_shifted = sched.shifted;
    task._stagger_step = sched.step;
    const planned = sched.at ? fmtDateTime(sched.at) : null;
    // 真实执行（「去发布」/ CLI 直接发）一律立即发布，不把排期写进 publish.json ——
    // 人就在浏览器前点按钮，填一个未来的定时时间既不符合语义，还会撞上
    // publisher 的排期校验（必须晚于现在 2 小时以上），排期稍早一点就整批失败。
    const schedule = opts.real ? realSchedule() : planned;
    const publishJson = this._writePublishJson(dir, content, platform, schedule);

    return {
      dir, publishJson, coverInfo,
      contentId: task.content_id,
      // schedule.changed = 错峰真的改动了时间（调用方据此决定要不要回写日历）
      schedule: sched.at
        ? { at: sched.at, shifted: sched.shifted, step: sched.step, changed: sched.shifted > 0 }
        : null,
    };
  }

  /**
   * 算出这条任务**实际**该在什么时候发（含错峰顺延）。
   *
   * 取同一天（按基准定时日期）的全部日历任务作为兄弟节点，一起分槽：
   * 同组/同日多个账号不会同时动手。日期窗口用「当天 00:00 ~ 次日 00:00」，
   * 跨零点的顺延允许落到次日（极端情况，不影响判定）。
   *
   * @param {object} task 日历记录
   * @returns {Promise<{at: Date|null, shifted: number, step: number}>}
   */
  async _resolvedSchedule(task) {
    const base = parseDatetime(task.scheduled_at);
    if (!base) return { at: null, shifted: 0, step: 0 };

    const dayStart = new Date(base);
    dayStart.setHours(0, 0, 0, 0);
    const dayEnd = new Date(dayStart.getTime() + 24 * 3600_000);

    // 取同日任务。查不到（网络/权限）不能阻断发布：退化为「只有自己」，
    // 也就是不顺延，跟改造前的行为一致，而不是直接抛错。
    let siblings = [];
    try {
      const rows = await list('content_calendar', { all: true });
      siblings = rows.filter((r) => {
        const d = parseDatetime(r.scheduled_at);
        return d && d >= dayStart && d < dayEnd;
      });
    } catch {
      siblings = [];
    }
    if (!siblings.length) siblings = [task];

    const matrix = loadMatrix(ROOT);
    const r = staggeredAt(task, siblings, matrix);
    if (!r.at) return { at: base, shifted: 0, step: stepFor(task.account_id, matrix) };
    return r;
  }

  /**
   * 生成 publish.json（唯一生成器，规格见 services/publisher/core/project.mjs）。
   *
   * 每次编排都从 contents 现算并覆盖写：内容改过之后工程目录里不能还是旧数据。
   * 唯一保留的是各平台手动加的 `skip`（「这条平台已经发过了」），属于人的决定，不随重算丢失。
   *
   * 封面：扫 封面/ 里真实存在的文件（cover-3x4.png / cover-4x3.png / cover-16x9.jpg / cover-9x16.png），
   * 平台 `covers` 只列该平台会用到的比例 —— 引擎的 ctx.cover(k) 要求「平台列了 k 且全局有这张图」。
   */
  _writePublishJson(dir, content, platform, schedule = null) {
    const p = path.join(dir, 'publish.json');
    let old = null;
    try { if (fs.existsSync(p)) old = JSON.parse(fs.readFileSync(p, 'utf8')); } catch { old = null; }

    const title = content.platform_title || content.content_title || '';
    const body = content.platform_body || content.content_title || '';
    const tags = (content.hashtags || []).map(String);

    // 工程目录里真实存在的媒体文件
    const exists = (n) => fs.existsSync(path.join(dir, n));
    const video = ['成片.mp4', 'video.mp4'].find(exists) || null;
    const covers = {};
    for (const [ratio, name] of Object.entries(COVER_NAMES)) {
      if (exists('封面/' + name)) covers[ratio] = '封面/' + name;
    }
    const pick = (...ratios) => ratios.filter((r) => covers[r]);

    const pj = {
      version: 1,
      id: path.basename(dir),
      episode: 0,
      name: title,
      dir,
      ...(video ? { video } : {}),
      ...(Object.keys(covers).length ? { covers } : {}),
      schedule: schedule || null,
      platforms: {},
    };

    // 各平台的字段名与比例要求（视频/图文通道共用一份平台段）
    if (platform === 'bilibili') {
      pj.platforms.bilibili = { covers: pick('4x3'), title, desc: body, tags };
    } else if (platform === 'xhs') {
      pj.platforms.xhs = { covers: pick('3x4'), title, body, topics: tags };
    } else if (platform === 'douyin') {
      pj.platforms.douyin = { covers: pick('4x3', '3x4'), title, body, topics: tags };
    } else if (platform === 'channels') {
      // 视频号短标题必填 6~16 字
      pj.platforms.channels = { covers: pick('4x3', '3x4'), shortTitle: title.slice(0, 16), body, topics: tags };
    } else if (platform === 'kuaishou') {
      pj.platforms.kuaishou = { covers: pick('4x3', '3x4'), title, body, topics: tags };
    }

    // 保留手动加的 skip
    for (const [k, pOld] of Object.entries(old?.platforms || {})) {
      if (pOld && pOld.skip && pj.platforms[k]) pj.platforms[k].skip = pOld.skip;
    }

    fs.writeFileSync(p, JSON.stringify(pj, null, 2) + '\n', 'utf8');
    return pj;
  }

  /** 平台要用哪个比例的封面（麦田按这三个固定文件名扫，写错就是没封面且不报错） */
  _coverNameFor(platform) {
    const ratio = COVER_RATIO[platform] || '3x4';
    return COVER_NAMES[ratio];
  }

  /**
   * 封面引用 → 工程目录里的 cover-3x4.png / cover-4x3.png / cover-16x9.jpg。
   * 文件名必须和麦田的扫描规则逐字一致，否则封面会被静默忽略。
   * @param {string} coverRef local: / data:image / http(s)
   * @param {string} dir 工程目录
   * @param {string} platform 平台 id，决定用哪个比例的文件名
   */
  async _resolveCover(coverRef, dir, platform) {
    if (!coverRef) return { status: 'none', hint: 'contents.cover_file_token 为空，发布前需手动放封面图到 封面/ 目录' };

    const want = COVER_RATIO[platform] || '3x4';
    // 存了整套三比例时，直接取这个平台对应的那张，不需要任何裁切
    const picked = pickCoverRef(coverRef, want);
    if (picked) {
      // 允许写裸路径，也允许写 local:/data:/http 前缀
      coverRef = /^(local:|data:|https?:)/i.test(picked) ? picked : 'local:' + picked;
    }

    const target = path.join(dir, '封面', this._coverNameFor(platform));
    fs.mkdirSync(path.dirname(target), { recursive: true });

    let src = null;
    let buf = null;
    if (coverRef.startsWith('local:')) {
      src = coverRef.slice(6);
      if (!fs.existsSync(src)) return { status: 'local_missing', hint: `本地封面不存在：${src}（重跑 npm run image -- --crop / npm run overlay）` };
    } else if (/^data:image\//i.test(coverRef)) {
      const m = String(coverRef).match(/^data:image\/(\w+);base64,(.+)$/s);
      if (!m) return { status: 'invalid_data_url', hint: 'data URL 格式不正确' };
      buf = Buffer.from(m[2], 'base64');
    } else if (/^https?:\/\//i.test(coverRef)) {
      // 飞书云盘链接必须走 lark-cli 下载（OAuth 鉴权），裸 fetch 只会拿到登录页。
      //
      // ⚠️ 这里原来直接 return need_token 拒绝，理由是「页面链接 fetch 回来是登录 HTML」。
      //    那个理由成立，但结论过时了：链接里的 token（/file/<token>）本身可以直接
      //    `lark drive +download` 拿到真图。实测（2026-12-14）
      //    `--file-token KyiEbHqAZoQVqXx0weMcj5Kunvg` → 784638 字节 PNG 1056×1408。
      //    拒绝的后果是发布强制依赖本地图片：飞书存了不代表能用，本地删了就发不出去，
      //    与「上传飞书、不保留本地」的设计直接矛盾。所以现在改成提取 token 走下载。
      const tokMatch = coverRef.match(/feishu\.cn\/file\/([A-Za-z0-9]+)/i);
      if (tokMatch) {
        const got = downloadByFileToken(tokMatch[1], path.join(dir, '封面', '_tok' + path.extname(target)));
        if (!got.ok) return { status: 'token_failed', hint: got.hint };
        src = got.path;
      } else {
        try {
          const res = await fetch(coverRef);
          if (!res.ok) return { status: 'fetch_failed', hint: `封面下载失败 HTTP ${res.status}` };
          const ct = String(res.headers.get('content-type') || '');
          buf = Buffer.from(await res.arrayBuffer());
          if (!/^image\//i.test(ct) || looksLikeHtml(buf)) {
            return { status: 'not_image', hint: `封面链接返回的不是图片（content-type=${ct || '空'}）` };
          }
        } catch (e) {
          return { status: 'fetch_failed', hint: `封面下载失败：${e.message}` };
        }
      }
    } else {
      // 纯 file_token → 走飞书 drive 下载接口（带 OAuth，无需浏览器登录态）
      const got = downloadByFileToken(coverRef, path.join(dir, '封面', '_tok' + path.extname(target)));
      if (!got.ok) return { status: 'token_failed', hint: got.hint };
      src = got.path;
    }

    const wantExt = path.extname(target).toLowerCase();
    const srcExt = src ? path.extname(src).toLowerCase() : '.png';
    if (srcExt === wantExt) {
      if (src) fs.copyFileSync(src, target);
      else fs.writeFileSync(target, buf);
    } else {
      // 后缀不一致（png 要当 16x9.jpg 用）→ sips 转一次，顺带洗掉元数据
      const tmp = path.join(dir, '封面', '_cover-src' + srcExt);
      if (src) fs.copyFileSync(src, tmp);
      else fs.writeFileSync(tmp, buf);
      try {
        execFileSync('sips', ['-s', 'format', wantExt === '.jpg' ? 'jpeg' : 'png', tmp, '--out', target], { stdio: 'pipe' });
      } catch (e) {
        fs.copyFileSync(tmp, target);
      }
      try { fs.unlinkSync(tmp); } catch (e) { /* 临时文件删不掉不影响出图 */ }
    }

    // token 下载下来的 _tok.* 是中间产物，复制完就删掉。
    // 不删会在 封面/ 里留一张陌生文件，而发布助手按文件名扫封面 ——
    // 多一张来路不明的图只会让人怀疑「到底用的是哪张」。
    if (src && /_tok\.[a-z]+$/i.test(src)) {
      try { fs.unlinkSync(src); } catch { /* ignore */ }
    }

    // 最终门禁：写进 封面/ 的文件必须是真图片。
    //
    // 这条检查是 2026-12-09 的事故换来的：两个封面都是 92KB 的飞书登录页 HTML，
    // 只因为后缀叫 .png 就一路通过，直到 sips 读不出尺寸才露出马脚。
    // 而 sips 读不出尺寸那里是 `catch 忽略` —— 也就是说没有这层门禁，
    // 这张 HTML 会原样被上传到小红书/抖音，发布必然失败还查不出原因。
    try {
      const finalBuf = fs.readFileSync(target);
      if (!looksLikeImage(finalBuf)) {
        try { fs.unlinkSync(target); } catch { /* ignore */ }
        return {
          status: 'bad_cover',
          hint: `封面落盘后不是图片（${finalBuf.length} 字节）：` +
            (looksLikeHtml(finalBuf) ? '内容是 HTML 登录页，说明下载走了未鉴权链接' : '魔数不匹配'),
        };
      }
    } catch (e) {
      return { status: 'bad_cover', hint: `封面落盘校验失败：${e.message}` };
    }

    // 比例不对不会报错，但平台会裁切或压扁，所以这里主动比一次
    let ratioWarn = '';
    try {
      const info = execFileSync('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', target], { encoding: 'utf8' });
      const w = Number((/pixelWidth:\s*(\d+)/.exec(info) || [])[1]);
      const h = Number((/pixelHeight:\s*(\d+)/.exec(info) || [])[1]);
      const want = COVER_TARGET[this._coverNameFor(platform)];
      if (w && h && want) {
        const got = w / h;
        if (Math.abs(got - want) / want > 0.05) {
          ratioWarn = `封面比例 ${w}x${h}（${got.toFixed(2)}）与 ${platform} 需要的 ${want.toFixed(2)} 不符，平台可能裁切`;
        }
      }
    } catch (e) { /* 读不到尺寸就算了，不挡发布 */ }

    return { status: src ? 'local' : (buf ? 'downloaded' : 'none'), path: target, name: path.basename(target), ratioWarn };
  }

  /**
   * 把 contents 里的图片引用下到工程目录 配图/，返回本地路径数组。
   *
   * 图片源可能是三种：飞书云盘链接（要走 lark-cli，需要 OAuth 身份）、
   * 普通 http(s) 链接（裸 fetch 即可）、local: 本地路径。
   * 已存在且非空的直接复用，避免每次发布都重下。
   *
   * @param {object} content contents 记录
   * @param {string} dir 工程目录
   * @returns {Promise<{images:string[], tokens:number}>}
   */
  async _downloadImages(content, dir) {
    const tokens = String(
      (content && (content.image_file_tokens || content.cover_file_token)) || ''
    ).split(',').map((s) => s.trim()).filter(Boolean);
    if (!tokens.length) return { images: [], tokens: 0 };

    const imgDir = path.join(dir, '配图');
    fs.mkdirSync(imgDir, { recursive: true });
    const images = [];
    for (const [ix, ref] of tokens.entries()) {
      const out = path.join(imgDir, `img_${String(ix + 1).padStart(2, '0')}.png`);
      // 复用条件必须含「是不是真图片」——
      // 早先只看文件存在且 size>0，于是一份缓存下来的 HTML 登录页会被永远复用，
      // 每次发布都用它，报错还查不出原因。
      if (fs.existsSync(out) && fs.statSync(out).size > 0 && looksLikeImage(fs.readFileSync(out))) {
        images.push(out);
        continue;
      }
      if (/^https?:\/\//i.test(ref)) {
        const tokMatch = ref.match(/\/file\/([A-Za-z0-9]+)/);
        // 飞书云盘链接必须走 lark-cli 下载（需要 OAuth 身份），不能裸 fetch
        if (tokMatch) {
          try {
            execFileSync(LARK, ['drive', '+download', '--file-token', tokMatch[1], '--output', out, '--overwrite'], { stdio: 'pipe' });
          } catch (e) { /* 下面统一判空 */ }
        } else {
          try {
            const res = await fetch(ref);
            if (res.ok) fs.writeFileSync(out, Buffer.from(await res.arrayBuffer()));
          } catch (e) { /* 下面统一判空 */ }
        }
      } else if (ref.startsWith('local:')) {
        const src = ref.slice(6);
        if (fs.existsSync(src)) fs.copyFileSync(src, out);
      } else {
        try {
          execFileSync(LARK, ['drive', '+download', '--file-token', ref, '--output', out, '--overwrite'], { stdio: 'pipe' });
        } catch (e) { /* 下面统一判空 */ }
      }
      if (!fs.existsSync(out)) continue;
      const buf = fs.readFileSync(out);
      if (!looksLikeImage(buf)) {
        // 不是图片就不能留在 配图/，否则会被当成首图传上去
        try { fs.unlinkSync(out); } catch { /* ignore */ }
        continue;
      }
      images.push(out);
    }
    return { images, tokens: tokens.length };
  }

  /**
   * 小红书图文用 3:4（2026-12-14）。
   *
   * 背景：默认画幅改成 universal 后，出的是 9:16 满幅（内容压在中间 3:4 安全区）。
   * 直接发小红书会变成一张长图，读者要滚动才看完 —— 而内容本来就在 3:4 区内，
   * 裁掉上下 240px 就是完整版式。所以这里就地裁一刀，不依赖人工。
   *
   * 判据：比例 ≥0.72 就认为已经够接近 3:4（含方形/3:4 本身），不动；
   * 只有明显瘦长的（9:16 = 0.5625）才裁。这样对旧内容（已经是 3:4 的）无副作用。
   */
  _fitImagesTo34(images) {
    return images.map((p) => {
      try {
        const info = execFileSync('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', p], { encoding: 'utf8' });
        const w = Number((/pixelWidth:\s*(\d+)/.exec(info) || [])[1]);
        const h = Number((/pixelHeight:\s*(\d+)/.exec(info) || [])[1]);
        if (!w || !h) return p;
        if (w / h >= 0.72) return p;          // 已经是 3:4 左右，不动
        const cropH = Math.round(w * 4 / 3);
        if (cropH > h) return p;              // 图不够高，裁不了
        const out = p.replace(/\.png$/i, '_34.png');
        execFileSync('sips', ['-c', String(cropH), String(w), p, '--out', out], { stdio: 'pipe' });
        return fs.existsSync(out) ? out : p;
      } catch { return p; }                    // 裁失败就用原图，不挡发布
    });
  }

  /**
   * 小红书图文通道。有图就返回结果对象；没图返回 null 让调用方回落视频通道。
   *
   * 图片从 contents.image_file_tokens 取（飞书云盘链接，逗号分隔），
   * 缺链接时退回 cover_file_token 单张。
   *
   * @param {object} prepared prepareProject 的返回
   * @param {object} opts { dryRun }
   * @returns {Promise<object|null>}
   */
  async _tryPublishXhsImage(prepared, opts = {}) {
    const dir = prepared.dir;
    const pj = prepared.publishJson || {};
    const xhs = pj.platforms?.xhs;
    if (!xhs) return null;

    // 拼图源清单：多用图字段，没有就用封面
    const content = await this.getContent(prepared.contentId).catch(() => null);
    const dl = await this._downloadImages(content, dir);
    // 小红书要 3:4：universal 画幅出来的是 9:16，这里裁一刀（内容在安全区内，裁完不丢东西）
    const images = this._fitImagesTo34(dl.images);
    const tokens = dl.tokens;
    if (!tokens) {
      // 没有图 —— 小红书本来就只能发图或视频，交给视频通道
      return null;
    }

    if (!images.length) {
      return {
        taskId: pj.id, stage: 'blocked', dir,
        reason: `小红书图文需要图片，但一张都没下下来（image_file_tokens=${tokens} 条）`,
      };
    }

    if (opts.dryRun) {
      return {
        taskId: pj.id, stage: 'ready', dryRun: true, dir,
        channel: 'xhs-image', images: images.length,
        note: '图文通道校验完成（图片已就位），未碰 Chrome',
      };
    }

    // 图文也走 native 底座（原生 xhs.mjs 有 image 通道，不依赖插件）。
    // 老实现走 ./xhs-image.mjs —— 那是给「插件时代」补的独立驱动，
    // 和 native 是两套 CDP 代码，出问题要修两遍。
    const pj2 = JSON.parse(JSON.stringify(pj));
    pj2.kind = 'image';
    pj2.images = images.map((p) => path.relative(dir, p));
    pj2.platforms = { xhs: { ...pj.platforms.xhs, covers: [], images: pj2.images } };

    // ⚠️ 用 data 传内存对象，**不写回 publish.json**。
    // 早先直接覆盖了文件：那次因为定时已过期、校验失败，工程被永久改成 image 形态，
    // 下次重试还拿着错的 kind 走错通道。工程文件是用户的资产，不能因为一次尝试就被改掉。
    console.log(`[publish] 走小红书图文通道（native）：${images.length} 张图`);
    let r;
    try {
      const { publishProject } = await import('../publisher/index.mjs');
      r = await publishProject(dir, { platforms: ['xhs'], data: pj2 });
    } catch (e) {
      return {
        taskId: pj.id, stage: 'failed', dir, channel: 'xhs-image',
        error: String(e.message || e).slice(0, 800),
        note: '图文通道出错',
      };
    }

    const st = r.states?.xhs;
    return {
      taskId: pj.id,
      stage: r.stage === 'awaiting_user' ? 'awaiting_user' : r.ok ? 'prepared' : 'failed',
      dir, channel: 'xhs-image',
      images: images.length,
      tabId: st?.tabId,
      hubOut: (st?.logs || []).map((l) => `[${l.kind}] ${l.msg}`).join('\n').slice(0, 2000),
      error: r.error || (st?.logs || []).filter((l) => l.kind === 'err').map((l) => l.msg).join('；') || undefined,
      note: r.stage === 'awaiting_user'
        ? '图文已填好（标题/正文/话题/定时），等待人工点发布（不自动确认）'
        : undefined,
    };
  }

  /**
   * 抖音图文通道。有图就返回结果；没图返回 null 让调用方回落视频通道。
   *
   * 与小红书图文的两个关键差别（2026-12-09 实测）：
   *   ① **首图即封面** —— 抖音图文没有独立封面位，「编辑封面」只是重新指定
   *      哪张图当封面。所以封面必须是图片列表的**第一张**，
   *      放在 封面/ 目录里抖音根本不读（douyin.mjs 用 ctx.image() 拿 images[]）。
   *   ② 标题上限 20 字（图文口径），比视频的 30 字紧，超了会被平台截成残句。
   *
   * @param {object} prepared prepareProject 的返回
   * @param {object} opts { dryRun }
   * @returns {Promise<object|null>}
   */
  async _tryPublishDouyinImage(prepared, opts = {}) {
    const dir = prepared.dir;
    const pj = prepared.publishJson || {};
    if (!pj.platforms?.douyin) return null;

    const content = await this.getContent(prepared.contentId).catch(() => null);
    const { images, tokens } = await this._downloadImages(content, dir);
    if (!tokens && !images.length) {
      // 没有图 → 交给视频通道（它自己会报「需要成片」）
      return null;
    }
    if (!images.length) {
      return {
        taskId: pj.id, stage: 'blocked', dir,
        reason: `抖音图文需要图片，但一张都没下下来（image_file_tokens=${tokens} 条）`,
      };
    }

    // 9:16 封面当首图：抖音图文的首图就是读者看到的那张。
    //
    // ⚠️ 去重不能只比路径 —— _downloadImages 会把 cover_file_token 也当配图源下到
    //    配图/img_01.png，与 封面/cover-9x16.png 是**同一个文件的两个副本**（MD5 相同）。
    //    只比 path 时两张都在，结果是「首屏一张封面，第二张又是同一张封面」，
    //    观众一划就发现重复，非常廉价。
    const coverPath = path.join(dir, '封面', this._coverNameFor('douyin'));
    const coverBuf = fs.existsSync(coverPath) ? fs.readFileSync(coverPath) : null;
    const coverOk = coverBuf && looksLikeImage(coverBuf);
    const coverMd5 = coverOk ? crypto.createHash('md5').update(coverBuf).digest('hex') : '';

    let ordered = [];
    for (const p of images) {
      if (coverMd5) {
        let same = false;
        try {
          same = crypto.createHash('md5').update(fs.readFileSync(p)).digest('hex') === coverMd5;
        } catch { same = false; }
        if (same) continue;   // 与封面重复的那份丢掉
      }
      ordered.push(p);
    }
    if (coverOk) ordered = [coverPath].concat(ordered);
    if (!ordered.length) {
      return {
        taskId: pj.id, stage: 'blocked', dir,
        reason: '抖音图文没有可用图片（封面也读不出来）',
      };
    }

    if (opts.dryRun) {
      return {
        taskId: pj.id, stage: 'ready', dryRun: true, dir,
        channel: 'douyin-image', images: ordered.length,
        note: '抖音图文通道校验完成（首图=封面），未碰 Chrome',
      };
    }

    const pj2 = JSON.parse(JSON.stringify(pj));
    pj2.kind = 'image';
    pj2.images = ordered.map((p) => path.relative(dir, p));
    pj2.platforms = { douyin: { ...pj.platforms.douyin, images: pj2.images } };

    console.log(`[publish] 走抖音图文通道（native）：${ordered.length} 张图，首图=封面`);
    let r;
    try {
      const { publishProject } = await import('../publisher/index.mjs');
      r = await publishProject(dir, { platforms: ['douyin'], data: pj2 });
    } catch (e) {
      return {
        taskId: pj.id, stage: 'failed', dir, channel: 'douyin-image',
        error: String(e.message || e).slice(0, 800),
        note: '抖音图文通道出错',
      };
    }

    const st = r.states?.douyin;
    return {
      taskId: pj.id,
      stage: r.stage === 'awaiting_user' ? 'awaiting_user' : r.ok ? 'prepared' : 'failed',
      dir, channel: 'douyin-image',
      images: ordered.length,
      tabId: st?.tabId,
      hubOut: (st?.logs || []).map((l) => `[${l.kind}] ${l.msg}`).join('\n').slice(0, 2000),
      error: r.error || (st?.logs || []).filter((l) => l.kind === 'err').map((l) => l.msg).join('；') || undefined,
      note: r.stage === 'awaiting_user'
        ? '抖音图文已填好（标题/正文/首图），等待人工点发布（不自动确认）'
        : undefined,
    };
  }

  // ---------- 执行发布 ----------
  /**
   * 执行发布。
   * @param {object} task 日历任务
   * @param {object} [opts] { dryRun, only } dryRun 只编排不碰 Chrome
   * @returns {Promise<object>}
   */
  async publishTask(task, opts = {}) {
    const taskId = task.task_id || task._record_id;

    // 防重保险 1（库状态）：已发布/待确认的任务不再重复执行，除非 force
    const real = !opts.dryRun;
    if (!opts.force && real) {
      const existing = await list('publish_records', {
        filter: where(F.eq('task_id', taskId)),
        limit: 1,
      });
      const status = existing[0] ? pickSelect(existing[0].publish_status) : '';
      if (status === '已发布' || status === '等待人工确认') {
        return { taskId, stage: 'skipped', reason: `已存在记录且状态为「${status}」，跳过（加 --force 强制重跑）` };
      }
    }

    const prepared = await this.prepareProject(task, { real });

    // 错峰结果写回日历：否则界面上看到的定时时间还是原来的，
    // 实际 publish.json 里已经顺延，人会对不上号。只在真的变了才写，避免无谓更新。
    // 真实执行按立即发布走，排期已经不影响这一刻的行为，不回写。
    if (!real && prepared.schedule && prepared.schedule.changed && task._record_id) {
      try {
        await update('content_calendar', task._record_id, {
          scheduled_at: encDatetime(prepared.schedule.at),
        });
      } catch { /* 写回失败不阻断发布，publish.json 里的时间仍然是准的 */ }
    }

    if (!prepared.publishJson) throw new Error(`publish.json 未生成：${prepared.dir}`);

    if (opts.dryRun) {
      return {
        taskId,
        stage: 'ready',
        dryRun: true,
        dir: prepared.dir,
        platforms: Object.keys(prepared.publishJson.platforms || {}),
        note: '编排+工程目录就绪，未调 Chrome（dryRun）',
      };
    }

    // 载体分流：小红书 / 抖音图文走独立通道。
    // 插件的 xhs 适配器只有视频通道（url 硬编码 target=video，fillForm 只注入 ctx.video），
    // 图文的正确页面是 target=image —— 走视频页会得到「检测到视频文件无视频流信息」
    // → 「找不到编辑封面」。所以目标是 xhs 时先试图文通道，没图才回落视频。
    //
    // 抖音同理且更容易踩：图文通道是 default-tab=3（accept image/*），
    // 视频通道是 default-tab=1。走错了不是报错，而是把图片塞进视频上传框，
    // 卡在「上传过程中」3 分钟后超时 —— 看着像网络问题。
    if (!opts.only || opts.only === 'xhs') {
      const routed = await this._tryPublishXhsImage(prepared, opts);
      if (routed) return routed;
    }
    if (!opts.only || opts.only === 'douyin') {
      const routed = await this._tryPublishDouyinImage(prepared, opts);
      if (routed) return routed;
    }

    // 真实发布前置检查：视频平台必须有成片，否则校验必失败且易误发空内容。
    // 不自动造黑屏假视频——那是欺骗用户和平台，明确告知缺什么让用户补。
    const videoPlatforms = ['douyin', 'bilibili', 'channels', 'xhs', 'kuaishou'];
    const targetPlatforms = opts.only ? [opts.only] : Object.keys(prepared.publishJson.platforms || {});
    const needVideo = targetPlatforms.find((p) => videoPlatforms.includes(p));
    // 快手也 ∈ videoPlatforms，但上面的 xhs 图文分流命中时已经 return 了，
    // 走到这里说明是视频通道，成片必须有。
    if (needVideo) {
      const fs = await import('node:fs');
      const videoPath = path.join(prepared.dir, '成片.mp4');
      if (!fs.existsSync(videoPath)) {
        return {
          taskId, stage: 'blocked', dir: prepared.dir, platform: needVideo,
          reason: `${needVideo} 发布需要成片：请把成片.mp4 放到 ${prepared.dir}/ 后重试（系统不会自动造占位视频）`,
        };
      }
    }

    // 执行层：所有能发布的平台都走原生底座（services/publisher），不存在插件回落。
    const { NATIVE_IDS } = await import('../publisher/platforms/index.mjs');
    const nativeIds = targetPlatforms.filter((p) => NATIVE_IDS.includes(p));
    if (!nativeIds.length) {
      return {
        taskId, stage: 'blocked', dir: prepared.dir,
        reason: `没有可执行的平台：${targetPlatforms.join('、') || '（空）'}（原生底座支持 ${NATIVE_IDS.join('/')}）`,
      };
    }

    // 前置保险：清掉目标平台的残留标签页。
    // 适配器不会重置页面状态 —— 上次失败的页面（如小红书停在「上传失败」error 态）
    // 会让「编辑封面」按钮永远不出现，发布卡在「找不到编辑封面」。
    let cleanNote = '';
    try {
      const { closeStaleTabs } = await import('./clean-tabs.mjs');
      const c = await closeStaleTabs(nativeIds);
      if (c.closed.length) cleanNote = `已清 ${c.closed.length} 个残留标签`;
      else if (!c.ok) cleanNote = c.reason || '';
    } catch (e) {
      // 清理失败不阻断发布：最坏情况是退回「找不到编辑封面」，也要让它跑出真实报错
      cleanNote = `清理标签出错（忽略）：${e.message}`;
    }
    if (cleanNote) console.log(`[publish] ${cleanNote}`);

    let nativeRes = null;
    try {
      const { publishProject } = await import('../publisher/index.mjs');
      nativeRes = await publishProject(prepared.dir, {
        platforms: nativeIds,
        onChange: (st) => {
          const last = st.logs[st.logs.length - 1];
          if (last) console.log(`  [${st.id}/${st.status}] ${last.msg}`);
        },
      });
    } catch (e) {
      return {
        taskId, stage: 'failed', dir: prepared.dir,
        error: `原生底座出错：${String(e.message || e).slice(0, 800)}`,
        note: '执行层抛错，未完成发布；工程目录已生成，可手动仲裁',
      };
    }

    // 状态机：原生底座说「待你发布」= 表单填好等人点，绝不能标「已发布」。
    // （程序从不点平台的发布按钮，所以这里没有 published。）
    const nativeAwaiting = nativeRes?.stage === 'awaiting_user';
    const nativeLog = nativeRes ? this._nativeLog(nativeRes) : [];
    const failedMsgs = (nativeRes?.failed || [])
      .map((f) => `${f.id}：${(f.logs || []).join('；')}`)
      .join(' | ');
    // invalid = 工程校验不通过（publishProject 在开浏览器前就拦下），按失败处理并把原因带出来
    const nativeFailed = nativeRes?.stage === 'failed' || nativeRes?.stage === 'invalid';
    return {
      taskId,
      stage: nativeFailed ? 'failed' : nativeAwaiting ? 'awaiting_user' : 'prepared',
      dir: prepared.dir,
      channel: `native(${nativeIds.join('/')})`,
      hubOut: nativeLog.join('\n').slice(0, 2000),
      error: nativeFailed ? (failedMsgs || nativeRes?.error || undefined) : undefined,
      cleanNote: cleanNote || undefined,
      note: nativeAwaiting ? '浏览器已填好表单，等待人工点发布（write_uncertain：不自动确认）' : undefined,
    };
  }

  /**
   * 执行一条「去发布」任务（表驱动入口，dispatch 每轮调用）。
   *
   * 与直接 publishTask 的差别都在这里：
   *   1. **认领占位**：真实执行前先 upsert 一条 publish_status=准备中；
   *      publishTask 的防重闸对「准备中」不拦 —— 若上一轮超时/崩溃留下准备中，
   *      正常情况下下次 dispatch 会再起一次浏览器（反复弹窗）。所以进 publishTask
   *      之前先查：准备中且 last_sync_at 在 INFLIGHT_MIN 分钟内 → 跳过（可能还有孤儿
   *      浏览器在操作），给日志说明；超过宽限期才放行重试。
   *   2. **失败落点**：任何非等待人工确认的结局（failed / blocked / no_upload / 抛错）
   *      都把 publish_records 写成失败，并把日历推「失败」—— 否则日历一直停在
   *      「去发布」，dispatch 每 15 分钟重试一次，反复弹浏览器。日历「失败」不是
   *      终态（scan-calendar 仍会提醒），人修好后把状态改回「去发布」再试一次。
   *   3. skipped（已发布/等待确认）不写回，避免把「等待人工确认」刷成「准备中」。
   *
   * @param {object} task 日历记录（status=去发布）
   * @returns {Promise<object>} { taskId, stage, calendar?, ... }
   */
  async goTask(task) {
    const taskId = task.task_id || task._record_id;
    const existing = await list('publish_records', {
      filter: where(F.eq('task_id', taskId)),
      limit: 1,
    });
    const cur = existing[0] || null;
    const curStatus = cur ? pickSelect(cur.publish_status) : '';

    // 等人工点发布 / 已发布 = 上一轮已经准备好，不重复起浏览器。日历若还停「去发布」，
    // 等链接回读成功后 syncLinks 会推「已完成」；这里只提示不动状态。
    if (curStatus === '已发布' || curStatus === '等待人工确认') {
      return { taskId, stage: 'skipped', reason: `已存在记录且状态为「${curStatus}」，不重复起浏览器` };
    }
    // 准备中：上一轮执行中或超时留下 → 宽限期内不重起浏览器
    if (curStatus === '准备中') {
      const at = cur?.last_sync_at ? parseDatetime(cur.last_sync_at) : null;
      const ageMin = at ? (Date.now() - at.getTime()) / 60_000 : Infinity;
      if (ageMin < INFLIGHT_MIN) {
        return {
          taskId, stage: 'inflight',
          reason: `上一轮仍在准备中（${Math.max(1, Math.round(ageMin))} 分钟前），宽限期 ${INFLIGHT_MIN} 分钟内不重复执行`,
        };
      }
    }

    // 端口上跑着无头实例（metrics-check 回采 / 上一轮残留）→ 不能复用它：
    // publishProject 的 ensureChrome 看到端口活着会直接复用，那是无头浏览器，
    // 人根本看不到浏览器、点不了发布。这轮先不动，日历留「去发布」下一轮再试。
    if (await headlessAlive()) {
      return {
        taskId, stage: 'deferred',
        reason: '专用 Chrome 正被无头采集占用，等采集结束下一轮再起浏览器（日历保持「去发布」）',
      };
    }

    // 认领：先写准备中占位，再做真实执行。
    const now = new Date();
    const claim = {
      publish_id: `p_${taskId}`,
      task_id: taskId,
      content_id: task.content_id,
      account_id: task.account_id,
      platform: encSelect(platformCN(platformKey(pickSelect(task.platform)))),
      publish_status: encSelect('准备中'),
      last_sync_at: encDatetime(now),
      error_message: '',
    };
    await upsertByKey('publish_records', 'publish_id', claim);

    let result;
    try {
      result = await this.publishTask(task, { force: true });
    } catch (e) {
      result = {
        taskId, stage: 'failed',
        error: String(e.message || e).slice(0, 800),
        note: '去发布执行抛错',
      };
    }

    if (result.stage === 'skipped') return result;

    // prepared = 浏览器开了但没等到「待你发布」（no_upload：上传框没认成、表单没填成）。
    // 对「去发布」来说这就是失败 —— 归成 failed 才能写失败状态、推日历「失败」。
    if (result.stage === 'prepared') {
      result = {
        ...result,
        stage: 'failed',
        error: result.error || '表单没有填到「待你发布」（上传可能没成功或页面没进到编辑态）',
      };
    }

    await this.syncResult(task, result);

    // 日历落点：等人工确认 → 留在「去发布」（防重闸让下一轮 skipped）；
    // 其它（失败/阻塞/没上传成功）→ 推「失败」，防止每 15 分钟重弹浏览器。
    if (result.stage !== 'awaiting_user' && task._record_id) {
      try {
        await update('content_calendar', task._record_id, { status: encSelect('失败') });
      } catch { /* 日历推进失败不影响已写回的发布记录 */ }
    }
    return result;
  }

  /** native 结果 → 可读日志行（写进 publish_records 的 hubOut 里） */
  _nativeLog(res) {
    const out = [];
    for (const [id, st] of Object.entries(res.states || {})) {
      out.push(`--- ${id} : ${st.status}${st.failed ? '（失败）' : ''}`);
      for (const l of st.logs || []) out.push(`  [${l.kind}] ${l.msg}`);
    }
    return out;
  }

  // ---------- 写回飞书 ----------

  /**
   * 发布结果写回 publish_records + content_calendar。
   * @param {object} task 日历任务
   * @param {object} result publishTask 的返回
   */
  async syncResult(task, result) {
    const taskId = task.task_id || task._record_id;
    const platform = platformKey(pickSelect(task.platform));
    const now = new Date();

    const publishId = `p_${taskId}`;
    const fields = {
      publish_id: publishId,
      task_id: taskId,
      content_id: task.content_id,
      account_id: task.account_id,
      platform: encSelect(platformCN(platform)),
      publish_status: encSelect(
        result.stage === 'published' ? '已发布'
          : result.stage === 'awaiting_user' ? '等待人工确认'
            : result.stage === 'failed' || result.stage === 'blocked' ? '失败' : '准备中'
      ),
      prepared_at: encDatetime(now),
      // 只有真发出去才写发布时间；待人工确认/准备中不写（状态机：不虚构已发布）
      published_at: result.stage === 'published' ? encDatetime(now) : null,
      last_sync_at: encDatetime(now),
      error_message: result.error || result.reason || '',
    };

    // 这里**不写链接**：publishTask 只做到「填好表、停在待你发布」，作品此刻还不存在，
    // 管理页里查不到（硬查只会写一堆空结果）。链接是人工点完发布之后由 syncLinks() 回读的。
    // 早先这里留过一段 `if (result.link)` 的分支 —— publishTask 从来不返回 link，
    // 是死代码，容易让人误以为发布时会顺带回读链接。

    const r = await upsertByKey('publish_records', 'publish_id', fields);
    // 同 publish_id 出现多条是数据事故（publish_id 在飞书侧不是唯一字段）：
    // 不及时报出来，后续更新会在几条之间随机漂移，链接、状态各自记在一半的记录上。
    if (r.duplicates && r.duplicates.length > 1) {
      console.log(`  ⚠️ publish_records 有 ${r.duplicates.length} 条重复 publish_id=${publishId}：${r.duplicates.join(', ')}`);
      console.log(`     已更新其中最完整的一条（${r.recordId}）。建议手工删掉多余的，否则状态会分散在几条记录上。`);
    }

    // 更新日历状态（发布完成 → 已完成）
    if (result.stage === 'published') {
      await update('content_calendar', task._record_id, {
        status: encSelect('已完成'),
      });
    }
    return { publishId, recordCreated: r.created, ...fields };
  }

  /**
   * 发布后回读链接：打开平台「作品管理」页，取回作品 ID / 状态 / 时间，写回飞书。
   *
   * 调用时机：人工点完发布之后。程序**不点发布按钮**，所以这里不能自动跟着发布一起跑 ——
   * 刚填完表时作品还不存在，管理页里查不到，硬跑只会写一堆「没找到」。
   *
   * 返回结构按平台区分：
   *   {url, id?, status?, time?}  取到了
   *   null                        页面正常但没找到这条作品（还没发布 / 标题被改过）
   *   {matched:false, reason}     账号下就是没作品
   *   {error}                     页面没起来
   *
   * @param {object} task 日历任务
   * @param {object} [opts] { dir }
   */
  async syncLinks(task, opts = {}) {
    const taskId = task.task_id || task._record_id;
    const platform = platformKey(pickSelect(task.platform));
    const dir = opts.dir || path.join(PUBLISH_DIR, safeId(taskId));
    if (!fs.existsSync(path.join(dir, 'publish.json'))) {
      return { taskId, skipped: true, reason: `没有工程目录：${dir}` };
    }

    const { collectLinks, NATIVE_IDS } = await import('../publisher/index.mjs');
    if (!NATIVE_IDS.includes(platform)) {
      return { taskId, skipped: true, reason: `${platform} 还没有原生适配器，无法回读` };
    }

    const links = await collectLinks(dir, [platform]);
    const link = links[platform];

    // 写回：只有真取到 url 才写（syncResult 里也是这个口径）
    const rec = await list('publish_records', {
      filter: where(F.eq('publish_id', `p_${taskId}`)),
      limit: 1,
    });
    if (!rec.length) {
      return { taskId, link, written: false, reason: '还没有发布记录，先跑一次 publishTask' };
    }

    const patch = { last_sync_at: encDatetime(new Date()) };
    let written = false;
    if (link && link.url) {
      // 链接字段只接受纯字符串，别传 {link,text}（会报 800010701）。
      // 读回时 lark-cli 会渲染成 [url](url)，那是展示层行为，不是写坏了。
      patch.post_url = link.url;
      // 各适配器的 collect 都会回 id（视频号除外 —— 它真没有对外 ID，回空串）。
      // 早先只回 status/url/time，这里恒取不到，platform_post_id 永远是 null。
      if (link.id) patch.platform_post_id = String(link.id);
      written = true;

      // ⚠️ 状态必须跟着一起推进（2026-12-10 端到端实测踩到）：
      //   拿到 url = 作品在平台上真实存在了，`publish_status` 却还停在「等待人工确认」。
      //   而 metrics-service 的 findPublishedRecords 只捞 publish_status='已发布'，
      //   于是「链接回读成功 → 采集器查到 0 条 → 数据永远回不来」这条闭环断在半路。
      //   这不是采集器的错：它按状态查是对的，是这里该把状态改过来。
      //   判据只认适配器明确回报的「已发布 / 定时」，审核中不动状态。
      const linkStatus = String(link.status || '');
      if (/已发布|定时/.test(linkStatus)) {
        patch.publish_status = encSelect('已发布');
        // 平台给了发布时间就用平台的；抖音回的是毫秒时间戳，小红书回的是 'YYYY-MM-DD HH:mm'
        const publishedAt = parseDatetime(
          typeof link.time === 'number' ? new Date(link.time) : link.time
        );
        patch.published_at = encDatetime(publishedAt || new Date());
        // 日历同步推「已完成」，否则工作台里这条任务永远显示待发布
        try {
          await update('content_calendar', task._record_id, {
            status: encSelect('已完成'),
          });
        } catch { /* 日历更新失败不影响链接落库 */ }
      }
    }
    if (!written && link && link.matched === false) {
      patch.error_message = link.reason || '';
    }
    await update('publish_records', rec[0]._record_id, patch);

    return { taskId, link, written };
  }
}

/** 单选字段取第一个 */
function pickSelect(v) {
  if (v === null || v === undefined) return '';
  if (Array.isArray(v)) return String(v[0] ?? '');
  return String(v);
}

/**
 * 端口上的专用 Chrome 是不是无头实例（无头不能拿来让人点发布）。
 * 端口没起 / 查询失败 → 返回 false（当作没有，让 publishTask 自己 ensureChrome 起有头）。
 */
async function headlessAlive(port = 9333) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/json/version`, {
      signal: AbortSignal.timeout(2000), redirect: 'error',
    });
    if (!r.ok) return false;
    const j = await r.json();
    return /HeadlessChrome/i.test(String(j?.['User-Agent'] || ''));
  } catch { return false; }
}

/**
 * 真实执行时 publish.json 里的 schedule：一律 null（立即发布）。
 *
 * 为什么不是「过期才置 null」而是统统置 null：
 *   publishTask 跑到这里 = 人已经在浏览器前等着点发布。平台页面上的「定时发布」
 *   开关若被填上时间，人点「发布」按钮也不是立刻发，而是进定时队列 —— 人以为
 *   发出去了，其实要等好几天（auto 任务排期多是未来）。按立即发布填表，人点
 *   按钮就是现在发。
 *   顺带解决了排期校验：project.validate 要求 schedule 晚于现在 2 小时以上，
 *   到点后的任务 schedule 早已过期，不置 null 会整批校验失败。
 *
 * dryRun 路径不走这里 —— 预演要看真实的排期，让它照常报排期校验问题。
 */
function realSchedule() {
  return null;
}

/** 任务 id 转安全目录名 */
function safeId(id) {
  return String(id).replace(/[^\w-]/g, '_');
}

/** 便捷工厂 */
export function createPublishService(opts) {
  return new PublishService(opts);
}