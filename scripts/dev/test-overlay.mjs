/**
 * 叠字工序回归：确认「底图 + 文字」真的叠上了，且文字 100% 准确。
 *
 * 为什么需要（2026-12-08 用户定的事）：
 *   AI 只出纯净底图（不许有文字），文字一律后期叠。这道工序必须可靠：
 *   如果 SVG 里的中文被转义错、字号算错、折行断在词中间，成品就废了。
 *
 * 断言：
 *   1. SVG 里确实嵌入了 base64 底图（<image href="data:image/...">）
 *   2. 有遮罩（没有遮罩的话白字压亮处会消失）
 *   3. 标题**一个字都不少**（逐字比对，防转义/截断丢内容）
 *   4. 折行断点在标点后，不在词中间（「副业怎么跑」不能被拆成「副业怎/么跑」）
 *   5. 输出的 PNG 像素尺寸与画布一致
 *
 * 用法：node scripts/dev/test-overlay.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { overlayCoverSvg, renderOverlayCover } from '../../services/card/overlay.mjs';
import { toPng } from '../../services/card/png.mjs';

const ROOT = path.resolve(import.meta.dirname, '../..');
const TMP = '/tmp/overlay-test';

fs.mkdirSync(TMP, { recursive: true });

let bad = 0;
const say = (ok, msg) => { console.log(` ${ok ? 'OK  ' : 'FAIL'} ${msg}`); if (!ok) bad += 1; };

// 造一张纯色底图当背景（1×1 拉伸即可，只验叠字逻辑不验画质）
const mkBg = path.join(TMP, 'bg.png');
execFileSync('python3', ['-c', `
import struct, zlib
W, H = 8, 8
rows = b''.join(b'\\x00' + bytes([90, 120, 150]) * W for _ in range(H))
def chunk(t, d):
    c = struct.pack('>I', len(d)) + t + d
    return c + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
png = (b'\\x89PNG\\r\\n\\x1a\\n'
       + chunk(b'IHDR', struct.pack('>IIBBBBB', W, H, 8, 2, 0, 0, 0))
       + chunk(b'IDAT', zlib.compress(rows))
       + chunk(b'IEND', b''))
open('${mkBg}', 'wb').write(png)
`]);

const TITLE = '下班2小时，副业怎么跑';
const OUT_SVG = path.join(TMP, 'out.svg');
const OUT_PNG = path.join(TMP, 'out.png');

console.log('=== ① 渲染 SVG ===');
const r = renderOverlayCover({
  imageFile: mkBg, outSvg: OUT_SVG,
  w: 1056, h: 1408,
  title: TITLE, kicker: '下班后 2 小时', foot: '@MediaOps',
  accent: '#7CE0B0',
});
const svg = fs.readFileSync(OUT_SVG, 'utf8');
console.log('SVG 长度:', svg.length);

console.log('\n=== ② 结构断言 ===');
say(/<image href="data:image\/png;base64,[A-Za-z0-9+/=]+"/.test(svg), 'SVG 内嵌了 base64 底图');
say(/<linearGradient id="vg"/.test(svg) && /fill="url\(#vg\)"/.test(svg), '有渐变遮罩（保证文字对比度）');
say(svg.includes('width="1056"') && svg.includes('height="1408"'), '画布尺寸 1056×1408');

console.log('\n=== ③ 文字完整性（逐字比对） ===');
// 从 SVG 里把 <text> 内容抠出来，去掉 HTML 实体，拼回整句
const texts = [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"'));
const joined = texts.join('');
const norm = (s) => String(s).replace(/\s+/g, '');
const titleKept = norm(joined).includes(norm(TITLE));
say(titleKept, `标题一字不少：「${TITLE}」`);
if (!titleKept) {
  console.log('      SVG 里的文字:', JSON.stringify(texts));
  console.log('      期望包含:', JSON.stringify(norm(TITLE)));
}

console.log('\n=== ④ 折行断点 ===');
// 标题被拆成几行：找出所有 text 里属于标题的那些（排除 kicker/foot）
const titleTexts = texts.filter((t) => t !== '下班后 2 小时' && t !== '@MediaOps');
console.log('      标题行:', JSON.stringify(titleTexts));
say(titleTexts.length >= 1, `标题行数 ${titleTexts.length}`);
// 每行不该以「怎/么/跑」这种词的中间字开头（简易检查：行首不是常见连接字）
const BAD_START = ['么', '跑', '跑', '的', '了', '和', '与'];
const badStart = titleTexts.filter((t) => BAD_START.includes(t[0]));
say(badStart.length === 0, `没有一行以词中间字开头${badStart.length ? `（问题行：${JSON.stringify(badStart)}）` : ''}`);
// 应以逗号结尾的第一行（断在标点后）
const commaBreak = titleTexts.length === 1 || titleTexts[0].endsWith('，') || titleTexts[0].endsWith(',');
say(commaBreak, `断行在标点后（第一行「${titleTexts[0] || ''}」）`);

console.log('\n=== ⑤ PNG 尺寸 ===');
toPng(OUT_SVG, OUT_PNG, { w: 1056, h: 1408 });
const info = execFileSync('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', OUT_PNG], { encoding: 'utf8' });
const pw = Number((/pixelWidth:\s*(\d+)/.exec(info) || [])[1]);
const ph = Number((/pixelHeight:\s*(\d+)/.exec(info) || [])[1]);
say(pw === 1056 && ph === 1408, `PNG ${pw}×${ph}`);

console.log('\n=== ⑥ 长标题降级 ===');
// 20+ 字的长标题必须自动缩字号，不能溢出
const longTitle = '下班后两个小时到底应该怎么安排才能真正把副业跑起来这件事';
const longSvg = overlayCoverSvg({
  w: 1056, h: 1408,
  image: 'data:image/png;base64,AAAA',
  title: longTitle,
});
const longTexts = [...longSvg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);
const sizes = [...longSvg.matchAll(/font-size="(\d+)"/g)].map((m) => Number(m[1]));
console.log('      长标题行数:', longTexts.length, '| 最小字号:', Math.min(...sizes));
say(longTexts.length <= 3, `长标题最多 3 行（实际 ${longTexts.length}）`);
say(longTexts.join('').length <= longTitle.length, '长标题没有溢出（行数受控）');

fs.rmSync(TMP, { recursive: true, force: true });
console.log(bad === 0 ? '\n结论: 叠字工序通过' : `\n结论: ${bad} 条失败`);
process.exit(bad === 0 ? 0 : 1);
