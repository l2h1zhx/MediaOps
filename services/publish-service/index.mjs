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

/** 账号矩阵：读 config/account-matrix.json 取错峰分钟数（无配置返回 0） */
function staggerMinutes(accountId) {
  try {
    const f = path.join(ROOT, 'config', 'account-matrix.json');
    if (!fs.existsSync(f)) return 0;
    const cfg = JSON.parse(fs.readFileSync(f, 'utf8'));
    for (const g of cfg.groups || []) {
      if ((g.accounts || []).some((a) => a.account_id === accountId)) return Number(g.stagger_minutes || 0);
    }
  } catch { /* 配置错误不影响发布 */ }
  return 0;
}

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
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
    const coverInfo = await this._resolveCover(coverRef, dir);

    // 3) 调 make-publish.mjs 生成 publish.json
    //    账号矩阵错峰：同组多平台按 stagger_minutes 顺延，避免同时操作触发风控
    const stagger = staggerMinutes(task.account_id);
    const baseAt = parseDatetime(task.scheduled_at);
    const scheduleAt = baseAt && stagger ? new Date(baseAt.getTime() + stagger * 60_000) : baseAt;
    const schedule = scheduleAt && task.scheduled_at ? fmtDateTime(scheduleAt) : null;
    if (stagger) task._stagger_applied = stagger;
    const args = [MAKE_PUBLISH, path.join(dir, '素材.md'), dir];
    if (schedule) args.push('--schedule', schedule);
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

    return { dir, publishJson, md, coverInfo, makeOut, makeError };
  }

  /** make-publish 不可用时的兜底：手写 publish.json（与 make-publish 同格式） */
  _writeFallbackPublishJson(dir, content, platform, schedule = null) {
    const title = content.platform_title || content.content_title || '';
    const body = content.platform_body || '';
    const tags = (content.hashtags || []).map(String);
    const pj = {
      id: content.content_id,
      episode: 0,
      name: title,
      dir,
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
    const p = path.join(dir, 'publish.json');
    fs.writeFileSync(p, JSON.stringify(pj, null, 2) + '\n', 'utf8');
    return { path: p, pj };
  }

  /** 封面引用 → 本地文件（data URL 直接落地；URL 下载；token 提示） */
  async _resolveCover(coverRef, dir) {
    if (!coverRef) return { status: 'none', hint: 'contents.cover_file_token 为空，发布前需手动放封面图到 封面/ 目录' };
    // local: 本地路径（裁掉水印后的图，发布服务与生图在同一台 Mac）
    if (coverRef.startsWith('local:')) {
      const src = coverRef.slice(6);
      if (!fs.existsSync(src)) return { status: 'local_missing', hint: `本地封面不存在：${src}（重跑 npm run image -- --crop）` };
      const ext = path.extname(src) || '.png';
      const target = path.join(dir, '封面', `cover-cropped${ext}`);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(src, target);
      return { status: 'local', path: target };
    }
    // data URL：兼容旧的自包含图片
    if (/^data:image\//i.test(coverRef)) {
      const m = String(coverRef).match(/^data:image\/(\w+);base64,(.+)$/s);
      if (!m) return { status: 'invalid_data_url', hint: 'data URL 格式不正确' };
      const ext = m[1] === 'jpeg' ? 'jpg' : m[1];
      const target = path.join(dir, '封面', `cover-cropped.${ext}`);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, Buffer.from(m[2], 'base64'));
      return { status: 'data_url', path: target };
    }
    if (/^https?:\/\//i.test(coverRef)) {
      try {
        const res = await fetch(coverRef);
        if (!res.ok) return { status: 'fetch_failed', hint: `封面下载失败 HTTP ${res.status}` };
        const buf = Buffer.from(await res.arrayBuffer());
        const target = path.join(dir, '封面', 'cover-3x4.png');
        fs.writeFileSync(target, buf);
        return { status: 'downloaded', path: target };
      } catch (e) {
        return { status: 'fetch_failed', hint: `封面下载失败：${e.message}` };
      }
    }
    return { status: 'token', hint: 'cover_file_token 是飞书 token，需从飞书导出封面图放到 封面/ 目录' };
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