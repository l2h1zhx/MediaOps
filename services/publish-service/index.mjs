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
import crypto from 'node:crypto';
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
  // 抖音图文首图即封面，用 9:16 而不是 3x4。
  //
  // 早先写 '3x4' 是因为它复用了「视频封面弹窗的竖版页签」——那是视频通道的事。
  // 图文通道没有封面弹窗，首图就是封面，而抖音图文的信息流容器是 9:16，
  // 3:4 的图进去上下会被裁掉，标题常常正好被裁掉一半。
  douyin: '9x16',
  bilibili: '4x3',
  channels: '4x3',
  kuaishou: '4x3',
  youtube: '16x9',
  instagram: '16x9',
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
            actual_published_at: encDatetime(publishedAt || new Date()),
          });
        } catch { /* 日历更新失败不影响链接落库 */ }

        // ⚠️ 必须同时在 hub 的本地库登记 episode + task（2026-12-10 端到端实测踩到）。
        //    采集链路是：metrics-service → hub.mjs metrics <工程目录名> → 查 hub SQLite 的
        //    `tasks WHERE state='published'`。而发布服务**从来没往这个库写过任何东西**，
        //    库里只有一条 12-04 的旧记录 → collectMetrics 拿到空 tasks → 直接 return null
        //    → 上层报「采集无数据」。看着像「浏览器抓不到指标」，实际是**根本没登记**。
        //
        //    飞书 publish_records 和 hub SQLite 是两套平行状态，必须在这里搭桥：
        //    飞书是给人看的工作台，hub 库是采集器的输入。少写一边，闭环就断。
        try {
          const { upsertEpisode, setTask } = await import('../../adapters/publisher/core/db.mjs');
          const episodeId = String(taskId).replace(/^p_/, '');
          upsertEpisode({
            id: episodeId,
            episode: 0,
            name: task.task_title || task.title || taskId,
            dir,
            schedule: task.scheduled_at ? fmtDateTime(parseDatetime(task.scheduled_at) || new Date()) : null,
          });
          setTask(episodeId, platform, 'published', '', {
            url: link.url,
            publishedAt: fmtDateTime(publishedAt || new Date()),
            publishedTitle: task.task_title || '',
          });
        } catch (e) {
          // 登记失败要显式报出来，不能静默 —— 否则又变成「链接有了但采不到数据」
          console.log(`  ⚠️ hub 库登记失败（采集会取不到数据）：${e.message}`);
        }
      }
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