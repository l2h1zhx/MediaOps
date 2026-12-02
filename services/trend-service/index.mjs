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
  readSourcesConfig() {
    if (!fs.existsSync(SOURCES_CONFIG)) {
      throw new Error(
        `缺少 ${path.relative(ROOT, SOURCES_CONFIG)}。先：cp config/trend-sources.example.json config/trend-sources.json`
      );
    }
    const doc = JSON.parse(fs.readFileSync(SOURCES_CONFIG, 'utf8'));
    const custom = (doc.sources || []).filter((s) => s.enabled !== false);
    const sources = [];
    // 环境变量可临时跳过内置平台（本地调试/上游不可达时用），不改配置文件
    const skipBuiltin = process.env.MEDIAOPS_SKIP_BUILTIN === '1';
    // include_builtin（默认 true）时合并 6 个内置平台（微博/抖音/知乎/B站/百度/头条）
    if (doc.include_builtin !== false && !skipBuiltin) {
      for (const id of ['weibo', 'douyin', 'zhihu', 'bilibili', 'baidu', 'toutiao']) {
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
    return { doc, sources };
  }

  // ---------- 调 Python worker ----------

  /**
   * 调 Python worker 采集一个来源。
   * @param {object} sourceConfig 来源配置行（含 id/label/type/url/script/...）
   * @param {string} builtinScript builtin.py 路径（内置平台用）
   */
  _collectViaWorker(sourceConfig) {
    // 内置平台：直接 python -m core.builtin <sourceId>（模块方式，绕开脚本相对 import）
    if (sourceConfig.script === '__builtin__') {
      return new Promise((resolve) => {
        const child = spawn(PYTHON, ['-X', 'utf8', '-m', BUILTIN_MODULE, sourceConfig.id], {
          cwd: TREND_COLLECTOR_DIR,
          stdio: ['pipe', 'pipe', 'pipe'],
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
          env: sourceConfig.env || {},
          memory_mb: 256,
        },
      },
      environment: {},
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
    for (const it of items) {
      // 条目标识。正常情况协议层归一化时已给出 it.id（sha256 前 24 位）；
      // 但采集器若漏了归一化，it.id 会是 undefined —— 此时所有条目会撞成
      // 同一个 "undefined" 键，整平台只写进一条（实测踩过，且错误被误报成
      // not_found，排查方向完全跑偏）。所以这里兜一层：没有 id 就用 URL/标题
      // 现算指纹，宁可哈希重算，也不要静默塌成一条。
      const itemId = String(it.id || hashKey(it.url || it.title || '')).slice(0, 24);
      const dedupKey = `${sourceId}::${itemId}`;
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

    // 飞书批量接口单次上限 500 条，分块走
    for (const chunk of chunked(toCreate, BATCH_SIZE)) await batchCreate('trends', chunk);
    for (const chunk of chunked(toUpdate, BATCH_SIZE)) await batchUpdate('trends', chunk);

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
    const { sources } = this.readSourcesConfig();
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
    const { sources } = this.readSourcesConfig();
    const src = sources.find((s) => s.id === sourceId);
    if (!src) throw new Error(`数据源不存在：${sourceId}`);

    // 内置平台走 core.builtin 模块（-m 方式）：config 里 script 已标记 __builtin__，
    // 或 type=python 且没 script（老配置）时也转成内置
    const isBuiltin = src.script === '__builtin__' || (src.type === 'python' && !src.script);
    if (isBuiltin) {
      src.script = '__builtin__'; // 标记，_collectViaWorker 里转成 python -m core.builtin <platform>
      src.args = [sourceId];
    }

    const raw = await this._collectViaWorker(src);
    if (!raw.ok) {
      throw new Error(`采集失败（${sourceId}）：${raw.error}${raw.stderr ? ' — ' + raw.stderr : ''}`);
    }

    const platformLabel = isBuiltin ? src.label : src.label || src.id;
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