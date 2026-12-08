/**
 * 叠字工序回归：确认「底图 + 模板文字」真的叠上了，且文字 100% 准确、版式符合爆款规格。
 *
 * 为什么需要（2026-12-08 用户定的事）：
 *   AI 只出纯净底图（不许有文字），文字一律后期叠。这道工序必须可靠：
 *   中文被转义错、字号算错、折行断在词中间、文字压到平台标题条 —— 任何一条成品都废了。
 *
 * 断言分六组：
 *   ① 基础结构：底图内嵌 / 遮罩存在 / 画布尺寸
 *   ② 文字完整性：标题**一个字都不少**（逐字比对，防转义/截断丢内容）
 *   ③ 折行质量：断在标点后，不以词中间字开头
 *   ④ 结构判定：三结构各自的判定规则 + 度量词不被误判成清单数量
 *   ⑤ 安全区：文字不越底部平台标题条、不顶出画面上沿
 *   ⑥ 长标题降级：仍要 ≥8% 画高、**不许截断语义**
 *
 * 用法：node scripts/dev/test-overlay.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { overlayCoverSvg, renderOverlayCover, pickStructure } from '../../services/card/overlay.mjs';
import { parseCount, auditCover, SPEC, padRatio } from '../../services/card/cover-spec.mjs';
import { overlayCover } from '../../services/card/overlay-templates.mjs';
import { toPng } from '../../services/card/png.mjs';

const ROOT = path.resolve(import.meta.dirname, '../..');
const TMP = '/tmp/overlay-test';

fs.mkdirSync(TMP, { recursive: true });

let bad = 0;
const say = (ok, msg) => { console.log(` ${ok ? 'OK  ' : 'FAIL'} ${msg}`); if (!ok) bad += 1; };

// 造一张纯色底图当背景（8×8 拉伸即可，只验叠字逻辑不验画质）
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

/** 从 SVG 抠出所有 <text> 内容并解转义 */
function textsOf(svg) {
  return [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"'));
}
const norm = (s) => String(s).replace(/\s+/g, '');

const TITLE = '下班2小时，副业怎么跑';
const OUT_SVG = path.join(TMP, 'out.svg');
const OUT_PNG = path.join(TMP, 'out.png');

console.log('=== ① 渲染 SVG ===');
const r = renderOverlayCover({
  imageFile: mkBg, outSvg: OUT_SVG,
  w: 1056, h: 1408,
  title: TITLE, kicker: '下班后', sub: '0基础可抄', foot: '@MediaOps',
  accent: '#7CE0B0',
});
const svg = fs.readFileSync(OUT_SVG, 'utf8');
console.log('SVG 长度:', svg.length, '| 结构:', r.structure);

console.log('\n=== ② 基础结构 ===');
say(/<image href="data:image\/png;base64,[A-Za-z0-9+\/=]+"/.test(svg), 'SVG 内嵌了 base64 底图');
say(/<linearGradient id="vg"/.test(svg) && /fill="url\(#vg\)"/.test(svg), '有渐变遮罩（保证文字对比度）');
say(svg.includes('width="1056"') && svg.includes('height="1408"'), '画布尺寸 1056×1408');

console.log('\n=== ③ 文字完整性（逐字比对）===');
const texts = textsOf(svg);
const titleKept = norm(texts.join('')).includes(norm(TITLE));
say(titleKept, `标题一字不少：「${TITLE}」`);
if (!titleKept) console.log('      SVG 里的文字:', JSON.stringify(texts));

console.log('\n=== ④ 折行断点 ===');
// 标题行 = 去掉 kicker/sub/foot 后剩下的那些 text
const TITLE_SET = new Set([...r.lines].map(norm));
const titleTexts = texts.filter((t) => TITLE_SET.has(norm(t)));
console.log('      标题行:', JSON.stringify(r.lines));
say(titleTexts.length === r.lines.length, `标题行数 ${titleTexts.length} 与渲染器一致`);
const BAD_START = ['么', '跑', '的', '了', '和', '与'];
const badStart = titleTexts.filter((t) => BAD_START.includes(t[0]));
say(badStart.length === 0, `没有一行以词中间字开头${badStart.length ? `（问题行：${JSON.stringify(badStart)}）` : ''}`);
const commaBreak = r.lines.length === 1 || /[，,。！？]/.test(r.lines[0].slice(-1));
say(commaBreak, `断行在标点后（第一行「${r.lines[0] || ''}」）`);

console.log('\n=== ⑤ 结构判定 ===');
say(pickStructure({ title: '以前我也这样，现在才懂' }) === 'contrast', '对比语义 → contrast');
say(pickStructure({ title: '7个方法让副业跑起来' }) === 'list', '数字+清单量词 → list');
say(pickStructure({ title: '我是怎么做到月入过万的' }) === 'result', '结果语义 → result');
say(pickStructure({ title: '桌面上的杯子与光' }) === 'statement', '无特征 → statement 兜底');
say(pickStructure({ title: '随便什么标题', structure: 'list' }) === 'list', '显式指定优先于自动判定');
say(pickStructure({ title: '随便什么', structure: '不存在' }) !== '不存在', '未知结构名不生效（不产生空 SVG）');

console.log('\n=== ⑥ 清单数字解析（度量词不能误判）===');
// 这是实测踩到的坑：「下班2小时」被当成「2个方法」，画面上顶了个巨大的 2
say(parseCount('下班2小时，副业怎么跑') === null, '「2小时」不当成清单数量（度量）');
say(parseCount('两个月瘦了20斤') === null, '「两个月」不当成清单数量（度量）');
say(parseCount('5个人怎么分工') === null, '「5个人」不当成清单数量（度量）');
const p7 = parseCount('7个副业方法');
say(p7 && p7.count === 7 && p7.unit === '个', '「7个副业方法」→ 7个');
const pTwo = parseCount('两条路走通副业');
say(pTwo && pTwo.count === 2 && pTwo.unit === '条', '中文数字「两」→ 2');
say(parseCount('120个技巧') === null, '三位数不采信（可信度低）');
say(parseCount('7天瘦10斤') === null, '「7天」不当成清单数量（结果型语义）');

console.log('\n=== ⑦ 安全区（文字不许压平台标题条）===');
const safeBottom = 1408 * (1 - SPEC.bottomSafeRatio);
say(r.textBottom <= safeBottom + 1,
  `文字下沿 ${Math.round(r.textBottom)}px ≤ 安全线 ${Math.round(safeBottom)}px`);
say(r.size / 1408 >= SPEC.titleMinRatio - 0.002,
  `主文字高 ${(r.size / 1408 * 100).toFixed(1)}% ≥ 下限 ${(SPEC.titleMinRatio * 100)}%`);

console.log('\n=== ⑧ 长标题降级（不截断语义）===');
const longTitle = '下班后两个小时到底应该怎么安排才能真正把副业跑起来这件事';
const longR = overlayCover({ w: 1056, h: 1408, image: 'data:image/png;base64,AAAA', title: longTitle });
console.log('      结构:', longR.structure, '| 字号:', longR.size,
  `(${(longR.size / 1408 * 100).toFixed(1)}%)`, '| 行数:', longR.lines.length);
say(longR.truncated === false, '长标题没有被截断（保留全部文字）');
say(norm(longR.lines.join('')) === norm(longTitle), '长标题逐字完整（无省略号丢内容）');
say(longR.size / 1408 >= SPEC.titleMinRatio - 0.002,
  `长标题字高 ${(longR.size / 1408 * 100).toFixed(1)}% 仍守住 8% 底线`);

console.log('\n=== ⑨ 四结构都能出图 ===');
for (const s of ['statement', 'list', 'contrast', 'result']) {
  const o = overlayCover({
    w: 1008, h: 1792, image: 'data:image/png;base64,AAAA',
    title: '3步搭好副业选题库', structure: s,
    kicker: '副业', sub: '亲测有效', before: '发了没人看', after: '收藏过万',
  });
  const ok = /^<svg /.test(o.svg) && o.svg.includes('</svg>') && o.lines.length >= 1;
  say(ok, `${s} 渲染成功（${o.lines.length} 行，字号 ${o.size}）`);
  // 每个结构都得守住底部安全线
  say(o.textBottom <= 1792 * (1 - SPEC.bottomSafeRatio) + 2,
    `${s} 文字未越底部安全线（${Math.round(o.textBottom)}px）`);
}

console.log('\n=== ⑩ 竖屏内边距自适应 ===');
say(padRatio(1056, 1408) > padRatio(1008, 1792), '9:16 内边距比 3:4 小（窄屏保可用宽度）');
const dy = overlayCover({
  w: 1008, h: 1792, image: 'data:image/png;base64,AAAA',
  title: '7个副业方法', structure: 'list',
});
say(dy.lines.length <= SPEC.maxTitleLines, `抖音 9:16 短标题 ${dy.lines.length} 行内`);

console.log('\n=== ⑪ 自检能报出问题 ===');
const issue1 = auditCover({ w: 1056, h: 1408, title: '短', titleSize: 80, lines: ['短'], textBottom: 400 });
say(issue1.some((s) => s.includes('字')), '过短标题被报出');
const issue2 = auditCover({ w: 1056, h: 1408, title: '一', titleSize: 60, lines: ['一'], textBottom: 1400 });
say(issue2.some((s) => s.includes('安全线')), '越安全线被报出');
say(issue2.some((s) => s.includes('画高')), '字高不足被报出');
const issues3 = auditCover({ w: 1056, h: 1408, title: '下班2小时副业怎么跑', titleSize: 148, lines: ['下班2小时', '副业怎么跑'], textBottom: 700 });
say(issues3.length === 0, `合格封面零告警${issues3.length ? '：' + JSON.stringify(issues3) : ''}`);

console.log('\n=== ⑫ PNG 尺寸 ===');
toPng(OUT_SVG, OUT_PNG, { w: 1056, h: 1408 });
const info = execFileSync('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', OUT_PNG], { encoding: 'utf8' });
const pw = Number((/pixelWidth:\s*(\d+)/.exec(info) || [])[1]);
const ph = Number((/pixelHeight:\s*(\d+)/.exec(info) || [])[1]);
say(pw === 1056 && ph === 1408, `PNG ${pw}×${ph}`);

fs.rmSync(TMP, { recursive: true, force: true });
console.log(bad === 0 ? '\n结论: 叠字工序通过' : `\n结论: ${bad} 条失败`);
process.exit(bad === 0 ? 0 : 1);
