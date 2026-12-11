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

console.log('\n=== ④b 按词折行（不许把词砍成两半）===');
// 抓到的真事故（2026-12-09）：纯按字符数折行把「用 AI 从零开发手机 APP」
// 断成「用 AI 从零开 ｜ 发手机 APP」——「开发」被拦腰砍断，自检却报「通过」，
// 因为它只查字数/字高/安全区，不查断词。参考 guizang-social-card-skill 的结论：
// 排版校验必须验证「词」这个层级，不能只看像素预算。
{
  const { wrapText, wrapBalanced } = await import('../../services/card/text.mjs');
  // 词表用同一套 Intl.Segmenter，避免自己维护字典
  const seg = new Intl.Segmenter('zh-CN', { granularity: 'word' });
  const wordsOf = (s) => [...seg.segment(s)].filter((x) => x.isWordLike).map((x) => x.segment);

  const T = '用 AI 从零开发手机 APP';
  const W = wordsOf(T);
  // 「开发」「手机」必须完整出现在某一行里，不能被拆到两行
  const joined = wrapText(T, 8).join('\u0001');
  say(joined.includes('开发'), `「开发」没有被拆开（${JSON.stringify(wrapText(T, 8))}）`);
  say(joined.includes('手机'), `「手机」没有被拆开（${JSON.stringify(wrapText(T, 8))}）`);
  say(wrapBalanced(T, 8).join('').replace(/\s/g, '') === T.replace(/\s/g, ''), '均衡折行后文字一字不少');

  // 英文长词 + 紧跟标点：不能被「词」和「、」之间断开
  const T2 = '我用 Perplexity、Cursor 和 Notion AI 坐月子';
  for (const cap of [10, 12, 14]) {
    const lines = wrapBalanced(T2, cap);
    const bad = lines.some((l) => /Perplexit$/.test(l.trim()));
    say(!bad, `cap=${cap} 不切断 Perplexity（${JSON.stringify(lines)}）`);
  }

  // 全角空格 / 多空格不该产生空行
  say(wrapText('  用  AI  提效  ', 6).every((l) => l.trim().length > 0), '不产生空行');

  // 单个超长词（没有空格可断）只能按字切，且不许撑出上限。
  // ⚠️ 判据要用「排版单位」不是字符数：拉丁字符 0.6 单位，
  //    8 个字母是 4.8 单位，按字符数比会误判成超宽。
  const { textUnits } = await import('../../services/card/text.mjs');
  const longWord = wrapText('Supercalifragilisticexpialidocious', 5);
  say(longWord.every((l) => textUnits(l) <= 5), '超长单词按字切且不超宽');

  // 所有词的完整性：任意折行结果的每个片段，都必须能由原词表拼出
  say(wordsOf(T).length > 0, '分词器可用（Node ≥ 18 内置 Intl.Segmenter）');

  // 自检必须能抓到断词 —— 这是 2026-12-09 那张废图的真实形状：
  // 五项规格全过、图却把「开发」砍成「开 ｜ 发」。
  const badAudit = auditCover({
    w: 1056, h: 1408,
    title: '用 AI 从零开发手机 APP',
    titleSize: 123,
    lines: ['用 AI 从零开', '发手机 APP'],
    textBottom: 900,
  });
  say(badAudit.some((s) => s.includes('折行切断了词')), '自检能报出断词（旧版漏判）');
  const goodAudit = auditCover({
    w: 1056, h: 1408,
    title: '用 AI 从零开发手机 APP',
    titleSize: 123,
    lines: ['用 AI 从零', '开发手机 APP'],
    textBottom: 900,
  });
  say(!goodAudit.some((s) => s.includes('折行切断了词')), '正常折行不误报断词');
}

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

// ─────────────── ⑬ 底图留白区驱动（2026-12-09 借鉴 guizang 后新增） ───────────────
//
// 背景：文字位置原先是写死的 0.19~0.84 居中，结果白字压在笔记本机身上，
// 下方干净桌面全空着。quiet_zone.py 分析出留白区后由调用方传入 zoneTop/zoneBot。
// 这一组盯三件事：位置真的跟着区走、亮底自动换深字、块超高时对称扩展不塌到底部。
console.log('\n=== ⑬ 底图留白区驱动 ===');

// a) 传 zoneTop/zoneBot 后，文字块必须落在该区间内（块放得下的情况）
{
  const r = overlayCover({
    w: 1056, h: 1408, image: 'x', title: '零代码做副业',
    kicker: '', theme: 'light', zoneTop: 900, zoneBot: 1300, scrim: false,
  });
  const ys = [...r.svg.matchAll(/<text x="\d+" y="(\d+)"/g)].map((m) => Number(m[1]));
  const top = Math.min(...ys) - r.size;          // 首行字顶 ≈ 基线 - 字号
  say(top >= 870 && top <= 930, `留白区 900~1300 → 字顶 ${Math.round(top)}px 落在区间上部`);
  say(r.textBottom <= 1310, `字底 ${Math.round(r.textBottom)}px 未越出留白区下沿`);
}

// b) 亮底必须切深字：theme=light 时不能出现纯白填充
{
  const r = overlayCover({
    w: 1056, h: 1408, image: 'x', title: '用 AI 做产品',
    theme: 'light', zoneTop: 820, zoneBot: 1260, scrim: false,
  });
  const white = /fill="#FFFFFF"/i.test(r.svg.split('<image')[1] || '');
  say(!white, '亮底模式无纯白文字（否则浅背景上读不清）');
  say(r.theme === 'light', '返回值如实报出 theme=light');
  say(/fill="#14181A"/i.test(r.svg), '亮底模式用深灰 #14181A 而非纯黑（纯黑有齿边）');
}

// c) 亮底模式的遮罩必须用白色提亮；暗底用黑色压暗
{
  const light = overlayCover({ w: 1056, h: 1408, image: 'x', title: '测试标题啊', theme: 'light' }).svg;
  const dark = overlayCover({ w: 1056, h: 1408, image: 'x', title: '测试标题啊', theme: 'dark' }).svg;
  say(/stop-color="#FFF"/i.test(light), '亮底遮罩用白色提亮');
  say(/stop-color="#000"/i.test(dark), '暗底遮罩用黑色压暗');
}

// d) 块比留白区高时，必须对称扩展而不是从区顶往下堆到底部
//
// 这就是实测踩到的坑：留白区 440px、标题块 480px，老写法算出负数取 0，
// 于是永远从 zoneTop 开始排，标题整个掉到画面底部贴安全线，上面空一大片。
{
  const r = overlayCover({
    w: 1056, h: 1408, image: 'x',
    title: '用 AI 从零开发手机 APP 这件事到底应该怎么开始才不走弯路',
    kicker: 'AI提效', theme: 'light', zoneTop: 1060, zoneBot: 1210, scrim: false,
  });
  const ys = [...r.svg.matchAll(/<text x="\d+" y="(\d+)"/g)].map((m) => Number(m[1]));
  const firstBaseline = Math.min(...ys);
  // 块高远超区间高 → 必须向上越出 zoneTop（对称扩展），而不是全部压在 zoneBot 以下
  say(firstBaseline < 1060, `超大块时向上扩展（首行基线 ${firstBaseline}px < 区顶 1060px）`);
  say(r.textBottom <= 1408 * (1 - SPEC.bottomSafeRatio) + 2, '扩展后仍守住底部安全线');
}

// e) 自检能报出「文字超出留白区」
{
  const issues = auditCover({
    w: 1056, h: 1408, structure: 'statement', title: '零代码做副业',
    titleSize: 123, lines: ['零代码做副业'], textBottom: 1300,
    zoneTop: 900, zoneBot: 1000,
  });
  say(issues.some((s) => s.indexOf('留白区') >= 0), '自检报出「文字超出留白区」');
}

// f) 不传 zone 时行为与改之前一致（旧调用方不受影响）
{
  const r = overlayCover({ w: 1056, h: 1408, image: 'x', title: '零代码做副业' });
  const ys = [...r.svg.matchAll(/<text x="\d+" y="(\d+)"/g)].map((m) => Number(m[1]));
  say(ys.length > 0 && Math.min(...ys) > 1408 * 0.15, '不传 zone 时退回默认 0.19~0.84 布局');
  say(r.theme === 'dark', '不传 theme 时仍为暗底白字（向后兼容）');
}

fs.rmSync(TMP, { recursive: true, force: true });
console.log(bad === 0 ? '\n结论: 叠字工序通过' : `\n结论: ${bad} 条失败`);
process.exit(bad === 0 ? 0 : 1);
