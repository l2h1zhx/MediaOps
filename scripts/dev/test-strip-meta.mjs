/**
 * test-strip-meta：锁定「洗 AI 溯源元数据」的剥离行为。
 *
 * 为什么必须有（2026-12-14）：这段逻辑原来调外部 clone 的 Python 工具，
 * 放在 .gitignore 掉的 local/tools 下 —— 换机器就静默跳过，不报错。
 * 改成项目自带后必须锁住：删对了 chunk、像素一个字节没动、洗完再洗是幂等的。
 */
import { stripMeta } from '../../services/image-service/strip-meta.mjs';

let pass = 0;
let fail = 0;
const ok = (c, m) => { if (c) { pass++; } else { fail++; console.log('  ✗', m); } };

/** 造一个最小 PNG：IHDR + [可选元数据 chunk] + IDAT + IEND */
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const t = Buffer.from(type, 'latin1');
  // CRC 这里不严格算（strip 不校验），填 0 占位即可
  return Buffer.concat([len, t, data, Buffer.alloc(4)]);
}
const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ihdr = chunk('IHDR', Buffer.alloc(13));
const idat = chunk('IDAT', Buffer.from('pixel-payload-fake'));
const iend = chunk('IEND', Buffer.alloc(0));
const exif = chunk('eXIf', Buffer.from('c2pa-manifest-here'));
const itxt = chunk('iTXt', Buffer.from('AI generated'));

// [A] 有元数据 → 全删，IDAT 原样保留
{
  const src = Buffer.concat([SIG, ihdr, exif, idat, itxt, iend]);
  const r = stripMeta(src);
  ok(r.format === 'png', 'PNG 识别');
  ok(r.changed === true, '有元数据时 changed=true');
  ok(r.actions.some((a) => a.includes('eXIf')), '删掉 eXIf');
  ok(r.actions.some((a) => a.includes('iTXt')), '删掉 iTXt');
  // 像素数据必须逐字节一模一样
  ok(r.buf.includes(idat), 'IDAT 像素数据原样保留');
  ok(r.buf.length === src.length - exif.length - itxt.length, '总长度 = 原长 - 两个元数据 chunk');
  ok(r.buf.slice(0, 8).equals(SIG), 'PNG 签名保留');
}

// [B] 幂等：洗完再洗，changed=false 且字节不变
{
  const src = Buffer.concat([SIG, ihdr, exif, idat, iend]);
  const once = stripMeta(src);
  const twice = stripMeta(once.buf);
  ok(twice.changed === false, '洗过的再洗 changed=false');
  ok(twice.buf.equals(once.buf), '洗过的再洗字节不变');
}

// [C] 干净 PNG → 不动
{
  const src = Buffer.concat([SIG, ihdr, idat, iend]);
  const r = stripMeta(src);
  ok(r.changed === false, '干净 PNG changed=false');
  ok(r.buf.equals(src), '干净 PNG 字节不变');
}

// [D] JPEG 删 APP1(EXIF)，SOS 之后的熵编码数据保留
{
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1, 0x00, 0x10]), Buffer.alloc(14)]);
  const sos = Buffer.from([0xff, 0xda]);
  const scan = Buffer.from('entropy-coded-data');
  const src = Buffer.concat([Buffer.from([0xff, 0xd8]), app1, sos, scan]);
  const r = stripMeta(src);
  ok(r.format === 'jpeg', 'JPEG 识别');
  ok(r.changed === true, '删掉 APP1');
  ok(r.buf.includes(scan), 'SOS 后的图像数据保留');
  ok(!r.buf.includes(app1), 'APP1 段已去掉');
}

// [E] 异常输入不崩（这条最实用：坏图不能阻断发布链路）
{
  ok(stripMeta(Buffer.alloc(0)).changed === false, '空 buffer 不崩');
  ok(stripMeta(Buffer.from('not an image')).changed === false, '垃圾字节不崩');
  const trunc = Buffer.concat([SIG, ihdr, Buffer.from([0x00, 0x00])]); // 长度字段截断
  ok(stripMeta(trunc).format === 'png', '截断 PNG 仍被识别且不崩');
}

console.log(`\n结论: ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
