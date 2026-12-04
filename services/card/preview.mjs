/**
 * 配图附件预览：把渲染好的 PNG 传成飞书「配图附件」字段的附件
 *
 * ⚠️ 定位要说清楚，别和发布链路搞混：
 *
 *   - `封面文件标识`(cover_file_token) / `图片文件标识`(image_file_tokens)
 *     → 存的是**图源引用**（`local:路径` / `http` / `data:`），发布环节按这些
 *       路径去找文件、上传到平台。**这两个字段不能改成飞书 token**，
 *       否则 `publish-service._resolveCover()` 会直接报
 *       「cover_file_token 是飞书 token，需从飞书导出封面图」。
 *
 *   - `配图附件`(attachment)
 *     → **纯给人看的**。发布链路完全不读它。作用是让人在多维表格里
 *       点开就能看到成图、直接下载，不用去本机翻目录。
 *
 * 所以：发图靠前两个字段，看图和下载靠这个附件字段，各司其职。
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ROOT } from '../publish-service/index.mjs';
import { baseToken as cfgBaseToken, tableId as cfgTableId } from '../../adapters/feishu/records.mjs';

const LARK = process.env.LARK_CLI
  || '/Users/lzh/.workbuddy/binaries/node/cli-connector-packages/bin/lark-cli';

const FIELD = '配图附件';

function lark(args) {
  const out = execFileSync(LARK, args, {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, PATH: `${path.dirname(LARK)}:${process.env.PATH}` },
    maxBuffer: 32 * 1024 * 1024,
  });
  const j = JSON.parse(out);
  if (!j.ok) throw new Error(`lark-cli 失败：${j.error?.message || out.slice(0, 200)}`);
  return j.data;
}

function fieldId(baseToken, tableId, name) {
  const d = lark(['base', '+field-list', '--base-token', baseToken, '--table-id', tableId, '--format', 'json']);
  const hit = (d.fields || []).find((f) => f.name === name);
  return hit ? hit.id : null;
}

/** 确保「配图附件」字段存在，返回 field_id。表是用户自己建的，字段可能被删过。 */
async function ensureField(baseToken, tableId) {
  let id = fieldId(baseToken, tableId, FIELD);
  if (id) return id;
  const d = lark(['base', '+field-create', '--base-token', baseToken, '--table-id', tableId,
    '--json', JSON.stringify({ name: FIELD, type: 'attachment' })]);
  return d.field?.id || fieldId(baseToken, tableId, FIELD);
}

/**
 * 上传目录下所有 PNG 到该记录的「配图附件」字段（先清旧的再传，避免重跑叠加）
 * @param {string} recordId 内容记录 record_id（rec 开头）
 * @param {string} pngDir PNG 所在目录
 * @returns {Promise<number>} 上传张数
 */
export async function uploadPreview(recordId, pngDir) {
  if (!recordId || !/^rec/.test(String(recordId))) {
    throw new Error(`recordId 必须是 rec 开头的记录 ID，收到：${recordId}`);
  }
  if (!fs.existsSync(pngDir)) return 0;
  const files = fs.readdirSync(pngDir).filter((f) => /\.png$/i.test(f)).sort()
    .map((f) => path.join(pngDir, f));
  if (!files.length) return 0;

  const baseToken = cfgBaseToken();
  const tableId = cfgTableId('contents');
  if (!baseToken || !tableId) throw new Error('config.json 里没有 base_app_token 或 contents 表 ID');

  const fid = await ensureField(baseToken, tableId);
  if (!fid) throw new Error('建不出「配图附件」字段');

  // 先删旧附件：remove 接口不接受“清空”，必须显式列出 file_token
  const old = await readAttachments(baseToken, tableId, recordId);
  if (old.length) {
    const rm = ['base', '+record-remove-attachment', '--base-token', baseToken, '--table-id', tableId,
      '--record-id', recordId, '--field-id', fid, '--yes'];
    for (const t of old) rm.push('--file-token', t);
    try { lark(rm); } catch { /* 删不掉就追加，最坏多几张废图 */ }
  }

  const args = ['base', '+record-upload-attachment', '--base-token', baseToken, '--table-id', tableId,
    '--record-id', recordId, '--field-id', fid, '--format', 'json'];
  for (const f of files) args.push('--file', f);
  lark(args);
  return files.length;
}

/**
 * 读该记录附件字段里已有的 file_token
 *
 * ⚠️ `+record-get` 返回的是**列式矩阵**（`fields`:字段名数组 / `data`:行数组），
 * 不是 `{record:{fields:{...}}}`。按对象去读永远是 undefined，于是旧附件删不掉，
 * 每跑一次就多叠一组（实测叠到 6 张才被发现）。
 */
async function readAttachments(baseToken, tableId, recordId) {
  try {
    const d = lark(['base', '+record-get', '--base-token', baseToken, '--table-id', tableId,
      '--record-id', recordId, '--format', 'json']);
    // 列式矩阵：fields 是字段名数组，data[0] 是第一行的值数组
    const idx = (d.fields || []).indexOf(FIELD);
    if (idx < 0) return [];
    const val = d.data?.[0]?.[idx];
    if (!Array.isArray(val)) return [];
    return val.map((a) => a && (a.file_token || a.fileToken)).filter(Boolean);
  } catch {
    return [];
  }
}
