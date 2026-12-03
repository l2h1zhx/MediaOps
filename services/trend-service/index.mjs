/**
 * 热点采集服务（P4）
 *
 * 复用上游 trend_collector（Python）做数据源采集：内置微博/抖音/知乎/B站/百度/头条 +
 * 自定义 RSS/HTTP/Python 脚本，统一走 v1 JSON 协议。
 *
 * 本模块（JS）只做三件事：
 *   1. 用 Node 子进程调 Python worker，按 config/trend-sources.json 的 enabled 来源逐源采集
 *   2. 把采集结果（items）映射写入飞书 trends 表（按 dedup_key 幂等）
 *   3. 用 AI Gateway 对每条热点做摘要（trend_summary 任务，可选）
 *
 * 对外接口：
 *   collectAll({ withSummary })   采集全部启用来源 → 写飞书 → 返回 {source, created, updated, errors}
 *   collectSource(sourceId)       只采集指定来源
 *   summarizeTrends(limit)        给 trends 表里没有摘要的热点补摘要
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { list, get, update, create, upsertByKey, batchCreate, batchUpdate, F, where, encSelect, encNumber, encDatetime, fmtDateTime } from '../../adapters/feishu/records.mjs';
import { createGateway } from '../ai-gateway.mjs';
import { collectorProxyEnv } from '../../adapters/net/system-proxy.mjs';
import { platformCN } from '../../adapters/feishu/labels.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const SOURCES_CONFIG = path.join(ROOT, 'config', 'trend-sources.json');
const TREND_COLLECTOR_DIR = path.join(ROOT, 'adapters', 'trend_collector');
// worker 以模块方式运行：cd 到 trend_collector 目录后 python -m core.worker
const WORKER_MODULE = 'core.worker';
const BUILTIN_MODULE = 'core.builtin';
const BUILTIN_SCRIPT = path.join(TREND_COLLECTOR_DIR, 'core', 'builtin.py');
const BUILTIN_IDS = new Set(['weibo', 'douyin', 'zhihu', 'bilibili', 'baidu', 'toutiao']);
const BUILTIN_LABELS = {
  weibo: '微博', douyin: '抖音', zhihu: '知乎',
  bilibili: 'B站', baidu: '百度', toutiao: '头条',
};

/** Python 解释器（可被环境变量覆盖；缺省用系统 python3） */
const PYTHON = process.env.MEDIAOPS_PYTHON || 'python3';

/**
 * 每个平台每轮最多写入多少条。
 *
 * 上游 6 个平台返回的都是「已按热度严格降序」的榜单（实测：微博/抖音/知乎/
 * 百度/头条，降序违例数均为 0），所以取前 N 条 = 取该平台最热的 N 条，
 * 不需要再排序、也不会漏掉爆款。第 10 名之后基本是长尾，进库只会稀释
 * 有限的评估吞吐（topic-plan 每轮实际只能评 14~18 条）。
 *
 * 要全量就设成 0（不截断）。可用环境变量临时改，便于对比测试。
 */
const MAX_PER_PLATFORM = (() => {
  const raw = process.env.MEDIAOPS_MAX_PER_PLATFORM;
  const n = raw === undefined ? 10 : Number(raw);
  // 0 或负数 = 不截断（全量）。注意不能用 `Number(x) || 10`，
  // 那会把显式的 0 静默吞成 10，配了等于没配。
  return Number.isFinite(n) && n > 0 ? n : Infinity;
})();

/** 飞书 +record-batch-create 单次上限 200 条（CLI 帮助原文），取上限 */
const BATCH_SIZE = 200;

/** sha256 前 24 位（与协议层 generate id 的规则一致，缺 id 时兜底用） */
function hashKey(str) {
  return crypto.createHash('sha256').update(String(str), 'utf8').digest('hex').slice(0, 24);
}

/** 把数组切成定长块 */
function chunked(arr, size) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

export class TrendService {
  /**
   * @param {object} [opts] { gateway }
   */
  constructor(opts = {}) {
    this.ai = opts.gateway || null;
  }

  // ---------- 配置 ----------

  /** 读取 config/trend-sources.json；没有就报引导 */
  /**
   * 从飞书「采集配置」表读启用状态。
   *
   * 设计取舍：表是**覆盖层**，不是唯一来源。
   *   - 表里有记录  → 以表为准：勾了「是否启用」的才采，刷新间隔取表里的值
   *   - 表里没记录  → 退回 JSON（首次部署、或用户把表清空了）
   *   - 表读不到    → 也退回 JSON，且不抛错（飞书挂了不该连采集一起停）
   *
   * 为什么保留 JSON 兜底而不是「删表只读表」：表在云端，飞书授权过期、
   * 网络抖动都会让读取失败。采集是每 2 小时一轮的常驻任务，不能因为它挂掉。
   *
   * 返回 null 表示「表不可用，请走 JSON」；返回数组表示「表说了算」。
   * @returns {Promise<Array|null>}
   */
  async readSourcesFromTable() {
    let rows;
    try {
      rows = await list('sources', { all: true });
    } catch (e) {
      // 读不到不是错误，是「没配置」；调用方会退回 JSON
      return { rows: null, error: e.message };
    }
    if (!rows.length) return { rows: null, error: '' };

    const out = [];
    for (const r of rows) {
      const id = String(r.source_id || '').trim();
      if (!id) continue;
      // 飞书 checkbox 读回是 true/false；历史数据可能是 1/0 或缺失
      const rawEnabled = r.enabled;
      const enabled = rawEnabled === true || rawEnabled === 1 || rawEnabled === 'true';
      // refresh_interval 为分钟还是秒：表里存的是秒（600），与 JSON 的 refresh_seconds 对齐
      const refresh = Number(r.refresh_interval) || 0;
      const platform = Array.isArray(r.platform) ? r.platform[0] : r.platform;
      const script = String(r.collector_path || '').trim();
      const name = String(r.source_name || '').trim();

      const item = {
        id,
        label: name || BUILTIN_LABELS[id] || id,
        enabled,
        platform: platform || id,
        _fromTable: true,
      };
      if (refresh > 0) item.refresh_seconds = refresh;

      if (BUILTIN_IDS.has(id)) {
        // 内置平台：执行方式固定走 builtin.py，表里的 collector_path 只作展示
        item.type = 'python';
        item.script = '__builtin__';
        item.default = ['weibo', 'douyin', 'zhihu'].includes(id);
      } else {
        item.type = String(Array.isArray(r.source_type) ? r.source_type[0] : r.source_type || 'rss');
        // rss/http 源：采集器路径这一列存的是**源地址**（RSS feed / API URL），
        // 要映射到 url 而不是 script。之前只赋给 script，导致从表里加 RSS 源
        // 必然报「缺少 url」—— 表能配，配了跑不起来。
        if (item.type === 'rss' || item.type === 'http') {
          if (script && script !== '__builtin__') item.url = script;
        } else if (script && script !== '__builtin__') {
          item.script = script;
        }
        item.default = false;
      }
      out.push(item);
    }
    return { rows: out, error: '' };
  }

  /**
   * 读取采集源配置。**优先飞书表，退回 JSON 文件。**
   *
   * 顺序：
   *   1. 读「采集配置」表 —— 有记录就以表为准（人在飞书里勾选/取消即生效）
   *   2. 表为空或读不到 → 退回 config/trend-sources.json
   *
   * 为什么这么排：表是给人用的控制台，改它应该立即影响采集；JSON 是
   * 部署时的默认值。表在云端，飞书授权过期/网络抖动时读不到，那种情况
   * 下必须还能靠 JSON 跑起来，否则一次授权过期就让采集全线停摆。
   *
   * @returns {Promise<{doc:object, sources:Array, from:string}>}
   */
  async readSourcesConfig() {
    if (!fs.existsSync(SOURCES_CONFIG)) {
      throw new Error(
        `缺少 ${path.relative(ROOT, SOURCES_CONFIG)}。先：cp config/trend-sources.example.json config/trend-sources.json`
      );
    }
    const doc = JSON.parse(fs.readFileSync(SOURCES_CONFIG, 'utf8'));

    // 环境变量可临时跳过内置平台（本地调试/上游不可达时用），不改配置文件
    const skipBuiltin = process.env.MEDIAOPS_SKIP_BUILTIN === '1';

    // ---- 1. 优先读表 ----
    const table = await this.readSourcesFromTable();
    if (table.rows && table.rows.length) {
      const enabled = table.rows.filter((s) => s.enabled !== false);
      // 表里全被取消勾选也是「表说了算」——那就是用户想让采集停，不该退回 JSON
      return { doc, sources: enabled, from: 'table', tableError: table.error };
    }

    // ---- 2. 退回 JSON ----
    const custom = (doc.sources || []).filter((s) => s.enabled !== false);
    const sources = [];
    // include_builtin（默认 true）时合并 6 个内置平台（微博/抖音/知乎/B站/百度/头条）
    if (doc.include_builtin !== false && !skipBuiltin) {
      for (const id of BUILTIN_IDS) {
        // 用户配置里显式 enabled=false 的内置平台跳过
        const override = custom.find((s) => s.id === id);
        if (override && override.enabled === false) continue;
        sources.push({
          id,
          label: BUILTIN_LABELS[id],
          type: 'python',
          default: ['weibo', 'douyin', 'zhihu'].includes(id),
          script: '__builtin__',
        });
      }
    }
    // 自定义源（含覆盖内置的）
    for (const s of custom) {
      if (s.enabled === false) continue;
      if (BUILTIN_IDS.has(s.id)) continue; // 内置已在上面
      sources.push(s);
    }
    return { doc, sources, from: 'json', tableError: table.error };
  }

  // ---------- 调 Python worker ----------

  /**
   * 调 Python worker 采集一个来源。
   * @param {object} sourceConfig 来源配置行（含 id/label/type/url/script/...）
   * @param {Record<string,string>} [proxyEnv] 采集子进程的代理变量（见 adapters/net/system-proxy.mjs）
   */
  _collectViaWorker(sourceConfig, proxyEnv = {}) {
    // 内置平台：直接 python -m core.builtin <sourceId>（模块方式，绕开脚本相对 import）
    if (sourceConfig.script === '__builtin__') {
      return new Promise((resolve) => {
        const child = spawn(PYTHON, ['-X', 'utf8', '-m', BUILTIN_MODULE, sourceConfig.id], {
          cwd: TREND_COLLECTOR_DIR,
          stdio: ['pipe', 'pipe', 'pipe'],
          // 内置平台走国内公开接口，不需要节点；但代理变量照样下发 ——
          // no_proxy 里已经排除了内网，多发无害，少发才会出现「本机能通、worker 不通」
          env: { ...process.env, ...proxyEnv },
        });
        let out = '';
        let err = '';
        // 内置平台上游（微博/抖音等公开接口）经常不可达，单源超时设短些，
        // 让并发轮次尽快失败，避免整轮被 worker 超时杀掉
        const timeoutSeconds = sourceConfig.timeout_seconds || 10;
        const timer = setTimeout(() => {
          child.kill('SIGKILL');
          resolve({ ok: false, error: 'timeout', stderr: err.slice(0, 300) });
        }, timeoutSeconds * 1000 + 5000);

        child.stdout.on('data', (d) => (out += d));
        child.stderr.on('data', (d) => (err += d));
        child.on('close', (code, signal) => {
          clearTimeout(timer);
          if (!out.trim()) {
            // 走到了这里说明子进程没吐任何 stdout。这不叫「JSON 格式坏」，
            // 是它压根没产出：要么被信号杀掉，要么自己 exit 非 0 报上游全挂。
            // 早先一律翻成 bad_json，排查时被误导过很久。
            const why = signal
              ? `killed by ${signal}`
              : `exit ${code} 且无输出（多半是上游全部不可达）`;
            resolve({ ok: false, error: `no_output: ${why}`, stderr: err.slice(0, 300) });
            return;
          }
          try {
            const parsed = JSON.parse(out);
            // builtin 输出的是 v1 payload（无 ok 信封），包一层 worker 信封
            resolve({ ok: true, payload: parsed });
          } catch {
            resolve({ ok: false, error: `bad_json (exit ${code})`, stderr: err.slice(0, 300) });
          }
        });
        child.stdin.end();
      });
    }

    // 自定义源：走 worker 协议（stdin JSON → stdout JSON）
    const request = {
      source: {
        id: sourceConfig.id,
        label: sourceConfig.label || sourceConfig.id,
        type: sourceConfig.type || 'rss',
        default: Boolean(sourceConfig.default),
        timeout: sourceConfig.timeout_seconds || 20,
        refresh: sourceConfig.refresh_seconds || 600,
        max_stale: sourceConfig.max_stale_seconds || 86400,
        options: {
          script: sourceConfig.script || (sourceConfig.type === 'python' ? sourceConfig.script : null),
          python: sourceConfig.python || PYTHON,
          args: sourceConfig.args || [],
          url: sourceConfig.url || '',
          // 来源级 env 覆盖（表里给某个源单独配代理时用）；最终以它为准
          env: sourceConfig.env || {},
          memory_mb: 256,
        },
      },
      // 关键：把系统代理下发给 Python 子进程。
      // 早先这里是 {}，导致 worker 里所有境外 RSS 都是直连 —— 本机 curl 通、
      // 采集却全超时，看起来像「源坏了」，其实是子进程根本没有代理变量。
      environment: proxyEnv,
    };

    return new Promise((resolve) => {
      const child = spawn(PYTHON, ['-X', 'utf8', '-m', WORKER_MODULE], {
        cwd: TREND_COLLECTOR_DIR,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let out = '';
      let err = '';
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        resolve({ ok: false, error: 'timeout', stderr: err.slice(0, 300) });
      }, (sourceConfig.timeout_seconds || 20) * 1000 + 5000);

      child.stdout.on('data', (d) => (out += d));
      child.stderr.on('data', (d) => (err += d));
      child.on('close', (code) => {
        clearTimeout(timer);
        try {
          const parsed = JSON.parse(out);
          resolve(parsed);
        } catch {
          resolve({ ok: false, error: `bad_json (exit ${code})`, stderr: err.slice(0, 300) });
        }
      });
      child.stdin.write(JSON.stringify(request));
      child.stdin.end();
    });
  }

  // ---------- 写飞书 ----------

  /**
   * 把 v1 payload 的 items 写入 trends 表。
   * @param {object} payload {version, fetched_at, items:[{id,title,url,published_at,...}]}
   * @param {string} sourceId
   * @param {string} platformLabel 平台显示名（内置平台或自定义）
   */
  async _writeTrends(payload, sourceId, platformLabel) {
    // 只取前 MAX_PER_PLATFORM 条：上游已按热度严格降序（6 平台实测零违例），
    // 前 15 就是该平台最热 15 条，后面是长尾。
    const items = (payload?.items || []).slice(0, MAX_PER_PLATFORM);
    if (!items.length) return { created: 0, updated: 0 };

    const fetchedAt = payload.fetched_at || new Date().toISOString();

    // 一次读回全表，在内存里按 dedup_key 建索引。
    // 早先是每条 upsertByKey（先 list 再 update/create），232 条 = 464 次 API 往返，
    // 实测直接跑不完被打断（exit 137）。这里把「232 次查」压成「1 次查」。
    const existing = new Map();
    const rows = await list('trends', { all: true });
    for (const r of rows) {
      const k = r.dedup_key;
      if (k) existing.set(String(k), r._record_id);
    }

    const toCreate = [];
    const toUpdate = [];
    // 同一次采集里可能出现重复项：同一 feed 里两条内容标题完全相同、或
    // 采集器给的 id 撞车。此时两条会算出同一个 dedup_key，而它对应同一个
    // record_id —— 批量更新就会报 "Duplicate record ids are not allowed"，
    // 整批 200 条一起失败。这里用 seen 集合按 dedup_key 去重，保留第一次出现的。
    const seen = new Set();
    for (const it of items) {
      // 条目标识。正常情况协议层归一化时已给出 it.id（sha256 前 24 位）；
      // 但采集器若漏了归一化，it.id 会是 undefined —— 此时所有条目会撞成
      // 同一个 "undefined" 键，整平台只写进一条（实测踩过，且错误被误报成
      // not_found，排查方向完全跑偏）。所以这里兜一层：没有 id 就用 URL/标题
      // 现算指纹，宁可哈希重算，也不要静默塌成一条。
      // 协议层给的 id 是 sha256 前 24 位（纯十六进制）。但 RSS 采集器有时直接把
      // **URL 本身**当 id —— 这串前 24 字符对同一站点是同一个前缀
      // （`https://www.ithome.com/1/036/` 正好 29 字符），截断后 60 条全撞成一个，
      // 结果是"采集了 60 条只进 1 条"。所以先判形态，不是哈希就自己算哈希。
      const rawId = it.id == null ? '' : String(it.id);
      const itemId = /^[0-9a-f]{24}$/.test(rawId)
        ? rawId
        : hashKey(it.url || it.title || rawId).slice(0, 24);
      const dedupKey = `${sourceId}::${itemId}`;
      if (seen.has(dedupKey)) continue;
      seen.add(dedupKey);
      const heatVal = it.heat?.value ?? it.heat_score ?? it.score ?? null;
      const fields = {
        trend_id: `t_${sourceId}_${itemId}`.replace(/[^\w-]/g, '_'),
        source_id: sourceId,
        platform: encSelect(platformLabel),
        keyword: it.keyword || '',
        title: it.title || '',
        url: it.url || '',
        published_at: encDatetime(it.published_at || null),
        collected_at: encDatetime(fetchedAt),
        heat_score: encNumber(heatVal),
        summary: it.summary || '',
        dedup_key: dedupKey,
        trend_status: encSelect('新采集'),
      };
      const rid = existing.get(dedupKey);
      if (rid) toUpdate.push({ record_id: rid, fields });
      else toCreate.push(fields);
    }

    // 飞书批量接口单次上限 500 条，分块走。
    // 批量接口是**整批原子**的：一条坏（重复 record_id、主键冲突）200 条全废。
    // 所以失败时降级成逐条重试，让坏的那条单独失败、其余照常入库。
    for (const chunk of chunked(toCreate, BATCH_SIZE)) {
      try {
        await batchCreate('trends', chunk);
      } catch {
        for (const one of chunk) {
          try { await batchCreate('trends', [one]); } catch { /* 单条冲突跳过 */ }
        }
      }
    }
    for (const chunk of chunked(toUpdate, BATCH_SIZE)) {
      try {
        await batchUpdate('trends', chunk);
      } catch {
        for (const one of chunk) {
          try { await batchUpdate('trends', [one]); } catch { /* 单条冲突跳过 */ }
        }
      }
    }

    return { created: toCreate.length, updated: toUpdate.length };
  }

  // ---------- 采集 ----------

  /**
   * 采集全部启用来源。
   * @param {object} [opts] { withSummary, concurrency, onSource }
   *   withSummary   采集后给无摘要的热点补摘要
   *   concurrency   并发采集数（默认 4）。8GB Mac 上避免同时起太多 Python 进程；
   *                 同时把整轮耗时压到≈单源超时，防止 worker 整轮超时被杀
   * @returns {Promise<object>}
   */
  async collectAll(opts = {}) {
    const { withSummary = false, concurrency = 4 } = opts;
    const { sources } = await this.readSourcesConfig();
    if (!sources.length) return { collected: [], total_created: 0, total_updated: 0, errors: [] };

    const results = [];
    let totalCreated = 0;
    let totalUpdated = 0;
    const errors = [];

    // 并行采集 + 并发限制：单源失败不中断整轮（collectSource 内部已容错）。
    // 用共享队列 + 固定数量 worker，天然按源逐个推进、互不阻塞。
    const srcQueue = [...sources];
    const workerCount = Math.min(concurrency, srcQueue.length);
    const runWorker = async () => {
      while (srcQueue.length) {
        const src = srcQueue.shift();
        try {
          const r = await this.collectSource(src.id);
          results.push({ source: src.id, ...r });
          totalCreated += r.created;
          totalUpdated += r.updated;
        } catch (e) {
          errors.push({ source: src.id, error: e.message });
          results.push({ source: src.id, error: e.message });
        }
      }
    };
    await Promise.all(Array.from({ length: workerCount }, runWorker));

    if (withSummary) {
      try {
        const s = await this.summarizeTrends();
        results.push({ source: 'summary', summarized: s.summarized });
      } catch (e) {
        errors.push({ source: 'summary', error: e.message });
      }
    }

    return { collected: results, total_created: totalCreated, total_updated: totalUpdated, errors };
  }

  /**
   * 只采集一个来源。
   * @param {string} sourceId
   */
  async collectSource(sourceId) {
    const { sources } = await this.readSourcesConfig();
    const src = sources.find((s) => s.id === sourceId);
    if (!src) throw new Error(`数据源不存在：${sourceId}`);

    // 内置平台走 core.builtin 模块（-m 方式）：config 里 script 已标记 __builtin__，
    // 或 type=python 且没 script（老配置）时也转成内置
    const isBuiltin = src.script === '__builtin__' || (src.type === 'python' && !src.script);
    if (isBuiltin) {
      src.script = '__builtin__'; // 标记，_collectViaWorker 里转成 python -m core.builtin <platform>
      src.args = [sourceId];
    }

    // 系统代理每轮取一次（内部有 30 秒缓存）：境外 RSS 必须过节点才通。
    // 内置平台（微博等）在国内，no_proxy 已排除内网，下发代理不影响它们。
    const proxyEnv = await collectorProxyEnv();
    const raw = await this._collectViaWorker(src, proxyEnv);
    if (!raw.ok) {
      throw new Error(`采集失败（${sourceId}）：${raw.error}${raw.stderr ? ' — ' + raw.stderr : ''}`);
    }

    // 写进热点库「平台」列的值必须是**平台**，不是「来源名称」。
    // 表里「来源名称」是给人看的（如 "Hacker News 首页"），「平台」才是看板的分组键。
    // 早先用 src.label 当平台，同平台加两个源（YouTube 两个频道）就会在看板上
    // 裂成两列各自为零散数据 —— 和之前中英文双份是同一类错。
    const platformLabel = platformCN(src.platform || src.id) || src.label || src.id;
    const { created, updated } = await this._writeTrends(raw.payload, sourceId, platformLabel);
    return { created, updated, items: raw.payload?.items?.length || 0 };
  }

  // ---------- 摘要（可选，走 AI） ----------

  /**
   * 给 trends 表里没有摘要的热点补摘要。
   * @param {number} [limit] 最多处理条数
   */
  async summarizeTrends(limit = 50) {
    if (!this.ai) {
      // 无 gateway 时跳过（不强制）
      return { summarized: 0, skipped: 'no_gateway' };
    }
    const rows = await list('trends', {
      filter: where(F.eq('summary', ''), F.eq('trend_status', '新采集')),
      limit,
    });
    let summarized = 0;
    for (const row of rows) {
      const title = row.title || '';
      if (!title) continue;
      const summary = await this.ai.text('trend_summary', '你是热点分析师，用一两句话概括这个热点是什么、为什么热。', `标题：${title}`);
      await update('trends', row._record_id, { summary, trend_status: '已分析' });
      summarized++;
    }
    return { summarized };
  }
}

/** 便捷工厂 */
export function createTrendService(opts) {
  return new TrendService(opts);
}