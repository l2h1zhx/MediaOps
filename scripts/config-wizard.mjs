#!/usr/bin/env node
/**
 * MediaOps 配置向导（零代码版）
 *
 * 运行：node scripts/config-wizard.mjs
 *
 * 中文菜单交互，只改「真正生效」的配置：
 *   - 模型 KEY → config/models/*.provider.json
 *   - 平台开关 → adapters/publisher/config.json 的 disabled（发布中控每次现读）
 *   - Worker 重试/超时 → config/config.json 的 worker 段
 *   - 账号矩阵 → config/account-matrix.json（从模板创建）
 *  Job 的定时时间写在代码里，菜单 4 只展示不改（避免改了没用）。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import readline from 'node:readline';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG_JSON = path.join(ROOT, 'config', 'config.json');
const PUBLISHER_CONFIG = path.join(ROOT, 'adapters', 'publisher', 'config.json');
const MODELS_DIR = path.join(ROOT, 'config', 'models');
const MATRIX_EXAMPLE = path.join(ROOT, 'config', 'account-matrix.example.json');
const MATRIX_JSON = path.join(ROOT, 'config', 'account-matrix.json');

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const ask = (q) => new Promise((res) => rl.question(q, res));

function readJson(p) { return JSON.parse(fs.readFileSync(p, 'utf8')); }
function writeJson(p, obj) {
  const tmp = `${p}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, p);
}
function mask(k) { if (!k) return '(未设置)'; return k.length <= 8 ? '****' : `${k.slice(0, 4)}...${k.slice(-4)}`; }

// 平台英文 key → 中文名（与 labels.mjs 保持一致，展示用）
const PLATFORM_CN = {
  bilibili: 'B站', xhs: '小红书', douyin: '抖音', channels: '视频号',
  wechat: '公众号', youtube: 'YouTube', x: 'X', instagram: 'Instagram',
  threads: 'Threads', zsz: '知识站',
};

// Job 真实 cron（来自 worker/jobs/*.mjs，展示用；要改由管理员改代码）
const JOBS = [
  ['热点采集', '每 30 分钟'], ['选题评估', '每小时整点'],
  ['发布准备', '每小时整点'], ['数据回采+复盘', '每天 09:00'],
  ['运营日报', '每天 09:00'], ['日程扫描', '每 2 分钟'], ['健康检查', '每 5 分钟'],
];

const MENU = `
========================================
 MediaOps 配置向导（中文 · 零代码）
========================================
 1. 模型 KEY（文本 AI 密钥）
 2. 生图 KEY（图片 AI 密钥）
 3. 发布平台（启用/停用哪些平台）
 4. 定时任务时间表（查看，不可改）
 5. Worker 参数（重试延迟/超时）
 6. 账号矩阵（创建/查看配置）
 7. 查看当前全部配置
 0. 退出
========================================
请选择 [0-7]: `;

/** 改某个 provider 的 api_key */
async function editProviderKey(kind, label) {
  const files = fs.readdirSync(MODELS_DIR).filter((f) => f.endsWith('.provider.json'));
  const cfg = readJson(CONFIG_JSON);
  const active = kind === 'image' ? cfg.models?.image_provider : cfg.models?.provider;
  console.log('\n当前可用模型配置（★ = 当前生效）：');
  files.forEach((f, i) => {
    const c = readJson(path.join(MODELS_DIR, f));
    const key = (kind === 'image' ? c.image?.api_key : c.api_key)
      || (c.api_key_env && process.env[c.api_key_env]) || '';
    const isImage = c.image?.model ? ` [图片:${c.image.model}]` : '';
    const star = f.replace('.provider.json', '') === active ? '★' : ' ';
    console.log(` ${star}${i + 1}. ${c.label || f}${isImage}  KEY: ${mask(key)}`);
  });
  const sel = await ask(`选一个要改${label}KEY的配置 [1-${files.length}]，回车取消: `);
  const idx = Number(sel) - 1;
  if (!files[idx]) { console.log('已取消。'); return; }
  const fp = path.join(MODELS_DIR, files[idx]);
  const c = readJson(fp);
  const nk = await ask('输入新的 KEY（回车不改）: ');
  if (!nk.trim()) { console.log('未修改。'); return; }
  if (kind === 'image' && c.image) c.image.api_key = nk.trim();
  else c.api_key = nk.trim();
  writeJson(fp, c);
  const name = files[idx].replace('.provider.json', '');
  console.log(`✅ 已更新 KEY。`);
  if (name !== active) console.log(`   ⚠️ 当前生效的是 ${active}，要切换到它请管理员改 config.json 的 models.${kind === 'image' ? 'image_provider' : 'provider'}。`);
}

/** 改发布平台启用/停用（真实生效：publisher/config.json 的 disabled） */
async function editPlatforms() {
  const cfg = readJson(PUBLISHER_CONFIG);
  const disabled = cfg.disabled || [];
  const ids = Object.keys(PLATFORM_CN);
  console.log('\n当前发布平台（发布中控实时读取，改完立即生效）：');
  ids.forEach((id, i) => {
    const on = !disabled.includes(id);
    console.log(`  ${String(i + 1).padStart(2)}. ${PLATFORM_CN[id]}（${id}）  [${on ? '✓ 启用' : '✗ 停用'}]`);
  });
  const sel = await ask('输入要切换的序号（可多个，如 1 3 5），回车取消: ');
  if (!sel.trim()) { console.log('未修改。'); return; }
  const idxs = sel.split(/\s+/).map(Number).filter((n) => n >= 1 && n <= ids.length);
  const changed = [];
  for (const i of idxs) {
    const id = ids[i - 1];
    const pos = disabled.indexOf(id);
    if (pos >= 0) { disabled.splice(pos, 1); changed.push(`${PLATFORM_CN[id]}:启用`); }
    else { disabled.push(id); changed.push(`${PLATFORM_CN[id]}:停用`); }
  }
  cfg.disabled = [...new Set(disabled)];
  writeJson(PUBLISHER_CONFIG, cfg);
  console.log(`✅ 已更新：${changed.join('，')}（发布中控下次读取即生效）`);
}

/** 查看定时任务时间表（cron 在代码里，不可改） */
function showSchedule() {
  console.log('\n========== 定时任务时间表 ==========');
  for (const [name, when] of JOBS) console.log(`  ${name.padEnd(16)} ${when}`);
  console.log('\n  说明：这些时间写在各 job 代码里，不能通过本向导改。');
  console.log('  要调整频率，由管理员修改 worker/jobs/ 下对应文件的 cron 后重启 Worker。');
  console.log('====================================');
}

/** 改 Worker 真正生效的参数 */
async function editWorker() {
  const cfg = readJson(CONFIG_JSON);
  const w = cfg.worker || {};
  console.log('\n当前 Worker 参数：');
  console.log(`  重试延迟: ${w.retry_delay_seconds ?? 60} 秒（失败后多久重试）`);
  console.log(`  租约超时: ${w.lock_timeout_seconds ?? 600} 秒（任务卡死后多久回收）`);
  console.log(`  并发数:   ${w.concurrency ?? 1}`);
  const d = await ask('新的重试延迟秒数（回车不改）: ');
  if (d.trim() && Number(d) > 0) w.retry_delay_seconds = Number(d);
  const t = await ask('新的租约超时秒数（回车不改）: ');
  if (t.trim() && Number(t) > 0) w.lock_timeout_seconds = Number(t);
  writeJson(CONFIG_JSON, cfg);
  console.log('✅ Worker 参数已更新（重启 Worker 后生效）。');
}

/** 账号矩阵：创建或查看 */
async function editMatrix() {
  if (!fs.existsSync(MATRIX_JSON)) {
    const s = await ask('账号矩阵配置不存在，是否从模板创建？[y/N]: ');
    if (s.trim().toLowerCase() !== 'y') { console.log('未创建。'); return; }
    fs.copyFileSync(MATRIX_EXAMPLE, MATRIX_JSON);
    console.log('✅ 已创建 config/account-matrix.json，请用编辑器填写账号信息。');
  }
  const m = readJson(MATRIX_JSON);
  console.log('\n当前账号矩阵：');
  for (const g of m.groups || []) {
    console.log(`  【${g.name}】错峰 ${g.stagger_minutes ?? 0} 分钟`);
    for (const a of g.accounts || []) {
      console.log(`    - ${a.nick || a.account_id}（${PLATFORM_CN[a.platform] || a.platform}，${a.role}）`);
    }
  }
  console.log('\n  要修改账号，请用编辑器打开 config/account-matrix.json（JSON 格式）。');
}

/** 查看全部配置（只展示真实生效的） */
function showAll() {
  const cfg = readJson(CONFIG_JSON);
  const pub = readJson(PUBLISHER_CONFIG);
  console.log('\n========== 当前全部配置 ==========');
  console.log('【飞书】');
  console.log(`  多维表格 Token: ${cfg.feishu?.base_app_token || '(未设)'}`);
  console.log(`  数据表: ${Object.keys(cfg.feishu?.tables || {}).length} 张`);
  console.log(`  使用手册文档: ${cfg.feishu?.guide_block_doc_token ? '已建' : '(未建)'}`);
  console.log('\n【模型】');
  console.log(`  文本: ${cfg.models?.provider || '(未设)'}`);
  console.log(`  生图: ${cfg.models?.image_provider || '(未设)'}`);
  console.log('\n【发布】');
  const disabled = pub.disabled || [];
  const enabled = Object.keys(PLATFORM_CN).filter((id) => !disabled.includes(id)).map((id) => PLATFORM_CN[id]);
  console.log(`  启用平台: ${enabled.join('、') || '(无)'}`);
  console.log(`  停用平台: ${disabled.map((id) => PLATFORM_CN[id] || id).join('、') || '(无)'}`);
  console.log('  发布方式: 始终人工确认后发布（安全设计，无自动发布开关）');
  console.log('\n【Worker】');
  console.log(`  重试延迟: ${cfg.worker?.retry_delay_seconds ?? 60} 秒`);
  console.log(`  租约超时: ${cfg.worker?.lock_timeout_seconds ?? 600} 秒`);
  console.log(`  并发数:   ${cfg.worker?.concurrency ?? 1}`);
  console.log('\n【模型 KEY】');
  for (const f of fs.readdirSync(MODELS_DIR).filter((x) => x.endsWith('.provider.json'))) {
    const c = readJson(path.join(MODELS_DIR, f));
    const k = c.api_key || c.image?.api_key || (c.api_key_env && process.env[c.api_key_env]) || '';
    console.log(`  ${c.label || f}: ${mask(k)}`);
  }
  console.log('==================================');
}

async function main() {
  console.log(MENU);
  const choice = (await ask('')).trim();
  switch (choice) {
    case '1': await editProviderKey('text', '文本'); break;
    case '2': await editProviderKey('image', '生图'); break;
    case '3': await editPlatforms(); break;
    case '4': showSchedule(); break;
    case '5': await editWorker(); break;
    case '6': await editMatrix(); break;
    case '7': showAll(); break;
    case '0': console.log('再见。'); rl.close(); return;
    default: console.log('无效选择。'); break;
  }
  console.log('\n（按回车返回菜单）');
  await ask('');
  rl.close();
  main();
}

main();
