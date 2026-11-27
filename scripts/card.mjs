/**
 * 图文卡片排版 CLI（吸收 Easel card-xiaohongshu）
 *
 * 用法：
 *   node scripts/card.mjs <content_id>                    生成小红书 1080x1440 卡片并写回
 *   node scripts/card.mjs <content_id> --size square      方图
 *   node scripts/card.mjs <content_id> --theme warm       暖色主题
 *   node scripts/card.mjs <content_id> --dry-run          只生成不写回
 */

import { createTemplateService, SIZES, THEMES } from '../services/template-service.mjs';

const args = process.argv.slice(2);
const id = args[0];
const val = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };

async function main() {
  if (!id || id.startsWith('--')) {
    console.log('画幅:', Object.entries(SIZES).map(([k, v]) => `${k}=${v.name}`).join(' '));
    console.log('主题:', Object.keys(THEMES).join(' '));
    console.log('用法: node scripts/card.mjs <content_id> [--size xhs|bilibili|square] [--theme fresh|warm|clean] [--dry-run]');
    return;
  }
  const svc = createTemplateService();
  const r = await svc.renderCard(id, {
    size: val('--size') || 'xhs',
    theme: val('--theme') || 'fresh',
    dryRun: args.includes('--dry-run'),
  });
  console.log(`卡片生成：${r.svgPath}（${r.size}，${r.theme}）`);
  console.log(`排版：标题${r.chars.title}行 正文${r.chars.body}行 话题${r.chars.tags}个`);
  if (args.includes('--png')) {
    try {
      const png = svc.toPng(r.svgPath);
      console.log(`PNG：${png}`);
    } catch (e) { console.log(`PNG 转换失败（SVG 仍可用）：${e.message.split('\n')[0]}`); }
  }
}

main().catch((e) => { console.error('失败:', e.message); process.exit(1); });
