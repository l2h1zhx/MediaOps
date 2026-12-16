/**
 * 验证 syncResult 不会清掉已有的链接。
 *
 * 背景：syncResult 里删掉了一段读 `result.link` 的死分支（publishTask 从不返回 link）。
 * 那段原来会写 post_url，删了之后必须确认：**已有的链接不会被 upsert 抹掉**。
 * 底层 update 走 record-upsert --record-id，语义是部分更新（只改传入的字段），
 * 但这事必须实测一次，不能只靠读代码。
 *
 * 用法：node scripts/dev/test-syncresult-keeps-link.mjs
 */

import fs from 'node:fs';
import { create, list, update, remove, getByKey, F, where } from '../../adapters/feishu/records.mjs';
import { createPublishService } from '../../services/publish-service/index.mjs';

// 集成用例：需要本机 config/config.json 里已配置的飞书 Base 授权
if (!fs.existsSync('config/config.json')) {
  console.log('跳过：未配置 config/config.json（集成测试需要已授权的飞书 Base）');
  process.exit(0);
}
try {
  const cfg = JSON.parse(fs.readFileSync('config/config.json', 'utf8'));
  if (!cfg?.feishu?.base_app_token || !cfg?.feishu?.tables?.publish_records) {
    console.log('跳过：config.json 未回填飞书 Base/table_id（先跑 npm run feishu:setup）');
    process.exit(0);
  }
} catch { console.log('跳过：config.json 无法解析'); process.exit(0); }

const PUB = 'p_t_synckeep';
const TASK = 't_synckeep';
const OLD_URL = 'https://www.douyin.com/video/7703461046346560682';
const OLD_ID = '7703461046346560682';

let recId = null;
try {
  console.log('=== ① 建一条已带链接的记录 ===');
  recId = await create('publish_records', {
    publish_id: PUB, task_id: TASK, content_id: 'c_synckeep',
    account_id: 'douyin_main', platform: ['抖音'],
    publish_status: ['已发布'],
    post_url: OLD_URL, platform_post_id: OLD_ID,
  });
  console.log('记录:', recId);

  console.log('\n=== ② 跑 syncResult（无 link 字段） ===');
  const ps = createPublishService();
  const task = { task_id: TASK, _record_id: 'rec_fake', content_id: 'c_synckeep', account_id: 'douyin_main', platform: ['抖音'] };
  const out = await ps.syncResult(task, { stage: 'awaiting_user' });
  console.log('写回字段里的 post_url :', out.post_url);

  console.log('\n=== ③ 回读，链接必须还在 ===');
  // ⚠️ 必须用 getByKey（按主键取信息最全的一条），不能用 list({limit:1})。
  // publish_id 在飞书侧不是唯一字段：表里一旦有重复记录，limit:1 取到哪条由服务端顺序决定，
  // 可能正好是空白那条 —— 于是本测试报「链接被抹掉」，其实链接好端端在另一条记录上。
  // 这个误报实测发生过（2026-12-08），比真回归更容易浪费半天。
  const row = (await getByKey('publish_records', 'publish_id', PUB)) || {};
  const urlKept = String(row.post_url || '').includes('7703461046346560682');
  const idKept = String(row.platform_post_id || '') === OLD_ID;
  console.log('post_url        =', row.post_url);
  console.log('platform_post_id=', row.platform_post_id);
  console.log('publish_status  =', JSON.stringify(row.publish_status));
  console.log('\n链接还在:', urlKept, '| 作品ID还在:', idKept);
  console.log(urlKept && idKept ? '结论: 删死代码没有清掉已有链接' : '结论: 链接被抹掉了 —— 严重回归');
  if (!(urlKept && idKept)) process.exitCode = 1;
} catch (e) {
  console.error('失败:', e.message);
  process.exitCode = 1;
} finally {
  if (recId) {
    await remove('publish_records', [recId]).catch((e) => console.error('清理失败:', e.message));
    console.log('\n已清理记录:', recId);
  }
}
