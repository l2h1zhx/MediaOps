/**
 * 实测 syncLinks 的「写回」分支 —— 空态分支已经用 --links 验过了，这里验真的写进去。
 *
 * 难点：抖音账号有 18 个作品，但日历表里没有抖音任务、也没有对应工程目录，
 * 所以成功路径走不到。本脚本的策略：
 *   ① 造一个**临时**工程目录 + publish.json（title 用账号里真实存在的作品名「征婚」）
 *   ② 调 syncLinks 让 collectLinks 真切一次抖音管理页
 *   ③ 断言飞书 post_url 被写入
 *   ④ 最后把「发布记录」和「临时工程目录」全都删掉 —— 不留垃圾
 *
 * 这是唯一能验证写回分支的办法：不真发一条视频（会污染账号），
 * 但拿账号里已有的同名作品当靶子。collectLinks 是按标题匹配的，不关心是不是这次发的。
 *
 * 用法：node scripts/dev/test-links-write.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { createPublishService } from '../../services/publish-service/index.mjs';
import { list, create, update, remove, F, where } from '../../adapters/feishu/records.mjs';

const ROOT = path.resolve(import.meta.dirname, '../..');
const TASK_ID = 't_links_write_probe';
const DIR = path.join(ROOT, 'local', 'publish', TASK_ID);
const PUB_ID = `p_${TASK_ID}`;
const TARGET_TITLE = '征婚'; // 抖音账号里真实存在的作品标题

let createdRec = null;

const ps = createPublishService();

function step(s) { console.log(`\n=== ${s} ===`); }

try {
  // ---------- ①② 造工程目录 ----------
  step('① 建临时工程目录');
  fs.mkdirSync(DIR, { recursive: true });
  const pj = {
    version: 1,
    id: TASK_ID,
    kind: 'video',
    video: 'video.mp4',
    platforms: {
      douyin: { covers: [], title: TARGET_TITLE, body: '探针', topics: [] },
    },
  };
  fs.writeFileSync(path.join(DIR, 'publish.json'), JSON.stringify(pj, null, 2));
  console.log('已建:', path.join(DIR, 'publish.json'));
  console.log('靶子标题:', TARGET_TITLE);

  // ---------- 创建一条发布记录（写回需要它存在） ----------
  step('② 建一条临时发布记录');
  const fields = {
    publish_id: PUB_ID,
    task_id: TASK_ID,
    content_id: 'c_links_write_probe',
    account_id: 'douyin_main',
    platform: ['抖音'],
    publish_status: ['已发布'],
  };
  const r = await create('publish_records', fields);
  // create 直接返回 record_id 字符串（不是对象），别按对象取
  createdRec = typeof r === 'string' ? r : (r && (r.record_id || r._record_id));
  console.log('记录 id:', createdRec);
  if (!createdRec) throw new Error('建记录失败，返回里没有 record_id: ' + JSON.stringify(r));

  // ---------- ③ 真跑 syncLinks ----------
  step('③ syncLinks 真实回读');
  const task = { task_id: TASK_ID, platform: ['抖音'] };
  const t0 = Date.now();
  const out = await ps.syncLinks(task);
  console.log(`耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  console.log('返回:', JSON.stringify(out, null, 2));

  // ---------- ④ 断言飞书真的写进去了 ----------
  step('④ 回读飞书确认写入');
  const back = await list('publish_records', { filter: where(F.eq('publish_id', PUB_ID)), limit: 1 });
  const row = back[0] || {};
  console.log('post_url       =', row.post_url);
  console.log('platform_post_id =', row.platform_post_id);
  console.log('last_sync_at   =', row.last_sync_at);

  // 断言不能要求「以 http 开头」。
  // 实测（2026-12-07）：链接字段写入时只接受纯字符串（传 {link,text} 报
  // 800010701 Cell value does not match any supported shape），
  // 但 lark-cli **读回**时会把 URL 字段渲染成 markdown 形式 `[url](url)`。
  // 所以判「写进去了」要看：里面含 http 且含作品 ID。
  const url = String(row.post_url || '');
  const hasUrl = url.includes('http');
  const hasId = String(row.platform_post_id || '') === '7703461046346560682';
  console.log('\n含 http       :', hasUrl);
  console.log('作品 ID 正确   :', hasId);
  const ok = hasUrl && hasId;
  console.log(ok ? '\n结论: 链接 + 作品 ID 都写回成功' : '\n结论: 写回不完整 —— 失败');
  if (!ok) process.exitCode = 1;
} catch (e) {
  console.error('\n探针失败:', e.message);
  process.exitCode = 1;
} finally {
  // ---------- ⑤ 清理 ----------
  step('⑤ 清理残留');
  if (createdRec) {
    try {
      await remove('publish_records', [createdRec]);
      console.log('已删发布记录:', createdRec);
    } catch (e) {
      console.error('删记录失败（需手工清）:', e.message);
    }
  }
  try {
    fs.rmSync(DIR, { recursive: true, force: true });
    console.log('已删临时工程目录:', DIR);
  } catch (e) {
    console.error('删目录失败:', e.message);
  }
}
