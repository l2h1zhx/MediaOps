#!/usr/bin/env node
/**
 * 发布→回流 链路自检
 *
 * 为什么要有这个脚本（2026-12-10 的教训）：
 *   这轮「拿回两个数字」花了 2 小时 10 分钟，撞了 5 个 bug：
 *     id is not defined / 状态机没推进 / p_ 前缀不匹配 /
 *     正则解析人类日报 / 抖音 class 名过期
 *   其中 **4 个不需要浏览器**，只要把「数据在各段之间怎么流转」摸一遍就能发现。
 *   但当时是「改一行 → 跑完整浏览器流程 → 看报错 → 再改」，每次往返 3 分钟起。
 *   这是把验证成本压在最贵的一环上。
 *
 *   本脚本把那条链路的每一段拆出来单独验，**零浏览器、秒级完成**。
 *   出问题时先跑它，能立刻定位断在哪一段，而不是靠反复跑浏览器试错。
 *
 * 链路（一段断了，后面全空）：
 *   ① 飞书 publish_records    有没有记录，publish_status 是否 = 已发布
 *   ② 工程目录                local/publish/<task_id>/ 是否存在（注意：不是 p_<task_id>），publish.json 是否含该平台段
 *   ③ 采集器能读              运营日汇总有没有今天的行
 *   ④ 字段口径自洽            SELECT 字段读回来是数组 / 值是否落在枚举内
 *
 * 用法：
 *   npm run chain:check
 *   node --no-warnings scripts/chain-check.mjs          全部检查
 *   node --no-warnings scripts/chain-check.mjs --task pub_xxx   只看一个任务
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { list } from '../adapters/feishu/records.mjs';
import { first } from '../adapters/feishu/labels.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLISH_DIR = path.join(ROOT, 'local', 'publish');

const C = {
  g: (s) => `\x1b[32m${s}\x1b[0m`,
  r: (s) => `\x1b[31m${s}\x1b[0m`,
  y: (s) => `\x1b[33m${s}\x1b[0m`,
  gray: (s) => `\x1b[90m${s}\x1b[0m`,
  b: (s) => `\x1b[1m${s}\x1b[0m`,
};
const ok = (m) => console.log(`  ${C.g('✓')} ${m}`);
const bad = (m) => console.log(`  ${C.r('✗')} ${m}`);
const warn = (m) => console.log(`  ${C.y('!')} ${m}`);
const info = (m) => console.log(`  ${m}`);

const args = process.argv.slice(2);
const onlyTask = (() => { const i = args.indexOf('--task'); return i >= 0 ? args[i + 1] : null; })();

const today = (() => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
})();

/** 平台中文名 → 内部 key（与 labels.mjs 保持一致，这里内联避免多一层依赖失败） */
const PLATFORM_KEY = {
  小红书: 'xhs', 抖音: 'douyin', B站: 'bilibili', 视频号: 'channels',
  快手: 'kuaishou', YouTube: 'youtube', X: 'x', Instagram: 'instagram',
  Threads: 'threads', 公众号: 'wechat', 知识站: 'zsz',
};

let failed = 0;

/** 取链接，并剥掉 lark-cli 渲染成的 [url](url) 包装（展示层行为，不是数据坏了） */
function url0(rec) {
  return String(rec.post_url || '').replace(/^\[([^\]]+)\]\([^)]*\)$/, '$1').trim();
}

/** 飞书日期字段（可能是字符串 / 数组 / 毫秒时间戳）→ 本地 YYYY-MM-DD */
function fmtDay(v) {
  const x = Array.isArray(v) ? v[0] : v;
  if (x == null || x === '') return '';
  if (typeof x === 'number') {
    const d = new Date(x);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
  return String(x).slice(0, 10);
}

async function main() {
  console.log(`\n${C.b('== 发布→回流 链路自检 ==')}  ${C.gray(today)}\n`);

  // ---------- ① 飞书 publish_records ----------
  console.log(C.b('[1/4] 飞书 publish_records'));
  let records = [];
  try {
    records = await list('publish_records', { all: true });
  } catch (e) {
    bad(`读不到 publish_records：${e.message}`);
    failed++;
    return finish();
  }
  if (!records.length && !onlyTask) {
    warn('当前没有发布记录（上线初始状态，或还没发布过内容）—— 跳过链路检查');
    info('首次发布后重新运行 npm run chain:check 即可');
    return finish();
  }
  if (onlyTask) records = records.filter((r) => r.task_id === onlyTask);
  if (!records.length) {
    bad(`没有匹配的记录：${onlyTask}`);
    failed++;
    return finish();
  }

  // ③ 的输入：飞书 content_metrics（运营日汇总：账号×平台×天一行）
  let metrics = [];
  try { metrics = await list('content_metrics', { limit: 200 }); }
  catch (e) { bad(`读不到 content_metrics：${e.message}`); failed++; }

  for (const rec of records) {
    const status = first(rec.publish_status);
    const platformCN = first(rec.platform);
    const platform = PLATFORM_KEY[platformCN] || platformCN;
    const taskId = rec.task_id || '';
    const episodeId = String(rec.publish_id || '').replace(/^p_/, '');

    console.log(`\n  ${C.b(taskId)}  ${C.gray(platformCN || '?')}  ${status || '无状态'}`);

    // ①状态
    // 「等待人工确认」但已经有链接 = 明确的状态机断点（syncLinks 没推进状态），
    // 必须算硬失败。只 warn 不算失败的话，脚本退出码 0，CI/门禁全都放过去 ——
    // 那这个自检就退化成「打印一堆绿灯但拦不住任何东西」。（实测：第一版就是这个问题）
    const hasUrl = !!(url0(rec));
    if (status === '已发布') ok('状态：已发布');
    else if (status === '失败') { bad(`状态：失败 → ${rec.error_message || '无原因'}`); failed++; }
    else if (hasUrl) { bad(`状态：${status || '空'}，但链接已存在 → syncLinks 没推进状态（采集器会查不到这条）`); failed++; }
    else warn(`状态：${status || '空'} → 还没点发布`);

    // 链接
    const url = url0(rec);
    if (url) ok(`链接：${url.slice(0, 60)}`);
    else warn('链接：空');

    // 作品 ID
    if (rec.platform_post_id) ok(`作品 ID：${rec.platform_post_id}`);
    else warn('作品 ID：空');

    // ②工程目录（已发布的缺工程 = 硬失败；还没发布的只是提示）
    const isPublished = status === '已发布';
    const dir = path.join(PUBLISH_DIR, episodeId);
    const flag = (m, hard = isPublished) => { (hard ? bad : warn)(m); if (hard) failed++; };
    if (!fs.existsSync(dir)) {
      flag(`工程目录缺失：local/publish/${episodeId}`);
      if (fs.existsSync(path.join(PUBLISH_DIR, String(rec.publish_id || '')))) {
        flag('  ↑ 发现同名 p_ 前缀目录 —— 说明有地方把 publish_id 当目录名用了');
      }
    } else {
      const pj = path.join(dir, 'publish.json');
      if (!fs.existsSync(pj)) flag(`工程目录里没有 publish.json：${episodeId}`);
      else {
        try {
          const d = JSON.parse(fs.readFileSync(pj, 'utf8'));
          const hasPlat = !!(d.platforms && d.platforms[platform]);
          if (hasPlat) ok(`工程目录：${episodeId}（含 ${platform} 素材）`);
          else flag(`工程目录缺 ${platform} 素材段：${episodeId}`);
        } catch (e) { flag(`publish.json 解析失败：${e.message}`); }
      }
    }

    // ③ 今日指标（运营日汇总：账号×平台×天）
    const ms = metrics.filter((m) => first(m.account_id) === first(rec.account_id) && first(m.platform) === first(rec.platform) && String(m.day || '') === today);
    if (!ms.length) warn(`今日汇总：无（还没到 20:30 回采，或采集失败）`);
    else {
      const m = ms[0];
      ok(`今日汇总：新增播放 ${m.new_views ?? '-'}｜新增互动值 ${m.new_interaction_value ?? '-'}｜粉丝 ${m.followers ?? '-'}`);
    }
  }

  // ---------- ④ 字段口径 ----------
  console.log('\n' + C.b('[4/4] 字段口径') + ' ' + C.gray('（SELECT 字段读回来是数组，直接和字符串比会恒不等）'));
  const sample = records[0];
  const raw = sample.publish_status;
  if (Array.isArray(raw)) ok('publish_status 是数组 → 取值必须用 first()/one()，不要直接 === 字符串');
  else warn(`publish_status 不是数组（${typeof raw}）→ 检查是否换了取值口径`);

  // 指标口径
  try {
    const mrows = await list('content_metrics', { limit: 5 });
    if (!mrows.length) warn('content_metrics 还是空的');
    else {
      const badRate = mrows.filter((m) => m.new_views != null && !isFinite(Number(m.new_views)));
      if (badRate.length) { bad(`有 ${badRate.length} 条日汇总 new_views 非法`); failed++; }
      else ok(`运营日汇总 ${mrows.length} 条，new_views 均为合法数字`);
    }
  } catch (e) { bad(`读 content_metrics 失败：${e.message}`); failed++; }

  finish();
}

function finish() {
  console.log('');
  if (failed) console.log(C.r(`✗ 有 ${failed} 项硬问题，见上（标 ✗ 的就是断点）\n`));
  else console.log(C.g('✓ 链路各段就绪\n'));
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.log(C.r(`自检本身出错：${e.message}`));
  process.exit(1);
});
