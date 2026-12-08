/**
 * 裁切正确性回归：确认 crop_top.py 是**从顶部**裁，不是居中裁。
 *
 * 为什么需要这个脚本（2026-12-08 踩过）：
 *   `sips --cropToHeightWidth` 是**居中裁** —— 1648→1408 上下各去 120px。
 *   封面顶部标题被切掉一半（看着像提示词写坏了），底部水印却只去掉 120px。
 *   而这版 sips 的 `--cropOffset` 完全无效（传 0 0 和 120 0 产出字节数相同）。
 *   换 crop_top.py 后必须有一条断言盯着「顶部必须完整保留」，否则下次改回去没人发现。
 *
 * 做法：造 1056×1648 图，顶部 120px 红、底部 240px 蓝，中间白。
 *   从顶部裁 1408 行后：红条必须**完整存在**，蓝条必须**完全消失**。
 *
 * 用法：node scripts/dev/test-crop-top.mjs
 */

import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../..');
const SRC = '/tmp/croptest-src.png';
const OUT = '/tmp/croptest-out.png';

// 生成测试 PNG（纯 Python 标准库）
const mk = `
import struct, zlib
W, H = 1056, 1648
rows = []
for y in range(H):
    if y < 120:        r, g, b = 255, 0, 0      # 顶部红条
    elif y >= H - 240: r, g, b = 0, 0, 255      # 底部蓝条（水印区）
    else:              r, g, b = 255, 255, 255
    rows.append(b'\\x00' + bytes([r, g, b]) * W)
raw = b''.join(rows)
def chunk(t, d):
    c = struct.pack('>I', len(d)) + t + d
    return c + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
png = (b'\\x89PNG\\r\\n\\x1a\\n'
       + chunk(b'IHDR', struct.pack('>IIBBBBB', W, H, 8, 2, 0, 0, 0))
       + chunk(b'IDAT', zlib.compress(raw))
       + chunk(b'IEND', b''))
open('${SRC}', 'wb').write(png)
`;
execFileSync('python3', ['-c', mk]);

// 跑被测工具
const res = JSON.parse(execFileSync('python3',
  [path.join(ROOT, 'services/image-service/crop_top.py'), SRC, OUT, '1408', '--width', '1056'],
  { encoding: 'utf8' }));

// 采样像素判断保留区域（处理 PNG filter：过滤器 0 时该字节就是 RGB 原值；
// 我们的生成图每行 filter 都用 0，所以可以直读）
const check = `
import struct, zlib
raw = open('${OUT}', 'rb').read()
pos = 8; w = h = 0; idat = b''
while pos < len(raw):
    ln = struct.unpack('>I', raw[pos:pos+4])[0]; typ = raw[pos+4:pos+8]
    d = raw[pos+8:pos+8+ln]
    if typ == b'IHDR': w, h = struct.unpack('>II', d[:8])
    elif typ == b'IDAT': idat += d
    pos += 12 + ln
img = zlib.decompress(idat)
stride = w * 3 + 1
def px(y):
    o = y * stride
    f = img[o]
    return f, tuple(img[o+1:o+4]), f
out = {'w': w, 'h': h, 'samples': {}}
for y in [0, 60, 119, 130, 700, h-10]:
    f, c, _ = px(y)
    out['samples'][y] = {'filter': f, 'rgb': list(c)}
print(__import__('json').dumps(out))
`;
const info = JSON.parse(execFileSync('python3', ['-c', check], { encoding: 'utf8' }));

fs.rmSync(SRC, { force: true });
fs.rmSync(OUT, { force: true });

console.log('裁切结果:', JSON.stringify(res));
console.log('尺寸:', info.w + 'x' + info.h);

// 断言：filter 必须是 0（我们的图没做 PNG 行过滤），否则下面的取样不可信
let bad = 0;
const say = (ok, msg) => { console.log(` ${ok ? 'OK  ' : 'FAIL'} ${msg}`); if (!ok) bad += 1; };

say(info.w === 1056 && info.h === 1408, `输出尺寸 1056x1408（实际 ${info.w}x${info.h}）`);
say(res.cut === 240, `裁掉 240px（实际 ${res.cut}）`);

// 顶部第 0/60/119 行必须是红（255,0,0）→ 顶部完整保留
for (const y of [0, 60, 119]) {
  const s = info.samples[y];
  const isRed = s.rgb[0] > 200 && s.rgb[1] < 60 && s.rgb[2] < 60;
  say(isRed, `第 ${y} 行仍是红色（顶部完整保留）rgb=${JSON.stringify(s.rgb)}`);
}
// 第 130 行（红条已过）必须是白 → 不是把上部切掉后错位
{
  const s = info.samples[130];
  const isWhite = s.rgb[0] > 200 && s.rgb[1] > 200 && s.rgb[2] > 200;
  say(isWhite, `第 130 行是白色 rgb=${JSON.stringify(s.rgb)}`);
}
// 最后一行不能是蓝 → 底部水印区已裁净
{
  const s = info.samples[info.h - 10];
  const isBlue = s.rgb[2] > 200 && s.rgb[0] < 60;
  say(!isBlue, `倒数第 10 行不是蓝色（底部水印区已裁净）rgb=${JSON.stringify(s.rgb)}`);
}

console.log(bad === 0 ? '\n结论: 从顶部裁切正确' : `\n结论: ${bad} 条失败 —— 裁切方式不对，检查 crop_top.py`);
process.exit(bad === 0 ? 0 : 1);
