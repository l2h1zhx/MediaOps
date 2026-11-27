#!/usr/bin/env node
/**
 * 生图 CLI（智谱 cogview）
 *
 * 用法：
 *   node scripts/image.mjs --list                  列出内容资产库（找 content_id）
 *   node scripts/image.mjs --cover <content_id> "提示词"   生成封面并写回 contents
 *   node scripts/image.mjs --cover <content_id> --auto     按内容标题自动生成封面
 *   node scripts/image.mjs --inline <content_id> "提示词1" "提示词2"  生成插图并写回
 *
 * 图片 URL 写入 contents 的「封面图源/图片图源」字段，发布时由发布环节下载上传。
 */

import { createImageService } from '../services/image-service/index.mjs';
import { list } from '../adapters/feishu/records.mjs';

const args = process.argv.slice(2);
const val = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const has = (k) => args.includes(k);

async function main() {
  if (has('--list')) {
    const rows = await list('contents', { all: true });
    console.log(`内容资产库（${rows.length}）：`);
    for (const r of rows) {
      console.log(`  - ${r.content_id}  ${r.content_title || r.platform_title || '(无标题)'}${r.cover_file_token ? '  [已有封面]' : ''}`);
    }
    return;
  }

  const svc = createImageService();

  const coverId = val('--cover');
  if (coverId) {
    let prompt;
    const pIdx = args.indexOf('--cover');
    const next = args[pIdx + 2];
    if (has('--auto') || !next || next.startsWith('--')) {
      // 按内容标题自动构造提示词
      const content = await svc.getContent(coverId);
      if (!content) throw new Error(`内容不存在：${coverId}`);
      const title = content.content_title || content.platform_title || '自媒体内容';
      prompt = `自媒体封面图，主题：${title}。简洁现代风格，明亮配色，适合小红书/抖音封面，无文字。`;
      console.log(`自动生成提示词：${prompt}`);
    } else {
      prompt = next;
    }
    const r = await svc.generateCover(coverId, prompt);
    console.log('✅ 封面已生成并写回：');
    console.log(JSON.stringify(r, null, 2));
    return;
  }

  const inlineId = val('--inline');
  if (inlineId) {
    const iIdx = args.indexOf('--inline');
    const prompts = args.slice(iIdx + 2).filter((s) => !s.startsWith('--'));
    if (!prompts.length) throw new Error('用法: --inline <content_id> "提示词1" "提示词2"');
    const refs = await svc.generateInlineImages(inlineId, prompts);
    console.log(`✅ 已生成 ${refs.length} 张插图并写回：`);
    refs.forEach((r, i) => console.log(`  ${i + 1}. ${r}`));
    return;
  }

  console.log('用法: node scripts/image.mjs [--list|--cover <id> "提示词"|--cover <id> --auto|--inline <id> "提示词1" "提示词2"]');
}

main().catch((e) => {
  console.error('失败:', e.message);
  process.exit(1);
});
