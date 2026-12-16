#!/usr/bin/env node
/**
 * MediaOps 飞书数据中心校验
 *
 * 基于 lark-cli（飞书官方连接器，用户身份）逐项核对已搭好的 Base：
 *   表是否存在、字段是否齐全、类型是否匹配、单选选项是否完整、
 *   视图是否齐全且无多余（只允许各表默认「表格」+ 声明的自定义视图）。
 *
 * 用法：
 *   node scripts/verify-feishu.mjs              # 全量校验
 *   node scripts/verify-feishu.mjs --verbose    # 展开每个字段明细
 *   node scripts/verify-feishu.mjs --table accounts
 *   node scripts/verify-feishu.mjs --schema     # 只看应建结构，不联网
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import {
  TABLES,
  TABLE_KEYS,
  VIEWS,
  DASHBOARDS,
  countFields,
  countCoreFields,
  typeLabel,
} from '../adapters/feishu/schema.mjs';
import { fieldCN } from '../adapters/feishu/field-cn.mjs';

const execFileAsync = promisify(execFile);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG_PATH = path.join(ROOT, 'config', 'config.json');

const ARGV = process.argv.slice(2);
const VERBOSE = ARGV.includes('--verbose');
const SCHEMA_ONLY = ARGV.includes('--schema');
const onlyTable = ARGV.includes('--table') ? ARGV[ARGV.indexOf('--table') + 1] : null;

const C = {
  green: (s) => `\x1b[32m${s}\x1b[0m`,
  red: (s) => `\x1b[31m${s}\x1b[0m`,
  yellow: (s) => `\x1b[33m${s}\x1b[0m`,
  gray: (s) => `\x1b[90m${s}\x1b[0m`,
  bold: (s) => `\x1b[1m${s}\x1b[0m`,
};
const ok = (m) => console.log(`${C.green('✓')} ${m}`);
let issues = 0;
const fail = (m) => { issues++; console.log(`${C.red('✗')} ${m}`); };
const warn = (m) => console.log(`${C.yellow('!')} ${m}`);
const info = (m) => console.log(`  ${m}`);
const detail = (m) => VERBOSE && console.log(`    ${C.gray(m)}`);

async function lark(args, { allowFail = false, globalFlags = true } = {}) {
  const full = globalFlags ? [...args, '--as', 'user', '--format', 'json'] : [...args];
  let stdout = '';
  let stderr = '';
  try {
    const r = await execFileAsync('lark-cli', full, { cwd: ROOT, maxBuffer: 32 * 1024 * 1024 });
    stdout = r.stdout;
    stderr = r.stderr;
  } catch (e) {
    stdout = e.stdout || '';
    stderr = e.stderr || '';
  }
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    const text = (stdout || stderr).trim();
    if (allowFail) return { ok: false, error: { message: text } };
    throw new Error(`lark-cli 返回非 JSON：${text.slice(0, 200)}`);
  }
  if (parsed.ok === true) return parsed.data ?? parsed;
  if (allowFail) return parsed;
  throw new Error(parsed.error?.message || `lark-cli 调用失败：${args.join(' ')}`);
}

function printSchema() {
  console.log(`\n== MediaOps 飞书表结构（${TABLE_KEYS.length} 张表）==\n`);
  let total = 0;
  let core = 0;
  for (const k of TABLE_KEYS) {
    const t = TABLES[k];
    total += t.fields.length;
    core += countCoreFields(k);
    console.log(C.bold(`${k}  ${C.gray(`（${t.cn}）`)}  ${t.fields.length} 字段`));
    for (const f of t.fields) {
      const opt = f.options ? `  选项(${f.options.length})` : '';
      console.log(
        `  - ${f.name.padEnd(24)} ${typeLabel(f).padEnd(6)}${f.core ? C.red(' [必需]') : '      '}${opt}`
      );
    }
    console.log('');
  }
  console.log(`合计 ${total} 个字段（${core} 必需）`);
  console.log(
    `自定义视图 ${Object.values(VIEWS).reduce((n, v) => n + v.length, 0)} 个（另各表 1 个默认表格视图），仪表盘 ${DASHBOARDS.length} 屏 ${DASHBOARDS.reduce((n, d) => n + d.blocks.length, 0)} 组件\n`
  );
  process.exit(0);
}

function loadConfig() {
  if (!fs.existsSync(CONFIG_PATH)) {
    fail(`配置文件不存在：${CONFIG_PATH}`);
    info(`先执行：${C.bold('node scripts/setup-feishu.mjs')}`);
    process.exit(1);
  }
  let cfg;
  try {
    cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  } catch (e) {
    fail(`config.json 不是合法 JSON：${e.message}`);
    process.exit(1);
  }
  const f = cfg.feishu || {};
  if (!f.base_app_token || /^BAZx|^YOUR_/.test(f.base_app_token)) {
    fail('config.json 里没有有效的 base_app_token');
    info(`先执行：${C.bold('node scripts/setup-feishu.mjs')}`);
    process.exit(1);
  }
  return cfg;
}

/** 比对一张表的字段 */
function compareTable(tableKey, actualFields) {
  const expected = TABLES[tableKey];
  const byName = new Map(actualFields.map((f) => [f.name || f.field_name, f]));
  const missingCore = [];
  const missingOptional = [];
  const typeMismatch = [];
  const optionMissing = [];

  for (const exp of expected.fields) {
    // 飞书表里字段名是中文，exp.name 是英文 key，双向查找兼容
    const act = byName.get(exp.name) || byName.get(fieldCN(exp.name));
    if (!act) {
      (exp.core ? missingCore : missingOptional).push(fieldCN(exp.name));
      continue;
    }

    const actType = act.type;
    // URL 字段实际是 text + style.type=url
    if (actType !== exp.type) {
      typeMismatch.push({ field: fieldCN(exp.name), expected: typeLabel(exp), actual: actType });
      continue;
    }

    if (exp.options?.length) {
      const actOpts = new Set(
        (act.property?.options || act.options || []).map((o) => o.name || o)
      );
      const lack = exp.options.filter((o) => !actOpts.has(o));
      if (lack.length) optionMissing.push({ field: fieldCN(exp.name), lack, total: exp.options.length });
    }
  }

  const expNames = new Set(expected.fields.map((f) => fieldCN(f.name)));
  const extra = actualFields
    .map((f) => f.name || f.field_name)
    .filter((n) => !expNames.has(n));

  return { missingCore, missingOptional, typeMismatch, optionMissing, extra };
}

async function main() {
  if (SCHEMA_ONLY) printSchema();

  console.log('\n== MediaOps 飞书数据中心校验 ==\n');

  // 1. 授权
  console.log('[1/5] 检查 lark-cli 授权');
  const st = await lark(['auth', 'status'], { allowFail: true, globalFlags: false });
  if (!st || st.ok === false) {
    fail('lark-cli 授权状态读取失败');
    info('执行：lark-cli auth login --recommend');
    process.exit(1);
  }
  const user = st.identities?.user || {};
  if (!user.available) {
    fail('用户身份不可用');
    info('执行：lark-cli auth login --recommend');
    process.exit(1);
  }
  ok(`lark-cli 就绪：${user.userName || user.openId}`);
  if (user.refreshExpiresAt) info(`授权可刷新至 ${user.refreshExpiresAt}`);

  // 2. Base
  const cfg = loadConfig();
  const baseToken = cfg.feishu.base_app_token;
  console.log('\n[2/5] 检查 Base');
  const g = await lark(['base', '+base-get', '--base-token', baseToken], { allowFail: true });
  if (g && g.ok === false) {
    fail(`Base 不可访问：${baseToken}`);
    info(g.error?.message || '');
    process.exit(1);
  }
  ok(`Base 可访问：「${g?.base?.name || baseToken}」`);
  if (g?.base?.url) info(g.base.url);

  // 3. 表列表
  console.log('\n[3/5] 读取数据表');
  const tl = await lark(['base', '+table-list', '--base-token', baseToken], { allowFail: true });
  if (tl && tl.ok === false) {
    fail(`读取表失败：${tl.error?.message || ''}`);
    process.exit(1);
  }
  const tables = tl?.tables || tl?.items || [];
  ok(`共 ${tables.length} 张数据表`);
  // 表名同时按中文名和英文 key 登记，兼容飞书里已全中文的表
  const nameToTable = new Map();
  for (const t of tables) {
    nameToTable.set(t.name, t);
    for (const [k, def] of Object.entries(TABLES)) {
      if (def.cn === t.name) nameToTable.set(k, t);
    }
  }

  // 4. 逐表校验
  const targetKeys = onlyTable
    ? TABLE_KEYS.includes(onlyTable)
      ? [onlyTable]
      : (() => {
          fail(`未知表名：${onlyTable}`);
          info(`可用：${TABLE_KEYS.join(', ')}`);
          process.exit(1);
        })()
    : TABLE_KEYS;

  console.log(`\n[4/5] 逐表校验（${targetKeys.length} 张表 / ${targetKeys.reduce((n, k) => n + countFields(k), 0)} 字段）\n`);

  const summary = { perfect: [], incomplete: [], broken: [] };
  const tableIdMap = {};

  for (const key of targetKeys) {
    const def = TABLES[key];
    const found = nameToTable.get(key);

    if (!found) {
      fail(`${key}（${def.cn}）：表不存在`);
      info(`重跑搭建：node scripts/setup-feishu.mjs`);
      summary.broken.push(key);
      continue;
    }

    const tid = found.id || found.table_id;
    tableIdMap[key] = tid;

    const fl = await lark(['base', '+field-list', '--base-token', baseToken, '--table-id', tid], {
      allowFail: true,
    });
    if (fl && fl.ok === false) {
      fail(`${key}：读取字段失败`);
      summary.broken.push(key);
      continue;
    }
    const fields = fl?.fields || fl?.items || [];
    const r = compareTable(key, fields);
    const hasIssue = r.missingCore.length || r.typeMismatch.length || r.optionMissing.length || r.extra.length;

    if (!hasIssue && !r.missingOptional.length) {
      ok(`${key}（${def.cn}）：${fields.length} 字段，结构完整`);
      summary.perfect.push(key);
    } else if (!hasIssue) {
      warn(`${key}（${def.cn}）：缺 ${r.missingOptional.length} 个可选字段`);
      if (VERBOSE) detail(`缺：${r.missingOptional.join(', ')}`);
      summary.incomplete.push(key);
    } else {
      fail(`${key}（${def.cn}）：结构有偏差`);
      summary.broken.push(key);
    }

    if (r.missingCore.length) info(`  ${C.red('必需字段缺失')}：${r.missingCore.join(', ')}`);
    if (r.missingOptional.length && VERBOSE) {
      info(`  ${C.yellow('可选字段缺失')}：${r.missingOptional.join(', ')}`);
    }
    r.typeMismatch.forEach((m) =>
      info(`  ${C.red('类型不符')} ${m.field}：应「${m.expected}」，实际「${m.actual}」`)
    );
    r.optionMissing.forEach((m) =>
      info(
        `  ${C.yellow('选项不全')} ${m.field}：缺 ${m.lack.length}/${m.total} → ${m.lack.slice(0, 8).join('、')}${m.lack.length > 8 ? ' ...' : ''}`
      )
    );
    if (r.extra.length) {
      info(`  ${C.yellow('多余字段（schema 未声明）')}：${r.extra.join(', ')}`);
    }
    if (VERBOSE) console.log('');
  }

  // 5. 视图（声明的自定义视图必须齐；除默认「表格」外不许多余视图）
  console.log('[5/5] 检查视图与仪表盘');
  let viewTotal = 0;
  let viewExpected = 0;
  const extraViews = [];
  for (const key of TABLE_KEYS) {
    const tid = tableIdMap[key];
    if (!tid) continue;
    const defs = VIEWS[key] || [];
    viewExpected += defs.length;
    const vl = await lark(['base', '+view-list', '--base-token', baseToken, '--table-id', tid], {
      allowFail: true,
    });
    const views = vl?.views || vl?.items || [];
    const existing = new Set(views.map((v) => v.name));
    const got = defs.filter((d) => existing.has(d.name));
    viewTotal += got.length;
    if (defs.length && got.length !== defs.length) {
      warn(`${key}：视图 ${got.length}/${defs.length}，缺 ${defs.length - got.length} 个`);
      if (VERBOSE) detail(`缺：${defs.filter((d) => !existing.has(d.name)).map((d) => d.name).join('、')}`);
    }
    for (const vd of defs) {
      const vid = (vl?.views || []).find((v) => v.name === vd.name)?.id;
      if (!vid) continue;
      if (vd.visible_fields) {
        const vf = await lark(['base', '+view-get-visible-fields', '--base-token', baseToken, '--table-id', tid, '--view-id', vid], { allowFail: true });
        const actual = new Set(vf?.visible_fields || []);
        const missCols = vd.visible_fields.filter((f) => !actual.has(f));
        if (missCols.length) fail(`视图「${vd.name}」缺列：${missCols.join('、')}`);
      }
      if (vd.filter) {
        const vf = await lark(['base', '+view-get-filter', '--base-token', baseToken, '--table-id', tid, '--view-id', vid], { allowFail: true });
        if (!vf?.filter?.conditions?.length) fail(`视图「${vd.name}」缺筛选条件`);
      }
    }
    // 允许每个表恰好一个默认表格视图（名为「表格」）；其余未声明的名字一律算多余
    const allowed = new Set([...defs.map((d) => d.name), '表格']);
    const extras = views.filter((v) => !allowed.has(v.name));
    if (extras.length) extraViews.push(`${key}：${extras.map((v) => v.name).join('、')}`);
  }
  if (viewTotal === viewExpected) ok(`自定义视图 ${viewTotal}/${viewExpected} 全部就绪`);
  else warn(`自定义视图 ${viewTotal}/${viewExpected}`);
  if (extraViews.length) fail(`存在多余视图：${extraViews.join(' | ')}`);
  else ok('无多余视图（仅各表默认表格 + 声明的自定义视图）');

  // 仪表盘：声明的屏必须存在、组件齐、不许多余屏/组件
  const dl = await lark(['base', '+dashboard-list', '--base-token', baseToken], { allowFail: true });
  const dashes = dl?.dashboards || dl?.items || [];
  const dashByName = new Map(dashes.map((d) => [d.name, d.dashboard_id || d.id]));
  const dashIssues = [];
  for (const d of dashes) if (!DASHBOARDS.some((x) => x.name === d.name)) dashIssues.push(`多余仪表盘「${d.name}」`);
  for (const dd of DASHBOARDS) {
    const did = dashByName.get(dd.name);
    if (!did) { dashIssues.push(`缺仪表盘「${dd.name}」`); continue; }
    const bl = await lark(['base', '+dashboard-block-list', '--base-token', baseToken, '--dashboard-id', did], { allowFail: true });
    const blocks = bl?.blocks || bl?.items || [];
    const names = new Set(blocks.map((b) => b.name));
    const missing = dd.blocks.filter((b) => !names.has(b.name)).map((b) => b.name);
    const extra = blocks.filter((b) => !dd.blocks.some((x) => x.name === b.name)).map((b) => b.name);
    if (missing.length) dashIssues.push(`${dd.name} 缺组件：${missing.join('、')}`);
    if (extra.length) dashIssues.push(`${dd.name} 多余组件：${extra.join('、')}`);
  }
  if (dashIssues.length) fail(`仪表盘：${dashIssues.join(' | ')}`);
  else ok(`仪表盘 ${DASHBOARDS.length}/${DASHBOARDS.length}（${DASHBOARDS.reduce((n, d) => n + d.blocks.length, 0)} 个组件）就绪`);

  // 汇总
  console.log('\n== 结果 ==');
  if (summary.perfect.length) ok(`${summary.perfect.length} 张表结构完整`);
  if (summary.incomplete.length) warn(`${summary.incomplete.length} 张表缺可选字段：${summary.incomplete.join('、')}`);
  if (summary.broken.length) fail(`${summary.broken.length} 张表有问题：${summary.broken.join('、')}`);

  console.log('');
  if (!summary.broken.length && !issues) {
    ok(C.bold('飞书数据中心校验通过'));
    // 同步 table_id 到配置
    cfg.feishu.tables = cfg.feishu.tables || {};
    let changed = 0;
    for (const [k, v] of Object.entries(tableIdMap)) {
      if (cfg.feishu.tables[k] !== v) {
        cfg.feishu.tables[k] = v;
        changed++;
      }
    }
    if (changed) {
      const p = `${CONFIG_PATH}.tmp`;
      fs.writeFileSync(p, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
      fs.renameSync(p, CONFIG_PATH);
      info(`顺便同步了 ${changed} 个 table_id 到 config.json`);
    }
    info(C.bold('下一步：进入 P2 阶段（Worker 开发）'));
    console.log('');
    process.exit(0);
  } else {
    fail(C.bold('存在阻断性问题'));
    info(C.bold('node scripts/setup-feishu.mjs   # 自动补齐缺失的表和字段'));
    console.log('');
    process.exit(1);
  }
}

main().catch((e) => {
  fail(`未预期错误：${e.message}`);
  if (VERBOSE) console.log(e.stack);
  process.exit(1);
});
