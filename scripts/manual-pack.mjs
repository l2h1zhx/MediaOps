/**
 * 手动发布包 CLI
 *
 * 用法：
 *   node scripts/manual-pack.mjs <content_id>              导出小红书手发包
 *   node scripts/manual-pack.mjs <content_id> --platform douyin
 *   node scripts/manual-pack.mjs --all                     所有待审核/待发布的内容都导出
 *
 * 输出：local/manual/<content_id>.md，并在终端打印可直接复制的正文。
 */

import { buildManualPack } from '../services/manual-pack.mjs';
import { list } from '../adapters/feishu/records.mjs';

const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const all = args.includes('--all');
const id = args.find((a) => !a.startsWith('-'));

async function one(contentId, platform) {
  const r = await buildManualPack(contentId, { platform });
  console.log(`\n${'='.repeat(60)}`);
  console.log(`已导出：${r.out}`);
  console.log(`${'='.repeat(60)}`);
  console.log(`标题：${r.title}`);
  console.log(`配图：${r.images.length} 张`);
  console.log(`\n--- 正文（可直接选中复制） ---\n`);
  console.log(r.body);
  console.log(`\n--- 结束 ---\n`);
  return r;
}

async function main() {
  const platform = opt('--platform') || 'xhs';

  if (all) {
    const rows = await list('content_assets', { all: true });
    const targets = rows.filter((r) => {
      const s = Array.isArray(r.review_status) ? r.review_status[0] : r.review_status;
      return s === '通过' || s === '待审核';
    });
    console.log(`待导出内容：${targets.length} 条`);
    for (const r of targets) {
      try { await one(r._record_id, platform); }
      catch (e) { console.log(`  跳过 ${r._record_id}：${e.message}`); }
    }
    return;
  }

  if (!id) {
    console.log('用法: node scripts/manual-pack.mjs <content_id> [--platform xhs|douyin]');
    console.log('      node scripts/manual-pack.mjs --all');
    process.exit(1);
  }
  await one(id, platform);
}

main().catch((e) => { console.error('失败：', e.message); process.exit(1); });
