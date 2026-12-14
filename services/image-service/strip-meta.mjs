/**
 * 剥离 PNG/JPEG 里的 AI 溯源元数据（C2PA / EXIF / iTXt / XMP）。
 *
 * 为什么自己写而不用 watermarks-remover：
 *   那个工具只做「删几个 chunk」，却要 292 行 Python + 3.7MB 仓库，还得放在
 *   `local/tools/` —— 而 `local/` 整个在 .gitignore 里。后果是换机器/重新 clone
 *   后 `existsSync` 返回 false，清洗**静默跳过、不报错不告警**，等于没做。
 *   PNG 的 chunk 结构就是个 [长度][类型][数据][CRC] 的链表，删指定类型 30 行够了。
 *
 * 只删元数据 chunk，**像素数据一个字节都不动**（IDAT 原样搬运）。
 *
 * 用法：
 *   import { stripMeta } from './strip-meta.mjs';
 *   const r = stripMeta(buf);   // r.buf 是清理后的字节，r.actions 是做了什么
 */

import fsSync from 'node:fs';
import path from 'node:path';

// C2PA 存在这些 chunk 里；iTXt/tEXt/zTXt 是各家的「AI 生成」文字标记常放的地方
const PNG_DROP = new Set(['eXIf', 'iTXt', 'tEXt', 'zTXt', 'c2pa', 'caBX']);

// JPEG 的 APP 段：APP1=EXIF/XMP, APP11=JUMBF(C2PA), APP12/13=部分厂商私有
const JPEG_DROP = new Set([0xe1, 0xeb, 0xec, 0xed]);

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function stripPng(buf) {
  const out = [PNG_SIG];
  const actions = [];
  let off = PNG_SIG.length;
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.slice(off + 4, off + 8).toString('latin1');
    const end = off + 12 + len;
    if (end > buf.length) break; // 结构损坏，停在这里（不猜）
    if (PNG_DROP.has(type)) {
      actions.push(`drop chunk ${type}`);
    } else {
      out.push(buf.slice(off, end));
    }
    off = end;
    if (type === 'IEND') break;
  }
  return { buf: Buffer.concat(out), actions };
}

function stripJpeg(buf) {
  const out = [buf.slice(0, 2)]; // SOI
  const actions = [];
  let off = 2;
  while (off + 4 <= buf.length) {
    if (buf[off] !== 0xff) break;
    const marker = buf[off + 1];
    // SOS 之后是熵编码数据，原样搬到结尾（不解析，避免破坏图像）
    if (marker === 0xda) {
      out.push(buf.slice(off));
      off = buf.length;
      break;
    }
    // 无长度的独立标记
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      out.push(buf.slice(off, off + 2));
      off += 2;
      continue;
    }
    const segLen = buf.readUInt16BE(off + 2);
    const end = off + 2 + segLen;
    if (end > buf.length) break;
    if (JPEG_DROP.has(marker)) {
      actions.push(`drop APP${marker - 0xe0}`);
    } else {
      out.push(buf.slice(off, end));
    }
    off = end;
  }
  if (off < buf.length) out.push(buf.slice(off));
  return { buf: Buffer.concat(out), actions };
}

/**
 * @param {Buffer} buf 原始图片字节
 * @returns {{buf:Buffer, actions:string[], format:string, changed:boolean}}
 */
export function stripMeta(buf) {
  if (!buf || buf.length < 12) return { buf, actions: [], format: 'unknown', changed: false };

  const isPng = buf.slice(0, 8).equals(PNG_SIG);
  const isJpeg = buf[0] === 0xff && buf[1] === 0xd8;

  // 只处理这两种。WebP/GIF 的元数据块结构不同，硬删有风险 ——
  // 项目里出图只走 PNG/JPEG，其余格式原样返回并在 actions 里说明，不静默。
  if (isPng) {
    const r = stripPng(buf);
    return { ...r, format: 'png', changed: r.actions.length > 0 };
  }
  if (isJpeg) {
    const r = stripJpeg(buf);
    return { ...r, format: 'jpeg', changed: r.actions.length > 0 };
  }
  return { buf, actions: ['unsupported format (only png/jpeg)'], format: 'unknown', changed: false };
}

/** CLI：node strip-meta.mjs <in> <out> */
// ⚠️ 判据用 basename 全等，不能用 endsWith ——
//    `test-strip-meta.mjs` 也以 `strip-meta.mjs` 结尾，import 它时会误触发 CLI 分支。
//    实测踩过：测试文件一跑就打印「用法: ...」然后退出。
if (path.basename(process.argv[1] || '') === 'strip-meta.mjs') {
  const fs = fsSync;
  const [inp, outp] = process.argv.slice(2);
  if (!inp || !outp) {
    console.error('用法: node strip-meta.mjs <输入> <输出>');
    process.exit(1);
  }
  const r = stripMeta(fs.readFileSync(inp));
  fs.writeFileSync(outp, r.buf);
  console.log(JSON.stringify({ format: r.format, changed: r.changed, actions: r.actions,
    bytes_in: fs.statSync(inp).size, bytes_out: r.buf.length }));
}
