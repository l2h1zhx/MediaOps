/**
 * 一次性脚本：给「账号管理」补两条测试账号档案
 *
 * 为什么需要：demo 内容里的 account_id 是 demo_acc_xhs / demo_acc_dy，
 * 但 accounts 表是空的，导致 水印回查 / 账号矩阵 / 发布归属 三条链全断。
 *
 * 用法：node scripts/_seed-accounts.mjs
 * 删除：node scripts/_seed-accounts.mjs --remove
 */

import { list, create, remove, encSelect } from '../adapters/feishu/records.mjs';

const ROWS = [
  {
    account_id: 'demo_acc_xhs',
    platform: '小红书',
    account_name: '测试账号·小红书',
    account_url: 'https://www.xiaohongshu.com/user/profile/TEST',
    account_positioning: '【测试占位】AI 效率 / 自媒体副业，职场女性向',
    target_audience: '25-35 岁职场女性，有副业自媒体意向但时间有限',
    content_pillars: ['AI工具', '效率方法', '副业实操'],
    style_id: 'demo_style_xhs',
    publish_frequency: '每周 3 篇图文',
    status: '启用',
  },
  {
    account_id: 'demo_acc_dy',
    platform: '抖音',
    account_name: '测试账号·抖音',
    account_url: 'https://www.douyin.com/user/TEST',
    account_positioning: '【测试占位】AI 效率 / 自媒体副业，口播短视频向',
    target_audience: '25-35 岁职场女性，想用碎片时间做副业',
    content_pillars: ['AI工具', '效率方法', '副业实操'],
    style_id: 'demo_style_dy',
    publish_frequency: '每周 3 条视频',
    status: '启用',
  },
];

const isRemove = process.argv.includes('--remove');

if (isRemove) {
  const rows = await list('accounts', { limit: 100 });
  const hit = rows.filter((r) => String(r.account_id || '').indexOf('demo_acc_') === 0);
  if (!hit.length) {
    console.log('没有 demo_acc_* 开头的账号，无需删除');
  } else {
    const ids = hit.map((r) => r._record_id);
    console.log('将删除 ' + hit.length + ' 条：' + hit.map((r) => r.account_id).join(', '));
    await remove('accounts', ids);
    console.log('✓ 已删除');
  }
} else {
  const before = await list('accounts', { limit: 100 });
  const exists = new Set(before.map((r) => String(r.account_id || '')));
  let n = 0;
  for (const row of ROWS) {
    if (exists.has(row.account_id)) {
      console.log('跳过（已存在） ' + row.account_id);
      continue;
    }
    const fields = Object.assign({}, row, {
      platform: encSelect(row.platform),
      content_pillars: encSelect(row.content_pillars),
      status: encSelect(row.status),
    });
    const id = await create('accounts', fields);
    console.log('✓ 已创建 ' + row.account_id + '  ' + row.platform + '  ' + row.account_name + '  ' + (typeof id === 'string' ? id.slice(0, 12) : ''));
    n++;
  }
  console.log('共创建 ' + n + ' 条');
}
