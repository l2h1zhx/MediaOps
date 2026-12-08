#!/usr/bin/env node
/**
 * 生图 CLI（智谱 cogview）
 *
 * 用法：
 *   node scripts/image.mjs --list                  列出内容资产库（找 content_id）
 *   node scripts/image.mjs --cover <content_id> --auto        全链路：标题 → 画面描述 → 底图
 *   node scripts/image.mjs --cover <content_id> --auto --crop 同上 + 裁掉「AI生成」角标
 *   node scripts/image.mjs --cover <content_id> --auto --platform douyin   抖音 9:16
 *   node scripts/image.mjs --cover <content_id> "提示词"       手写提示词，跳过画面描述推断
 *   node scripts/image.mjs --inline <content_id> "提示词1" "提示词2"  生成插图并写回
 *
 * --auto 的三层画面描述来源（见 ImageService.resolveScene）：
 *   ① 内容表「画面描述」栏已有人写过 → 直接用（人工优先，不被 AI 覆盖）
 *   ② AI 从标题推断一句「拍得到的东西」
 *   ③ AI 挂了就走关键词规则兜底
 * 推断结果会写回「画面描述」栏，人看到不对可以直接改那一行再重出（加 --rescence 强制重推）。
 *
 * --crop（去「AI生成」角标）：先生成大一圈的图，再用 crop_top.py **从顶部**裁掉底部水印区，
 * 上传飞书配图文件夹（组织内可读）并写回 contents。
 * 仅智谱 CogView 需要，无水印服务商不用加。
 *
 * 尺寸：统一来自 services/image-service/sizes.mjs（与叠字画布同一份，不会漂）：
 *   xhs=1056x1408（精确 3:4）、douyin=1008x1792（精确 9:16）、square=1024x1024
 *
 * 图片 URL 写入 contents 的「封面图源/图片图源」字段，发布时由发布环节下载上传。
 * 底图不含任何文字 —— 文字走独立工序 `npm run overlay`。
 */

import { createImageService } from '../services/image-service/index.mjs';
import { coverPrompt, inlinePrompt } from '../services/image-service/prompts.mjs';
import { CROP_SIZES, CANVAS, canvasPlatform } from '../services/image-service/sizes.mjs';
import { list, loadConfig, update, encDatetime } from '../adapters/feishu/records.mjs';
import { loadModels } from '../config/models/index.mjs';

const args = process.argv.slice(2);
const val = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const has = (k) => args.includes(k);

/**
 * 裁切配置（兜底，不依赖含 KEY 的 provider 文件——那些被 gitignore 不进版本库）。
 * 统一来自 services/image-service/sizes.mjs，生图和叠字共用同一份，避免改一处忘一处。
 */
const DEFAULT_CROP_SIZES = CROP_SIZES;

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
    // 平台：没给就从内容表里取（内容ID 常带 __xhs 后缀，表里 platform 是准的）
    let platform = val('--platform');
    let sceneInfo = null;
    if (has('--auto') || !next || next.startsWith('--')) {
      // 按内容标题自动构造提示词 —— 走完整链路：标题 → 画面描述 → 生图提示词
      const content = await svc.getContent(coverId);
      if (!content) throw new Error(`内容不存在：${coverId}`);
      const title = content.content_title || content.platform_title || '自媒体内容';
      if (!platform) platform = canvasPlatform(content.platform);
      // 用统一的提示词模块：AI 只出纯净底图，文字后期由 overlay.mjs 叠上去。
      // 「无文字」这种弱否定对中文模型几乎无效，必须从正向描述画面 + 强负向尾巴一起上。
      // 画面描述三层来源（表里已写 > AI 推断 > 关键词规则），见 ImageService.resolveScene。
      const built = await svc.buildCoverPrompt(title, {
        platform,
        body: content.platform_body,
        contentId: coverId,
        force: has('--rescence'),
      });
      prompt = built.prompt;
      sceneInfo = built;
      const srcCN = { table: '表里已有', ai: 'AI 推断', rule: '关键词兜底' }[built.source] || built.source;
      console.log(`画面描述（${srcCN}）：${built.scene}`);
      console.log(`完整提示词：${prompt}`);
    } else {
      prompt = next;
    }
    const platform2 = platform;
    // --crop：生成大一圈再裁掉底部「AI生成」角标（智谱 CogView 专属）
    if (has('--crop')) {
      const image = loadModels().image || {};
      const cropSizes = { ...DEFAULT_CROP_SIZES, ...(image.watermark?.crop_sizes || {}) };
      const platformId = platform2 || 'xhs';
      const cropCfg = cropSizes[platformId];
      if (!cropCfg) throw new Error(`平台「${platformId}」没有裁切配置，可用：${Object.keys(cropSizes).join('/')}`);
      // 命名规则：内容ID_平台_尺寸_日期.png（统一放「MediaOps 配图」文件夹）
      const safeId = coverId.replace(/[^\w-]/g, '-');
      const d = new Date();
      const date = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
      // 内容ID已含平台后缀（如 ...__xhs）时不重复加平台，避免 xhs_xhs
      const name = safeId.endsWith(`-${platformId}`) || safeId.endsWith(`__${platformId}`)
        ? `${safeId}_${cropCfg.target.replace('x', '×')}_${date}.png`
        : `${safeId}_${platformId}_${cropCfg.target.replace('x', '×')}_${date}.png`;
      const folderToken = loadConfig().feishu?.assets_folder_token;
      // 联跑（--crop 之后要接 overlay 叠字）必须留一份本地底图：
      // 叠字工序要把底图 base64 内嵌进 SVG，没有本地文件就叠不了。
      // 默认也保留 —— 一个 1.5MB 文件换掉「再去飞书下载一遍」这一步，划算。
      const r = await svc.generateCropped(prompt, cropCfg, { name, folderToken, keepLocal: true });
      // 上传飞书后写回链接（所有人可见）
      const fields = { cover_file_token: r.url, updated_at: encDatetime(new Date()) };
      const content = await svc.getContent(coverId);
      // 画面描述一并写回：这张图是怎么来的要留痕，人工看到不对能直接改这一行重出
      // （下次 --auto 会优先读表里这一栏，不再让 AI 覆盖，见 resolveScene）
      if (sceneInfo) fields.visual_scene = sceneInfo.scene;
      await update('contents', content._record_id, fields);
      console.log(`✅ 无水印封面已生成并上传飞书（${platformId}：${cropCfg.generate} → ${cropCfg.target}）：`);
      console.log(`   文件名：${r.name}`);
      console.log(`   飞书链接：${r.url}`);
      if (r.localPath) console.log(`   本地底图：${r.localPath}`);
      console.log(`\n下一步叠标题：npm run overlay -- --content ${coverId} --bg ${r.localPath || '<本地底图>'}`);
      return;
    }
    const size = sizeForPlatform(platform2);
    const r = await svc.generateCover(coverId, prompt, size ? { size } : {});
    console.log(`✅ 封面已生成并写回${platform2 ? `（${platform2} ${size}）` : ''}：`);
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
