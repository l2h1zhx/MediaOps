/**
 * 封面模板决策 + 底图通用度回归（2026-12-14）
 *
 * 盯两件事，都是「不报错但效果差」的类型：
 *   ① 模板判错 → 该生图的不生图（画面空），不该生图的硬生图（出来是通用办公桌）
 *   ② 底图描述太通用 → 配任何标题都成立，等于没配图
 *      实测 18 条历史画面描述里「浅景深」17 条、「笔记本」10 条、「咖啡」9 条
 */
import { pickCoverTemplate, describeTemplate, shouldGeneratePhoto, TEMPLATES, applyArbitration, arbitrateStatement } from '../../services/card/cover-template.mjs';
import { detectGenericScene, guessScene, cleanScene } from '../../services/image-service/prompts.mjs';

let pass = 0, fail = 0;
const say = (ok, msg) => { if (ok) { pass++; console.log('  ok   ' + msg); } else { fail++; console.log('  FAIL ' + msg); } };

console.log('[A] 模板判定：数字型 / 截图型 / 冲突型 / 情绪型 / 场景型 / 大字型');
{
  const cases = [
    ['5个AI视频公式', 'number'],
    ['我实测了12款AI模型', 'screenshot'],
    ['AI高手晒的技能列表，大部分是噱头', 'conflict'],
    ['宝妈一个人做号的真实时间表', 'emotion'],
    ['《流浪地球3》同款AI视频流程', 'scene'],
    ['用AI做APP，多久能做完？', 'statement'],
  ];
  for (const [title, want] of cases) {
    const got = pickCoverTemplate({ title }).template.id;
    say(got === want, `「${title.slice(0, 18)}」→ ${got}（期望 ${want}）`);
  }
}

console.log('[B] 关键边界：没数字不能判「数字型」');
{
  // 这是 2026-12-14 修的真 bug：兜底原来返回数字型，
  // 导致「《流浪地球3》」被判「数字型·不需要生图」—— 它其实最该出画面。
  const r = pickCoverTemplate({ title: '《流浪地球3》同款AI视频流程' });
  say(r.template.id !== 'number', '片名里的数字不算「可数的量」');
  say(r.needPhoto === true, '影视题材应该需要底图');
  const r2 = pickCoverTemplate({ title: '一个没人知道的冷门题材' });
  say(r2.template.id === 'statement', '没有任何信号 → 大字型（不是数字型）');
  say(r2.needPhoto === false, '大字型不需要底图（不要为了生图而生图）');
}

console.log('[C] needPhoto 与模板对齐');
{
  for (const [id, t] of Object.entries(TEMPLATES)) {
    const safe = { needPhoto: t.needPhoto, renderer: t.renderer };
    say(typeof safe.needPhoto === 'boolean', `${id} needPhoto 是布尔`);
    say(['card', 'overlay'].includes(t.renderer), `${id} renderer 合法（${t.renderer}）`);
  }
  // 数字型和截图型都该走纯文字卡，不需要 AI 底图
  say(TEMPLATES.number.needPhoto === false, '数字型不需要底图（大数字就是锚点）');
  say(TEMPLATES.screenshot.needPhoto === false, '截图型不需要底图（用真截图）');
  say(TEMPLATES.conflict.needPhoto === true, '冲突型需要底图');
  say(shouldGeneratePhoto({ title: '《流浪地球3》同款AI视频' }) === true, 'shouldGeneratePhoto 与模板一致');
}

console.log('[D] 通用度检测：历史那种「桌面+笔记本+咖啡」必须被抓到');
{
  const genericScenes = [
    '笔记本电脑摊开在浅色木桌上，旁边摆放一部手机和一杯咖啡，自然光从侧面射入，浅景深',
    '桌面平躺的智能手机，旁边是一台笔记本电脑，侧面自然光照射，暖色调，浅景深',
    '浅色桌面俯拍，一台打开的笔记本电脑，旁边一支黑色中性笔和一杯黑咖啡，柔和自然侧光，浅景深',
  ];
  for (const s of genericScenes) {
    const r = detectGenericScene(s, '用AI做APP');
    say(r.generic, `抓到通用：${s.slice(0, 22)}…（命中 ${r.hits.join('、')}）`);
  }
}

console.log('[E] 有真锚点的不能误杀');
{
  const specificScenes = [
    ['巨幅银幕占满整面墙，蓝紫冷光从幕布反打，前景是座椅剪影', '《流浪地球3》同款AI视频'],
    ['会议室整面白板占据背景，板面留着擦拭痕迹，前景是长桌一角', '周报怎么写'],
    ['六台设备在深色台面上一字排开，屏幕一律暗着只留边缘冷光', 'AI工具'],
  ];
  for (const [s, t] of specificScenes) {
    const r = detectGenericScene(s, t);
    say(!r.generic, `不误杀：${s.slice(0, 20)}…`);
  }
}

console.log('[F] 兜底描述全部要具体（不能自己就是污染源）');
{
  // 原来 11 条兜底里 8 条是「桌面+笔记本+咖啡+笔」，
  // AI 推断一失败就落回同一套通用场景 —— 兜底本身是污染源。
  const keys = ['副业', '早起', 'AI', '学习', '健身', '育儿', '美食', '旅行', '职场', '情绪', '理财', 'NAS', '视频', 'xyz'];
  for (const k of keys) {
    const s = guessScene(k);
    const g = detectGenericScene(s, k);
    say(!g.generic, `兜底「${k}」具体（${s.slice(0, 20)}…）`);
  }
}

console.log('[G] 零文字铁律：描述里不许有「屏幕内容/带字的纸」');
{
  const bad = '手机模拟器放在木桌中央，屏幕泛冷光，周围围着五张印有代码行的纸张，侧光斜射';
  const cleaned = cleanScene(bad, '用AI做APP');
  say(!/印有|代码行|纸张/.test(cleaned), `「印有代码行的纸张」被清掉 → ${cleaned}`);
  say(cleaned.length > 0, '清洗后仍有内容（不整条丢空）');
}


console.log('[G] 灰区仲裁：只升不降守卫 + fail-open');
{
  // 正则强信号不接受升级
  const dNum = pickCoverTemplate({ title: '5个工具实测对比' });
  say(applyArbitration(dNum, 'emotion') === dNum, '数字型不接受 AI 升级（正则强信号优先）');
  // statement 可被升级
  const dSt = pickCoverTemplate({ title: '特别简单的一套流程' });
  say(dSt.template.id === 'statement', '零命中 → statement 兜底');
  const up = applyArbitration(dSt, 'scene');
  say(up.template.id === 'scene', 'statement → scene 升级生效');
  say(dSt.template.id === 'statement', '原决策不被原地修改');
  // 非法/空仲裁忽略
  say(applyArbitration(dSt, 'number') === dSt, '非法升级方向忽略');
  say(applyArbitration(dSt, '') === dSt, '空仲裁忽略');
  say(applyArbitration(dSt, '不存在的模板') === dSt, '未知模板值忽略');
  // fail-open：AI 抛错返回空对象
  const r = await arbitrateStatement({ text: async () => { throw new Error('挂了'); } }, [
    { contentId: 'x', title: 't', body: 'b' },
  ]);
  say(Object.keys(r).length === 0, 'AI 挂了 → 返回空（fail-open）');
  // 返回不合规范（非 JSON）也 fail-open
  const r2 = await arbitrateStatement({ text: async () => '我觉得都挺好的' }, [
    { contentId: 'x', title: 't', body: 'b' },
  ]);
  say(Object.keys(r2).length === 0, 'AI 返回非 JSON → 空（fail-open）');
}

console.log(`\n结论: ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
