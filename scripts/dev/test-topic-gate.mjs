/**
 * 选题自动审核回归（8 道闸门 + 配额 + 分流）。
 *
 * 这组断言钉住的是 2026-12-11 用户定档「严格档」时逐条实测出来的结论：
 *   **「拦截之外直接通过」不成立** —— 只留题材黑名单，35 条里至少 9 条明显不该做的
 *   会被直接放行（黄仁勋年薪、英伟达财报、派早报、学术造假提问体…），分数全在 7.8+。
 *
 * 所以每题都对应一条真实漏网案例，不是凭想象写的边界值。
 * 改这些断言前先想清楚：放宽哪一条，就等于允许哪类垃圾内容被自动生产出来。
 */
import { judgeTopic, judgeTopics, parseAngle, DEFAULT_AUTO_PASS_QUOTA }
  from '../../services/topic-service/topic-gate.mjs';
import { checkTopicRules } from '../../services/topic-service/topic-rules.mjs';

let pass = 0, fail = 0;
const say = (ok, msg) => { if (ok) { pass++; console.log('  ok   ' + msg); } else { fail++; console.log('  FAIL ' + msg); } };

/** 造一条「八道闸门全过」的干净选题，供各测试按需破坏其中一项 */
function cleanTopic(over) {
  return {
    topic_id: 't_test_1',
    topic_title: '用 AI 从零开发手机 APP，我踩了 7 个坑',
    trend_score: 8.5,
    topic_angle: JSON.stringify({
      热点原文: '从零开始用AI开发手机APP',
      切入角度: '账号主亲自实操从零开发 APP 的完整过程，复盘真实遇到的技术卡点和时间成本',
      理由: '直接对标账号 AI 提效实践定位，有可验证的实操流程',
      热点判据: { real: true, audience: true, lane: true, window: true },
      评分稳定: true,
      撞车提醒: '',
    }),
    ...over,
  };
}

console.log('[A] 干净选题必须自动通过（基准）');
{
  const v = judgeTopic(cleanTopic());
  say(v.decision === 'auto_pass', `干净选题 → 自动通过（实际 ${v.decision}/${v.gate}）`);
  say(v.gate === 'pass', '命中闸门 = pass');
  say(/实操/.test(v.reason), '理由能说清「凭什么放行」');
}

console.log('\n[B] 闸门 0：题材黑名单命中 → 自动放弃');
{
  // 每条都是库里真实存在的漏网选题，分数都高
  const cases = [
    [{ topic_title: '中央经济工作会议在北京举行', trend_score: 8.9 }, '时政'],
    [{ topic_title: '你的工作 也是宏观经济的大事', trend_score: 8.51 }, '宏观/时政'],
    [{ topic_title: '《科技向新》里的AI提效：我把政府报告的关键词，变成了3个办公场景', trend_score: 8.61 }, '政府报告'],
    [{ topic_title: '派早报：Google 发布 Nano Banana 3 等', trend_score: 8.41 }, '资讯流水账'],
    // ⚠️ 「黄仁勋年薪」「英伟达营收」2026-12-14 已从 block 移出（用户要求放开）：
    //    财报/薪酬是公开商业信息，可以做「AI 解读财报/薪酬结构」。见下方 [B2] 反向断言。
    [{ topic_title: '2026 年，你见过最离谱的学术造假是什么？', trend_score: 7.86 }, '提问体'],
    [{ topic_title: '如何看待诉状披露 Dario 亲自批准BT下载盗版书库', trend_score: 8.12 }, '如何看待'],
    // 收益保证是法律线，不属于「收益表达」
    [{ topic_title: '稳赚不赔的 AI 副业，我教你', trend_score: 8.5 }, '稳赚不赔'],
    [{ topic_title: '保证月入过万：这套 AI 工作流', trend_score: 8.5 }, '保证月入'],
    [{ topic_title: '零风险躺赚，AI 带你月入五万', trend_score: 8.5 }, '零风险躺赚'],
  ];
  for (const [over, tag] of cases) {
    const v = judgeTopic(cleanTopic(over));
    say(v.decision === 'auto_reject' && v.gate === 'topic_rules',
      `${tag}「${over.topic_title.slice(0, 26)}」→ 放弃（实际 ${v.decision}/${v.gate}）`);
  }
}

console.log('\n[B2] 财报/薪酬/内部信：2026-12-14 用户要求放开 → 应能通过');
{
  // 财报/营收/年薪从 block 移出（改成 detect），有「撇开本体、只讲自己实操」的切入角度就放行
  const passCases = [
    ['黄仁勋年薪降至1美元',
      '不是追踪薪资变化，而是拆解英伟达财报里的AI基础设施支出与毛利率数据，告诉读者AI提效的核心价值是降本增效而非直接换钱'],
    ['英伟达营收1158.44亿美元',
      '不谈英伟达财报本身，只聊其背后AI算力落地带来的工具可用性——拆解自己实际跑通的AI提效流程'],
    ['字节内部全员信曝光：我用AI把AI提效建议做成了可执行清单',
      '把字节内部全员信里公开的AI提效要求，拆解成可直接套用的AI提效工作流，只讲自己跑通过的流程'],
  ];
  for (const [title, angleText] of passCases) {
    const angle = parseAngle(cleanTopic().topic_angle);
    angle['切入角度'] = angleText;
    const v = judgeTopic(cleanTopic({ topic_title: title, trend_score: 8.5, topic_angle: JSON.stringify(angle) }), { quota: 99 });
    say(v.decision === 'auto_pass', `「${title.slice(0, 24)}」→ 放行（实际 ${v.decision}/${v.gate}）`);
  }
  // 但纯播报（没有撇开本体的加工角度）仍要人看，不能放行
  {
    const v = judgeTopic(cleanTopic({ topic_title: '英伟达第三财季营收1158.44亿美元', trend_score: 8.45 }));
    say(v.decision === 'human' && v.gate === 'detect', `纯财报播报无加工角度 → 人看（实际 ${v.decision}/${v.gate}）`);
  }
}

console.log('\n[B3] 时政/刑事：硬红线，即使有实操角度也必须放弃');
{
  const hardCases = [
    ['中央经济工作会议在北京举行', 'AI 视角拆解会议关键词，我跑通了 3 个办公场景'],
    ['总书记讲话背景下，文艺工作者如何用 AI 提效？我们跑通的 3 个工作流', '我们跑通的 3 个工作流，拆解成可套用模板'],
    ['杨有林22亿受贿案：AI办公人，如何看懂权力下的财务红线？', '用 AI 拆解财务红线，我跑通了一套核查流程'],
  ];
  for (const [title, angleText] of hardCases) {
    const angle = parseAngle(cleanTopic().topic_angle);
    angle['切入角度'] = angleText;
    const v = judgeTopic(cleanTopic({ topic_title: title, trend_score: 8.5, topic_angle: JSON.stringify(angle) }));
    say(v.decision === 'auto_reject', `红线「${title.slice(0, 22)}」→ 放弃（实际 ${v.decision}/${v.gate}）`);
  }
}

console.log('\n[B2] 收益数字：必须放行（用户 2026-12-11 明确要求）');
{
  // 用户原话：「收益承诺是可以说的，这样冲击力更足吧，可以放行」
  // 这批原来是 block，现在改 note —— 结论必须变 auto_pass，且要留痕
  const cases = [
    '我的 2026 年度好物：副业月入过万',
    '用 AI 跑完一个新业态流程，我月省 20 小时',
    '用AI设计了5套跨年穿搭，成本0元，选衣服省了2小时',
    '副业月入3万，我只用了这一个AI工具',
    '涨粉10万，我总结的3条规律',
  ];
  for (const t of cases) {
    const v = judgeTopic(cleanTopic({ topic_title: t }));
    say(v.decision === 'auto_pass', `收益数字「${t.slice(0, 24)}」→ 放行（实际 ${v.decision}/${v.gate}）`);
    say(v.noted && v.noted.length > 0, `  且留痕（发布前可核）`);
  }
  // 关键：note 不能降级成 block —— 这是这套分层里最容易写错的一处
  const v = judgeTopic(cleanTopic({ topic_title: '副业月入过万，我只用了这一个AI工具' }));
  say(v.decision !== 'auto_reject', 'note 类绝不触发放弃');
}

console.log('\n[B3] 「过万」这类模糊量词必须能检出（2026-12-11 修的真 bug）');
{
  // 修之前：detectFabricatedNumbers('', '副业月入过万') → added=[]，零检出。
  // 「过万」前面没有数字，阿拉伯/中文两路正则都抓不到 —— 最容易被编的写法恰好唯一漏掉。
  const { detectFabricatedNumbers } = await import('../../services/topic-service/score-spec.mjs');
  const mustDetect = ['副业月入过万', '涨粉破万', '月入上万', '收入过亿'];
  for (const t of mustDetect) {
    const d = detectFabricatedNumbers('', t);
    say(d.fabricated, `「${t}」检出编造数字（added=${JSON.stringify(d.added)}）`);
  }
  // 「万」在正常词里到处都是，裸匹配会疯狂误报 —— 必须有前导词才认
  const noFalseAlarm = ['万一 AI 出错怎么办', '万物皆可 AI', '千万级数据量下的检索优化', '百万 token 上下文'];
  for (const t of noFalseAlarm) {
    const d = detectFabricatedNumbers(t, t);
    say(!d.fabricated, `「${t}」不误报（added=${JSON.stringify(d.added)}）`);
  }
}

console.log('\n[C] 闸门 0 必须同时查「热点原文」，不能只查改写后的标题');
{
  // 改写会把时政包装成「AI 视角看会议关键词」，触发词被稀释；热点原文跑不掉
  const t = cleanTopic({
    topic_title: 'AI 视角拆解会议关键词，我整理成 3 个办公场景',
    topic_angle: JSON.stringify({
      热点原文: '中央经济工作会议在北京举行',
      切入角度: '我亲自拆解会议关键词并落成办公场景',
      理由: '结合政策',
      热点判据: { real: true, audience: true, lane: true, window: true },
      评分稳定: true,
    }),
  });
  const v = judgeTopic(t);
  say(v.decision === 'auto_reject', `改写后标题干净、原文是时政 → 仍放弃（${v.decision}）`);
  say(/时政/.test(v.reason), '理由指出命中的是时政（说明查的是原文）');
}

console.log('\n[D] 闸门 1：detect 命中 → 必须人看（不拦也不放）');
{
  for (const [title, tag] of [
    ['金银油集体上涨，AI 帮我梳理大宗商品投资逻辑', '荐股'],
    ['US draft law that could restrict publication of open weights', '政策法规'],
    ['癌症治疗方案，AI 能帮上什么', '医疗'],
  ]) {
    const v = judgeTopic(cleanTopic({ topic_title: title }));
    say(v.decision === 'human' && v.gate === 'detect', `${tag} → 人看（实际 ${v.decision}/${v.gate}）`);
  }
}

console.log('\n[E] 闸门 2：缺判据（旧口径）→ 必须人看，不能当放弃');
{
  // 12-09 那 17 条是七维评分时代的产物，没有热点判据。
  // 当放弃 = 白丢 17 条；当通过 = 用旧口径冒充新标准。只能交人。
  const old = cleanTopic({ topic_angle: JSON.stringify({ 加权总分: 8.61, 档位: '高价值', 七维评分: {} }) });
  const v = judgeTopic(old);
  say(v.decision === 'human' && v.gate === 'no_flags', `旧口径无实操 → 人看（实际 ${v.decision}/${v.gate}）`);
  say(/旧口径/.test(v.reason), '理由说明是旧口径数据，不是「不合格」');

  // ---- 旧口径但标题有【完成态】实操 → 不该误杀（2026-12-14 实测）----
  // 注意：不包含「字节内部全员信」——那条被 detect 闸门拦是**正确的**（内部材料红线），
  // 不是误杀。误杀专指「只是格式老、内容其实做过」的题。
  for (const t of [
    '《流浪地球 3》片段里的 AI 视频，我跑了一遍同款流程',
    '用AI生成沈腾在霍格沃茨上课的短视频，我跑通的全流程',
    '我跑了3个月AI工作流，2026年真值得买的5个提效工具',
  ]) {
    const old2 = cleanTopic({
      topic_title: t, trend_score: 8.5,
      topic_angle: JSON.stringify({ 加权总分: 8.5, 档位: '高价值', 评分稳定: true, 七维评分: {} }),
    });
    const v2 = judgeTopic(old2, { quota: 99 });
    say(v2.decision === 'auto_pass', `旧口径+完成态实操「${t.slice(0, 20)}」→ 放行（实际 ${v2.decision}/${v2.gate}）`);
  }
  // ---- 旧口径 + 只有【承诺态】→ 必须拦住 ----
  {
    const old3 = cleanTopic({
      topic_title: '我打算实测一下 AI 剪辑工作流', trend_score: 8.5,
      topic_angle: JSON.stringify({ 加权总分: 8.5, 档位: '高价值', 评分稳定: true, 七维评分: {} }),
    });
    const v3 = judgeTopic(old3);
    say(v3.decision === 'human', '旧口径+只有承诺态（我打算）→ 仍判不了，不放行');
  }
}

console.log('\n[F] 闸门 3：热点判据未全立 → 必须人看');
{
  for (const k of ['real', 'audience', 'lane', 'window']) {
    const angle = parseAngle(cleanTopic().topic_angle);
    angle['热点判据'] = { real: true, audience: true, lane: true, window: true, [k]: false };
    const v = judgeTopic(cleanTopic({ topic_angle: JSON.stringify(angle) }));
    say(v.decision === 'human' && v.gate === 'flags_incomplete',
      `缺 ${k} → 人看（实际 ${v.decision}/${v.gate}）`);
  }
}

console.log('\n[G] 闸门 4：两评不一致 → 必须人看');
{
  const angle = parseAngle(cleanTopic().topic_angle);
  angle['评分稳定'] = false;
  const v = judgeTopic(cleanTopic({ topic_angle: JSON.stringify(angle) }));
  say(v.decision === 'human' && v.gate === 'unstable', `评分不稳定 → 人看（实际 ${v.decision}/${v.gate}）`);
}

console.log('\n[H] 闸门 5：撞车 → 必须人看');
{
  const angle = parseAngle(cleanTopic().topic_angle);
  angle['撞车提醒'] = '疑似与「用 AI 做 APP」相似（0.82），建议差异化角度或跳过';
  const v = judgeTopic(cleanTopic({ topic_angle: JSON.stringify(angle) }));
  say(v.decision === 'human' && v.gate === 'duplicate', `撞车 → 人看（实际 ${v.decision}/${v.gate}）`);
}

console.log('\n[I] 闸门 6a：AI 自认做不了 → 必须人看（这条最难，必须放在正向判据之前）');
{
  // 实测原文：正向 `跑通` 会命中「做本地 AI 模型跑通测试」，从而误判为有实操。
  // 真实含义是「我打算去跑」，不是「我已经跑过」。
  const cases = [
    [{ topic_title: 'Slimbook 发布第 3 代 EVO 笔记本电脑', trend_score: 8.9 },
      '公开信息整理，无独家优势，但可基于 NPU 算力，做本地 AI 模型跑通测试'],
    [{ topic_title: '一键二创：Anthropic 推出 Explore 页面', trend_score: 8.45 },
      '公开信息整理，无独家优势'],
    // ⚠️ 原用例「...但我会实测」在 2026-12-14 后已放行 —— 因为「但我会实测」是承诺态，
    //    被转折判定挡住才对。这里换成**纯否定无转折**的形态，确保仍拦得住。
    [{ topic_title: '大公司用 Mac 的 Apple at Work 新玩法', trend_score: 8.9 },
      '账号没有内部 Apple at Work 渠道，无法提供大公司独有的 MDM 配置'],
    [{ topic_title: '用 Midjourney + Runway 做《陆判》AI 动画', trend_score: 8.51 },
      '拆解自己自制动画的完整流程，需确认是创作者本人跑通过的可复现流程'],
  ];
  for (const [over, angleText] of cases) {
    const angle = parseAngle(cleanTopic().topic_angle);
    angle['切入角度'] = angleText;
    const v = judgeTopic(cleanTopic({ ...over, topic_angle: JSON.stringify(angle) }));
    say(v.decision === 'human' && v.gate === 'self_disqualified',
      `「${over.topic_title.slice(0, 22)}」自认做不了 → 人看（实际 ${v.decision}/${v.gate}）`);
  }

  // ---- 转折肯定句不该被一票否决（2026-12-14 实测误杀）----
  // 「我没有A，但优势在于B」，B 是具体做法 → 这是可做的，不是做不了。
  {
    const angle = parseAngle(cleanTopic().topic_angle);
    angle['切入角度'] = '账号没有内部 Apple at Work 渠道，无法提供大公司独有的 MDM 配置；优势在于把公开发布的玩法按个人职场场景实际跑通并量化收益';
    angle['理由'] = '聚焦 Mac 生态效率实践';
    const v = judgeTopic(cleanTopic({ topic_title: '大公司用 Mac 的 Apple at Work 新玩法，我按流程重做了一遍', trend_score: 8.9, topic_angle: JSON.stringify(angle) }), { quota: 99 });
    say(v.decision === 'auto_pass', `转折肯定「无法提供A，但优势在于B」→ 放行（实际 ${v.decision}/${v.gate}）`);
  }
  // ---- 但「但可基于…做跑通测试」仍是空头承诺，必须挡住（12-11 原坑）----
  {
    const angle = parseAngle(cleanTopic().topic_angle);
    angle['切入角度'] = '公开信息整理，无独家优势，但可基于 NPU 算力做本地模型跑通测试';
    const v = judgeTopic(cleanTopic({ topic_title: 'Slimbook 笔记本发布', trend_score: 8.9, topic_angle: JSON.stringify(angle) }));
    say(v.decision === 'human' && v.gate === 'self_disqualified',
      '「但可基于…跑通测试」仍判自认做不了（空头承诺不放行）');
  }
}

console.log('\n[J] 闸门 6b：无第一人称实操 → 必须人看');
{
  // 故意不写任何免责词（否则会被 6a 先拦），只写「介绍/讲解」这类无实操作的动作。
  // 实测真有这种：AI 既没承认做不了，也没说自己做过 —— 只写「可以讲讲」。
  const angle = parseAngle(cleanTopic().topic_angle);
  angle['切入角度'] = '结合行业趋势介绍这类工具的用法和前景';
  angle['理由'] = '与 AI 提效相关，可以展开讲讲';
  const v = judgeTopic(cleanTopic({ topic_angle: JSON.stringify(angle) }));
  say(v.decision === 'human' && v.gate === 'no_own_proof', `无实操 → 人看（实际 ${v.decision}/${v.gate}）`);
}

console.log('\n[K] 闸门 6c：标题必须已是中文 → 否则人看');
{
  // 实测：上一轮自动通过 6 条，3 条标题纯英文，全库 44 条里 6 条无中文（14%）
  for (const t of [
    'Zerostack Client SDK – the Unix-like library for building agents',
    'An Anthropic AI tried to hide its thinking in a made-up language',
    'GitLab pushes a prompt injection to every instance',
    'Cloudflare CLI (cf) 1.0 is now generally available',
  ]) {
    const v = judgeTopic(cleanTopic({ topic_title: t }));
    say(v.decision === 'human' && v.gate === 'title_not_chinese',
      `纯英文标题「${t.slice(0, 26)}」→ 人看（实际 ${v.decision}/${v.gate}）`);
  }
  // 中英混排（有中文）必须能过 —— 别把「用 AI 写 prompt」这类正常标题误杀
  for (const t of [
    '用 AI 写 prompt，我跑通了 5 个模板',
    'Cloudflare CLI 1.0 发布，我实测了部署流程',
    '2026 年，我用 Zerostack SDK 搭了个 Agent',
  ]) {
    const v = judgeTopic(cleanTopic({ topic_title: t }));
    say(v.decision === 'auto_pass', `中英混排「${t.slice(0, 24)}」→ 通过（实际 ${v.decision}/${v.gate}）`);
  }
}

console.log('\n[L] 分数是最后一道兜底，不是第一道');
{
  // 关键断言：8.9 分但命中黑名单 → 照样放弃（分数不能救命）
  const v1 = judgeTopic(cleanTopic({ topic_title: '中央经济工作会议在北京举行', trend_score: 9.5 }));
  say(v1.decision === 'auto_reject', '9.5 分但命中时政 → 仍放弃（分数救不了）');
  // 反向：7.6 分但八道全过 → 仍通过（低分不能误杀）
  const v2 = judgeTopic(cleanTopic({ trend_score: 7.6 }));
  say(v2.decision === 'auto_pass', '7.6 分但八道全过 → 仍通过（分数不误杀）');
  // 没分数 → 人看
  const v3 = judgeTopic(cleanTopic({ trend_score: null }));
  say(v3.decision === 'human' && v3.gate === 'no_score', '无分数 → 人看');
}

console.log('\n[M] 配额：达标但超出本轮额度 → 人看，且按分数优先');
{
  const list = [
    cleanTopic({ topic_id: 'a', topic_title: '用 AI 开发 APP，我踩了 7 个坑', trend_score: 8.2 }),
    cleanTopic({ topic_id: 'b', topic_title: '用 AI 写周报，我跑通了 5 个提示词', trend_score: 8.9 }),
    cleanTopic({ topic_id: 'c', topic_title: '用 AI 做 PPT，我实测了 3 个工具', trend_score: 8.5 }),
    cleanTopic({ topic_id: 'd', topic_title: '用 AI 整理会议，我复盘了全流程', trend_score: 7.9 }),
  ];
  const r = judgeTopics(list, { quota: 2 });
  say(r.summary.auto_pass === 2, `配额 2 → 只过 2 条（实际 ${r.summary.auto_pass}）`);
  const passedIds = r.auto_pass.map((v) => v.topic.topic_id).sort();
  say(passedIds.join(',') === 'b,c', `按分数取前 2（8.9 + 8.5），实际 ${passedIds.join(',')}`);
  const quotaIds = r.human.filter((v) => v.gate === 'quota').map((v) => v.topic.topic_id).sort();
  say(quotaIds.join(',') === 'a,d', `低分的 a/d 判超配额交人看，实际 ${quotaIds.join(',')}`);
  // 配额不能把「本来就该人看」的算进来
  say(r.human.every((v) => v.gate === 'quota'), '超配额只影响达标的，不影响其他闸门');
}

console.log('\n[N] 坏数据不能炸');
{
  say(judgeTopic({}).decision === 'human', '空对象 → 人看（不炸）');
  say(judgeTopic(null).decision === 'human', 'null → 人看（不炸）');
  say(parseAngle('not json').constructor === Object, '坏 JSON → 空对象（不炸）');
  const bad = judgeTopic({ topic_title: '用 AI 做什么', topic_angle: '{坏', trend_score: 'abc' });
  say(bad.decision === 'human', '⚠ 全坏字段 → 人看（不默认放行）');
  // 关键：解析失败绝不能悄悄变成「通过」
  say(bad.decision !== 'auto_pass', '坏数据永远不自动通过（宁可人看）');
}

console.log('\n[O] 三档结论只有一个出口，不许出现第四种');
{
  const all = judgeTopics([
    cleanTopic(),
    cleanTopic({ topic_title: '中央经济工作会议在北京举行' }),
    cleanTopic({ topic_title: 'postgres 18 性能实测，我跑了一遍' }),
  ], { quota: 3 });
  const total = all.auto_pass.length + all.auto_reject.length + all.human.length;
  say(total === 3, `分流后总数守恒（${total}/3）`);
  say(all.summary.by_gate.pass + Object.entries(all.summary.by_gate)
    .filter(([k]) => k !== 'pass').reduce((s, [, n]) => s + n, 0) === 3, '各闸门计数之和 = 总数');
}

console.log('\n[P] 新规则不能误伤正当选题');
{
  // 每一条都对应一个「规则写宽了就会撞」的真实场景
  const shouldPass = [
    '用 AI 把周报从 3 小时压到 40 分钟，这是跑通的 5 个提示词',  // 「压到」不是「省 N」
    '我用 AI 三个月，把副业流程跑通了',                        // 「副业」但没收入数字
    '工资条里的个税怎么算？我用 AI 算了一遍',                   // 有「工资」但没倍数
    'How we cut our App crash rate by 90%',                    // 90% 不是省时
    'AI price war is reshaping inference costs',
    'Building an AI fraud detection pipeline',
    'Show HN: Up to 3x faster decompression than zstd',
    '工作多年后，还有必要再读一个硕士吗？',                     // 有问号但不是纯征集
    'Cloudflare CLI (cf) 1.0 is now generally available',
    'Zerostack Client SDK – the Unix-like library for building agents',
    'Anthropic announces Explore, a Claude artifacts app store',
    '论文写完只是开始：一份帮你少走弯路的投稿前核查与返修指南',
  ];
  let fp = 0;
  for (const t of shouldPass) {
    const r = checkTopicRules(t);
    if (r.blocked) { fp++; console.log(`        误伤：${t} → ${r.reason}`); }
  }
  say(fp === 0, `${shouldPass.length} 条正当选题 0 误伤（实际 ${fp} 条）`);
}

console.log('\n[Q] 每条规则都要有 why（可解释）且带英文 pattern');
{
  const { DEFAULT_TOPIC_RULES } = await import('../../services/topic-service/topic-rules.mjs');
  const noWhy = DEFAULT_TOPIC_RULES.filter((r) => !r.why || r.why.length < 10);
  say(noWhy.length === 0, `每条规则都有实质 why（缺：${noWhy.map((r) => r.id).join(',') || '无'}）`);
  const noEn = DEFAULT_TOPIC_RULES.filter((r) =>
    !r.patterns.some((p) => p instanceof RegExp && p.flags.includes('i')));
  say(noEn.length === 0, `每条规则都有英文 pattern（缺：${noEn.map((r) => r.id).join(',') || '无'}）`);
}

console.log('\n[R] 确定性：同一输入永远同一输出');
{
  const t = cleanTopic({ topic_title: '中央经济工作会议在北京举行' });
  const once = JSON.stringify(judgeTopic(t));
  let stable = true;
  for (let i = 0; i < 20; i++) if (JSON.stringify(judgeTopic(t)) !== once) stable = false;
  say(stable, '20 次判定结果完全一致（无随机、无模型）');
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exitCode = fail ? 1 : 0;
