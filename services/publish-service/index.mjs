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
  kuaishou: '快手',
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
  kuaishou: '4x3',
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
    if (platform === 'wechat-mp') {
      // 公众号没有 native 适配器、make-publish 也没有对应章节 —— 只能人工发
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
    } else if (platform === 'channels') {
      // 视频号短标题必填 6~16 字；fallback 没有独立短标题字段，从标题截前 16 字
      pj.platforms.channels = { covers: [], shortTitle: title.slice(0, 16), body, topics: tags };
    } else if (platform === 'kuaishou') {
      pj.platforms.kuaishou = { covers: [], title, body, topics: tags };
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
    return { images, tokens: tokens.length };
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
    const { images, tokens } = await this._downloadImages(content, dir);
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
    const scheduleAt = prepared.schedule?.at || null;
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

    // 执行层分派：native 能接的走 native，接不了的才回落插件 hub —— **按平台粒度**。
    //
    // 为什么不整批退：一批里可能既有小红书（native）又有 YouTube（只有插件），
    // 整批退等于把已经去插件化的部分又绑回插件。driver.mjs 那边是同一个思路。
    const { NATIVE_IDS } = await import('../publisher/platforms/index.mjs');
    const nativeIds = targetPlatforms.filter((p) => NATIVE_IDS.includes(p));
    const pluginIds = targetPlatforms.filter((p) => !NATIVE_IDS.includes(p));

    // 前置保险：清掉目标平台的残留标签页。
    // 适配器不会重置页面状态 —— 上次失败的页面（如小红书停在「上传失败」error 态）
    // 会让「编辑封面」按钮永远不出现，发布卡在「找不到编辑封面」。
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

    const parts = [];
    let nativeRes = null;
    let pluginOut = '';

    // ---- native 平台
    if (nativeIds.length) {
      try {
        const { publishProject } = await import('../publisher/index.mjs');
        nativeRes = await publishProject(prepared.dir, {
          platforms: nativeIds,
          onChange: (st) => {
            const last = st.logs[st.logs.length - 1];
            if (last) console.log(`  [${st.id}/${st.status}] ${last.msg}`);
          },
        });
        parts.push(...nativeIds.map((id) => {
          const st = nativeRes.states?.[id];
          return `${id}：${st?.status || '未执行'}`;
        }));
      } catch (e) {
        return {
          taskId, stage: 'failed', dir: prepared.dir,
          error: `原生底座出错：${String(e.message || e).slice(0, 800)}`,
          note: '执行层抛错，未完成发布；工程目录已生成，可手动仲裁',
        };
      }
    }

    // ---- 只有插件支持的平台（YouTube / X / Instagram / Threads）
    if (pluginIds.length) {
      const args = [HUB, 'run', prepared.dir, '--only', pluginIds.join(',')];
      try {
        pluginOut = execFileSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8', timeout: 10 * 60_000 });
        parts.push(...pluginIds.map((id) => `${id}：插件通道`));
      } catch (e) {
        // 插件侧失败不该吞掉 native 已经填好的结果，合并成一条失败信息
        const err = String(e.stderr || e.message || '').slice(0, 800);
        return {
          taskId,
          stage: nativeRes?.stage === 'awaiting_user' ? 'awaiting_user' : 'failed',
          dir: prepared.dir,
          hubOut: [...(nativeRes ? this._nativeLog(nativeRes) : []), pluginOut].filter(Boolean).join('\n').slice(0, 2000),
          error: err,
          cleanNote: cleanNote || undefined,
          note: `插件平台（${pluginIds.join('、')}）失败：${err.slice(0, 120)}`,
        };
      }
    }

    // 状态机：native 说「待你发布」= 表单填好等人点，绝不能标「已发布」。
    // 插件通道只有明确写了「已发布」才算发布成功（它自己填表停住会输出「待你点发布」）。
    const nativeAwaiting = nativeRes?.stage === 'awaiting_user';
    const pluginSaysAwaiting = /待你点发布|待你发布|awaiting_user|核对后点|已填写/.test(pluginOut);
    const awaiting = nativeAwaiting || pluginSaysAwaiting;
    const hasPublished = /已发布|published|发布成功/.test(pluginOut) && !awaiting;

    const nativeLog = nativeRes ? this._nativeLog(nativeRes) : [];
    return {
      taskId,
      stage: awaiting ? 'awaiting_user' : hasPublished ? 'published' : 'prepared',
      dir: prepared.dir,
      channel: nativeIds.length ? `native(${nativeIds.join('/')})` : 'plugin',
      hubOut: [...nativeLog, pluginOut].filter(Boolean).join('\n').slice(0, 2000),
      cleanNote: cleanNote || undefined,
      note: awaiting ? '浏览器已填好表单，等待人工点发布（write_uncertain：不自动确认）' : undefined,
    };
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
        actual_published_at: encDatetime(now),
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
      return { taskId, skipped: true, reason: `${platform} 还没做原生回读，需要走插件` };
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
    }
    if (!written && link && link.matched === false) {
      patch.error_message = link.reason || '';
    }
    await update('publish_records', rec[0]._record_id, patch);

    return { taskId, link, written };
  }

  // ---------- 素材 md 生成 ----------
  /**
   * 按 make-publish.mjs 的 md 格式组装发布素材。
   *
   * ⚠️ 各平台的字段名不一样，make-publish 是按「**字段名：**」逐字匹配的：
   *   视频号  → 短标题 / 描述（没有「标题」这个字段，写成「标题」会被当正文）
   *   快手    → 作品描述（可以没有标题）
   *   其他    → 标题 / 正文（B站是 简介 / 标签）
   * 写错字段名不会报错，只是那个值被静默丢掉 —— 表现是「填了但页面上没有」。
   */
  _buildMd(task, content, platform, section) {
    const body = content.platform_body || content.content_title || '';
    const title = content.platform_title || content.content_title || '';
    const tags = (content.hashtags || []).join(' ');
    const now = fmtDate(new Date());
    const schedule = task.scheduled_at ? fmtDateTime(parseDatetime(task.scheduled_at) || new Date()) : '';

    // 按平台挑字段名
    let titleLabel = '标题';
    let bodyLabel = '正文';
    if (platform === 'bilibili') bodyLabel = '简介';
    else if (platform === 'channels') { titleLabel = '短标题'; bodyLabel = '描述'; }
    else if (platform === 'kuaishou') { titleLabel = '标题'; bodyLabel = '作品描述'; }

    const lines = [
      `# ${title}`,
      `> 序号：${task.task_id || ''}`,
      schedule ? `> 定时发布：${schedule}` : '',
      '',
      `## 三、${section}`,
      // make-publish 的 field() 要求「**标签：**」独占一行、值在下一行；
      // 写成同一行会被当成整段正文，标题解析成 248 字超上限
      title ? `**${titleLabel}：**` : '',
      title,
      body ? `**${bodyLabel}：**` : '',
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