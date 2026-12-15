/**
 * 标题角度库（2026-12-14）
 *
 * 解决什么问题：
 *   原来账号风格配置里只有一条 title_patterns：「具体数字 + 明确收益 + 轻微反差」。
 *   实测结果——所有标题都是同一个模子，读起来像一个人只穿一套衣服。
 *
 * 参考 zhouwei713/title-matrix（13 角度库）与 cn-ads-skills/headline-matrix（7 类标题型），
 * 提炼成 8 个**能程序化识别**的角度。为什么要能识别：光给提示词不行，
 * 模型会连出 3 条同角度的；必须能在生成后校验「这批标题有没有换角度」。
 *
 * 角度不是越花越好。每个角度都有它适用的内容形态，硬套会别扭：
 *   好奇缺口 → 有反直觉结论时
 *   反差     → 有前后对比/预期违背时
 *   交付物   → 真给了模板/清单/可复制的东西
 *   读者原话 → 有真实的用户困惑可以引用
 *   负空间   → 讲「不做什么」比「做什么」更有力时
 *   身份     → 目标人群极明确时
 *   时间锚   → 事件刚发生、有「你还不知道」的价值
 *   画面动作 → 有一个能拍出来的具体动作
 */

export var ANGLES = [
  {
    id: 'curiosity',
    name: '好奇缺口',
    when: '有反直觉结论、或多数人不知道的事实',
    hint: '说一半留一半，让人想点开看另一半',
    example: '那个我用了三年的入口，原来一直有快捷键',
    detect: /原来|居然|竟然|一直|才发现|直到|没人告诉/,
  },
  {
    id: 'contrast',
    name: '反差',
    when: '有前后对比、预期违背、认知翻转',
    hint: '把「以为的」和「实际的」放在一起',
    example: '看着最笨的方法，反而最先跑通',
    detect: /反而|其实|却|不是.{0,10}是|看着.{0,8}实际|以为.{0,10}结果/,
  },
  {
    id: 'deliverable',
    name: '交付物',
    when: '真给了模板 / 清单 / 可复制的流程',
    hint: '直接说读者能拿走什么',
    // ⚠️ 收紧（2026-12-14）：原来含「流程」「步骤」就判交付物，把「我把流程压进快捷键」
    //    这种真动作也吃掉了。交付物的本质是「读者能直接拿走」，所以必须是
    //    模板/清单/表格/提示词/照做/抄 这类**可拿走的东西**，不是过程本身。
    detect: /模板|清单|表格|提示词|可直接|照做|抄|拿去用|打包|全套|工具包/,
    example: '5个提示词模板，直接复制就能用',
  },
  {
    id: 'readervoice',
    name: '读者原话',
    when: '有真实的用户困惑、常见提问',
    hint: '用读者自己的说法开头',
    example: '总有人问我：为什么你的图不出错字',
    detect: /有人问|总有人|经常被问|你是不是也|很多人都/,
  },
  {
    id: 'negspace',
    name: '负空间',
    when: '讲「不做什么」比「做什么」更有价值',
    hint: '先否掉一堆常见做法，再说自己的',
    example: '这3件事我一件都没做，反而快了一倍',
    // ⚠️ 2026-12-14 审核修正：原来含单字「别」，把「别人/特别/区别/告别」全误判成负空间
    //    （「别人不知道的3个入口」是好奇缺口，「区别只有一个」是反差）。
    //    负空间的「别」必须是**否定指令**形态：别再/别用/别做/别信…，后面紧跟动词。
    detect: /不要|不用|没必要|删掉|砍掉|不做|没做|一件都没|都没碰|别再|别用|别做|别信|别乱|别傻|别被|别硬/,
  },
  {
    id: 'identity',
    name: '身份',
    when: '目标人群非常明确（职业/阶段/处境）',
    hint: '把人群写在最前面，让对的人立刻认领',
    example: '一个人做号的，这套流程能省一半时间',
    detect: /做号的|上班族|宝妈|学生|程序员|创业者|新人|一个人|副业/,
  },
  {
    id: 'timeanchor',
    name: '时间锚',
    when: '事件刚发生，有「你还不知道」的价值',
    hint: '强调刚发生，制造错过感（必须是真刚发生）',
    example: '这个功能昨天刚上线，很多人还没发现',
    detect: /刚刚|昨天|今天|这周|刚上线|最近|才发布/,
  },
  {
    id: 'action',
    name: '画面动作',
    when: '有一个能拍出来的具体动作',
    hint: '写动作不写结论，让人看见画面',
    example: '我把整个流程压进了三个快捷键',
    detect: /我把|我用了|我删了|我换掉|我压进|我拆成|我跑了|我重写/,
  },
];

/** 识别一个标题属于哪个角度（可能命中多个，按 SPECIFICITY 顺序取最具体的） */
export function detectAngle(title) {
  var t = String(title || '');
  // ⚠️ 顺序有讲究（2026-12-14 实测）：
  //    ① 第一人称动作最具体，优先（「我把流程压进快捷键」是真动作，不是交付物）
  //    ② 身份次之（「一个人做号的」是人群标签，比「流程」这种泛词更有指向）
  //    ③ 交付物要紧缩，否则「流程」「步骤」这类泛词会把别的角度全吃掉
  //    —— 实测「一个人做号的，这套流程能省一半时间」原来被判交付物，
  //       但读者一眼看到的是「一个人做号的」这个身份，不是「流程」。
  var ORDER = ['action', 'identity', 'readervoice', 'negspace', 'timeanchor',
    'curiosity', 'contrast', 'deliverable'];
  for (var i = 0; i < ORDER.length; i++) {
    var a = ANGLES.find(function (x) { return x.id === ORDER[i]; });
    if (a && a.detect.test(t)) return a.id;
  }
  return 'plain';   // 没命中任何角度 = 平铺直叙
}

/**
 * 校验一批标题的角度多样性。
 *
 * 为什么要有这条（实测问题）：
 *   同一个选题生成 3 个平台版本，模型经常给出 3 条几乎同角度的标题，
 *   等于同一个标题写三遍。角度分散才能覆盖不同人群的点击动机。
 *
 * @param {string[]} titles
 * @returns {{angles:string[], distinct:number, warn:string|null}}
 */
export function auditAngleDiversity(titles) {
  var list = (titles || []).filter(Boolean);
  if (list.length < 2) return { angles: list.map(detectAngle), distinct: list.length, warn: null };
  var angles = list.map(detectAngle);
  var distinct = new Set(angles.filter(function (a) { return a !== 'plain'; })).size;
  var warn = null;
  if (distinct <= 1 && list.length >= 2) {
    warn = '这批 ' + list.length + ' 条标题角度几乎相同（' + angles.join('/') + '），建议换角度重出';
  }
  return { angles: angles, distinct: distinct, warn: warn };
}

/**
 * 生成给提示词用的角度清单（只取跟「AI 提效」人群匹配的，不塞满 8 个）。
 * 提示词里塞太多角度会让模型乱挑，给 5 个最常用的就够。
 */
export function anglePromptList(limit) {
  var pick = ['curiosity', 'contrast', 'deliverable', 'readervoice', 'action'];
  var n = limit || pick.length;
  return ANGLES.filter(function (a) { return pick.indexOf(a.id) >= 0; })
    .slice(0, n)
    .map(function (a) { return '- ' + a.name + '：' + a.hint + '（例：' + a.example + '）'; })
    .join('\n');
}
