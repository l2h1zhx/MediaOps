#!/usr/bin/env node
/**
 * 生图 CLI（智谱 cogview）
 *
 * 用法：
 *   node scripts/image.mjs --list                  列出内容资产库（找 content_id）
 *   node scripts/image.mjs --cover <content_id> "提示词"   生成封面并写回 contents
 *   node scripts/image.mjs --cover <content_id> --auto --platform xhs    小红书 3:4 封面
 *   node scripts/image.mjs --cover <content_id> --auto --platform douyin 抖音 9:16 封面
 *   node scripts/image.mjs --cover <content_id> --auto --platform xhs --crop    ← 无水印封面
 *   node scripts/image.mjs --inline <content_id> "提示词1" "提示词2"  生成插图并写回
 *
 * --crop（去「AI生成」角标）：先生成大一圈的图，再用 crop_top.py **从顶部**裁掉底部水印区，
 * 上传飞书配图文件夹（组织内可读）并写回 contents。
 * 仅智谱 CogView 需要，无水印服务商不用加。
 *
 * 尺寸：默认用 provider 的 image.size（已设为精确 3:4）；--platform 按平台覆盖：
 *   xhs=1056x1408（精确 3:4 竖版）、douyin=1008x1792（精确 9:16）、square=1024x1024
 *
 * 图片 URL 写入 contents 的「封面图源/图片图源」字段，发布时由发布环节下载上传。
 */

import { createImageService } from '../services/image-service/index.mjs';
import { coverPrompt, inlinePrompt } from '../services/image-service/prompts.mjs';
import { list, loadConfig } from '../adapters/feishu/records.mjs';
import { loadModels } from '../config/models/index.mjs';

const args = process.argv.slice(2);
const val = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const has = (k) => args.includes(k);

/**
 * 内置裁切配置（兜底，不依赖含 KEY 的 provider 文件——那些文件被 gitignore 不进版本库）。
 * 智谱 CogView 的「AI生成」角标烧在右下角，先生成大一圈再裁掉底部。
 */
const DEFAULT_CROP_SIZES = {
  // 小红书：必须是**精确 3:4**，否则封面在平台的 3:4 容器里会被轻微拉伸。
  // 早先配 1024×1360 → 比例 0.75294，差 0.4%，看着「尺寸不对」就是这个原因。
  // 1056×1408 同时满足：精确 3:4（1056/1408=0.75）、宽高都是 16 的倍数、像素数 1.49M ≤ 2^21。
  // 生成尺寸 1056×1648 = 1408 + 240px 水印区（裁完正好 1056×1408）。
  // 实测（2026-12-08）智谱接受 1056×1408 和 1056×1648，返回像素与请求一致。
  xhs: { generate: '1056x1648', target: '1056x1408' },
  // 抖音：智谱限制像素数 ≤2^21，1088×2160 超限，改用 1008×2032 → 1008×1792（精确 9:16）
  douyin: { generate: '1008x2032', target: '1008x1792' },
  square: { generate: '1024x1280', target: '1024x1024' },
};

/** 按平台取推荐尺寸（小红书 3:4 / 抖音 9:16），未指定则用 provider 默认 */
function sizeForPlatform(platform) {
  if (!platform) return undefined;
  const image = loadModels().image || {};
  const sizes = image.sizes || {};
  const size = sizes[platform];
  if (!size) throw new Error(`平台「${platform}」没有配置尺寸，可用：${Object.keys(sizes).join('/') || '(无)'}`);
  return size;
}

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
      // 用统一的提示词模块：AI 只出纯净底图，文字后期由 overlay.mjs 叠上去。
      // 「无文字」这种弱否定对中文模型几乎无效，必须从正向描述画面 + 强负向尾巴一起上。
      prompt = coverPrompt(title, { platform: val('--platform') || 'xhs' });
      console.log(`自动生成提示词：${prompt}`);
    } else {
      prompt = next;
    }
    const platform = val('--platform');
    // --crop：生成大一圈再裁掉底部「AI生成」角标（智谱 CogView 专属）
    if (has('--crop')) {
      const image = loadModels().image || {};
      const cropSizes = { ...DEFAULT_CROP_SIZES, ...(image.watermark?.crop_sizes || {}) };
      const cropCfg = cropSizes[platform || 'xhs'];
      if (!cropCfg) throw new Error(`平台「${platform || 'xhs'}」没有裁切配置，可用：${Object.keys(image.watermark?.crop_sizes || {}).join('/')}`);
      // 命名规则：内容ID_平台_尺寸_日期.png（统一放「MediaOps 配图」文件夹）
      const safeId = coverId.replace(/[^\w-]/g, '-');
      const platformId = platform || 'xhs';
      const d = new Date();
      const date = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
      // 内容ID已含平台后缀（如 ...__xhs）时不重复加平台，避免 xhs_xhs
      const name = safeId.endsWith(`-${platformId}`) || safeId.endsWith(`__${platformId}`)
        ? `${safeId}_${cropCfg.target.replace('x', '×')}_${date}.png`
        : `${safeId}_${platformId}_${cropCfg.target.replace('x', '×')}_${date}.png`;
      const folderToken = loadConfig().feishu?.assets_folder_token;
      const r = await svc.generateCropped(prompt, cropCfg, { name, folderToken });
      // 上传飞书后写回链接（所有人可见，本地临时文件已清理）
      const fields = { cover_file_token: r.url, updated_at: new Date().toISOString() };
      const { update } = await import('../adapters/feishu/records.mjs');
      const content = await svc.getContent(coverId);
      await update('contents', content._record_id, fields);
      console.log(`✅ 无水印封面已生成并上传飞书（${platformId}：${cropCfg.generate} → ${cropCfg.target}）：`);
      console.log(`   文件名：${r.name}`);
      console.log(`   飞书链接：${r.url}`);
      console.log(`   本地临时文件已清理，同事点链接即可看图`);
      return;
    }
    const size = sizeForPlatform(platform);
    const r = await svc.generateCover(coverId, prompt, size ? { size } : {});
    console.log(`✅ 封面已生成并写回${platform ? `（${platform} ${size}）` : ''}：`);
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
