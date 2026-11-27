/**
 * 内容生产 CLI（P3）
 *
 * 选题由人在飞书「选题库」填写并决策（这是设计，不自动批量生成选题）。
 * 本命令把已通过的选题变成内容：选题 → 母版 → 各平台版本。
 *
 * 用法：
 *   node scripts/content.mjs --list                     列出选题库
 *   node scripts/content.mjs --master <topic_id>        选题 → 母版
 *   node scripts/content.mjs --platform <master_id> <platform>   母版 → 单平台版本
 *   node scripts/content.mjs --all <topic_id> [p1,p2]   选题 → 母版 → 全部平台版本
 *   node scripts/content.mjs --all <topic_id> --mock    用 mock AI 跑通（不花额度）
 */

import { createContentService } from '../services/content-service/index.mjs';
import { list } from '../adapters/feishu/records.mjs';

const args = process.argv.slice(2);
const val = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const has = (k) => args.includes(k);

// 延迟构造：--list 等只读命令不该要求 AI KEY（构造函数里会校验）
const getService = () => createContentService();

async function main() {
  if (has('--list')) {
    const rows = await list('topics', { all: true });
    console.log(`选题库（${rows.length}）：`);
    for (const t of rows) {
      console.log(`  - ${t.topic_id}  [${Array.isArray(t.status) ? t.status[0] : t.status || '?'}]  ${t.topic_title || ''}`);
    }
    return;
  }

  const masterId = val('--master');
  if (masterId) {
    const r = await getService().generateMaster(masterId);
    console.log(JSON.stringify(r, null, 2));
    return;
  }

  if (has('--platform')) {
    const i = args.indexOf('--platform');
    const id = args[i + 1];
    const platform = args[i + 2];
    if (!id || !platform) throw new Error('用法: --platform <master_id> <platform>');
    const r = await getService().generatePlatformVersion(id, platform);
    console.log(JSON.stringify(r, null, 2));
    return;
  }

  const topicId = val('--all');
  if (topicId) {
    // 平台列表：--all <id> xhs,douyin  或  --all <id>（默认全平台）
    const after = args[args.indexOf('--all') + 1];
    const explicit = args[args.indexOf('--all') + 2];
    const platforms = explicit && !explicit.startsWith('--')
      ? explicit.split(',')
      : undefined;
    console.log(`生成内容：${topicId}${platforms ? ' 平台=' + platforms.join(',') : '（全平台）'}${has('--mock') ? ' [mock]' : ''}`);
    const r = await getService().generateForTopic(topicId, platforms);
    console.log(JSON.stringify(r, null, 2));
    return;
  }

  console.log('用法: node scripts/content.mjs [--list|--master <id>|--platform <id> <p>|--all <id> [平台列表]]');
}

main().catch((e) => {
  console.error('失败:', e.message);
  process.exit(1);
});
