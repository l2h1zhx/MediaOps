#!/usr/bin/env node
/**
 * 飞书连通性验证脚本
 *
 * 用途：检查 config/config.json 里的飞书配置能否真正访问 10 张业务表，
 *      并逐字段比对表结构，提前发现漏字段、类型错误、单选选项缺失。
 *
 * 用法：
 *   node scripts/verify-feishu.mjs                   # 全量校验
 *   node scripts/verify-feishu.mjs --table accounts  # 只校验某张表
 *   node scripts/verify-feishu.mjs --verbose         # 展开每个字段的比对明细
 *   node scripts/verify-feishu.mjs --schema          # 只打印应建的表结构，不联网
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
// 默认飞书开放平台地址；可用 MEDIAOPS_FEISHU_API 覆盖（自建网关 / 代理 / 本地测试）
const FEISHU_API = (process.env.MEDIAOPS_FEISHU_API || 'https://open.feishu.cn/open-apis').replace(/\/$/, '');

const ARGV = process.argv.slice(2);
const VERBOSE = ARGV.includes('--verbose');
const SCHEMA_ONLY = ARGV.includes('--schema');
const onlyTable = ARGV.includes('--table') ? ARGV[ARGV.indexOf('--table') + 1] : null;

// ---------- 输出辅助 ----------
const C = {
  green: (s) => `\x1b[32m${s}\x1b[0m`,
  red: (s) => `\x1b[31m${s}\x1b[0m`,
  yellow: (s) => `\x1b[33m${s}\x1b[0m`,
  gray: (s) => `\x1b[90m${s}\x1b[0m`,
  bold: (s) => `\x1b[1m${s}\x1b[0m`,
};
const ok = (msg) => console.log(`${C.green('✓')} ${msg}`);
const fail = (msg) => console.log(`${C.red('✗')} ${msg}`);
const warn = (msg) => console.log(`${C.yellow('!')} ${msg}`);
const info = (msg) => console.log(`  ${msg}`);
const detail = (msg) => VERBOSE && console.log(`    ${C.gray(msg)}`);

// ---------- 只打印结构 ----------
function printSchema() {
  console.log(`\n== MediaOps 飞书表结构（共 ${TABLE_KEYS.length} 张表）==\n`);
  let total = 0;
  for (const key of TABLE_KEYS) {
    const t = TABLES[key];
    total += t.fields.length;
    console.log(C.bold(`${key}  ${C.gray(`（${t.cn}）`)}  ${t.fields.length} 个字段`));
    for (const f of t.fields) {
      const typeName = FIELD_TYPE_CN[f.type] || `类型${f.type}`;
      const optStr = f.options ? `  选项: ${f.options.join(' / ')}` : '';
      console.log(`  - ${f.name.padEnd(24)} ${typeName.padEnd(6)}${f.core ? C.red(' [必需]') : ''}${optStr}`);
    }
    console.log('');
  }
  console.log(`合计 ${total} 个字段\n`);
  process.exit(0);
}

// ---------- 配置读取 ----------
function loadConfig() {
  if (!fs.existsSync(CONFIG_PATH)) {
    fail(`配置文件不存在：${CONFIG_PATH}`);
    info(`请先执行：${C.bold('cp config/config.example.json config/config.json')}`);
    info('然后按 docs/feishu-setup-guide.md 第五、八步填好飞书部分');
    process.exit(1);
  }

  let cfg;
  try {
    cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  } catch (e) {
    fail(`配置文件 JSON 解析失败：${e.message}`);
    info('常见原因：中文引号「」、多余逗号、JSON 里写了 // 注释、App Secret 里混入空格');
    process.exit(1);
  }

  const f = cfg.feishu || {};
  const missing = [];
  if (!f.app_id) missing.push('feishu.app_id');
  if (!f.app_secret) missing.push('feishu.app_secret');
  if (!f.base_app_token) missing.push('feishu.base_app_token');
  if (!f.tables || Object.keys(f.tables).length === 0) missing.push('feishu.tables');

  if (missing.length) {
    fail(`配置缺少字段：${missing.join(', ')}`);
    info('对照 docs/feishu-setup-guide.md 第八步补齐');
    process.exit(1);
  }

  return cfg;
}

// ---------- API ----------
async function callApi(url, options = {}) {
  const res = await fetch(url, options);
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`响应不是 JSON（HTTP ${res.status}）：${text.slice(0, 200)}`);
  }
  return data;
}

async function getTenantToken(appId, appSecret) {
  const data = await callApi(`${FEISHU_API}/auth/v3/tenant_access_token/internal`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
  });
  if (data.code !== 0) {
    throw new ApiError(data.code, data.msg, '获取 tenant_access_token');
  }
  return data.tenant_access_token;
}

async function getAppInfo(token, appToken) {
  const data = await callApi(`${FEISHU_API}/bitable/v1/apps/${appToken}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (data.code !== 0) throw new ApiError(data.code, data.msg, '读取 Base 信息');
  return data.data?.app || {};
}

async function listTables(token, appToken) {
  const data = await callApi(`${FEISHU_API}/bitable/v1/apps/${appToken}/tables?page_size=100`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (data.code !== 0) throw new ApiError(data.code, data.msg, '读取数据表列表');
  return data.data?.items || [];
}

async function listFields(token, appToken, tableId) {
  const data = await callApi(
    `${FEISHU_API}/bitable/v1/apps/${appToken}/tables/${tableId}/fields?page_size=200`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (data.code !== 0) throw new ApiError(data.code, data.msg, '读取字段列表');
  return data.data?.items || [];
}

class ApiError extends Error {
  constructor(code, msg, stage) {
    super(`${stage} 失败 [${code}] ${msg}`);
    this.code = code;
    this.apiMsg = msg || '';
    this.stage = stage;
  }
}

// ---------- 错误诊断 ----------
function diagnose(err) {
  const code = err instanceof ApiError ? err.code : 0;
  const msg = String(err.message || '');
  const apiMsg = err instanceof ApiError ? err.apiMsg : '';
  const hay = `${msg} ${apiMsg}`;
  const tips = [];

  if (code === 10003 || /app_id|app_secret|invalid param/i.test(hay)) {
    tips.push('凭证错误 → 重新复制 App ID / App Secret');
    tips.push('App Secret 只完整显示一次，若没存下来，去「凭证与基础信息」点「重置」拿新的');
    tips.push('注意 Secret 末尾可能有 = 号，不要漏复制；也不要带多余空格');
  }
  if (code === 99991663 || /no permission|permission denied|access denied/i.test(hay)) {
    tips.push('应用权限未开通 → 「权限管理」搜索并开通 bitable:app');
    tips.push('开通后必须「创建版本」并发布，权限才生效');
  }
  if (code === 1254005 || /InvalidAppToken/i.test(hay)) {
    tips.push('App Token 格式不对 → 从地址栏 /base/ 后面那一段重新复制');
  }
  if (code === 1254040 || code === 91402 || /NOTEXIST|not ?found/i.test(hay)) {
    tips.push('对象不存在 → 检查 App Token / Table ID 是否复制完整（通常是少复制几位）');
    tips.push('Table ID 形如 tblXXXXXXXX，注意别把后面的 &view=vewXXX 一起复制进去');
  }
  if (code === 1254036 || code === 91403 || /FORBIDDEN|forbidden/i.test(hay)) {
    tips.push('应用无权访问该 Base → 回 Base 右上角「协作者」，把应用加为「可管理」');
    tips.push('这是最容易漏的一步，权限开通了也必须加协作者');
  }
  if (code === 99991400 || /version|not released|not online/i.test(hay)) {
    tips.push('应用版本未生效 → 「版本管理与发布」里创建版本并申请发布');
  }
  if (/ENOTFOUND|ECONNREFUSED|fetch failed|network/i.test(hay)) {
    tips.push('网络不通 → 检查本机能否访问 open.feishu.cn，公司网络可能需要代理');
  }

  if (!tips.length) {
    tips.push('对照 https://open.feishu.cn/document/ukTMukTMukTM/ugjM14COyUjL4ITN 查错误码');
    tips.push('或把这段报错发给 MediaOps 排查');
  }
  return tips;
}

function reportAndExit(err) {
  fail(err.message);
  diagnose(err).forEach((t) => info(`→ ${t}`));
  console.log('');
  process.exit(1);
}

// ---------- 字段比对 ----------
function compareTable(tableKey, expected, actualFields) {
  const actualByName = new Map(actualFields.map((f) => [f.field_name, f]));
  const missingCore = [];
  const missingOptional = [];
  const typeMismatch = [];
  const optionMissing = [];

  for (const exp of expected.fields) {
    const act = actualByName.get(exp.name);
    if (!act) {
      (exp.core ? missingCore : missingOptional).push(exp.name);
      continue;
    }

    // 类型比对：飞书关联字段实际可能返回 18 或 21，兼容处理
    const actType = act.type;
    const typeOk =
      actType === exp.type ||
      (exp.type === 18 && (actType === 18 || actType === 21)) ||
      (exp.type === 21 && (actType === 18 || actType === 21));
    if (!typeOk) {
      typeMismatch.push({
        field: exp.name,
        expected: FIELD_TYPE_CN[exp.type] || exp.type,
        actual: FIELD_TYPE_CN[actType] || actType,
      });
      continue;
    }

    // 单选/多选选项比对
    if (exp.options) {
      const actOpts = new Set((act.property?.options || []).map((o) => o.name));
      const lack = exp.options.filter((o) => !actOpts.has(o));
      if (lack.length) {
        optionMissing.push({ field: exp.name, lack, total: exp.options.length });
      }
    }
  }

  // 额外字段（用户多建的，不影响运行，仅提示）
  const expectedNames = new Set(expected.fields.map((f) => f.name));
  const extra = actualFields.filter((f) => !expectedNames.has(f.field_name)).map((f) => f.field_name);

  return { missingCore, missingOptional, typeMismatch, optionMissing, extra };
}

// ---------- 主流程 ----------
async function main() {
  if (SCHEMA_ONLY) printSchema();

  console.log('\n== MediaOps 飞书连通性验证 ==\n');

  const cfg = loadConfig();
  const { app_id, app_secret, base_app_token, tables } = cfg.feishu;

  // ---- 1. 凭证格式 ----
  console.log('[1/5] 检查凭证格式');
  let formatWarn = 0;
  if (!String(app_id).startsWith('cli_')) {
    warn(`App ID 通常以 cli_ 开头，当前是「${String(app_id).slice(0, 14)}...」`);
    formatWarn++;
  } else {
    ok(`App ID 格式正确：${app_id}`);
  }
  if (!String(base_app_token).startsWith('BAZ') && !String(base_app_token).startsWith('basc')) {
    warn(`App Token 通常以 BAZ 开头，当前是「${String(base_app_token).slice(0, 14)}...」`);
    formatWarn++;
  } else {
    ok('Base App Token 格式正确');
  }
  if (String(app_secret).length < 20) {
    warn(`App Secret 只有 ${String(app_secret).length} 个字符，看起来不完整`);
    formatWarn++;
  } else {
    ok(`App Secret 长度正常（${String(app_secret).length} 字符）`);
  }
  if (/^\s|\s$/.test(String(app_secret)) || /^\s|\s$/.test(String(app_id))) {
    warn('凭证首尾有空格，请删掉');
    formatWarn++;
  }

  // ---- 2. token ----
  console.log('\n[2/5] 获取 tenant_access_token');
  let token;
  try {
    token = await getTenantToken(app_id, app_secret);
    ok(`获取成功（${token.slice(0, 8)}... ，有效期 2 小时）`);
  } catch (e) {
    reportAndExit(e);
  }

  // ---- 3. Base ----
  console.log('\n[3/5] 读取 Base 信息');
  try {
    const appInfo = await getAppInfo(token, base_app_token);
    ok(`Base 可访问：「${appInfo.name || '(未命名)'}」`);
    if (appInfo.is_advanced) info('这是一个高级权限 Base，协作者权限要单独配，注意别漏');
  } catch (e) {
    reportAndExit(e);
  }

  // ---- 4. 数据表列表 ----
  console.log('\n[4/5] 读取数据表列表');
  let actualTables = [];
  try {
    actualTables = await listTables(token, base_app_token);
    ok(`Base 中共 ${actualTables.length} 张数据表`);
    actualTables.forEach((t) => info(`- ${t.name}  ${C.gray(t.table_id)}`));
  } catch (e) {
    reportAndExit(e);
  }

  // ---- 5. 逐表逐字段校验 ----
  const targetKeys = onlyTable
    ? TABLE_KEYS.includes(onlyTable)
      ? [onlyTable]
      : (() => {
          fail(`未知表名：${onlyTable}`);
          info(`可用表名：${TABLE_KEYS.join(', ')}`);
          process.exit(1);
        })()
    : TABLE_KEYS;

  console.log(`\n[5/5] 逐表校验（比对 ${targetKeys.length} 张表的字段结构）`);

  const totalExpectedFields = targetKeys.reduce((n, k) => n + countFields(k), 0);
  console.log(C.gray(`  应建 ${targetKeys.length} 张表、共 ${totalExpectedFields} 个字段\n`));

  const summary = { perfect: [], incomplete: [], broken: [] };

  for (const key of targetKeys) {
    const expected = TABLES[key];
    const tableId = tables[key];

    if (!tableId) {
      fail(`${key}：配置里没有 table_id`);
      summary.broken.push(key);
      continue;
    }

    const byId = actualTables.find((t) => t.table_id === String(tableId).trim());
    if (!byId) {
      fail(`${key}：table_id「${tableId}」在 Base 中不存在`);
      info(`Base 里现有：${actualTables.map((t) => `${t.name}(${t.table_id})`).join('、')}`);
      summary.broken.push(key);
      continue;
    }

    if (byId.name !== key) {
      warn(`${key}：配置指向的表实际叫「${byId.name}」，程序按 table_id 访问所以能跑，但建议表名改成一致`);
    }

    let actualFields;
    try {
      actualFields = await listFields(token, base_app_token, byId.table_id);
    } catch (e) {
      fail(`${key}：读取字段失败 [${e.code ?? '?'}] ${e.apiMsg ?? e.message}`);
      diagnose(e).forEach((t) => info(`  → ${t}`));
      summary.broken.push(key);
      continue;
    }

    const r = compareTable(key, expected, actualFields);
    const hasIssue =
      r.missingCore.length || r.typeMismatch.length || r.optionMissing.length;

    if (!hasIssue && !r.missingOptional.length) {
      ok(`${key}（${expected.cn}）：${actualFields.length} 个字段，结构完整`);
      summary.perfect.push(key);
    } else if (!hasIssue) {
      warn(`${key}（${expected.cn}）：主体完整，缺 ${r.missingOptional.length} 个可选字段`);
      detail(`缺：${r.missingOptional.join(', ')}`);
      summary.incomplete.push(key);
    } else {
      fail(`${key}（${expected.cn}）：结构有偏差`);
      summary.broken.push(key);
    }

    if (r.missingCore.length) {
      info(`  ${C.red('必需字段缺失')}：${r.missingCore.join(', ')}`);
    }
    if (r.missingOptional.length && VERBOSE) {
      info(`  ${C.yellow('可选字段缺失')}：${r.missingOptional.join(', ')}`);
    }
    if (r.typeMismatch.length) {
      r.typeMismatch.forEach((m) =>
        info(`  ${C.red('类型不符')} ${m.field}：应为「${m.expected}」，实际「${m.actual}」`)
      );
    }
    if (r.optionMissing.length) {
      r.optionMissing.forEach((m) =>
        info(
          `  ${C.yellow('选项不全')} ${m.field}：缺 ${m.lack.length}/${m.total} 个 → ${m.lack.slice(0, 8).join('、')}${m.lack.length > 8 ? ' ...' : ''}`
        )
      );
    }
    if (r.extra.length && VERBOSE) {
      info(`  ${C.gray('多余字段（不影响运行）')}：${r.extra.join(', ')}`);
    }
    console.log('');
  }

  // ---- 汇总 ----
  console.log('== 结果 ==');
  const { perfect, incomplete, broken } = summary;
  if (perfect.length) ok(`${perfect.length} 张表结构完整：${perfect.join('、')}`);
  if (incomplete.length) warn(`${incomplete.length} 张表缺可选字段：${incomplete.join('、')}（不影响启动，功能会受限）`);
  if (broken.length) fail(`${broken.length} 张表有问题：${broken.join('、')}`);

  console.log('');
  if (!broken.length) {
    ok(C.bold('飞书数据中心校验通过，可以进入 P2 阶段（Worker 开发）'));
    info('加 --verbose 可看每个字段的完整比对明细');
    console.log('');
    process.exit(0);
  } else {
    fail(C.bold('存在阻断性问题，先按上面提示修表'));
    info('对照 docs/feishu-setup-guide.md 第五步补齐缺失字段');
    info(`单独重验某张表：node scripts/verify-feishu.mjs --table ${broken[0]}`);
    console.log('');
    process.exit(1);
  }
}

main().catch((e) => {
  fail(`未预期错误：${e.message}`);
  if (VERBOSE) console.log(e.stack);
  process.exit(1);
});
