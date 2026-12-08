#!/usr/bin/env node
/**
 * 参考图编辑 CLI（C/D 路线）
 *
 * 用 ModelScope Qwen-Image-2.1 的图生图能力：传自定义参考图，按提示词编辑。
 *
 * 用法：
 *   node scripts/edit.mjs --list                        列出内容资产库
 *   node scripts/edit.mjs --ref <图片路径> "提示词"      直接用本地图编辑
 *   node scripts/edit.mjs --content <内容ID> --ref <图> "提示词"  编辑并写回该内容
 *   node scripts/edit.mjs --content <内容ID> --ref <图> --auto    自动生成编辑提示词
 *   node scripts/edit.mjs --content <内容ID> --ref <图> --replace 覆盖整套（默认追加为第 N 张）
 *
 * 典型场景：
 *   C 路线（真人出镜/产品）：--ref 真人照.jpg "保持人物，加标题文字XXX"
 *   D 路线（真实素材）：--ref 发布截图.png "保持界面内容，改成蓝色科技风格背景"
 *
 * 结果走统一后处理：洗隐藏水印 → 上传飞书配图文件夹 → 规范命名。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createModelScopeEdit, ModelScopeEditClient } from '../adapters/image/modelscope-edit.mjs';
import { list, update, loadConfig, encDatetime } from '../adapters/feishu/records.mjs';
import { downloadBuffer } from '../adapters/net/request.mjs';
import { lark } from '../adapters/feishu/client.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CACHE_DIR = path.join(ROOT, 'local', 'cache');

const args = process.argv.slice(2);
const val = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const has = (k) => args.includes(k);

function getClient() {
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'models', 'modelscope-qwen.provider.json'), 'utf8'));
  return createModelScopeEdit({ apiKey: cfg.api_key, model: cfg.image.model });
}

/** 图片 URL → 本地 → 裁水印 → 洗元数据 → 上传飞书 → 规范命名 */
async function postProcess(url, nameHint, size, seq) {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const tmpIn = path.join(CACHE_DIR, `edit-in-${Date.now()}.png`);
  const tmpCropped = path.join(CACHE_DIR, `edit-crop-${Date.now()}.png`);
  const tmpWashed = path.join(CACHE_DIR, `edit-washed-${Date.now()}.png`);

  // 下载（走统一下载层：ModelScope 的图 URL 也会 302，裸 fetch 在本机 fake-IP 下会静默卡 10 秒）
  const buf = await downloadBuffer(url, { timeoutMs: 120_000 });
  fs.writeFileSync(tmpIn, buf);

  // 裁掉底部「AI生成」角标：先生成比目标高 240px 的图，再裁回目标尺寸
  const [tw, th] = size.split('x').map(Number);
  const genH = th + 240;
  // ⚠️ 不能用 `sips --cropToHeightWidth`：它是**居中裁**（上下各去 120px），
  // 顶部内容会被切掉一半、底部水印却只去掉 120px；这版 sips 的 `--cropOffset` 还完全无效。
  // 用 crop_top.py 从顶部裁（同一个工具 image-service 也在用）。
  try {
    const cropPy = path.join(ROOT, 'services', 'image-service', 'crop_top.py');
    const out = execFileSync('python3', [cropPy, tmpIn, tmpCropped, String(th), '--width', String(tw)], { encoding: 'utf8' });
    const r = JSON.parse(out);
    if (!r.ok) throw new Error(r.error || '未知错误');
    console.log(`  ✂️ 已裁掉底部水印区（${tw}×${genH} → ${tw}×${th}）`);
    fs.copyFileSync(tmpCropped, tmpIn); // 用裁切后的继续处理
  } catch (e) {
    console.log(`  ⚠️ 裁切失败，用原图：${e.message.slice(0, 80)}`);
  }

  // 洗隐藏水印（C2PA/EXIF）
  const washer = path.join(ROOT, 'local', 'tools', 'watermarks-remover', 'service', 'scripts', 'clean_file.py');
  let uploadFrom = tmpIn;
  if (fs.existsSync(washer)) {
    try {
      const json = execFileSync('python3', [washer, tmpIn, '-o', tmpWashed, '--json'], { encoding: 'utf8' });
      const report = JSON.parse(json);
      if (report.changed) console.log(`  🧹 已洗掉隐藏水印：${(report.actions || []).join('、')}`);
      uploadFrom = tmpWashed;
    } catch (e) {
      console.log(`  ⚠️ 隐藏水印清理失败，用未清理版本：${e.message.slice(0, 80)}`);
    }
  }

  // 规范命名并上传飞书配图文件夹
  const d = new Date();
  const date = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const safeHint = nameHint.replace(/[^\w\u4e00-\u9fa5-]/g, '-').slice(0, 40);
  const part = String(seq || 1).padStart(2, '0');
  const name = `${safeHint}_edit_${date}_${part}.png`;
  const folderToken = loadConfig().feishu?.assets_folder_token;
  const upArgs = ['drive', '+upload', '--file', uploadFrom, '--name', name];
  if (folderToken) upArgs.push('--folder-token', folderToken);
  const up = await lark(upArgs, { allowFail: false });
  if (folderToken) {
    await lark(['drive', 'permission.public', 'patch', '--token', up.file_token, '--type', 'file',
      '--data', JSON.stringify({ link_share_entity: 'tenant_readable' }), '--yes'], { allowFail: true });
  }

  for (const f of [tmpIn, tmpCropped, tmpWashed]) if (fs.existsSync(f)) fs.unlinkSync(f);
  return { url: up.url, name };
}

async function main() {
  if (has('--list')) {
    const rows = await list('contents', { all: true });
    console.log(`内容资产库（${rows.length}）：`);
    for (const r of rows) console.log(`  - ${r.content_id}  ${r.platform_title || r.content_title || ''}`);
    return;
  }

  const refPath = val('--ref');
  if (!refPath || !fs.existsSync(refPath)) throw new Error('用法: --ref <存在的图片路径> "提示词"');

  const client = getClient();
  const dataUrl = ModelScopeEditClient.imageToDataUrl(refPath, fs,
    /\.jpe?g$/i.test(refPath) ? 'image/jpeg' : 'image/png');

  // 提示词：跳过所有 --flag 及其值后，剩下的第一个位置参数
  const valueIndices = new Set();
  for (const flag of ['--ref', '--content', '--platform']) {
    const i = args.indexOf(flag);
    if (i >= 0) valueIndices.add(i + 1);
  }
  const positional = args.filter((a, i) => !a.startsWith('--') && !valueIndices.has(i));
  let prompt = positional[0];
  if (has('--auto') || !prompt || prompt.startsWith('--')) {
    prompt = '保持图片中的主体和文字内容完全不变，只把整体色调调整为更明亮、更有质感的风格，适合作为自媒体封面';
    console.log(`自动生成提示词：${prompt}`);
  }

  const contentId = val('--content');
  const nameHint = contentId || path.basename(refPath, path.extname(refPath));

  // 先取这条内容已有的整套图，决定这一张的序号；写回时追加，不覆盖前几张
  let content = null;
  let existing = [];
  if (contentId) {
    const rows0 = await list('contents', { filter: { conditions: [['content_id', 'is', contentId]] }, limit: 1 });
    content = rows0[0] || null;
    if (!content) console.log('   内容 ' + contentId + ' 不存在，本次不写回');
    else existing = String(content.image_file_tokens || '').split(',').map((x) => x.trim()).filter(Boolean);
  }
  const seq = has('--replace') ? 1 : existing.length + 1;
  // 生成时指定小红书竖版尺寸（ModelScope 也打「AI生成」角标，需裁掉底部）
  const platform = val('--platform') || 'xhs';
  // 生成比目标高 240px 的图（含底部水印区），后处理裁回目标
  // 小红书 1056×1408 是**精确 3:4**（1024×1360 只有 0.7529，会被平台容器轻微拉伸）
  const genSizes = { xhs: '1056x1648', douyin: '1008x2032', square: '1024x1280' };
  const targetSizes = { xhs: '1056x1408', douyin: '1008x1792', square: '1024x1024' };
  const size = genSizes[platform];
  if (!size) throw new Error(`未知平台 ${platform}，可用：${Object.keys(genSizes).join('/')}`);

  console.log(`提交编辑任务（参考图：${path.basename(refPath)}，${platform} 生成${size}→裁${targetSizes[platform]}）...`);
  const result = await client.generate({ prompt, imageUrls: [dataUrl], size });
  console.log('✅ 编辑完成，后处理中...');
  let { url, name } = await postProcess(result.url, nameHint, targetSizes[platform], seq);
  console.log(`   文件名：${name}`);
  console.log(`   飞书链接：${url}`);

  if (contentId && content) {
    const set = has('--replace') ? [url] : existing.concat([url]);
    const patch = { image_file_tokens: set.join(','), updated_at: encDatetime(new Date()) };
    // 封面只认第 1 张；已有整套图时不再覆盖，除非显式 --force-cover
    if (!existing.length || has('--force-cover')) patch.cover_file_token = url;
    await update('contents', content._record_id, patch);
    const tag = patch.cover_file_token ? '，并更新封面' : '，封面保持第 1 张';
    console.log('   已写回内容 ' + contentId + '：整套 ' + set.length + ' 张' + tag);
    for (let i = 0; i < set.length; i++) console.log('     ' + String(i + 1).padStart(2, '0') + ' ' + set[i]);
  } else if (contentId) {
    console.log('   内容 ' + contentId + ' 不存在，未写回');
  }
}

main().catch((e) => {
  console.error('失败:', e.message);
  process.exit(1);
});
