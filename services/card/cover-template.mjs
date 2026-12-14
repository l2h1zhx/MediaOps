/**
 * 封面模板决策（2026-12-14）
 *
 * 解决什么问题：
 *   原来「封面用什么」只有一条隐含规则 —— 出图就用纯文字卡，生图就叠字。
 *   但这两者不是二选一，是**按内容类型选模板**。
 *
 * 依据 lukaizj/ponyo-cover-anchor-system（10k+ forks）的核心公式：
 *   点击率 = 信息密度 × 视觉锚点
 *   封面要解决的不是「好看」，是让用户在信息流里 3 秒内决定「这条和我有没有关系」。
 *
 * 四条模板（来自 ponyo 的模板表，按我们的内容形态收敛）：
 *   数字型 大号数字锚点 × 色块分割 × 悬念副标题   → 干货、教程、步骤
 *   截图型 真实截图遮罩 × 手写感标注 × 低饱和底   → 案例、结果、测评
 *   冲突型 反直觉标题 × 强对比色块 × 人物遮罩     → 观点、AI 工具、避坑
 *   情绪型 全出血人物图 × 单行大字 × 撞色条       → 生活、成长、故事
 *
 * 关键判断：**数字型和截图型根本不需要 AI 底图**。
 *   教程类「5个提示词公式」，大数字 5 就是最强的视觉锚点，
 *   再配一张「笔记本+咖啡」只会稀释它。
 *   只有冲突型/情绪型才需要真实场景托底。
 */

import { parseCount } from './cover-spec.mjs';

export var TEMPLATES = {
  number: {
    id: 'number',
    name: '数字型',
    anchor: '大号数字',
    needPhoto: false,           // 大数字就是锚点，不需要 AI 底图
    renderer: 'card',           // 纯文字卡（当前实现）
    note: '数字要占画面 30% 以上，配一个悬念副标题。数字不是修饰，是主角。',
  },
  screenshot: {
    id: 'screenshot',
    name: '截图型',
    anchor: '真实截图',
    needPhoto: false,           // 用真截图，不是 AI 生图
    renderer: 'card',
    note: '真实截图 + 手写感标注（红圈/箭头）。别把截图做太工整，微倾斜更像真实记录。',
  },
  conflict: {
    id: 'conflict',
    name: '冲突型',
    anchor: '强对比色块 / 反差实物',
    needPhoto: true,            // 需要真实场景/实物托底
    renderer: 'overlay',        // AI 底图 + 叠字
    note: '反直觉标题 + 强对比。画面要有一个和「常识」对着干的实物（旧 vs 新、大 vs 小）。',
  },
  emotion: {
    id: 'emotion',
    name: '情绪型',
    anchor: '人物 / 场景氛围',
    needPhoto: true,
    renderer: 'overlay',
    note: '全出血实拍 + 单行大字。忌标题过长，人像要让位给字。',
  },
  scene: {
    id: 'scene',
    name: '场景型',
    anchor: '题材对应的真实场景',
    needPhoto: true,
    renderer: 'overlay',
    note: '影视/旅行/实物类题材，画面本身就是内容。锚点必须是该题材特有的场景，不是通用办公桌。',
  },
  statement: {
    id: 'statement',
    name: '大字型',
    anchor: '一句话大字',
    needPhoto: false,
    renderer: 'card',
    note: '没有数字可做锚点、也没有强视觉题材时的兜底。靠字号和留白立住，不要为了生图而生图。',
  },
};

/** 截图型触发词：内容本身是「看结果/看数据/看后台」 */
var SCREENSHOT_RE = /实测|测评|对比了|跑分|后台|数据|截图|报表|结果|收益|涨粉|阅读量|播放量|榜单/;

/**
 * 情绪型触发词：讲**人的处境和感受**。
 *
 * ⚠️ 2026-12-14 收紧，两个改动：
 *   ① 只看标题，不看正文 —— 正文动辄几百字，任何软词都会撞上。
 *      实测「用AI做APP」的正文里有「复盘」，就把这条判成了情绪型。
 *   ② 去掉「复盘/成长/坚持/累」这类中性词 —— 它们是内容形态词，不是情绪。
 *      情绪型的判据是「这篇在讲一个人的处境」，不是「文里有个感情词」。
 */
var EMOTION_RE = /焦虑|迷茫|崩溃|裸辞|一个人|宝妈|转型|打工|心路|内耗|emo|丧|不甘|撑不住|副业第/;

/** 场景型触发词：题材本身就有「可拍的画面」（影视/旅行/实物/生活方式） */
var SCENE_RE = /视频|电影|影视|片段|镜头|分镜|剪辑|旅行|露营|城市|美食|穿搭|家居|摄影|开箱|拆机|手作|实地/;

/** 冲突型触发词：反直觉、避坑、颠覆认知、内幕 */
var CONFLICT_RE = /噱头|别再|避坑|不是|其实|反而|真相|骗|错|坑|推翻|颠覆|误区|翻车|别信|被高估|没用|曝光|内幕|假|智商税/;

/**
 * 判定封面模板。
 *
 * 优先级按「锚点可信度」排，不按代码顺序随意排：
 *   ① 内容是「看结果/看实测」→ 截图型。**优先于数字型** ——
 *      「实测12款」里 12 是个数字，但读者真正想信的是「你真测了」，
 *      真实截图（横评表/后台数据）比大数字更有说服力。数字只是补充。
 *   ② 有「数字 + 量词」→ 数字型（数字一眼可数，是最省力的锚点）
 *   ③ 反直觉/避坑/内幕 → 冲突型（需要画面托住反差）
 *   ④ 讲人的处境 → 情绪型
 *   ⑤ 题材自带画面（影视/旅行/实物）→ 场景型
 *   ⑥ 都没有 → **大字型兜底**，不是数字型。
 *      ⚠️ 2026-12-14 修正：「数字型」的前提是标题里真有数字。
 *      原来兜底返回数字型，导致「《流浪地球3》同款AI视频流程」被判成
 *      「数字型 · 不需要生图」—— 它其实是最该出画面的题材。
 *      没数字就老实说没数字，用大字型，别硬套数字。
 *
 * @param {object} o { title, body, hasScreenshot }
 * @returns {{template:object, reason:string, needPhoto:boolean, renderer:string}}
 */
export function pickCoverTemplate(o) {
  o = o || {};
  var title = String(o.title || '');
  var body = String(o.body || '').slice(0, 300);

  if (SCREENSHOT_RE.test(title) || SCREENSHOT_RE.test(body)) {
    return pick('screenshot', '内容在讲结果/数据/实测，真实截图比任何 AI 图都可信');
  }
  var count = parseCount(title);
  // ⚠️ 数量必须 ≥2 才算「清单/步骤」（2026-12-14）：
  //    「一个没人知道的冷门题材」里「一个」会被 parseCount 当成 count=1，
  //    于是判成数字型。但「1个」不是清单，读者也不会因为「1」而停下。
  //    数字型的前提是「能用数字当锚点」，单数没有锚点价值。
  if (count && count.count >= 2) {
    return pick('number', '标题里有可数的量（' + count.count + count.unit + '），数字本身就是最强锚点');
  }
  if (CONFLICT_RE.test(title)) {
    return pick('conflict', '标题是反直觉/避坑语义，需要一个和常识对着干的实物来托');
  }
  if (EMOTION_RE.test(title)) {
    return pick('emotion', '内容讲人的处境和感受，人物/场景氛围是锚点');
  }
  if (SCENE_RE.test(title)) {
    return pick('scene', '题材自带可拍的画面，画面本身就是内容');
  }
  return pick('statement', '既没有可数的量、也没有强视觉题材，用大字型最稳（不要为了生图而生图）');
}

function pick(id, reason) {
  var t = TEMPLATES[id];
  return { template: t, reason: reason, needPhoto: t.needPhoto, renderer: t.renderer };
}

/**
 * 是否需要 AI 底图。
 * 单独抽出来，是因为这是最容易被「习惯」带偏的判断 ——
 * 以前默认「出封面 → 就该生图」，实测大量内容根本不需要。
 */
export function shouldGeneratePhoto(o) {
  return pickCoverTemplate(o).needPhoto;
}

/** 给人和日志看的一行摘要 */
export function describeTemplate(o) {
  var r = pickCoverTemplate(o);
  return '封面模板：' + r.template.name + '（锚点：' + r.template.anchor + '）'
    + ' · ' + (r.needPhoto ? '需要 AI 底图' : '不需要 AI 底图')
    + ' —— ' + r.reason;
}

/**
 * 灰区批量仲裁（2026-12-14）。
 *
 * 为什么只有大字型需要仲裁（灰区定义）：
 *   其余模板都是正则**强信号**判出来的（数字 ≥2 / 实测词 / 冲突词 / 情绪词 / 题材词），
 *   有明确依据；只有 statement 是正则**零命中**后的兜底 —— 它的意思是
 *   「规则没看出来该生什么图」，不是「确定没有图可生」。
 *   实测 14 条里 8 条落兜底，其中确实混着该生图的（流浪地球3 被兜底过）。
 *
 * 仲裁协议（学 livestream-moderation 的非对称升级原则）：
 *   ① 只能升级：statement → emotion / scene / conflict，永不降级
 *      （数字型/截图型的正则证据比 AI 的直觉可信，AI 不许碰）
 *   ② fail-open：AI 挂 / 超时 / 返回不合规范 → 返回空对象，一切维持大字型
 *      （质检不拦货：大字型色块版式已经能发）
 *   ③ 批量：一轮生产攒齐一次调用，不逐条问
 *
 * @param {object} ai  AIGateway（只用 text 能力）
 * @param {Array<{contentId:string,title:string,body:string}>} items 大字型条目
 * @returns {Promise<Object<string,{template:string,reason:string}>>}
 *          contentId → 升级决策；空对象 = 无升级（不视为错误）
 */
export async function arbitrateStatement(ai, items) {
  if (!ai || !Array.isArray(items) || !items.length) return {};
  var list = items.map(function (it, i) {
    return i + 1 + '. [id=' + it.contentId + '] 标题：' + String(it.title || '').slice(0, 40)
      + '｜正文摘要：' + String(it.body || '').replace(/\s+/g, '').slice(0, 120);
  }).join('\n');

  var sys = [
    '你是封面模板仲裁员。下面每条内容用规则判定时都落了「大字型兜底」——',
    '意思是规则没找到可数的数字、实测词、冲突词、情绪词或可拍题材，',
    '但这不代表内容真的没有视觉锚点。',
    '',
    '三个可升级的模板（只能三选一或维持大字型）：',
    '- emotion 情绪型：内容在讲**人的处境和感受**（焦虑/转型/一个人扛/副业第N天），锚点是人物或场景氛围',
    '- scene 场景型：题材本身有**可拍的画面**（影视/旅行/实物/开箱/游戏画面），锚点是该题材特有的场景',
    '- conflict 冲突型：内容是**反直觉/避坑/颠覆认知**的观点，需要一个和常识对着干的实物托底',
    '',
    '判定纪律：',
    '- 拿不准就维持大字型（answer "statement"），宁可少升不误升',
    '- 只输出 JSON，不解释：[{"id":"...","template":"emotion|scene|conflict|statement","reason":"一句话"}]',
  ].join('\n');

  try {
    var raw = await ai.text('cover_arbitrate', sys,
      '内容清单：\n' + list + '\n\n输出 JSON 数组：',
      { max_tokens: 600, thinking: false });
    var m = String(raw).match(/\[[\s\S]*\]/);
    if (!m) return {};
    var arr = JSON.parse(m[0]);
    var out = {};
    var ALLOWED = { emotion: 1, scene: 1, conflict: 1 };
    arr.forEach(function (x) {
      if (!x || !x.id || !ALLOWED[x.template]) return;   // statement / 未知 → 忽略（维持兜底）
      out[String(x.id)] = { template: x.template, reason: String(x.reason || '').slice(0, 60) };
    });
    return out;
  } catch {
    return {};   // fail-open：AI 不可用维持大字型
  }
}

/** card-set 侧的只升不降守卫：cover_template 字段只接受 statement → {emotion,scene,conflict} */
var UPGRADE_FROM_STATEMENT = { emotion: 1, scene: 1, conflict: 1 };
export function applyArbitration(decision, coverTemplate) {
  var v = String(coverTemplate || '').trim();
  if (!v || !UPGRADE_FROM_STATEMENT[v]) return decision;
  if (decision.template.id !== 'statement') return decision;   // 正则强信号优先，AI 不许碰
  return pick(v, '灰区仲裁升级：' + describeTemplateById(v));
}

function describeTemplateById(id) {
  var t = TEMPLATES[id];
  return t ? t.name + '（' + t.anchor + '）' : id;
}
