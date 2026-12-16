/**
 * 配图上传：把本地 PNG 传到飞书云空间「MediaOps 配图」文件夹
 *
 * ⚠️ 这是本项目的既定规则（`docs/image-creation-guide.md` 第六节），别改成存本地：
 *
 *   - 图统一放云空间「MediaOps 配图」文件夹（config.feishu.assets_folder_token）
 *   - 表格里存**飞书文件链接**，点开就能预览/下载
 *   - 上传后设「组织内获得链接的人可阅读」，**团队所有人都能看到**
 *   - 传完清理本地临时文件，本地不堆图
 *
 * 为什么不能存本地路径：本地路径只有本机打得开，同事一律看不到、下不了。
 *
 * 命名规则：`内容ID_平台_尺寸_日期_页码.png`
 *   例：c_demo_topic_live__xhs_xhs_1080×1440_20261204_01.png
 *
 * 与 `services/image-service/index.mjs` 的 generateCropped 同一口径：
 * 那边是「生成即上传」，这边是「已生成好的卡片批量上传」。
 *
 * `publish-service._resolveCover()` 认 http(s) 链接，发布时会自动把图拉回工程目录。
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ROOT } from '../publish-service/index.mjs';
import { loadConfig } from '../../adapters/feishu/records.mjs';

const LARK = process.env.LARK_CLI
  || path.join(process.env.HOME || '', '.workbuddy/binaries/node/cli-connector-packages/bin/lark-cli');

function lark(args, { allowFail = false } = {}) {
  let out;
  try {
    out = execFileSync(LARK, args, {
      cwd: ROOT,
      encoding: 'utf8',
      env: { ...process.env, PATH: `${path.dirname(LARK)}:${process.env.PATH}` },
      maxBuffer: 32 * 1024 * 1024,
    });
  } catch (e) {
    if (allowFail) return null;
    throw new Error(`lark-cli 失败：${String(e.message).split('\n')[0]}`);
  }
  let j;
  try { j = JSON.parse(out); } catch {
    if (allowFail) return null;
    throw new Error(`lark-cli 返回非 JSON：${out.slice(0, 200)}`);
  }
  if (!j.ok) {
    if (allowFail) return null;
    throw new Error(`lark-cli 失败：${j.error?.message || out.slice(0, 200)}`);
  }
  return j.data;
}

/** 「内容ID_平台_尺寸_日期」+ 页码，扩展名固定 png，已带页码就不叠 */
function targetName(localPath, suffix) {
  const base = path.basename(localPath).replace(/\.png$/i, '');
  const page = String(suffix || '').replace(/^_/, '');
  const name = page && !new RegExp(`_${page}$`).test(base) ? `${base}_${page}` : base;
  return name + '.png';
}

/**
 * 上传单张图到「MediaOps 配图」文件夹
 * @param {string} localPath 本地 PNG 绝对路径
 * @param {object} [opts] { suffix 文件名后缀, deleteLocal 传完删本地, name 直接指定文件名 }
 * @returns {Promise<{url:string, fileToken:string, name:string}>}
 */
export async function uploadImageToFeishu(localPath, opts = {}) {
  if (!fs.existsSync(localPath)) throw new Error(`文件不存在：${localPath}`);

  const folderToken = loadConfig()?.feishu?.assets_folder_token;
  if (!folderToken) throw new Error('config.json 缺少 feishu.assets_folder_token（MediaOps 配图 文件夹）');

  const name = opts.name || targetName(localPath, opts.suffix);
  const up = lark(['drive', '+upload', '--file', localPath, '--name', name,
    '--folder-token', folderToken, '--format', 'json']);
  const fileToken = up?.file_token;
  const url = up?.url;
  if (!fileToken || !url) throw new Error('上传到飞书失败：未返回 file_token/url');

  // 设「组织内获得链接的人可阅读」→ 同事点链接就能看图
  lark([
    'drive', 'permission.public', 'patch',
    '--token', fileToken,
    '--type', 'file',
    '--data', JSON.stringify({ link_share_entity: 'tenant_readable' }),
    '--yes',
  ], { allowFail: true });

  // 图已经在飞书上了，本地临时文件清掉（跟 image-service 一致）
  if (opts.deleteLocal !== false) {
    try { fs.unlinkSync(localPath); } catch { /* 删不掉不影响 */ }
  }

  return { url, fileToken, name };
}

/**
 * 批量上传一套卡片（按传入顺序编号 01/02/03…）
 * @param {string[]} files 本地 PNG 路径数组
 * @returns {Promise<{urls:string[], tokens:string[], names:string[]}>}
 */
export async function uploadSet(files, opts = {}) {
  const urls = [], tokens = [], names = [];
  for (let i = 0; i < files.length; i++) {
    const r = await uploadImageToFeishu(files[i], {
      suffix: '_' + String(i + 1).padStart(2, '0'),
      deleteLocal: opts.deleteLocal !== false,
    });
    urls.push(r.url);
    tokens.push(r.fileToken);
    names.push(r.name);
  }
  return { urls, tokens, names };
}
