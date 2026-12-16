#!/usr/bin/env node
/**
 * MediaOps 飞书数据中心一键搭建
 *
 * 基于 lark-cli（飞书官方连接器，已授权用户身份）直接操作多维表格。
 * 不需要创建飞书自建应用、不需要配权限、不需要加协作者。
 *
 * 一次性完成：
 *   1. 创建 Base（或在已有 Base 上补齐）
 *   2. 创建全部业务表 + 字段（含单选/多选选项）
 *   3. 创建视图（发布日历）
 *   4. 创建运营总览仪表盘（1 屏 7 组件）
 *   5. 回填 base_token / table_id 到 config.json
 *
 * 用法：
 *   node scripts/setup-feishu.mjs                     # 全新搭建（自动建 Base）
 *   node scripts/setup-feishu.mjs --base <base_token> # 在已有 Base 上补齐
 *   node scripts/setup-feishu.mjs --dry-run           # 预览，不实际写入
 *   node scripts/setup-feishu.mjs --schema            # 打印表结构清单
 *
 * 幂等：重复执行会跳过已存在的表/字段/视图，只补缺失项。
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
  typeLabel,
  toLarkField,
} from '../adapters/feishu/schema.mjs';
import { fieldCN } from '../adapters/feishu/field-cn.mjs';

const execFileAsync = promisify(execFile);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG_PATH = path.join(ROOT, 'config', 'config.json');
const TMP_DIR = path.join(ROOT, '.tmp');

const ARGV = process.argv.slice(2);
const DRY_RUN = ARGV.includes('--dry-run');
const SCHEMA_ONLY = ARGV.includes('--schema');
const BASE_ARG = ARGV.includes('--base') ? ARGV[ARGV.indexOf('--base') + 1] : null;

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

// ---------- lark-cli 封装 ----------
class LarkError extends Error {
  constructor(message, code, raw) {
    super(message);
    this.code = code;
    this.raw = raw;
  }
}

/**
 * 调用 lark-cli，返回 data 部分。
 * 成功判定：ok === true（lark-cli 契约，不是 code === 0）
 *
 * 注意：auth 类命令不支持 --as / --format，需 globalFlags:false
 */
async function lark(args, { allowFail = false, globalFlags = true } = {}) {
  const full = globalFlags ? [...args, '--as', 'user', '--format', 'json'] : [...args];
  let stdout = '';
  let stderr = '';
  try {
    const r = await execFileAsync('lark-cli', full, {
      cwd: ROOT,
      maxBuffer: 32 * 1024 * 1024,
    });
    stdout = r.stdout;
    stderr = r.stderr;
  } catch (e) {
    stdout = e.stdout || '';
    stderr = e.stderr || '';
    if (!stdout && !stderr) {
      throw new LarkError(`lark-cli 执行失败：${e.message}`, e.code, null);
    }
  }

  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    const text = (stdout || stderr).trim();
    if (allowFail) return { ok: false, error: { message: text } };
    throw new LarkError(`lark-cli 返回非 JSON：${text.slice(0, 200)}`, 0, text);
  }

  if (parsed.ok === true) return parsed.data ?? parsed;
  if (allowFail) return parsed;

  const err = parsed.error || {};
  throw new LarkError(
    err.message || `lark-cli 调用失败（${args.join(' ')}）`,
    err.code,
    parsed
  );
}

/** 把大 JSON 写到临时文件，用 @file 传入（避免 argv 转义问题） */
function writeTmp(name, obj) {
  fs.mkdirSync(TMP_DIR, { recursive: true });
  // 文件名里的中文和特殊字符清理掉
  const safe = name.replace(/[^\w.-]/g, '_');
  const p = path.join(TMP_DIR, safe);
  fs.writeFileSync(p, JSON.stringify(obj, null, 2), 'utf8');
  // lark-cli 只接受 cwd 下的相对路径
  return path.relative(ROOT, p);
}

function cleanupTmp() {
  try {
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
  } catch {
    /* 忽略 */
  }
}

// ---------- 配置 ----------
function loadConfig() {
  if (!fs.existsSync(CONFIG_PATH)) {
    const example = path.join(ROOT, 'config', 'config.example.json');
    fs.copyFileSync(example, CONFIG_PATH);
    info(`已从模板创建 ${C.gray('config/config.json')}`);
  }
  try {
    return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  } catch (e) {
    fail(`config.json 不是合法 JSON：${e.message}`);
    info('检查是否有 # / // 注释、中文引号、多余逗号');
    process.exit(1);
  }
}

function saveConfig(cfg) {
  const tmp = `${CONFIG_PATH}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, CONFIG_PATH);
}

// ---------- schema 预览 ----------
function printSchema() {
  console.log(`\n== MediaOps 飞书表结构（${TABLE_KEYS.length} 张表）==\n`);
  let total = 0;
  let coreTotal = 0;
  for (const key of TABLE_KEYS) {
    const t = TABLES[key];
    total += t.fields.length;
    coreTotal += t.fields.filter((f) => f.core).length;
    console.log(C.bold(`${key}  ${C.gray(`（${t.cn}）`)}  ${t.fields.length} 字段`));
    for (const f of t.fields) {
      const opt = f.options
        ? `  选项(${f.options.length}): ${f.options.slice(0, 6).join('/')}${f.options.length > 6 ? '...' : ''}`
        : '';
      console.log(
        `  - ${f.name.padEnd(24)} ${typeLabel(f).padEnd(6)}${f.core ? C.red(' [必需]') : '      '}${opt}`
      );
    }
    console.log('');
  }
  console.log(`合计 ${total} 个字段（${coreTotal} 必需）`);
  const viewCount = Object.values(VIEWS).reduce((n, v) => n + v.length, 0);
  console.log(`自定义视图 ${viewCount} 个（各表另带默认「表格」视图），仪表盘 ${DASHBOARDS.length} 屏 ${DASHBOARDS.reduce((n,d)=>n+d.blocks.length,0)} 组件\n`);
  process.exit(0);
}

// ---------- 错误诊断 ----------
function diagnose(err) {
  const msg = String(err.message || '');
  const tips = [];

  if (/command not found|ENOENT/i.test(msg)) {
    tips.push('lark-cli 未安装 → 在连接器里重新启用飞书，或执行 npm i -g @larksuite/cli');
  }
  if (/unauthorized|token|auth|重新登录|refresh/i.test(msg)) {
    tips.push('授权失效 → 执行 lark-cli auth login --recommend 重新登录');
  }
  if (/scope|permission|forbidden|1254036/i.test(msg)) {
    tips.push('缺少权限范围 → 执行 lark-cli auth login --recommend 补授权');
  }
  if (!tips.length) {
    tips.push(`原始报错：${msg.slice(0, 300)}`);
  }
  return tips;
}

// ---------- 主流程 ----------
async function main() {
  if (SCHEMA_ONLY) printSchema();

  console.log('\n== MediaOps 飞书数据中心搭建 ==\n');

  // 1. 环境检查
  step('[1/7] 检查 lark-cli 与授权');
  try {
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
    ok(`lark-cli 就绪，用户身份：${user.userName || user.openId || '(未知)'}`);
    if (user.status !== 'ready') {
      warn(`身份状态 ${user.status}，首次调用会自动刷新`);
    }
    if (user.refreshExpiresAt) {
      info(`授权可刷新至 ${user.refreshExpiresAt}`);
    }
  } catch (e) {
    fail('lark-cli 检查失败');
    diagnose(e).forEach((t) => info(`→ ${t}`));
    process.exit(1);
  }

  const cfg = loadConfig();

  // 2. Base
  step('[2/7] 确定目标 Base');
  let baseToken = BASE_ARG || cfg.feishu?.base_app_token;

  if (!baseToken || /^BAZx/i.test(baseToken) || /^YOUR_/.test(baseToken)) {
    if (DRY_RUN) {
      warn('预览模式：跳过创建 Base');
      baseToken = 'dryrun_base_token';
    } else {
      info('没有可用 Base，正在创建「MediaOps 内容运营中心」…');
      try {
        const d = await lark([
          'base', '+base-create',
          '--name', 'MediaOps 内容运营中心',
          '--table-name', 'init',
          '--fields', JSON.stringify([{ name: 'id', type: 'text' }]),
        ]);
        baseToken = d.base?.base_token;
        if (!baseToken) throw new LarkError('创建成功但没返回 base_token');
        ok(`Base 已创建：${baseToken}`);
        if (d.base?.url) info(`地址：${d.base.url}`);
      } catch (e) {
        fail('创建 Base 失败');
        diagnose(e).forEach((t) => info(`→ ${t}`));
        process.exit(1);
      }
    }
  } else {
    const g = await lark(['base', '+base-get', '--base-token', baseToken], { allowFail: true });
    if (g && g.ok === false) {
      fail(`Base 不可访问：${baseToken}`);
      diagnose({ message: g.error?.message || '' }).forEach((t) => info(`→ ${t}`));
      info('用 --base <token> 指定另一个 Base');
      process.exit(1);
    }
    ok(`复用已有 Base：${g?.base?.name || baseToken}`);
  }

  cfg.feishu = cfg.feishu || {};
  cfg.feishu.base_app_token = baseToken;

  if (DRY_RUN) {
    step('[预览模式] 不会写入任何数据');
    info(`将创建 ${TABLE_KEYS.length} 张表、${TABLE_KEYS.reduce((n, k) => n + countFields(k), 0)} 个字段`);
    info(`将创建 ${Object.values(VIEWS).reduce((n, v) => n + v.length, 0)} 个视图、${DASHBOARDS.length} 个仪表盘（${DASHBOARDS.reduce((n, d) => n + d.blocks.length, 0)} 个组件）`);
    console.log('');
    process.exit(0);
  }

  // 清理建 Base 时产生的 init 占位表
  try {
    const tl0 = await lark(['base', '+table-list', '--base-token', baseToken], { allowFail: true });
    const t0 = (tl0?.tables || tl0?.items || []).find((t) => (t.name || t.table_name) === 'init');
    if (t0) {
      const tid = t0.table_id || t0.id;
      await lark(
        ['base', '+table-delete', '--base-token', baseToken, '--table-id', tid, '--yes'],
        { allowFail: true }
      );
      info(`已清理占位表 init ${C.gray(tid)}`);
    }
  } catch {
    /* 清理失败不影响主流程 */
  }

  // 3. 建表
  step('[3/7] 创建数据表与字段');
  const tableIdMap = {};
  let createdTables = 0;
  let reusedTables = 0;

  let existingTables = [];
  try {
    const tl = await lark(['base', '+table-list', '--base-token', baseToken], { allowFail: true });
    existingTables = tl?.tables || tl?.items || [];
  } catch {
    existingTables = [];
  }
  // 表名同时按「中文名」和「英文 key」登记：飞书里表已全中文，
  // 用英文 key 匹配不到会重复建表（历史踩坑：多出 N 张英文空表）。
  const nameToTable = new Map();
  for (const t of existingTables) {
    const n = t.name || t.table_name;
    nameToTable.set(n, t);
    for (const [k, def] of Object.entries(TABLES)) {
      if (def.cn === n) nameToTable.set(k, t);
    }
  }

  /** 在已有表上补齐 schema 中缺失的字段 */
  async function fillMissingFields(bt, tid, def) {
    const fl = await lark(['base', '+field-list', '--base-token', bt, '--table-id', tid], {
      allowFail: true,
    });
    const cur = new Set((fl?.fields || fl?.items || []).map((f) => f.name || f.field_name));
    // 兼容中英文表：字段已中文化时用 fieldCN 转换后再比对，避免误判为全缺
    const missing = def.fields.filter((f) => !cur.has(f.name) && !cur.has(fieldCN(f.name)));
    if (!missing.length) return { added: 0 };

    const p = writeTmp(`add-${def.primary}.json`, missing.map(toLarkField));
    const r = await lark(
      ['base', '+field-create', '--base-token', bt, '--table-id', tid, '--json', `@${p}`],
      { allowFail: true }
    );
    if (r && r.ok === false) {
      warn(`补建字段失败：${(r.error?.message || '').slice(0, 100)}`);
      return { added: 0 };
    }
    return { added: missing.length };
  }

  for (let i = 0; i < TABLE_KEYS.length; i++) {
    const key = TABLE_KEYS[i];
    const def = TABLES[key];
    const tag = C.gray(`${i + 1}/${TABLE_KEYS.length}`);
    const found = nameToTable.get(key);

    if (found) {
      const tid = found.table_id || found.id;
      tableIdMap[key] = tid;
      reusedTables++;
      warn(`${tag} ${key}（${def.cn}）已存在，复用 ${C.gray(tid)}`);
      const added = await fillMissingFields(baseToken, tid, def);
      if (added.added) info(`    ${C.green(`补建 ${added.added} 个缺失字段`)}`);
      else info(`    ${C.gray('字段完整，无需补建')}`);
      continue;
    }

    const fieldJson = writeTmp(`fields-${key}.json`, def.fields.map(toLarkField));
    try {
      const d = await lark([
        'base', '+table-create',
        '--base-token', baseToken,
        '--name', def.cn,
        '--fields', `@${fieldJson}`,
      ]);
      const t = d.table || d;
      const tid = t.table_id || t.id;
      if (!tid) throw new LarkError('建表成功但没返回 table_id');
      tableIdMap[key] = tid;
      createdTables++;
      ok(`${tag} ${key}（${def.cn}）${def.fields.length} 个字段 ${C.gray(tid)}`);
    } catch (e) {
      fail(`${tag} ${key} 建表失败：${e.message.slice(0, 120)}`);
      diagnose(e).forEach((t) => info(`  → ${t}`));
    }
  }

  // 4. 视图
  step('[4/7] 创建视图');
  let createdViews = 0;
  let skippedViews = 0;

  for (const [key, viewDefs] of Object.entries(VIEWS)) {
    const tid = tableIdMap[key];
    if (!tid) continue;

    const vl = await lark(['base', '+view-list', '--base-token', baseToken, '--table-id', tid], {
      allowFail: true,
    });
    const existingViews = new Set((vl?.views || vl?.items || []).map((v) => v.name || v.view_name));

    for (const vd of viewDefs) {
      if (existingViews.has(vd.name)) {
        skippedViews++;
        continue;
      }
      const p = writeTmp(`view-${key}-${vd.name}.json`, { name: vd.name, type: vd.type });
      const r = await lark(
        ['base', '+view-create', '--base-token', baseToken, '--table-id', tid, '--json', `@${p}`],
        { allowFail: true }
      );
      if (r && r.ok === false) {
        warn(`视图「${vd.name}」创建失败：${(r.error?.message || '').slice(0, 80)}`);
        continue;
      }
      createdViews++;

      const vid0 = r?.data?.views?.[0]?.id || r?.views?.[0]?.id;
      if (vd.filter && vid0) {
        const fr = await lark(['base', '+view-set-filter', '--base-token', baseToken, '--table-id', tid, '--view-id', vid0, '--json', JSON.stringify(vd.filter)], { allowFail: true });
        if (fr && fr.ok === false) warn(`视图「${vd.name}」筛选设置失败`);
      }
      if (vd.visible_fields && vid0) {
        const vr = await lark(['base', '+view-set-visible-fields', '--base-token', baseToken, '--table-id', tid, '--view-id', vid0, '--json', JSON.stringify({ visible_fields: vd.visible_fields })], { allowFail: true });
        if (vr && vr.ok === false) warn(`视图「${vd.name}」列设置失败`);
      }
      // calendar / gantt 必须补 timebar，否则建出来是空时间轴。
      // 注意：+view-create 不支持直接带 timebar，必须建完再 set。
      if (vd.timebar) {
        const vid = r?.data?.views?.[0]?.id || r?.views?.[0]?.id;
        if (!vid) {
          warn(`视图「${vd.name}」拿不到 view_id，timebar 未设置`);
        } else {
          const tp = writeTmp(`timebar-${key}-${vd.name}.json`, {
            start_time: fieldCN(vd.timebar.start),
            end_time: fieldCN(vd.timebar.end),
            title: fieldCN(vd.timebar.title),
          });
          const tr = await lark(
            ['base', '+view-set-timebar', '--base-token', baseToken, '--table-id', tid, '--view-id', vid, '--json', `@${tp}`],
            { allowFail: true }
          );
          if (tr && tr.ok === false) {
            warn(`视图「${vd.name}」timebar 设置失败：${(tr.error?.message || '').slice(0, 80)}`);
          }
        }
      }
    }
  }
  ok(`视图：新建 ${createdViews} 个${skippedViews ? `，跳过 ${skippedViews} 个已存在` : ''}`);

  // 5. 仪表盘（1 屏运营总览）
  step('[5/7] 创建仪表盘');
  {
    const dl = await lark(['base', '+dashboard-list', '--base-token', baseToken], { allowFail: true });
    const existingDash = new Map((dl?.dashboards || dl?.items || []).map((d) => [d.name, d.dashboard_id || d.id]));
    let createdBlocks = 0;
    for (const dd of DASHBOARDS) {
      let did = existingDash.get(dd.name);
      if (!did) {
        const r = await lark(['base', '+dashboard-create', '--base-token', baseToken, '--name', dd.name], { allowFail: true });
        did = r?.dashboard?.dashboard_id || r?.dashboard_id;
        if (!did) { warn(`仪表盘「${dd.name}」创建失败`); continue; }
      }
      const bl = await lark(['base', '+dashboard-block-list', '--base-token', baseToken, '--dashboard-id', did], { allowFail: true });
      const names = new Set((bl?.blocks || bl?.items || []).map((b) => b.name));
      for (const bd of dd.blocks) {
        if (names.has(bd.name)) continue;
        const cfgPath = writeTmp(`blk-${bd.name}.json`, bd.config);
        const args = ['base', '+dashboard-block-create', '--base-token', baseToken, '--dashboard-id', did, '--name', bd.name, '--type', bd.type, '--data-config', `@${cfgPath}`];
        if (bd.position) args.push('--position', JSON.stringify(bd.position));
        const r = await lark(args, { allowFail: true });
        if (r && r.ok === false) warn(`组件「${bd.name}」创建失败：${(r.error?.message || '').slice(0, 70)}`);
        else createdBlocks++;
      }
    }
    ok(`仪表盘：${DASHBOARDS.length} 屏，组件新建 ${createdBlocks} 个`);
  }

  // 6. 回填配置
  step('[6/7] 回填 config.json');
  cfg.feishu.tables = cfg.feishu.tables || {};
  for (const [k, v] of Object.entries(tableIdMap)) cfg.feishu.tables[k] = v;
  for (const k of Object.keys(cfg.feishu.tables)) {
    if (/^tblXXXX/i.test(String(cfg.feishu.tables[k]))) delete cfg.feishu.tables[k];
  }
  saveConfig(cfg);
  ok(`已写入 base_token + ${Object.keys(tableIdMap).length} 个 table_id`);

  // 7. 完成
  step('[7/7] 完成');
  if (createdTables) ok(`新建表 ${createdTables} 张`);
  if (reusedTables) info(`复用表 ${reusedTables} 张`);
  info(`配置已更新：${C.gray('config/config.json')}`);
  console.log('');
  const done = Object.keys(tableIdMap).length;
  if (done === TABLE_KEYS.length) {
    ok(C.bold('飞书数据中心搭建完成'));
    info(C.bold('下一步：node scripts/verify-feishu.mjs'));
  } else {    warn(`有 ${TABLE_KEYS.length - done} 张表未建成，重跑本脚本可补齐`);
  }
  console.log('');

  cleanupTmp();
}

main().catch((e) => {
  cleanupTmp();
  fail(`未预期错误：${e.message}`);
  if (process.env.DEBUG) console.log(e.stack);
  process.exit(1);
});
