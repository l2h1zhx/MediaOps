/**
 * 数据回采与复盘服务（P6）
 *
 * 采集能力在 services/publisher/metrics.mjs（原生 CDP 底座，只读自己创作者后台），本模块只做编排：
 *   1. 从飞书 publish_records 找「已发布」的记录
 *   2. 调 publisher.collectMetrics 采集各平台真实数据（浏览器读取，无头 Chrome）
 *   3. 把结果映射写入飞书 content_metrics（按 metric_id 幂等：publish_id + collected_at 日期）
 *   4. 从 content_metrics 生成复盘 reviews（走 AI gateway，可 mock）
 *
 * 无 Chrome 时可走两条不依赖浏览器的路径，便于本地跑通：
 *   - recordManual()  人工补录数据（用户填 views/likes/...）
 *   - collectMock()   mock 采集（MEDIAOPS_AI_MOCK=1 或显式 mock），生成假数据验证链路
 *
 * 对外接口：
 *   findPublishedRecords({limit})        查已发布记录
 *   collectForPublish(publishId, opts)   采集一条发布记录的数据写飞书
 *   collectAll(opts)                     批量采集（可 mock/dryRun）
 *   recordManual(publishId, numbers)     人工补录
 *   generateReview(publishId, period)    生成复盘写 reviews
 *   ensureDailyReviews()                 给到期作品生成 D1/D3/D7/D30 复盘
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  list, get, create, update, upsertByKey,
  F, where, encSelect, encNumber, encDatetime, fmtDateTime, fmtDate, parseDatetime,
} from '../../adapters/feishu/records.mjs';
import { platformCN, platformKey, periodCN, periodKey, first } from '../../adapters/feishu/labels.mjs';
import { createGateway } from '../ai-gateway.mjs';
import { collectFollowers } from '../publisher/followers.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PUBLISH_DIR = path.join(ROOT, 'local', 'publish');

const PUBLISHED = '已发布';
const PERIOD_DAYS = { D1: 1, D3: 3, D7: 7, D30: 30 };
const MOCK = process.env.MEDIAOPS_AI_MOCK === '1';

export class MetricsService {
  /**
   * @param {object} [opts] { gateway }
   */
  constructor(opts = {}) {
    this.ai = opts.gateway || null;
  }

  // ---------- 查询 ----------

  /** 查 publish_records 里 status=已发布 的记录 */
  async findPublishedRecords({ limit = 100, all = true } = {}) {
    return list('publish_records', {
      filter: where(F.eq('publish_status', encSelect(PUBLISHED))),
      limit,
      all,
    });
  }

  /** 按 publish_id 取发布记录 */
  async getPublishRecord(publishId) {
    const rows = await list('publish_records', {
      filter: where(F.eq('publish_id', publishId)),
      limit: 1,
    });
    return rows[0] || null;
  }

  /** 查某条发布记录已有的数据快照 */
  async metricsFor(publishId, { all = true } = {}) {
    return list('content_metrics', {
      filter: where(F.eq('publish_id', publishId)),
      all,
    });
  }

  // ---------- 采集 ----------

  /**
   * 采集一条发布记录的数据并写入 content_metrics。
   * @param {object|string} publish 发布记录对象或 publish_id
   * @param {object} [opts] { mock, dryRun, manual }
   *   mock    生成假数据（无 Chrome 时验证链路）
   *   dryRun  只返回将要写入的 fields，不写飞书
   *   manual  人工录入的数字对象 {views,likes,...}
   * @returns {Promise<object>} { metric_id, created, updated, fields, source }
   */
  async collectForPublish(publish, opts = {}) {
    const rec = typeof publish === 'string' ? await this.getPublishRecord(publish) : publish;
    if (!rec) throw new Error(`发布记录不存在：${typeof publish === 'string' ? publish : '空对象'}`);
    // ⚠️ 必须用 first() 取值：飞书 SELECT 字段读回来是**数组** `["已发布"]`，
    //    直接 `rec.publish_status !== '已发布'` 永远为真 →
    //    明明已发布却抛「发布记录未发布」，采集永远 0 条。
    //    实测（2026-12-10）：findPublishedRecords 靠服务端 filter 能查到记录，
    //    但这里客户端比较用错了类型，整条采集链路断在最后一步。
    //    同一个字段在「查询」和「校验」两处必须用同一套取值口径。
    const statusText = first(rec.publish_status);
    if (statusText !== PUBLISHED && !opts.mock && !opts.manual) {
      throw new Error(`发布记录未发布（${statusText}）：${rec.publish_id}`);
    }

    // 飞书里 platform 已中文化，转回内部 key（采集器用 key 找平台）
    const platform = platformKey(first(rec.platform));
    const postUrl = rec.post_url || '';
    const today = fmtDate(new Date());
    const metricId = `m_${rec.publish_id}_${today}`;

    let numbers;
    let source;
    let dataQuality;
    if (opts.manual) {
      numbers = { ...opts.manual };
      source = '人工补录';
      dataQuality = '完整';
    } else if (opts.mock || MOCK) {
      numbers = this._mockNumbers(rec.publish_id);
      source = '官方API';
      dataQuality = '估算';
    } else {
      // 真实采集：原生采集器（无头 Chrome 读创作者后台）
      numbers = await this._collectViaBrowser(rec, platform, postUrl);
      source = '浏览器读取';
      dataQuality = numbers ? '完整' : '部分';
    }

    if (!numbers) throw new Error(`采集无数据：${rec.publish_id}（${platform || '未知平台'}）`);

    // 与上一次快照比较，得到「正在涨」的增量（首次快照留空）
    const prevViews = (await this.metricsFor(rec.publish_id).catch(() => []))
      .map((m) => ({ at: parseDatetime(m.collected_at) || new Date(0), v: Number(m.views) || 0 }))
      .filter((x) => x.at.getTime() < Date.now() - 12 * 3600e3)
      .sort((a, b) => b.at - a.at)[0]?.v;
    const viewsDelta = numbers.views != null && prevViews != null ? Number(numbers.views) - prevViews : null;

    const engagement = this._engagementRate(numbers);
    const fields = {
      metric_id: metricId,
      publish_id: rec.publish_id,
      account_id: rec.account_id || '',
      platform: encSelect(platformCN(platform)),
      post_url: postUrl,
      views: encNumber(numbers.views),
      likes: encNumber(numbers.likes),
      comments: encNumber(numbers.comments),
      saves: encNumber(numbers.saves ?? numbers.favorites),
      shares: encNumber(numbers.shares),
      engagement_rate: encNumber(engagement),
      views_delta: encNumber(viewsDelta),
      collected_at: encDatetime(new Date()),
      data_source: encSelect(source),
      data_quality: encSelect(dataQuality),
    };
    // 上游额外指标（投币/弹幕/推荐等）存 extra_metrics JSON，不丢数据
    if (numbers.extra && Object.keys(numbers.extra).length) {
      fields.extra_metrics = JSON.stringify(numbers.extra);
    }

    if (opts.dryRun) return { metric_id: metricId, dryRun: true, fields, source };

    const r = await upsertByKey('content_metrics', 'metric_id', fields);
    // 同步 publish_records 的 last_sync_at
    try {
      const publishRow = await this.getPublishRecord(rec.publish_id);
      if (publishRow?._record_id) {
        await update('publish_records', publishRow._record_id, { last_sync_at: encDatetime(new Date()) });
      }
    } catch {
      /* last_sync 失败不影响主流程 */
    }
    return { metric_id: metricId, ...r, fields, source };
  }

  /** 批量采集（默认只采「已发布」且今天还没采过的） */
  async collectAll(opts = {}) {
    let records = await this.findPublishedRecords();
    // 启用平台过滤（麦田：只统计启用平台）
    const enabled = opts.platforms || this._enabledPlatforms();
    if (enabled?.length) {
      records = records.filter((r) => {
        const p = platformKey(first(r.platform));
        return enabled.map((x) => platformKey(x)).includes(p);
      });
    }
    const results = [];
    const errors = [];
    let created = 0;
    let updated = 0;
    let followerSync = null;
    let summarySync = null;
    let staleLinks = null;

    // ⚠️ 无人值守回采：数据回采用**无头 Chrome**，不弹窗。
    //   · 采集前记下调试端口状态；
    //   · 端口空闲 → 本方法直接起无头实例（复用同 profile 登录态），采完统一关掉；
    //   · 端口被占（用户正在发布/浏览器开着）→ 不另起实例，直接复用，采完不关；
    //   · 电脑没开机 / worker 没跑 → 本机就没有采集进程，等下次开机调度再采（catchUp）。
    // mock / manual 两条路径不碰浏览器，完全不受影响。
    const realRun = records.length && !opts.mock && !opts.manual;
    let cdp = null;
    let ownedHeadless = false;
    if (realRun) {
      cdp = await import('../publisher/core/cdp.mjs');
      // 端口当前是否已有浏览器。有 → 复用别人的（不关）；没有 → 我们启无头（要关）。
      const wasAlive = await cdp.alive();
      if (!wasAlive) {
        await cdp.ensureChrome({ headless: true });   // 复用同 profile 登录态，不弹窗
        ownedHeadless = true;
      }
    }

    try {
    // ---- ① 链接回读前置（2026-12-14 修断链，跑在浏览器窗口确立之后）----
    // 断链是什么：syncLinks 是唯一同时补 post_url + 把 publish_status 推到「已发布」
    // 的环节，但全库只有手动命令会调它 → 人工点发布后链接永远空、状态永远
    // 「等待人工确认」→ findPublishedRecords 永远捞不到 → 数据回不来。
    // 修法：发布时刻已过 30 分钟、post_url 还空的任务，自动无头回读一次；
    // 成功 → 状态推进「已发布」→ 本次 records 需要重查才含新回读的，重查一遍。
    // 失败不阻断 —— errors 里记录，下一轮（明天）再试。
    staleLinks = await this._syncStaleLinks(opts);
    if (staleLinks.relinked > 0) {
      // 回读成功 → 状态推进「已发布」→ 本次 records 重查一遍才含新回读的
      records = await this.findPublishedRecords();
    }

    const { collectors } = await import('../publisher/index.mjs');
    for (const rec of records) {
      // 该平台没有采集器（如快手）：跳过，不当作错误天天刷「采集无数据」
      const platKey = platformKey(first(rec.platform));
      if (!collectors[platKey]) {
        results.push({ publish_id: rec.publish_id, skipped: `no_collector:${platKey}` });
        continue;
      }
      // 幂等：今天已有快照就跳过（除非 force）
      if (!opts.force && !opts.mock && !opts.manual) {
        const existing = await this.metricsFor(rec.publish_id);
        const today = fmtDate(new Date());
        const already = existing.some((m) => fmtDate(parseDatetime(m.collected_at) || new Date(0)) === today);
        if (already) {
          results.push({ publish_id: rec.publish_id, skipped: 'already_today' });
          continue;
        }
      }
      try {
        const r = await this.collectForPublish(rec, opts);
        results.push({ publish_id: rec.publish_id, ...r });
        created += r.created || 0;
        updated += r.updated || 0;
      } catch (e) {
        // 采集失败保留上次成功值（不写新快照=旧数据仍在），并明确标注
        const prev = await this.metricsFor(rec.publish_id).catch(() => []);
        errors.push({ publish_id: rec.publish_id, error: e.message, kept_previous: prev.length > 0 });
        results.push({ publish_id: rec.publish_id, error: e.message, kept_previous: prev.length > 0 });
      }
    }

      // 账号粉丝快照（复用同一个无头 Chrome 窗口）与一帖一行的作品表现派生字段
      if (!opts.dryRun && !opts.mock && !opts.manual) {
        followerSync = await this._collectFollowerSnapshots();
        summarySync = await this._refreshPostSummaries();
      }

    } finally {
      // 无头实例只在我们自己启动时要关；复用用户正在用的浏览器时绝不能关。
      if (ownedHeadless && cdp) {
        try { await cdp.shutdownChrome(); } catch { /* 关不掉也不影响已写入的数据 */ }
      }
    }

    return { collected: results, total_created: created, total_updated: updated, errors, link_sync: staleLinks, follower_sync: followerSync, summary_sync: summarySync };
  }

  /** 读取启用的平台列表（config.json 的 publish.platforms 去掉 publish.disabled；空=全部） */
  _enabledPlatforms() {
    try {
      const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'config.json'), 'utf8'));
      const pub = cfg?.publish || {};
      const disabled = (pub.disabled || []).map((x) => platformKey(x));
      const all = (pub.platforms || []).map((x) => platformKey(x));
      const on = all.filter((id) => !disabled.includes(id));
      return on.length ? on : null;
    } catch { return null; }
  }

  /**
   * 链接回读前置（2026-12-14 修断链）：扫「发布时刻已过 30 分钟、post_url 还空」
   * 的日历任务，自动跑一次无头 syncLinks（collectLinks 抓管理页 → 写 post_url →
   * publish_status 推「已发布」）。复用 collectAll 已确立的浏览器窗口，不额外开关。
   *
   * fail-open：单条失败记入 errors 继续；本方法自身抛错由 collectAll 的外层兜住
   * 也不该发生（内部全 try）——回读是加分项，采集主流程不能被它拖死。
   * @returns {{checked:number, relinked:number, failed:number, skipped_browser?:boolean}}
   */
  async _syncStaleLinks(opts = {}) {
    const out = { checked: 0, relinked: 0, failed: 0 };
    try {
      if (opts.mock || opts.manual) return out;   // mock/人工补录路径不碰浏览器
      const { list, F, where } = await import('../../adapters/feishu/records.mjs');
      const calendar = await list('content_calendar', { all: true });
      const now = Date.now();
      const STALE_MS = 30 * 60_000;   // 发布时刻过了半小时还没链接 = 人已经点过发布但回读没跑
      // 日历状态 2026-12-14 收敛为 4 个（待发布/已完成/放弃/失败），
      // 「准备发布中/等待人工发布」从来没被写入过，从 PENDING 里一并删掉。
      // 要回读链接的就是「过了发布时刻、状态还停在待发布」的 —— 已完成 说明
      // 链接已经回读过了（syncLinks 成功会把 status 推到已完成），再查是重复。
      const PENDING = ['待发布'];
      const stale = calendar.filter((c) => {
        const st = typeof c.status === 'string' ? c.status : (Array.isArray(c.status) ? c.status[0] : '');
        const at = c.scheduled_at ? Date.parse(c.scheduled_at) : 0;
        return PENDING.includes(st) && at && now - at > STALE_MS;
      });
      out.checked = stale.length;
      if (!stale.length) return out;

      const pm = await import('../publish-service/index.mjs');
      const ps = pm.createPublishService();
      for (const task of stale) {
        try {
          // syncLinks 内部：collectLinks 抓平台管理页 → 写 post_url/platform_post_id
          // → publish_status 推「已发布」（只认适配器明确回报的已发布/定时）
          const r = await ps.syncLinks(task);
          if (r && r.written) out.relinked++;
          else out.failed++;
        } catch (e) {
          out.failed++;
          console.log(`  ⚠️ 链接回读失败 ${task.task_id || task._record_id}：${String(e.message).slice(0, 80)}`);
        }
      }
    } catch (e) {
      console.log(`  ⚠️ 链接回读环节异常（不影响采集主流程）：${String(e.message).slice(0, 100)}`);
    }
    return out;
  }

  /** 人工补录便捷入口 */
  async recordManual(publishId, numbers) {
    return this.collectForPublish(publishId, { manual: numbers });
  }

  // ---------- 复盘 ----------

  /**
   * 生成一条发布记录的复盘，写入 reviews。
   * @param {string} publishId
   * @param {string} period D1/D3/D7/D30/周报
   */
  async generateReview(publishId, period = 'D1') {
    const rec = await this.getPublishRecord(publishId);
    if (!rec) throw new Error(`发布记录不存在：${publishId}`);
    const metrics = await this.metricsFor(publishId);
    if (!metrics.length) throw new Error(`没有数据快照，无法复盘：${publishId}（先采集）`);

    // 汇总各次快照（取最新一次为准，算总量用最后一次的累计值）
    const latest = metrics[metrics.length - 1];
    const numbers = {
      views: latest.views || 0,
      likes: latest.likes || 0,
      comments: latest.comments || 0,
      saves: latest.saves || 0,
      shares: latest.shares || 0,
    };
    const engagement = this._engagementRate(numbers);
    const summaryText = this._reviewPrompt(rec, period, numbers, engagement, metrics);

    let sections;
    if (this.ai) {
      const raw = await this.ai.text('review_analysis', REVIEW_SYSTEM_PROMPT, summaryText);
      sections = this._parseReview(raw);
    } else {
      sections = this._mockReview(rec, period, numbers, engagement);
    }

    const reviewId = `r_${publishId}_${period}`;
    const fields = {
      review_id: reviewId,
      content_id: rec.content_id || '',
      publish_id: publishId,
      review_period: encSelect(periodCN(period)),
      performance_summary: sections.performance_summary,
      views_comparison: sections.views_comparison,
      engagement_comparison: sections.engagement_comparison,
      strengths: sections.strengths,
      weaknesses: sections.weaknesses,
      topic_insights: sections.topic_insights,
      style_insights: sections.style_insights,
      next_actions: sections.next_actions,
      reviewed_at: encDatetime(new Date()),
    };
    const r = await upsertByKey('reviews', 'review_id', fields);
    return { review_id: reviewId, ...r, fields };
  }

  /** 给已发布且到期的作品自动生成 D1/D3/D7/D30 复盘 */
  async ensureDailyReviews() {
    const records = await this.findPublishedRecords();
    const allReviews = await list('reviews', { all: true });
    const done = new Set(allReviews.map((r) => `${r.publish_id}:${periodCN(first(r.review_period))}`));
    const results = [];

    for (const rec of records) {
      const publishedAt = parseDatetime(rec.published_at);
      if (!publishedAt) continue;
      const ageDays = (Date.now() - publishedAt) / 86400000;
      for (const [period, days] of Object.entries(PERIOD_DAYS)) {
        if (ageDays < days) continue;
        const key = `${rec.publish_id}:${periodCN(period)}`;
        if (done.has(key)) continue;
        try {
          const r = await this.generateReview(rec.publish_id, period);
          results.push({ publish_id: rec.publish_id, period, ...r });
        } catch (e) {
          results.push({ publish_id: rec.publish_id, period, error: e.message });
        }
      }
    }
    return { generated: results };
  }

  // ---------- 内部 ----------

  /** 原生采集一个平台的流量数据（只读创作者后台，无头 Chrome） */
  async _collectViaBrowser(rec, platform, postUrl) {
    try {
      // 工程目录名从 publish_id 剥掉 p_ 前缀 —— local/publish/ 下的目录名是 `${task_id}`。
      const episodeId = String(rec.publish_id || '').replace(/^p_/, '');
      let p = {};
      try {
        const file = path.join(PUBLISH_DIR, episodeId, 'publish.json');
        if (fs.existsSync(file)) p = (JSON.parse(fs.readFileSync(file, 'utf8')).platforms || {})[platform] || {};
      } catch { p = {}; }
      const { collectMetrics } = await import('../publisher/index.mjs');
      const m = await collectMetrics(platform, { url: postUrl, p }, { startChrome: false });
      if (!m) return null;
      if (m.views == null && m.likes == null && m.favorites == null) return null;
      return m;
    } catch (e) {
      throw new Error(`浏览器采集失败：${e.message.split('\n')[0]}`);
    }
  }

  _mockNumbers(seed) {
    // 稳定伪随机：同一 publish_id 每次得到相同数字，便于复现
    let h = 0;
    for (const c of String(seed)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    const rnd = (n) => (h = (h * 1103515245 + 12345) >>> 0) % n;
    return {
      views: 1000 + rnd(9000),
      likes: 50 + rnd(500),
      comments: 5 + rnd(80),
      saves: 10 + rnd(150),
      shares: 2 + rnd(50),
    };
  }

  /** 账号粉丝日快照：每个启用账号一天一行，幂等 upsert */
  async _collectFollowerSnapshots() {
    const accounts = (await list('accounts', { all: true }).catch(() => [])).filter((a) => first(a.status) !== '停用');
    const keys = [...new Set(accounts.map((a) => platformKey(first(a.platform))).filter(Boolean))];
    const r = await collectFollowers(keys);
    const today = fmtDate(new Date());
    const now = encDatetime(new Date());
    let synced = 0;
    for (const a of accounts) {
      const k = platformKey(first(a.platform));
      const data = r.results[k];
      if (!data) continue;
      const fields = {
        metric_id: `f_${a.account_id}_${today}`,
        account_id: a.account_id || '',
        platform: encSelect(platformCN(k)),
        day: today,
        followers: encNumber(data.total),
        follower_gain: encNumber(data.follower_gain),
        following: encNumber(data.following),
        total_posts: encNumber(data.total_posts),
        collected_at: now,
        source: encSelect('浏览器读取'),
      };
      await upsertByKey('account_metrics', 'metric_id', fields);
      if (a._record_id) await update('accounts', a._record_id, { followers: encNumber(data.total) });
      synced++;
    }
    return { synced, errors: r.errors };
  }

  /** 跨平台互动值：留存平台原始口径，同时给一个可比较的加权数 */
  _interactionValue(n, platform) {
    const w = platform === 'douyin' ? { comments: 3, saves: 2, shares: 4 }
      : platform === 'xhs' ? { comments: 2, saves: 2, shares: 1 }
        : { comments: 1, saves: 1, shares: 1 };
    const numOf = (v) => Number(v) || 0;
    return Math.round(numOf(n.likes) + w.comments * numOf(n.comments) + w.saves * numOf(n.saves) + w.shares * numOf(n.shares));
  }

  /** 把最新快照派生到发布记录：一帖一行，给人读、给仪表盘聚合 */
  async _refreshPostSummaries() {
    const pubs = await list('publish_records', { all: true }).catch(() => []);
    const contents = await list('contents', { all: true }).catch(() => []);
    const accounts = await list('accounts', { all: true }).catch(() => []);
    const titleBy = new Map(contents.map((c) => [c.content_id, c.platform_title || c.content_title || '']));
    const pillarsBy = new Map(accounts.map((a) => [a.account_id, a.content_pillars || []]));
    const latestBy = new Map();
    const byAccount = new Map();
    for (const pub of pubs) {
      const ms = await this.metricsFor(pub.publish_id).catch(() => []);
      if (!ms.length) continue;
      ms.sort((a, b) => (parseDatetime(b.collected_at) || 0) - (parseDatetime(a.collected_at) || 0));
      latestBy.set(pub.publish_id, ms[0]);
      const aid = first(pub.account_id) || ms[0].account_id || '';
      if (!byAccount.has(aid)) byAccount.set(aid, []);
      byAccount.get(aid).push(Number(ms[0].views) || 0);
    }
    let updated = 0;
    for (const pub of pubs) {
      const m = latestBy.get(pub.publish_id);
      if (!m) continue;
      const aid = first(pub.account_id) || m.account_id || '';
      const k = platformKey(first(pub.platform) || first(m.platform));
      const nums = { views: Number(m.views) || 0, likes: Number(m.likes) || 0, comments: Number(m.comments) || 0, saves: Number(m.saves) || 0, shares: Number(m.shares) || 0 };
      const peers = byAccount.get(aid) || [];
      let median = null;
      if (peers.length >= 5) {
        const sorted = [...peers].sort((a, b) => a - b);
        median = sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
      }
      const r = median && median > 0 ? Number((nums.views / median).toFixed(2)) : null;
      const ageDays = pub.published_at ? (Date.now() - (parseDatetime(pub.published_at) || Date.now())) / 86400000 : 0;
      const fields = {
        work_title: titleBy.get(pub.content_id) || '',
        views: encNumber(nums.views),
        likes: encNumber(nums.likes),
        comments: encNumber(nums.comments),
        saves: encNumber(nums.saves),
        shares: encNumber(nums.shares),
        engagement_rate: encNumber(m.engagement_rate),
        interaction_value: encNumber(this._interactionValue(nums, k)),
        views_delta: encNumber(m.views_delta),
        relative_score: encNumber(r),
        need_attention: Boolean((r != null && r < 0.5) || (ageDays > 7 && nums.views === 0)),
        content_pillars: pillarsBy.get(aid) || [],
      };
      await update('publish_records', pub._record_id, fields);
      updated++;
    }
    return { updated, posts: pubs.length };
  }

  _engagementRate(n) {
    const views = Number(n.views) || 0;
    if (!views) return null;
    const interactions = ['likes', 'comments', 'saves', 'favorites', 'shares']
      .reduce((s, k) => s + (Number(n[k]) || 0), 0);
    return Number((interactions / views).toFixed(4));
  }

  _reviewPrompt(rec, period, numbers, engagement, metrics) {
    return [
      `发布记录：${rec.publish_id}`,
      `内容：${rec.content_id || ''}`,
      `平台：${Array.isArray(rec.platform) ? rec.platform[0] : rec.platform}`,
      `复盘周期：${period}`,
      `快照数：${metrics.length}`,
      `最新数据：播放/浏览 ${numbers.views}，点赞 ${numbers.likes}，评论 ${numbers.comments}，收藏 ${numbers.saves}，分享 ${numbers.shares}，互动率 ${engagement ?? '未知'}`,
      '请按 JSON 输出字段：performance_summary, views_comparison, engagement_comparison, strengths, weaknesses, topic_insights, style_insights, next_actions',
    ].join('\n');
  }

  /**
   * 把 AI 返回的任意值转成可写入飞书文本字段的字符串。
   * 有些模型（如 NIM）会不遵守「纯字符串」要求，返回嵌套对象/数组，
   * 直接写入会触发 800010407（cell value shape 不匹配）。
   */
  _toText(v, depth = 0) {
    if (v == null) return '';
    if (typeof v === 'string') return v.trim();
    if (typeof v === 'number' || typeof v === 'boolean') return String(v);
    if (depth > 2) return JSON.stringify(v);
    if (Array.isArray(v)) {
      return v.map((x) => (typeof x === 'object' && x !== null ? this._toText(x, depth + 1) : String(x))).join('\n');
    }
    if (typeof v === 'object') {
      // 优先取常见的叙述字段，否则把键值对铺成「key: value」
      for (const k of ['summary', 'text', 'description', 'insight', 'assessment', 'value']) {
        if (v[k] != null && typeof v[k] !== 'object') return String(v[k]);
      }
      const lines = [];
      for (const [k, val] of Object.entries(v)) {
        if (val == null) continue;
        if (typeof val === 'object') {
          const sub = this._toText(val, depth + 1);
          if (sub) lines.push(`${k}：${sub}`);
        } else {
          lines.push(`${k}：${val}`);
        }
      }
      return lines.join('\n');
    }
    return String(v);
  }

  _parseReview(raw) {
    const keys = [
      'performance_summary', 'views_comparison', 'engagement_comparison',
      'strengths', 'weaknesses', 'topic_insights', 'style_insights', 'next_actions',
    ];
    try {
      const m = String(raw).match(/\{[\s\S]*\}/);
      const obj = m ? JSON.parse(m[0]) : {};
      const out = {};
      for (const k of keys) out[k] = this._toText(obj[k]).slice(0, 2000);
      return out;
    } catch {
      return { performance_summary: String(raw).slice(0, 500), next_actions: '（AI 输出解析失败，保留原文）' };
    }
  }

  _mockReview(rec, period, numbers, engagement) {
    return {
      performance_summary: `【${period}】播放 ${numbers.views}，点赞 ${numbers.likes}，互动率 ${engagement ?? 'N/A'}（mock 数据）`,
      views_comparison: '暂无历史同期对比数据',
      engagement_comparison: '互动率基于最新快照估算',
      strengths: '发布流程顺畅，内容按时上线',
      weaknesses: '样本量不足，结论仅供参考',
      topic_insights: '建议持续观察同选题表现',
      style_insights: '建议关注标题与封面的点击率',
      next_actions: '补齐真实数据后重新生成复盘',
    };
  }
}

const REVIEW_SYSTEM_PROMPT =
  '你是自媒体数据分析师。基于给定的作品数据，输出严格的 JSON 复盘报告，字段：' +
  'performance_summary（数据表现总评）、views_comparison（播放量对比）、engagement_comparison（互动率对比）、' +
  'strengths（亮点）、weaknesses（不足）、topic_insights（选题洞察）、style_insights（风格洞察）、' +
  'next_actions（下一步行动）。不要输出 JSON 之外的文字。';

/** 便捷工厂 */
export function createMetricsService(opts) {
  return new MetricsService(opts);
}
