/**
 * 发布服务（P5 编排层）
 *
 * 复用上游 publisher（hub.mjs）做发布执行（Chrome 自动化），本模块只做编排：
 *   1. 从飞书 content_calendar 找「待发布」且到期的任务
 *   2. 从 contents 表取该任务关联的平台版本内容
 *   3. 生成发布素材 md（make-publish.mjs 的输入格式）
 *   4. 生成工程目录（封面图等）→ 调 make-publish.mjs 产出 publish.json
 *   5. 调 hub run 执行发布（真实 Chrome）
 *   6. 发布结果写回飞书 publish_records + content_calendar
 *
 * 对外接口：
 *   findDueTasks()              日历里「待发布」且 scheduled_at 已到的任务
 *   prepareProject(task)        生成工程目录 + publish.json（不碰 Chrome）
 *   publishTask(task, {dryRun}) 执行发布（dryRun 只验证编排，不碰 Chrome）
 *   syncResult(task, result)    发布结果写回飞书
 *
 * 说明：
 *   - 发布执行依赖专用 Chrome + 发布助手扩展 + NAS 工程目录（上游 publisher 的硬前置）
 *   - dryRun=true 时只走完编排逻辑，最后一步打日志不调 Chrome，用于验证
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { list, get, update, create, upsertByKey, F, where, encSelect, encNumber, encDatetime, fmtDateTime, fmtDate, parseDatetime } from '../../adapters/feishu/records.mjs';
import { platformCN, platformKey } from '../../adapters/feishu/labels.mjs';
import { loadMatrix, staggeredAt, stepFor } from './stagger.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// lark-cli 路径：飞书云盘图片下载要走 OAuth 身份，不能裸 fetch
const LARK = process.env.LARK_CLI
  || '/Users/lzh/.workbuddy/binaries/node/cli-connector-packages/bin/lark-cli';
const PUBLISH_DIR = path.join(ROOT, 'local', 'publish');

const HUB = path.join(ROOT, 'adapters', 'publisher', 'core', 'hub.mjs');
const MAKE_PUBLISH = path.join(ROOT, 'adapters', 'publisher', 'core', 'make-publish.mjs');

/** 日历里代表「待发布」的状态（content_calendar.status 可选值，需含此状态） */
const READY = '待发布';

/** 平台显示名（与 contents 表 platform 一致）→ 发布 md 章节名 */
const PLATFORM_SECTION = {
  bilibili: 'B站',
  xhs: '小红书',
  douyin: '抖音',
  channels: '视频号',
  'wechat-mp': '公众号',
  youtube: 'YouTube',
  x: 'X',
  instagram: 'Instagram',
  threads: 'Threads',
  zsz: '知识站',
};

/**
 * 封面文件名是麦田（发布助手）硬约定的：只扫这三个名字，少一个就当没有封面。
 * 平台 → 用哪个比例；比例 → 文件名。
 */
const COVER_RATIO = {
  xhs: '3x4',
  douyin: '3x4',
  bilibili: '4x3',
  channels: '4x3',
  youtube: '16x9',
  instagram: '16x9',
};
const COVER_NAMES = {
  '3x4': 'cover-3x4.png',
  '4x3': 'cover-4x3.png',
  '16x9': 'cover-16x9.jpg',
};
/** 宽高比目标值，用来判断封面比例是否对得上 */
const COVER_TARGET = {
  'cover-3x4.png': 3 / 4,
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
  if (!/(^|,)\s*(3x4|4x3|16x9)\s*:/.test(s)) return null;
  const map = {};
  for (const part of s.split(',')) {
    const m = /^\s*(3x4|4x3|16x9)\s*:\s*(.+)$/.exec(part);
    if (m) map[m[1]] = m[2].trim();
  }
  return map[ratio] || null;
}

export class PublishService {
  // ---------- 查询 ----------

  /** 日历里 status=待发布 且 scheduled_at 已到（或 15 分钟内到期）的任务 */
  async findDueTasks() {
    const rows = await list('content_calendar', {
      filter: where(F.eq('status', encSelect(READY))),
      all: true,
    });
    const now = Date.now();
    const due = [];
    for (const r of rows) {
      const sched = parseDatetime(r.scheduled_at);
      if (!sched) continue;
      // 提前 15 分钟开始准备（上传需要时间）
      if (sched.getTime() <= now + 15 * 60_000) due.push(r);
    }
    return due;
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
   * @param {object} task content_calendar 记录
   * @param {object} [opts] { dryRun }
   * @returns {Promise<{dir, publishJson, md}>}
   */
  async prepareProject(task, opts = {}) {
    const taskId = task.task_id || task._record_id;
    const platform = platformKey(pickSelect(task.platform));
    const content = await this.getContent(task.content_id);
    if (!content) throw new Error(`日历任务 ${taskId} 关联的 contents 记录不存在：${task.content_id}`);
    if (platform === 'wechat-mp' || platform === 'channels') {
      throw new Error(`平台 ${platform} 暂不在发布 md 模板支持范围，跳过`);
    }
    const section = PLATFORM_SECTION[platform];
    if (!section) throw new Error(`不支持的平台：${platform}`);

    const dir = path.join(PUBLISH_DIR, safeId(taskId));
    fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(path.join(dir, '封面'), { recursive: true });

    // 1) 生成发布素材 md（make-publish 的输入格式）
    const md = this._buildMd(task, content, platform, section);
    fs.writeFileSync(path.join(dir, '素材.md'), md, 'utf8');

    // 2) 封面图：contents.cover_file_token 可能是 URL / data URL / token
    //    发布前需真实图，URL 先下载到本地；token 提示用户放图
    const coverRef = content.cover_file_token || '';
    const coverInfo = await this._resolveCover(coverRef, dir, platform);
    if (coverInfo.ratioWarn) console.log('⚠️  ' + coverInfo.ratioWarn);

    // 3) 调 make-publish.mjs 生成 publish.json
    //    账号矩阵错峰：**同日所有任务**一起参与排队分槽，而不是给自己加固定偏移。
    //    老实现（只给本任务加 stagger 分钟）在同组两个账号会算出同一个时间，
    //    20:00 双双变 20:15，还是撞在一起 —— 等于没做错峰。
    const sched = await this._resolvedSchedule(task);
    task._stagger_shifted = sched.shifted;
    task._stagger_step = sched.step;
    const schedule = sched.at ? fmtDateTime(sched.at) : null;
    const args = [MAKE_PUBLISH, path.join(dir, '素材.md'), dir];    if (schedule) args.push('--schedule', schedule);
    let makeOut = '';
    let makeError = null;
    if (!opts.dryRun) {
      try {
        makeOut = execFileSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8' });
      } catch (e) {
        makeError = e.message.slice(0, 300);
      }
    }

    // 每次编排都重新生成 publish.json，避免内容更新后工程目录里还是旧的假数据。
    // dry-run 用内置 fallback（纯本地，不碰 Chrome）；真实发布优先 make-publish，失败再 fallback。
    let publishJsonPath = path.join(dir, 'publish.json');
    let publishJson = null;
    if (!opts.dryRun && fs.existsSync(publishJsonPath) && !makeError) {
      try { publishJson = JSON.parse(fs.readFileSync(publishJsonPath, 'utf8')); } catch { /* 重新生成 */ }
    }
    if (!publishJson) {
      const fallback = this._writeFallbackPublishJson(dir, content, platform, schedule);
      publishJsonPath = fallback.path;
      publishJson = fallback.pj;
      if (!opts.dryRun && !makeError) makeError = 'make-publish 不可用，已用内置 fallback 生成 publish.json';
    }

    return {
      dir, publishJson, md, coverInfo, makeOut, makeError,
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

  /** make-publish 不可用时的兜底：手写 publish.json（与 make-publish 同格式） */
  _writeFallbackPublishJson(dir, content, platform, schedule = null) {
    const title = content.platform_title || content.content_title || '';
    const body = content.platform_body || '';
    const tags = (content.hashtags || []).map(String);

    // ⚠️ 兜底绝不能覆盖已存在的 publish.json。
    // 踩过的坑：make-publish 只因「定时不足 2 小时」校验失败（退出码非 0），
    // 这份残缺 fallback 就把内容正确的 publish.json 覆盖掉了
    //（丢掉 version / video / covers），于是下一次发布报
    // 「不认识的 version：undefined / 缺少 video」，看着像代码坏了，其实是被自己踩了。
    const p = path.join(dir, 'publish.json');
    if (fs.existsSync(p)) {
      try {
        const old = JSON.parse(fs.readFileSync(p, 'utf8'));
        if (old && old.version === 1 && old.video) {
          return { path: p, pj: old, kept: true };
        }
      } catch { /* 坏的才重写 */ }
    }

    // 工程目录里如果已经有成片，兜底也要带上 video，否则插件一定拒收
    let video = null;
    for (const n of ['成片.mp4', 'video.mp4']) {
      if (fs.existsSync(path.join(dir, n))) { video = n; break; }
    }
    // 封面同理：扫 封面/ 目录按平台比例取名
    const covers = {};
    const coverDir = path.join(dir, '封面');
    const want = this._coverNameFor(platform);
    if (fs.existsSync(path.join(coverDir, want))) {
      covers[COVER_RATIO[platform] || '3x4'] = '封面/' + want;
    }

    const pj = {
      version: 1,
      id: content.content_id,
      episode: 0,
      name: title,
      dir,
      ...(video ? { video } : {}),
      ...(Object.keys(covers).length ? { covers } : {}),
      schedule: schedule || null,
      platforms: {},
    };
    if (platform === 'xhs') {
      pj.platforms.xhs = { covers: [], title, body, topics: tags };
    } else if (platform === 'bilibili') {
      pj.platforms.bilibili = { covers: [], title, desc: body, tags };
    } else if (platform === 'douyin') {
      pj.platforms.douyin = { covers: [], title, body, topics: tags };
    } else if (platform === 'youtube') {
      pj.platforms.youtube = { covers: [], title, desc: body, tags };
    } else if (platform === 'x') {
      pj.platforms.x = { covers: [], text: body };
    } else if (platform === 'instagram') {
      pj.platforms.instagram = { covers: [], caption: body };
    } else if (platform === 'threads') {
      pj.platforms.threads = { covers: [], text: body };
    } else if (platform === 'zsz') {
      pj.platforms.zsz = { covers: [], title, content: body };
    }
    fs.writeFileSync(p, JSON.stringify(pj, null, 2) + '\n', 'utf8');
    return { path: p, pj };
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
      if (!fs.existsSync(src)) return { status: 'local_missing', hint: `本地封面不存在：${src}（重跑 npm run image -- --crop）` };
    } else if (/^data:image\//i.test(coverRef)) {
      const m = String(coverRef).match(/^data:image\/(\w+);base64,(.+)$/s);
      if (!m) return { status: 'invalid_data_url', hint: 'data URL 格式不正确' };
      buf = Buffer.from(m[2], 'base64');
    } else if (/^https?:\/\//i.test(coverRef)) {
      try {
        const res = await fetch(coverRef);
        if (!res.ok) return { status: 'fetch_failed', hint: `封面下载失败 HTTP ${res.status}` };
        buf = Buffer.from(await res.arrayBuffer());
      } catch (e) {
        return { status: 'fetch_failed', hint: `封面下载失败：${e.message}` };
      }
    } else {
      return { status: 'token', hint: 'cover_file_token 是飞书 token，需从飞书导出封面图放到 封面/ 目录' };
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
    const tokens = String(
      (content && (content.image_file_tokens || content.cover_file_token))
      || '' 
    ).split(',').map((s) => s.trim()).filter(Boolean);
    if (!tokens.length) {
      // 没有图 —— 小红书本来就只能发图或视频，交给视频通道
      return null;
    }

    // 下载图片到工程目录 配图/
    const imgDir = path.join(dir, '配图');
    fs.mkdirSync(imgDir, { recursive: true });
    const images = [];
    for (const [ix, ref] of tokens.entries()) {
      const out = path.join(imgDir, `img_${String(ix + 1).padStart(2, '0')}.png`);
      if (fs.existsSync(out) && fs.statSync(out).size > 0) { images.push(out); continue; }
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
      if (fs.existsSync(out) && fs.statSync(out).size > 0) images.push(out);
    }

    if (!images.length) {
      return {
        taskId: pj.id, stage: 'blocked', dir,
        reason: `小红书图文需要图片，但一张都没下下来（image_file_tokens=${tokens.length} 条）`,
      };
    }

    if (opts.dryRun) {
      return {
        taskId: pj.id, stage: 'ready', dryRun: true, dir,
        channel: 'xhs-image', images: images.length,
        note: '图文通道校验完成（图片已就位），未碰 Chrome',
      };
    }

    const { publishXhsImage } = await import('./xhs-image.mjs');
    const scheduleAt = prepared.schedule?.at || null;
    console.log(`[publish] 走小红书图文通道：${images.length} 张图`);

    let r;
    try {
      r = await publishXhsImage({
        images,
        title: xhs.title || '',
        body: xhs.body || '',
        topics: xhs.topics || [],
        // 注意：scheduleAt 是本地时间语义的 Date，fmtDateTime 直接出「2026-12-04 23:05」。
        // 绝不能走 toISOString() —— 那会按 UTC 序列化，本地 23:05 变成 15:05，少 8 小时。
        schedule: scheduleAt ? fmtDateTime(scheduleAt) : '',
        log: (m) => console.log('  [图文]', m),
      });
    } catch (e) {
      return {
        taskId: pj.id, stage: 'failed', dir, channel: 'xhs-image',
        error: String(e.message || e).slice(0, 800),
        note: '图文通道出错',
      };
    }

    return {
      taskId: pj.id,
      stage: r.stage === 'awaiting_user' ? 'awaiting_user' : r.ok ? 'prepared' : 'failed',
      dir, channel: 'xhs-image',
      images: images.length,
      tabId: r.tabId,
      hubOut: (r.logs || []).join('\n').slice(0, 2000),
      error: r.error,
      note: r.stage === 'awaiting_user'
        ? '图文已填好（标题/正文/话题/定时），等待人工点发布（不自动确认）'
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
    if (!opts.force && !opts.dryRun) {
      const existing = await list('publish_records', {
        filter: where(F.eq('task_id', taskId)),
        limit: 1,
      });
      const status = existing[0] ? pickSelect(existing[0].publish_status) : '';
      if (status === '已发布' || status === '等待人工确认') {
        return { taskId, stage: 'skipped', reason: `已存在记录且状态为「${status}」，跳过（加 --force 强制重跑）` };
      }
    }

    const prepared = await this.prepareProject(task, { dryRun: opts.dryRun });

    // 错峰结果写回日历：否则界面上看到的定时时间还是原来的，
    // 实际 publish.json 里已经顺延，人会对不上号。只在真的变了才写，避免无谓更新。
    if (prepared.schedule && prepared.schedule.changed && task._record_id) {
      try {
        await update('content_calendar', task._record_id, {
          scheduled_at: encDatetime(prepared.schedule.at),
        });
      } catch { /* 写回失败不阻断发布，publish.json 里的时间仍然是准的 */ }
    }

    if (!prepared.publishJson) {
      if (opts.dryRun) {
        return { taskId, stage: 'prepared', dryRun: true, dir: prepared.dir, note: '编排完成，未调 make-publish（dryRun）' };
      }
      throw new Error(`publish.json 未生成：${prepared.dir}`);
    }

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

    // 载体分流：小红书图文走独立通道。
    // 插件的 xhs 适配器只有视频通道（url 硬编码 target=video，fillForm 只注入 ctx.video），
    // 图文的正确页面是 target=image —— 走视频页会得到「检测到视频文件无视频流信息」
    // → 「找不到编辑封面」。所以目标是 xhs 时先试图文通道，没图才回落视频。
    if (!opts.only || opts.only === 'xhs') {
      const routed = await this._tryPublishXhsImage(prepared, opts);
      if (routed) return routed;
    }

    // 真实发布前置检查：视频平台必须有成片，否则 hub 校验必失败且易误发空内容。
    // 不自动造黑屏假视频——那是欺骗用户和平台，明确告知缺什么让用户补。
    const videoPlatforms = ['douyin', 'bilibili', 'channels', 'xhs'];
    const targetPlatforms = opts.only ? [opts.only] : Object.keys(prepared.publishJson.platforms || {});
    const needVideo = targetPlatforms.find((p) => videoPlatforms.includes(p));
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

    // 前置保险：清掉目标平台的残留标签页。
    // 插件适配器不会重置页面状态 —— 上次失败的页面（如小红书停在「上传失败」error 态）
    // 会让「编辑封面」按钮永远不出现，发布卡在「找不到编辑封面」。
    // 插件会自动升级覆盖，改不了它，所以在我们这侧兜住。
    let cleanNote = '';
    try {
      const { closeStaleTabs } = await import('./clean-tabs.mjs');
      const c = await closeStaleTabs(targetPlatforms);
      if (c.closed.length) cleanNote = `已清 ${c.closed.length} 个残留标签`;
      else if (!c.ok) cleanNote = c.reason || '';
    } catch (e) {
      // 清理失败不阻断发布：最坏情况是退回「找不到编辑封面」，也要让它跑出真实报错
      cleanNote = `清理标签出错（忽略）：${e.message}`;
    }
    if (cleanNote) console.log(`[publish] ${cleanNote}`);

    // 真实发布：调 hub run
    const args = [HUB, 'run', prepared.dir];
    if (opts.only) args.push('--only', opts.only);
    let out;
    try {
      out = execFileSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8', timeout: 10 * 60_000 });
    } catch (e) {
      // hub 校验失败/平台错误不应让 job 崩溃，返回结构化失败供写回
      return {
        taskId, stage: 'failed', dir: prepared.dir,
        error: String(e.stderr || e.message || '').slice(0, 1000),
        note: '发布中控返回错误，未执行发布；请检查工程目录前置条件',
      };
    }

    // 防重保险 2（平台侧结果判读）+ 状态机：
    // 国内 manual 平台 hub 只填表、停在「待你点发布」，绝不能标成「已发布」。
    // 这正是此前 pub_demo_live 假「已发布」的根源。
    const awaiting = /待你点发布|待你发布|awaiting_user|核对后点|已填写/.test(out);
    const hasPublished = /已发布|published|发布成功/.test(out) && !awaiting;
    const stage = awaiting ? 'awaiting_user' : hasPublished ? 'published' : 'prepared';
    return {
      taskId, stage, dir: prepared.dir, hubOut: out.slice(0, 2000),
      cleanNote: cleanNote || undefined,
      note: awaiting ? '浏览器已填好表单，等待人工点发布（write_uncertain：不自动确认）' : undefined,
    };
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
      // 只有真发出去才写发布时间；待人工确认/准备中不写（麦田状态机：不虚构已发布）
      published_at: result.stage === 'published' ? encDatetime(now) : null,
      last_sync_at: encDatetime(now),
      error_message: result.error || result.reason || '',
    };
    const r = await upsertByKey('publish_records', 'publish_id', fields);

    // 更新日历状态（发布完成 → 已完成）
    if (result.stage === 'published') {
      await update('content_calendar', task._record_id, {
        status: encSelect('已完成'),
        actual_published_at: encDatetime(now),
      });
    }
    return { publishId, recordCreated: r.created, ...fields };
  }

  // ---------- 素材 md 生成 ----------

  /** 按 make-publish.mjs 的 md 格式组装发布素材 */
  _buildMd(task, content, platform, section) {
    const body = content.platform_body || content.content_title || '';
    const title = content.platform_title || content.content_title || '';
    const tags = (content.hashtags || []).join(' ');
    const now = fmtDate(new Date());
    const schedule = task.scheduled_at ? fmtDateTime(parseDatetime(task.scheduled_at) || new Date()) : '';
    const lines = [
      `# ${title}`,
      `> 序号：${task.task_id || ''}`,
      schedule ? `> 定时发布：${schedule}` : '',
      '',
      `## 三、${section}`,
      // make-publish 的 field() 要求「**标签：**」独占一行、值在下一行；
      // 写成同一行会被当成整段正文，标题解析成 248 字超上限
      `**标题：**`,
      title,
      body ? `**正文：**` : '',
      ...(body ? body.split('\n') : []),
      tags ? `**标签：**` : '',
      ...(tags ? [tags] : []),
      '',
      `> 由 MediaOps 自动生成 ${now}`,
    ];
    return lines.filter(Boolean).join('\n');
  }
}

/** 单选字段取第一个 */
function pickSelect(v) {
  if (v === null || v === undefined) return '';
  if (Array.isArray(v)) return String(v[0] ?? '');
  return String(v);
}

/** 任务 id 转安全目录名 */
function safeId(id) {
  return String(id).replace(/[^\w-]/g, '_');
}

/** 便捷工厂 */
export function createPublishService(opts) {
  return new PublishService(opts);
}