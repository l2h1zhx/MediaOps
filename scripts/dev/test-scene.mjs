/**
 * 画面描述推断回归（全链路第 0 环）
 *
 * 盯的是「标题 → 一句拍得到的东西」这一环。它出问题有几种表现，都不是报错，
 * 而是图变难看/变无关，人只会说「这图不对」，很难反查到是这里：
 *   - 模型把标题原样抄回来 → 生图把标题当题材画，画面莫名
 *   - 描述写成多句/带引号/带「画面描述：」前缀 → 拼进提示词后指令被稀释
 *   - 描述里出现文字描述（「屏幕上写着字」）→ 违反零文字铁律
 *   - AI 挂了没有兜底 → 整条链断在生图前
 *
 * 不调真 AI，只测纯函数 + 一个假 gateway。
 */

import { cleanScene, guessScene, coverPrompt, NO_TEXT_TAIL, sanitizeScene } from '../../services/image-service/prompts.mjs';
import { inferScene } from '../../services/image-service/scene.mjs';

let pass = 0;
let fail = 0;
const say = (ok, msg) => {
  if (ok) { pass++; console.log(`  ok   ${msg}`); }
  else { fail++; console.log(`  FAIL ${msg}`); }
};

console.log('\n[1] cleanScene：模型不听话的各种形态都要收拾干净');

say(cleanScene('画面描述：夜晚窗边的书桌，一杯咖啡') === '夜晚窗边的书桌，一杯咖啡',
  '剥掉「画面描述：」前缀');
say(cleanScene('"夜晚窗边的书桌，一杯咖啡"') === '夜晚窗边的书桌，一杯咖啡',
  '剥掉成对的双引号');
say(cleanScene('「夜晚窗边的书桌」') === '夜晚窗边的书桌',
  '剥掉中文书名号/引号');
say(cleanScene('夜晚窗边的书桌，一杯咖啡\n这是一个适合副业题材的画面') === '夜晚窗边的书桌，一杯咖啡',
  '只取第一行（模型爱补解释）');
// 模型把标题原样抄回来 → 必须判失败返回空串，否则生图会把标题当题材
say(cleanScene('下班2小时副业', '下班2小时副业') === '',
  '描述等于标题时返回空串（否则生图会照着标题瞎画）');
say(cleanScene('   ', '任意标题') === '', '空白输入返回空串');
const long = cleanScene('甲'.repeat(200));
say(long.length <= 80, `超长描述截到 80 字内（实际 ${long.length}）`);

console.log('\n[2] sanitizeScene：抹掉「会让模型写字」的描述，但不能造出残句');

// 这一组是真 AI 实测的输出，模型爱把「显示什么内容」写进画面描述。
// 语义上它没写「文字」两个字，但要求模型画字/数字 → 必乱码，必须拦。
const dirtyCases = [
  ['窗台上的闹钟显示早晨六点，床头一杯温水，透过薄纱窗帘的柔和逆光，暖黄色调',
    ['显示'], '「闹钟显示早晨六点」整段丢掉'],
  ['桌面上一台笔记本电脑，屏幕显示多个对话框，旁边放置手机与咖啡杯，自然光侧射',
    ['对话框', '显示'], '「屏幕显示多个对话框」整段丢掉（会留下孤立的「屏幕，」就不合格）'],
  ['手机屏幕上显示着一串数字，旁边一杯咖啡，柔和自然光',
    ['数字', '显示', '手机屏幕上'], '「手机上显示数字」整段丢掉，且不留「幕上，」残句'],
  ['笔记本上写着明天的计划', [], '整句都是写字内容 → 空串（交给规则兜底）'],
  ['凌晨6点的书桌，一杯咖啡，柔和自然光', ['6'], '含裸数字的段落丢掉（数字在画面里总会被画出来）'],
  // 「白纸」会跟负向尾巴里的「不要书页、不要空白文字占位区」打架 → 出图变一块空白
  ['下班后的茶几，桌上一张白纸和一支笔，台灯暖光', ['白纸', '一张纸'], '「一张白纸」整段丢掉（否则出图变空白书页）'],
  ['桌面上摊开的纸，一副耳机，柔和光线', ['摊开的纸'], '「摊开的纸」整段丢掉'],
];
for (const [input, bads, msg] of dirtyCases) {
  const out = sanitizeScene(input);
  const clean = bads.every((b) => !out.includes(b));
  say(clean, `${msg} → "${out}"`);
}
// 不能过度清洗：这些正常描述里面的「屏幕/手机」不该被误伤
const keepCases = [
  '夜晚窗边的书桌，笔记本电脑屏幕泛着微光，旁边一杯冒热气的咖啡，暖调侧逆光',
  '手机放在木桌上，屏幕朝下，柔和自然光',
  '一杯拿铁放在窗边，浅景深，米白与浅木色',
];
for (const k of keepCases) {
  const out = sanitizeScene(k);
  say(out === k, `正常描述原样保留："${k.slice(0, 16)}…"`);
}
// 残句检测：抹完后不该出现「，幕上」「上，旁边」这种被切开的词
const noStub = dirtyCases.every(([inp]) => !/(幕上|显示屏，|手，)/.test(sanitizeScene(inp)));
say(noStub, '清洗后不出现被切开的残词');

console.log('\n[3] guessScene：AI 不可用时的兜底，必须跟题材沾边');

const cases = [
  ['下班2小时副业', '电脑'],
  ['每天早起1小时，我赢在哪', '晨光'],
  ['用AI工具提效的5个方法', '冷蓝'],
  ['考研英语怎么背单词', '书本'],
  ['减脂期怎么吃', '跑鞋'],
];
for (const [title, expect] of cases) {
  const s = guessScene(title);
  say(s.includes(expect), `「${title}」→ 命中「${expect}」`);
}
// 覆盖不到的题材也不能返回空（空 scene 会让提示词退化成纯通用，出图很空）
const generic = guessScene('完全没见过的奇怪题材xyz');
say(generic.length > 20, `未知题材仍有兜底描述（${generic.length} 字）`);

console.log('\n[4] 零文字铁律：兜底描述自己不能带「写字」类描述');

// 兜底描述是写死的，但以后有人加规则时很容易顺手写「屏幕上显示着文字」
const allScenes = ['副业', '早起', 'AI', '学习', '健身', '育儿', '美食', '旅行', '职场', '情绪', '理财', 'xyz']
  .map((k) => guessScene(k));
const dirty = allScenes.filter((s) => sanitizeScene(s) !== s);
say(dirty.length === 0, `12 条兜底描述都过 sanitizeScene 不丢东西（脏的 ${dirty.length} 条）`);

console.log('\n[5] coverPrompt：scene 要真的进提示词，且负向尾巴必须在');

const p = coverPrompt('下班2小时副业', { scene: '夜晚窗边的书桌，一杯咖啡', platform: 'xhs' });
say(p.includes('夜晚窗边的书桌'), 'scene 出现在提示词里');
say(p.includes('下班2小时副业'), '标题作为题材提示出现在提示词里');
say(p.includes(NO_TEXT_TAIL), '负向尾巴完整带上');
say(!p.includes('。。'), '不出现双句号（scene 自带标点时不重复补）');
// 风格必须跟场景走：夜景描述 + 「明亮通透」是自相矛盾的指令，实测出图很暗很空
const pDark = coverPrompt('下班2小时副业', { scene: '窗外夜色，台灯泛黄暖光，浅景深' });
say(!pDark.includes('明亮通透'), '暗调场景不再要求「明亮通透」（否则指令打架，出图又暗又空）');
// 断言盯的是**行为**不是文案：暗调版必须①要求主体清晰 ②禁止整体压黑。
// 上一版写「主体被暖光照亮，周围自然压暗」→ 出图只有一片光晕，沙发手机全没了，
// 因为模型对「压暗」的执行远比对「照亮主体」彻底。所以这两条必须同时成立。
say(pDark.includes('主体清晰完整'), '暗调版必须明确要求主体清晰（否则会出纯光影抽象图）');
say(pDark.includes('不要整体压黑'), '暗调版必须禁止整体压黑（否则叠字压不出对比）');
const pBright = coverPrompt('早起打卡', { scene: '清晨的木桌，一杯拿铁，柔和自然光' });
say(pBright.includes('明亮通透'), '白天场景仍用明亮通透风格');
// 竖版封面要给标题留呼吸区（上部渐变空间），否则叠字压主体
say(p.includes('上方三分之一'), '小红书竖版带上部呼吸区描述');
const pd = coverPrompt('标题', { platform: 'douyin' });
say(pd.includes('主体居中偏下'), '抖音版用 9:16 构图描述');

console.log('\n[6] inferScene：AI 正常 / 返回垃圾 / 抛错 三种路径');

const fakeGood = { text: async () => '夜晚窗边的书桌，笔记本电脑泛着暖光，一杯咖啡' };
const r1 = await inferScene(fakeGood, '下班2小时副业', { platform: 'xhs' });
say(r1.source === 'ai' && r1.scene.includes('书桌'), 'AI 正常返回 → source=ai');

const fakeJunk = { text: async () => '' };
const r2 = await inferScene(fakeJunk, '下班2小时副业', {});
say(r2.source === 'rule' && r2.scene.length > 20, 'AI 返回空 → 自动落到规则兜底');

const fakeSame = { text: async () => '下班2小时副业' };
const r3 = await inferScene(fakeSame, '下班2小时副业', {});
say(r3.source === 'rule', 'AI 把标题抄回来 → 视为失败，落规则兜底');

const fakeThrow = { text: async () => { throw new Error('上游 503'); } };
const r4 = await inferScene(fakeThrow, '下班2小时副业', {});
say(r4.source === 'rule' && r4.scene.length > 20, 'AI 抛错 → 链路不断，落规则兜底');

// 端到端：脏描述经过 inferScene 后必须干净（cleanScene 里已经过 sanitizeScene）
const fakeDirty = { text: async () => '闹钟显示六点，床头一杯温水，柔和逆光' };
const r5 = await inferScene(fakeDirty, '早起打卡', {});
say(!r5.scene.includes('显示'), '脏描述经 inferScene 后已抹掉写字内容');

console.log(`\n${fail === 0 ? '全部通过' : '有失败'}：${pass} 通过 / ${fail} 失败\n`);
process.exit(fail === 0 ? 0 : 1);
