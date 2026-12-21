/**
 * AI 自动审核：决定一条选题是「自动通过」「自动放弃」还是「必须人看」。
 *
 * 背景（2026-12-11 用户定档：严格档）：
 *   原来人审是唯一闸门，结果 167 条选题全卡在「待拍板」（旧称「待决策」，表里没有这个值），一条都没过 ——
 *   不是人不愿意审，是逐条看 38 条以上谁都不干。自动化在这里断了。
 *
 *   用户问的原话是「拦截的放弃，其余的有没有标准，符合标准的通过，还是直接通过」。
 *   这问的是两件事：**有没有标准**，以及**标准之外要不要兜底**。
 *
 * 为什么不能「拦截之外直接通过」（实测反证，这是本文件存在的全部理由）：
 *   拿库里 38 条待拍板（旧称「待决策」）真跑一遍，只保留现有题材黑名单，其余 35 条直接放行，
 *   里面躺着这些：
 *     8.90 黄仁勋年薪降至1美元              薪资八卦，无可复用操作
 *     8.90 Slimbook 发布第 3 代 EVO 笔记本    硬件发布，手上没这台机器
 *     8.90 大公司怎么用 Mac（Apple at Work）  AI 自己写「账号没有内部渠道」
 *     8.45 英伟达第三财季营收1158.44亿美元    财报数字，必然滑向投资视角
 *     8.41 派早报：Google 发布 Nano Banana 3  资讯流水账
 *     7.86 2026 年，你见过最离谱的学术造假    知乎提问，原贴没答案
 *   分数全在 7.8 以上，最高 8.9 —— **任何单一分数门槛都会放它们过去**。
 *   这是第二次实测同一结论（第一次是 8.90 的「中央经济工作会议在北京举行」）。
 *
 * 设计原则：确定性优先（AWS Bedrock 护栏规范）
 *   「越能确定表达的规则，越应该优先用确定性代码」
 *   「推荐顺序：确定性校验 → 分类器 → LLM 语义评审 → 人工审批」
 *
 *   本文件全部 8 道闸门里，**前 8 道一道模型都不调**。理由不是省钱，是**可解释**：
 *   自动通过意味着内容会被真的生产出来、真的推到发布页。这个决定必须能一句话说清
 *   「为什么放行」，且同一输入永远同一输出。模型给的「可做度 1.0」做不到这一点 ——
 *   实测它会一边给 8.2 分一边在理由里写「不涉及收益承诺」，而标题就明写着「月入过万」。
 *
 * 三档结论的不对称代价（决定了默认值往哪边偏）：
 *   误放行  = 一条垃圾内容被生产出来，占掉发布配额，人还得在发布页否决 → 看得见，烦
 *   误拦截  = 一条好选题没人看见，永久躺在库里                             → 看不见，亏
 *   所以**拦截要保守**（只拦确定性规则能证明的），**放行要严格**（必须逐条自证）。
 *   落在中间的统统给「必须人看」—— 这是这套设计里唯一安全的方向。
 */

import { checkTopicRules } from './topic-rules.mjs';

/** 热点判据的四个键，顺序与 HOTSPOT_SIGNALS 保持一致 */
var HOTSPOT_KEYS = ['real', 'audience', 'lane', 'window'];

/**
 * 「独家自证」：切入角度/理由里必须出现第一人称实操。
 *
 * 这是第 8 道闸门，也是这套标准里唯一不是「否决式」的闸门 ——
 * 前面七道全在回答「这件事能不能做」，而「能不能做」和「该不该由我们做」是两个问题。
 *
 * 实测这道闸门立刻筛掉 8 条（全部 7.8~8.9 分）：
 *   · 大公司用 Mac（Apple at Work）  —— AI 原话「账号没有内部 Apple at Work 渠道，无法提供」
 *   · Slimbook EVO 3 代笔记本        —— AI 原话「公开信息整理，无独家优势」
 *   · 一键二创 Anthropic Explore     —— AI 原话「公开信息整理，无独家优势」
 *   · 用 Midjourney 做《陆判》动画    —— AI 原话「需确认是创作者本人跑通过的可复现流程」
 *   · LibGen 诉状披露                —— AI 原话「公开信息整理，无独家优势」
 * 共同点：AI 在「切入角度」里**自己承认做不了**，但仍然给了 8.5+ 的分。
 * 模型的自评分和它的自知之明是两套东西 —— 所以要把它的自知之明当判据，把分数当噪声。
 *
 * ⚠️ 正向判据为什么不用「检查有没有『公开信息整理』这类词」的反向写法：
 *    反向写会漏掉「AI 没写免责声明但也没有实操」的情况（实测就有：
 *    黄仁勋年薪、Anthropic announces Explore 两条都没写免责，也同样没有实操）。
 *    正向要求「必须出现我亲自/实测/跑通」才是穷尽的 —— 因为**没写就是没做**。
 */
var OWN_HANDS_ON = /(我|账号主|本人|笔者).{0,10}(亲自|亲手|实测|亲测|跑通|跑过|试了|用了|做了|踩坑|踩过|复盘|拆解|重做|动手|上手|测了)|(亲手|实测|亲测|跑通了?|跑过)/;

/**
 * 【完成态】第一人称实操 —— 与 OWN_HANDS_ON 的区别在于「已经做完」而非「打算做」。
 *
 * 为什么要单独一个更严的表（2026-12-14）：
 *   闸门2 要判断「旧格式的题到底做没做过」。只有完成态能当证据；
 *   承诺态（我会去跑 / 打算实测 / 可基于X做跑通测试）是空头支票，
 *   12-11 就是被「但可基于 NPU 算力做跑通测试」骗过，把没做过的题放行了。
 *
 * 必须写成「动词 + 了/过/通」这类已完成的形态：
 *   我跑通了 / 我跑了一遍 / 我复盘了三遍 / 我重做了一遍 / 我实测了 / 我试过了
 * 不匹配：
 *   我会跑 / 我打算实测 / 我可以做 / 我准备复盘
 */
// 完成态实操 = 【第一人称】+【已完成动作】必须同时出现。
//
// 为什么不用「实测记录」这种泛词（2026-12-14 试过，立刻翻车）：
//   「某公司发布新品实测记录」会被放行——实测是那家公司做的，不是我们。
//   没有第一人称的「实测」只能算题材，不能算我们的证据。
//
// 覆盖的真实标题（都来自库里）：
//   我跑通了 / 我跑了一遍 / 我跑了3个月 / 我跑了10个工具 / 我复盘了三遍
//   我花了2小时写完 / 我用AI算了算 / 我实测了 / 亲自跑通
// 故意不覆盖（没有第一人称 → 交人看或放弃，宁少不放）：
//   航展现场 AI 视频生成实测 / 某公司发布新品实测记录
var DONE_PROOF = new RegExp([
  '我(?:亲自|已经|真的)?(?:用|拿|把)?[^。，；]{0,6}?',
  '(?:跑通了?|跑了一遍|跑过|跑了\\s*\\d+',
  '|实测了|实测过|复盘了|复盘过|复盘了[一二三四五1-9两]遍|重做了?一遍|重做过',
  '|做完了|做过了|试过了|上手了|花了\\s*\\d+\\s*[个小]?\\s*[时天]|算了算|踩过.{0,4}个?坑)',
  '|(?:亲自|亲手)(?:跑通|实测|复盘|重做)',
].join(''));

/**
 * 「AI 自己承认做不了」：反向判据，与上面的正向判据是**并列的两道**，不是二选一。
 *
 * 为什么正向判据不够（2026-12-11 实测抓到的漏网，这是本文件里最难发现的一个）：
 *   Slimbook EVO 3 代那条的切入角度原文是：
 *     「公开信息整理，无独家优势，但可基于 AMD 锐龙 AI 9 HX 470 的 NPU 算力，做本地 AI 模型跑通测试」
 *   正向正则 `跑通` 命中 → 判为「有独家自证」→ 自动通过。
 *   但这条的真实含义是「**我打算去跑**」，不是「**我已经跑过**」——
 *   一个「但可…」把开场就承认的「无独家优势」翻成了看似有实操。
 *
 *   这就是**弱否定无效**在判据上的表现：AI 写「无独家优势」是真的，
 *   但后面补一个意向句，正向关键词就把它盖住了。
 *   光靠「有没有出现动作词」判不出「动作是否已经发生」——
 *   所以必须让反向声明**一票否决**，不管后面写了什么。
 *
 * 为什么两条都要留，不能只留反向：
 *   只留反向会漏「AI 没写免责声明、也没有实操」的题（实测真有：
 *   「黄仁勋年薪降至1美元」「Anthropic announces Explore」两条都没写免责）。
 *   正向负责「必须有」，反向负责「有也不算」。
 */
// ⚠️ 2026-12-14 修正：「前提是」「公开信息整理」两个词太宽，会误伤有实操的题。
//    实测「Artex：我用 AI 自动化渗透测试，一个周末跑完」里出现「前提是」就被判自认做不了；
//    「Anthropic claims…」里出现「公开信息整理」也被拦，但正文明确有实测。
//    弱否定无效的又一变体：不能只靠一个词一票否决。
//    改法：这两个词必须与否定语义同现才算（「只是公开信息整理」「前提是拿不到数据」），
//    单独出现「前提是 X」「公开信息整理，但我实测了」都不算自认做不了。
var SELF_DISQUALIFY = /无独家优势|没有.{0,8}渠道|无法提供|无法获取|不站队|需确认是|待实际测试|尚未(测试|跑通|验证)|(?:只是|仅为|仅是)(?:公开信息整理|公开信息)|(?:前提是)[^。]{0,20}(?:拿不到|无法|没有|需确认)/;

/**
 * 单轮自动通过的配额。
 *
 * 为什么必须有（不是因为标准不够严，而是因为标准永远不可能严到 100%）：
 *   一次评 30 条，理论上可能 30 条全过；但一天发不了 3 条。
 *   配额把「过关」变成「过关 + 按分排序取前 N」，
 *   于是即使标准有漏，实际产出量也是有界的、可预期的。
 *   这是兜底层，不是主要手段 —— 主要手段仍是那 8 道闸门。
 */
var DEFAULT_AUTO_PASS_QUOTA = 3;

/**
 * 判定一条已有选题。
 *
 * @param {object} topic 飞书 topics 表的一条记录（已解码）
 * @param {object} [opts] { quota, autoPassUsed }
 * @returns {{
 *   decision: 'auto_pass'|'auto_reject'|'human',
 *   gate: string,        // 命中的闸门 id，给日志和飞书备注用
 *   reason: string,      // 一句话人话理由
 *   score: number,
 * }}
 */
export function judgeTopic(topic, opts) {
  var o = opts || {};
  var t = topic || {};
  var one = function (v) { return Array.isArray(v) ? v[0] : v; };
  var title = String(t.topic_title || '');
  var angle = parseAngle(t.topic_angle);
  var score = Number(t.trend_score);

  // ===== 闸门 0：题材黑名单（确定性，命中即放弃）=====
  //
  // 两条标题都要过：改写后的标题 和 热点原文。
  // 只看改写后的会漏 —— 改写会把「中央经济工作会议在北京举行」包装成
  // 「AI 视角看会议关键词」，触发词被稀释掉；而热点原文是事实本体，跑不掉。
  var rawTitle = String(angle['热点原文'] || '');
  var r1 = checkTopicRules(title);
  var r2 = rawTitle ? checkTopicRules(rawTitle) : { blocked: false, matched: [], detected: [], noted: [] };
  var blockHit = r1.matched.concat(r2.matched).filter(function (v, i, a) {
    return a.findIndex(function (x) { return x.id === v.id; }) === i;
  });
  if (blockHit.length) {
    return {
      decision: 'auto_reject',
      gate: 'topic_rules',
      reason: '题材禁区：' + blockHit.map(function (m) { return m.label; }).join('、')
        + (blockHit[0].why ? '（' + blockHit[0].why + '）' : ''),
      score: score,
    };
  }

  // note 类：只留痕，**不影响结论**（2026-12-11 用户明确要求放开收益数字）。
  // 放在这里算好，最后随 auto_pass 一起返回 —— 不参与任何 return 分支。
  // 为什么不是 detect：detect 会打断自动通过，而收益数字本身不该挡题。
  // 为什么不是彻底删掉：发布前要核对正文有没有对应的真实依据，留一笔线索。
  var noted = r1.noted.concat(r2.noted).filter(function (v, i, a) {
    return a.findIndex(function (x) { return x.id === v.id; }) === i;
  });

  // ===== 闸门 1：detect 类命中（医疗/荐股/政策/财报）=====
  //
  // 这几类不是天生有害，所以不拦；但最容易写成越界内容。
  //
  // ⚠️ 2026-12-14 用户要求调整（财报/年薪/内部信可以过）：
  //    detect 类只要**切入角度里写明了「不谈本体、只讲自己跑通的流程」**，就等于
  //    边界已经被人确认过了，不该再拦。实测三条切入角度：
  //      英伟达营收 →「不谈财报本身，只聊其背后AI算力落地…拆解自己实际跑通的AI提效流程」
  //      黄仁勋年薪 →「不是追踪薪资变化，而是拆解…AI提效的核心价值」
  //      字节内部信 →「只讲自己跑通过的流程」
  //    这三条写得比很多 auto_pass 的题还克制，却因为题材被一票否决，是规则太粗。
  //    所以：detect 命中时，若切入角度有【第一人称实操 + 明确撇开本体】→ 放行（继续走后续闸门）；
  //    否则仍交人看（全自动模式下会被放弃）。
  var detHit = r1.detected.concat(r2.detected).filter(function (v, i, a) {
    return a.findIndex(function (x) { return x.id === v.id; }) === i;
  });
  if (detHit.length) {
    var angleText1 = String(angle['切入角度'] || '');
    // 明确撇开本体的措辞：不谈/不是…而是/只讲/只聊/拆解自己
    var steerAway = /不谈|不聊|不是.{0,12}而是|只讲|只聊|只说|只谈|拆解自己|讲自己|自己.{0,6}(跑通|实测|做过)/.test(angleText1);
    // 有「去做点什么」的动作，而不是纯转发新闻：
    //   第一人称实操（我跑通）优先；也接受「拆解/梳理/盘点/落地成」这类明确的加工动作，
    //   因为「不谈财报本体，而是拆解…」本身就是正当的解读结构（黄仁勋年薪那条就是这样写的）。
    var hasOwn1 = OWN_HANDS_ON.test(angleText1) || DONE_PROOF.test(angleText1)
      || /拆解|梳理|盘点|落地成|转成|变成|做成|算(?:一)?算|量化/.test(angleText1);
    if (!(steerAway && hasOwn1)) {
      return {
        decision: 'human',
        gate: 'detect',
        reason: '需人工确认边界：' + detHit.map(function (m) { return m.label; }).join('、')
          + '（切入角度里没有「撇开本体、只讲自己实操」的明确表述）',
        score: score,
      };
    }
    // 边界已说清 → 记一笔留痕，继续往下走
    noted = noted.concat(detHit.map(function (m) { return { id: m.id, label: m.label + '（已声明只讲自己实操）' }; }));
  }

  // ===== 闸门 2：判据缺失（老口径数据）=====
  //
  // 12-09 那批是七维评分时代的产物，topic_angle 里没有「热点判据」四项。
  // 这类记录**没法按判据判**，但不是「判了不合格」。
  //
  // ⚠️ 2026-12-14 修正（用户指出会一刀切误杀）：
  //    原来一律交人 → 全自动模式下就变成一律放弃，实测误杀了 4 条真做过的题：
  //      「《流浪地球3》AI视频，我跑了一遍同款流程」8.82
  //      「字节内部信里 AI 替代谁的逻辑我复盘了三遍」8.51
  //      「用AI生成沈腾在霍格沃茨上课的短视频，我跑通的全流程」8.33
  //    它们只是**格式老**（没有后来才发明的判据字段），标题里明明写了「我跑通/我跑了一遍」。
  //    判据的本质是「这题值不值得做」，而**完成态第一人称实操是比判据更硬的证据**。
  //
  //    新规则：缺判据时，若标题/切入角度/理由里有【完成态】实操 → 视为判据成立，继续往下走；
  //    否则仍是「判不了」。注意只要完成态（跑通了/跑了一遍/复盘了/重做了），
  //    不要承诺态（我会跑/打算实测）——后者是空头支票，正是 12-11 踩过的坑。
  var flags = angle['热点判据'];
  var hasFlags = flags && HOTSPOT_KEYS.some(function (k) { return flags[k] !== undefined; });
  if (!hasFlags) {
    var proofForFlags = title + ' ' + String(angle['切入角度'] || '') + ' ' + String(angle['理由'] || '');
    if (DONE_PROOF.test(proofForFlags)) {
      // 补一个「判据视为成立」的等价物，让闸门3 不再拦它
      flags = { real: true, audience: true, lane: true, window: true, _fromProof: true };
    } else {
      return {
        decision: 'human',
        gate: 'no_flags',
        reason: '缺少热点判据（12-09 旧口径记录），也没有完成态实操证据，无法按现行标准判断',
        score: score,
      };
    }
  }

  // ===== 闸门 3：判据未全立 → 必须人看 =====
  var missing = HOTSPOT_KEYS.filter(function (k) { return flags[k] !== true; });
  if (missing.length) {
    var labelOf = { real: '事件真实', audience: '人群关切', lane: '赛道相关', window: '时效在场' };
    return {
      decision: 'human',
      gate: 'flags_incomplete',
      reason: '热点判据未全立：' + missing.map(function (k) { return labelOf[k] || k; }).join('、'),
      score: score,
    };
  }

  // ===== 闸门 4：两评不一致 → 必须人看 =====
  //
  // 双评的意义是「模型自己拿不准就别自己定」。合并逻辑已经取保守值，
  // 但 stable=false 说明两次判断跨了 ≥2 档，这类题的分数不可信。
  if (angle['评分稳定'] !== true) {
    return {
      decision: 'human',
      gate: 'unstable',
      reason: '两次评分不一致（模型自己拿不准），分数不可信',
      score: score,
    };
  }

  // ===== 闸门 5：疑似撞车 → 必须人看 =====
  if (angle['撞车提醒']) {
    return {
      decision: 'human',
      gate: 'duplicate',
      reason: String(angle['撞车提醒']),
      score: score,
    };
  }

  // ===== 闸门 6a：AI 自己承认做不了 → 必须人看 =====
  //
  // 必须放在正向判据**之前**：一旦先过正向，「公开信息整理，无独家优势，
  // 但可基于…做跑通测试」这种句式就会被 `跑通` 命中而放行（实测就是这么漏的）。
  //
  // ⚠️ 2026-12-14 修正：要区分「我没有 A」和「我不做这个」。
  //    实测误杀（8.9 分 Apple at Work）：
  //      「账号没有内部渠道，**无法提供**大公司独有的 MDM 配置；**优势在于**把公开发布的
  //       玩法，按个人职场场景实际跑通并量化收益。」
  //    这是标准的「我没有A，但优势在B」转折肯定句，却因出现「无法提供」被一票否决。
  //    判定：否定词前后若出现「优势在于/但/不过/然而/而是」+ B 的具体做法，视为转折肯定，放行。
  //    注意仍要挡住 12-11 那个坑：「公开信息整理，无独家优势，但**可**基于…做跑通测试」
  //    是「打算做」，转折词后面跟的是**能力/计划**（可/能/会/打算），不是已成立的优势，
  //    所以这里要求转折后不能只有「可/能/会」这类情态词打头。
  var selfProof = String(angle['切入角度'] || '') + ' ' + String(angle['理由'] || '');
  var disq = selfProof.match(SELF_DISQUALIFY);
  if (disq) {
    // 取命中位置前后一段，看是不是「否定 + 转折 + 已成立优势」结构
    var at = selfProof.indexOf(disq[0]);
    var tail = selfProof.slice(at + disq[0].length, at + disq[0].length + 80);
    // 转折肯定：出现 优势在于/但/不过/然而/而是，且后面不是以「可/能/会/打算」起头的空头承诺
    var turnedPositive = /(?:优势在于|但(?!可|能|会|打算|准备)|不过(?!可|能|会)|然而|而是)/.test(tail)
      && !/^(?:[^。]{0,6})(?:可|能|会|打算|准备)(?:基于|借|用|做|通过)/.test(tail.trim());
    if (!turnedPositive) {
      return {
        decision: 'human',
        gate: 'self_disqualified',
        reason: '切入角度里 AI 自己承认做不了：「' + disq[0] + '」',
        score: score,
      };
    }
  }

  // ===== 闸门 6b：无独家自证 → 必须人看 =====
  //
  // ⚠️ 2026-12-14：旧口径数据（12-09 那批）没有「切入角度」字段，selfProof 是空的，
  //    但她明明在标题里写了「我跑通了/我跑了一遍」（这正是她的实操习惯）。
  //    只看切入角度会把这类全判死。所以实操证据也认**标题里的完成态表述**。
  //    仍不认承诺态：标题写「我打算实测」不算（DONE_PROOF 只匹配完成态）。
  //
  //    另外接受「拆解/梳理/盘点/量化」这类明确的加工动作 —— 判的是一期内容
  //    有没有「我们去做一层加工」，而不是非要出现「我」字。
  //    黄仁勋年薪那条：「拆解财报里的支出与毛利率，告诉读者AI提效价值」——是加工，
  //    只是用了第三人称「告诉读者」，不该因此判死。
  var PROCESS_VERB = /拆解|梳理|盘点|量化|算(?:一)?算|转成|变成|做成|落地成|换算/;
  if (!OWN_HANDS_ON.test(selfProof) && !DONE_PROOF.test(title) && !PROCESS_VERB.test(selfProof)) {
    return {
      decision: 'human',
      gate: 'no_own_proof',
      reason: '切入角度里没有第一人称实操（我亲自/实测/跑通/复盘），也没有「拆解/梳理」这类加工动作',
      score: score,
    };
  }

  // ===== 闸门 6c：标题必须已经是中文 =====
  //
  // 2026-12-11 实测抓到的真实漏洞：上一轮自动通过 6 条，其中 3 条标题是纯英文：
  //   · Zerostack Client SDK – the Unix-like library for building agents
  //   · An Anthropic AI tried to hide its thinking in a made-up language
  //   · GitLab pushes a prompt injection to every instance
  //   全库 44 条里 6 条标题无中文，占了 14%。
  //
  //   这是个**纯程序缺陷**，不是判断标准问题：改写的提示词要求过「标题用中文」，
  //   但实测英文源（HN / Ars Technica）的标题经常原样透过 —— 走了「锚定失败退回原题」那条路
  //   （见 index.mjs 的 rewriteNote：`跑题退回原题`），而原题是英文的。
  //
  //   为什么不该自动放行而是交人：
  //   这类题素材可能真好，只是标题没过改写这一关。直接放弃会白丢；
  //   直接通过则内容环节会拿英文标题去生成中文正文，题目和正文对不上。
  //   正确处置是人在选题库改个中文标题 —— 或者干脆不产。
  if (!/[\u4e00-\u9fa5]/.test(title)) {
    return {
      decision: 'human',
      gate: 'title_not_chinese',
      reason: '标题没有中文（英文源改写失败、退回原题），需人工改成中文标题或放弃',
      score: score,
    };
  }

  // ===== 闸门 7：分数兜底（最后一道，不是第一道）=====
  //
  // ⚠️ 放在最后，不放在最前 —— 这是本文件最容易写错的地方。
  //    分数是最不可靠的信号（实测 8.9 的时政新闻排第 1），
  //    先用分数筛会把「分数低但其他都对」的好题误杀，
  //    也会把「分数高但其他都不对」的垃圾放过去。
  //    在此之前的 7 道闸门全是确定性的、可解释的；分数只在它们都过了之后当兜底。
  if (!isFinite(score) || score <= 0) {
    return { decision: 'human', gate: 'no_score', reason: '没有有效分数', score: score };
  }

  // ===== 配额：过关了，但这一轮额度用完了 =====
  var quota = Number(o.quota) > 0 ? Number(o.quota) : DEFAULT_AUTO_PASS_QUOTA;
  if (Number(o.autoPassUsed) >= quota) {
    return {
      decision: 'human',
      gate: 'quota',
      reason: '已达本轮自动通过配额 ' + quota + ' 条，这条条件达标但排在后面',
      score: score,
    };
  }

  return {
    decision: 'auto_pass',
    gate: 'pass',
    reason: '八道闸门全过：' + (angle['切入角度'] ? '切入角度含第一人称实操' : '')
      + (noted.length ? '；留痕：' + noted.map(function (m) { return m.label; }).join('、') : ''),
    score: score,
    noted: noted,
  };
}

/** 解析 topic_angle（JSON 串），坏数据不炸 */
export function parseAngle(raw) {
  if (!raw) return {};
  if (typeof raw === 'object') return raw;
  try {
    var v = JSON.parse(String(raw));
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

/**
 * 批量判定：先逐条判，再对「条件达标但超配额」的按分数排序补位。
 *
 * 为什么要两遍：单遍遍历时配额是「先到先得」，而 trends 的顺序是采集顺序，
 * 不是分数顺序。实测会出现「8.2 的占了配额，8.9 的反而被判超配额」。
 * 所以第一遍只判条件（quota 传 Infinity），第二遍按分数排序后切前 N 条。
 *
 * @param {object[]} topics
 * @param {object} [opts] { quota }
 * @returns {{auto_pass:object[], auto_reject:object[], human:object[], summary:object}}
 */
export function judgeTopics(topics, opts) {
  var o = opts || {};
  var quota = Number(o.quota) > 0 ? Number(o.quota) : DEFAULT_AUTO_PASS_QUOTA;
  var list = Array.isArray(topics) ? topics : [];

  var judged = list.map(function (t) {
    return { topic: t, verdict: judgeTopic(t, { quota: Infinity }) };
  });

  // 条件达标的按分数降序，取前 quota 条
  var passable = judged
    .filter(function (j) { return j.verdict.decision === 'auto_pass'; })
    .sort(function (a, b) { return b.verdict.score - a.verdict.score; });

  passable.forEach(function (j, i) {
    if (i >= quota) {
      j.verdict = {
        decision: 'human',
        gate: 'quota',
        reason: '已达本轮自动通过配额 ' + quota + ' 条，这条条件达标但排在后面',
        score: j.verdict.score,
      };
    }
  });

  var out = { auto_pass: [], auto_reject: [], human: [] };
  judged.forEach(function (j) {
    out[j.verdict.decision].push({ topic: j.topic, ...j.verdict });
  });

  var byGate = {};
  judged.forEach(function (j) {
    byGate[j.verdict.gate] = (byGate[j.verdict.gate] || 0) + 1;
  });

  // 有收益/省时数字留痕的条目 —— 不参与分流，只给发布前核对用
  var withNote = judged.filter(function (j) { return j.verdict.noted && j.verdict.noted.length; }).length;

  return {
    ...out,
    summary: {
      scanned: list.length,
      auto_pass: out.auto_pass.length,
      auto_reject: out.auto_reject.length,
      human: out.human.length,
      quota: quota,
      with_note: withNote,
      by_gate: byGate,
    },
  };
}

export { DEFAULT_AUTO_PASS_QUOTA, HOTSPOT_KEYS, OWN_HANDS_ON };
