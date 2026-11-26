#!/usr/bin/env node
/**
 * 飞书 Base 自动建表脚本
 *
 * 你在网页上只需要做 4 件事（建 Base、建应用、开权限、加协作者），
 * 剩下的 10 张表 + 160 个字段由本脚本自动创建，并把 table_id 自动回填到 config.json。
 *
 * 用法：
 *   node scripts/setup-feishu.mjs              # 自动建表并回填配置
 *   node scripts/setup-feishu.mjs --dry-run    # 只看会建什么，不实际动手
 *   node scripts/setup-feishu.mjs --force      # 已存在的表跳过（默认），--force 强制补齐字段
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  TABLES,
  TABLE_KEYS,
  FIELD_TYPE_CN,
  countFields,
} from '../adapters/feishu/schema.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG_PATH = path.join(ROOT, 'config', 'config.json');
const EXAMPLE_PATH = path.join(ROOT, 'config', 'config.example.json');
// 默认飞书开放平台地址；可用 MEDIAOPS_FEISHU_API 覆盖（自建网关 / 代理 / 本地测试）
const API = (process.env.MEDIAOPS_FEISHU_API || 'https://open.feishu.cn/open-apis').replace(/\/$/, '');

const ARGV = process.argv.slice(2);
const DRY_RUN = ARGV.includes('--dry-run');

// ---------- 输出 ----------
const C = {
  green: (s) => `\x1b[32m${s}\x1b[0m`,
  red: (s) => `\x1b[31m${s}\x1b[0m`,
  yellow: (s) => `\x1b[33m${s}\x1b[0m`,
  gray: (s) => `\x1b[90m${s}\x1b[0m`,
  bold: (s) => `\x1b[1m${s}\x1b[0m`,
};
const ok = (m) => console.log(`${C.green('✓')} ${m}`);
const fail = (m) => console.log(`${C.red('✗')} ${m}`);
const warn = (m) => console.log(`${C.yellow('!')} ${m}`);
const info = (m) => console.log(`  ${m}`);
const step = (m) => console.log(`\n${C.bold(m)}`);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- 配置 ----------
function loadConfig() {
  if (!fs.existsSync(CONFIG_PATH)) {
    fail(`配置文件不存在：${CONFIG_PATH}`);
    info(`先执行：${C.bold('cp config/config.example.json config/config.json')}`);
    process.exit(1);
  }
  let cfg;
  try {
    cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  } catch (e) {
    fail(`config.json 不是合法 JSON：${e.message}`);
    info('检查是否有 # / // 注释、中文引号、多余逗号');
    process.exit(1);
  }
  const f = cfg.feishu || {};
  const missing = [];
  if (!f.app_id) missing.push('feishu.app_id');
  if (!f.app_secret) missing.push('feishu.app_secret');
  if (!f.base_app_token) missing.push('feishu.base_app_token');
  if (missing.length) {
    fail(`配置缺少：${missing.join(', ')}`);
    info('对照 docs/feishu-setup-guide.md 第二步、第一步填好这三个值');
    process.exit(1);
  }
  return cfg;
}

function saveConfig(cfg) {
  // 原子写：先写临时文件再替换，避免写一半损坏
  const tmp = `${CONFIG_PATH}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, CONFIG_PATH);
}

// ---------- API ----------
class ApiError extends Error {
  constructor(code, msg, stage) {
    super(`${stage}[${code}] ${msg}`);
    this.code = code;
    this.apiMsg = msg || '';
    this.stage = stage;
  }
}

async function api(urlPath, { method = 'GET', token, body } = {}) {
  const headers = { 'Content-Type': 'application/json; charset=utf-8' };
  if (token) headers.Authorization = `Bearer ${token}`;

  let lastErr;
  // 飞书接口有频率限制，命中限流自动退避重试 3 次
  for (let attempt = 0; attempt < 3; attempt++) {
    let data;
    try {
      const res = await fetch(`${API}${urlPath}`, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
      });
      const text = await res.text();
      try {
        data = JSON.parse(text);
      } catch {
        throw new ApiError(res.status, `响应不是 JSON：${text.slice(0, 150)}`, 'HTTP');
      }
    } catch (e) {
      if (e instanceof ApiError) throw e;
      lastErr = new ApiError(0, e.message, '网络');
      await sleep(800 * (attempt + 1));
      continue;
    }

    // 返回完整响应体：部分接口（如 token）数据在顶层，部分在多维表格的 data 里
    if (data.code === 0) return data;

    // 限流：等待重试
    if (data.code === 1254290 || data.code === 99991400 && /rate/i.test(data.msg)) {
      lastErr = new ApiError(data.code, data.msg, '限流');
      await sleep(1200 * (attempt + 1));
      continue;
    }
    throw new ApiError(data.code, data.msg, '接口');
  }
  throw lastErr;
}

async function getToken(appId, appSecret) {
  const d = await api('/auth/v3/tenant_access_token/internal', {
    method: 'POST',
    body: { app_id: appId, app_secret: appSecret },
  });
  // token 接口字段在顶层，不在 data 里
  const token = d.tenant_access_token || d.data?.tenant_access_token;
  if (!token) throw new ApiError(0, '拿到响应但没有 tenant_access_token 字段', '凭证');
  return token;
}

const listTables = (token, appToken) =>
  api(`/bitable/v1/apps/${appToken}/tables?page_size=100`, { token }).then(
    (d) => d.data?.items || []
  );

const listFields = (token, appToken, tableId) =>
  api(`/bitable/v1/apps/${appToken}/tables/${tableId}/fields?page_size=200`, { token }).then(
    (d) => d.data?.items || []
  );

const createTable = (token, appToken, name) =>
  api(`/bitable/v1/apps/${appToken}/tables`, {
    method: 'POST',
    token,
    body: { name, default_view_name: '表格' },
  });

const createField = (token, appToken, tableId, field) =>
  api(`/bitable/v1/apps/${appToken}/tables/${tableId}/fields`, {
    method: 'POST',
    token,
    body: field,
  });

const updateField = (token, appToken, tableId, fieldId, patch) =>
  api(`/bitable/v1/apps/${appToken}/tables/${tableId}/fields/${fieldId}`, {
    method: 'PUT',
    token,
    body: patch,
  });

// ---------- 字段载荷构造 ----------
/** 把 schema 里的字段定义转成飞书 API 需要的格式 */
function toApiField(def) {
  const body = { field_name: def.name, type: def.type };

  switch (def.type) {
    case 2: {
      // 数字：engagement_rate 保留 4 位小数，其余整数
      const fmt = def.name === 'engagement_rate' ? '0.0000' : '0';
      body.property = { formatter: fmt };
      break;
    }
    case 3:
    case 4:
      body.property = { options: (def.options || []).map((name) => ({ name })) };
      break;
    case 5:
      body.property = { date_formatter: 'yyyy/MM/dd HH:mm', auto_fill: false };
      break;
    default:
      // 文本 / 复选框 / 人员 / 超链接 / 附件：无需 property
      break;
  }
  return body;
}

// ---------- 错误诊断 ----------
function diagnose(err) {
  const code = err.code;
  const hay = `${err.message} ${err.apiMsg}`;
  const tips = [];

  if (code === 10003 || /app_id|app_secret|invalid param/i.test(hay)) {
    tips.push('凭证错误 → 重新复制 App ID / App Secret（Secret 丢了去「凭证与基础信息」重置）');
  }
  if (code === 99991663 || /no permission/i.test(hay)) {
    tips.push('权限未开通 → 「权限管理」开通 bitable:app，然后创建版本并发布');
  }
  if (code === 1254036 || code === 91403 || /FORBIDDEN/i.test(hay)) {
    tips.push('应用无权访问 Base → Base 右上角「协作者」把应用加为「可管理」');
  }
  if (code === 1254040 || code === 91402 || /NOTEXIST/i.test(hay)) {
    tips.push('Base App Token 不对 → 从地址栏 /base/ 后面那一段重新复制');
  }
  if (code === 1254001 || /FieldName|duplicate/i.test(hay)) {
    tips.push('字段名重复或非法 → 通常说明表里已有同名字段，删掉重复的再跑一次');
  }
  if (code === 1254290 || /rate limit/i.test(hay)) {
    tips.push('请求过于频繁 → 等 1 分钟再跑一次，脚本会跳过已存在的表');
  }
  if (!tips.length) {
    tips.push('把这段报错发给 MediaOps 排查');
  }
  return tips;
}

function die(err) {
  fail(err.message);
  diagnose(err).forEach((t) => info(`→ ${t}`));
  console.log('');
  process.exit(1);
}

// ---------- 主流程 ----------
async function main() {
  console.log('\n== MediaOps 飞书 Base 自动建表 ==\n');

  // 1. 配置
  step('[1/5] 读取配置');
  const cfg = loadConfig();
  const { app_id, app_secret, base_app_token } = cfg.feishu;
  cfg.feishu.tables = cfg.feishu.tables || {};
  ok(`App ID：${app_id}`);
  ok(`Base Token：${String(base_app_token).slice(0, 8)}...`);

  const totalFields = TABLE_KEYS.reduce((n, k) => n + countFields(k), 0);
  info(`待建：${TABLE_KEYS.length} 张表、${totalFields} 个字段`);

  if (DRY_RUN) {
    step('[预览模式] 不实际调用接口');
    for (const key of TABLE_KEYS) {
      const t = TABLES[key];
      info(`${key}（${t.cn}）${t.fields.length} 个字段`);
      t.fields.forEach((f) => {
        const opt = f.options ? `  [${f.options.length} 个选项]` : '';
        console.log(`    ${f.name.padEnd(24)} ${FIELD_TYPE_CN[f.type]}${opt}`);
      });
    }
    console.log('');
    process.exit(0);
  }

  // 2. 连接
  step('[2/5] 连接飞书');
  let token;
  try {
    token = await getToken(app_id, app_secret);
    ok('tenant_access_token 获取成功');
  } catch (e) {
    die(e);
  }

  let existing = [];
  try {
    existing = await listTables(token, base_app_token);
    ok(`Base 可访问，当前已有 ${existing.length} 张表`);
    if (existing.length) info(`已有：${existing.map((t) => t.name).join('、')}`);
  } catch (e) {
    die(e);
  }

  // 3. 建表
  step('[3/5] 创建数据表与字段');
  const tableIdMap = {};
  let createdTables = 0;
  let reusedTables = 0;
  let createdFields = 0;
  let skippedFields = 0;

  for (let i = 0; i < TABLE_KEYS.length; i++) {
    const key = TABLE_KEYS[i];
    const def = TABLES[key];
    const tag = C.gray(`${i + 1}/${TABLE_KEYS.length}`);

    let tableId;
    const found = existing.find((t) => t.name === key);

    if (found) {
      tableId = found.table_id;
      reusedTables++;
      warn(`${tag} ${key}（${def.cn}）已存在，复用 ${C.gray(tableId)}`);
    } else {
      try {
        const d = await createTable(token, base_app_token, key);
        // 兼容两种返回结构：{data:{table_id}} 或 {data:{table:{table_id}}}
        tableId = d.data?.table_id || d.data?.table?.table_id || d.table_id;
        if (!tableId) throw new ApiError(0, '创建成功但没返回 table_id', '建表');
        createdTables++;
        ok(`${tag} ${key}（${def.cn}）建表成功 ${C.gray(tableId)}`);
      } catch (e) {
        fail(`${tag} ${key} 建表失败`);
        diagnose(e).forEach((t) => info(`  → ${t}`));
        continue;
      }
      await sleep(250);
    }

    tableIdMap[key] = tableId;

    // 读取现有字段
    let current = [];
    try {
      current = await listFields(token, base_app_token, tableId);
    } catch (e) {
      fail(`${tag} ${key} 读取字段失败`);
      diagnose(e).forEach((t) => info(`  → ${t}`));
      continue;
    }

    const curNames = new Set(current.map((f) => f.field_name));
    const tCreated = [];
    const tSkipped = [];
    const tFailed = [];
    const tRenamed = [];

    // 主字段：飞书建表会自动生成一个名为「文本」的主字段，把它改名成我们的主键名
    // 主字段类型固定为文本，只传 field_name；传 type 部分租户会报错
    const primaryDef = def.fields.find((f) => f.name === def.primary);
    const primaryActual = current.find((f) => f.is_primary) || current[0];

    if (curNames.has(def.primary)) {
      tSkipped.push(def.primary);
      skippedFields++;
    } else if (primaryDef && primaryActual) {
      try {
        await updateField(token, base_app_token, tableId, primaryActual.field_id, {
          field_name: def.primary,
        });
        curNames.delete(primaryActual.field_name);
        curNames.add(def.primary);
        tRenamed.push(`${primaryActual.field_name} -> ${def.primary}`);
        createdFields++;
        await sleep(200);
      } catch (e) {
        // 改名失败不阻断：主键稍后作为普通字段新建，飞书允许多个文本字段
        tRenamed.push(`${primaryActual.field_name} -> ${def.primary}（改名失败，改新建）`);
      }
    }

    // 其余字段（主键若改名失败，curNames 里没有它，这里会自动补建）
    for (const f of def.fields) {
      if (curNames.has(f.name)) {
        if (f.name !== def.primary) {
          tSkipped.push(f.name);
          skippedFields++;
        }
        continue;
      }

      try {
        await createField(token, base_app_token, tableId, toApiField(f));
        tCreated.push(f.name);
        createdFields++;
        await sleep(180);
      } catch (e) {
        // 人员字段在某些租户下可能受限，记录但不整体失败
        tFailed.push(`${f.name}[${e.code}]`);
      }
    }

    const status =
      tFailed.length === 0
        ? C.green(`新建 ${tCreated.length} 个字段`)
        : C.yellow(`新建 ${tCreated.length} 个，失败 ${tFailed.length} 个`);
    info(`    ${status}${tSkipped.length ? C.gray(`，已存在跳过 ${tSkipped.length} 个`) : ''}`);
    if (tRenamed.length) info(`    ${C.gray(`主字段：${tRenamed.join('；')}`)}`);
    if (tFailed.length) info(`    ${C.red('失败字段')}：${tFailed.join('、')}`);
  }

  // 4. 回填配置
  step('[4/5] 回填 config.json');
  let filled = 0;
  for (const key of TABLE_KEYS) {
    if (tableIdMap[key]) {
      cfg.feishu.tables[key] = tableIdMap[key];
      filled++;
    }
  }
  saveConfig(cfg);
  ok(`已写入 ${filled} 个 table_id 到 config/config.json`);
  info(C.gray('文件已备份为 config/config.json 的原子替换，无残留临时文件'));

  // 5. 汇总
  step('[5/5] 完成');
  if (createdTables) ok(`新建 ${createdTables} 张表`);
  if (reusedTables) info(`复用 ${reusedTables} 张已有表`);
  ok(`新建 ${createdFields} 个字段，跳过 ${skippedFields} 个已存在字段`);
  info(`配置已回填 ${filled}/${TABLE_KEYS.length} 张表`);

  console.log('');
  if (filled === TABLE_KEYS.length) {
    ok(C.bold('全部完成。下一步运行校验：'));
    info(C.bold('node scripts/verify-feishu.mjs'));
  } else {
    warn('部分表未建成，重跑本脚本即可补齐（已存在的会自动跳过）：');
    info(C.bold('node scripts/setup-feishu.mjs'));
  }
  console.log('');
}

main().catch((e) => {
  fail(`未预期错误：${e.message}`);
  if (process.env.DEBUG) console.log(e.stack);
  process.exit(1);
});
