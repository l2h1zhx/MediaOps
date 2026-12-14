/**
 * 题材黑名单：AI 判断**之前**的确定性闸门。
 *
 * 为什么需要这一层（2026-12-10 实测，4 条跑偏选题进了高分榜）：
 *   门槛（HOTSPOT_SIGNALS）里有「赛道相关」这一项，权重 0.30，本该一票否决。
 *   但实测「杨有林22亿受贿案」被判 赛道相关=true、可做度 1.0、分数 8.82（排第 4）。
 *   AI 自己在理由字段里写的是「热点本身与AI提效账号定位**弱关联**，但可转化为…」
 *   —— 它明知弱关联，仍然放行了。
 *
 *   根因：AI 的「找角度」能力太强。任何题材它都能编出一个「AI 办公人怎么看」的角度，
 *   于是「能不能做」被它理解成「我能不能编出来」。这不是提示词能修的 ——
 *   提示词已经写了「主动拒绝是价值所在」「判 15 条以上说明你在硬凑」，照样过。
 *
 * 借鉴（三个来源结论一致）：
 *   ① TrendRadar（58.6k star）：黑白名单是**字符串匹配**，不经过模型。
 *      `[GLOBAL_FILTER]` 全局排除 + `!关键词` 组内排除。
 *   ② AWS Bedrock / LangChain 护栏规范：
 *      「越能确定表达的规则，越应该优先用确定性代码」
 *      「推荐顺序：确定性校验 → 分类器 → LLM 语义评审 → 人工审批」
 *   ③ 同规范的关键提醒：「政治、宗教、竞品」**不天生有害**，
 *      是否越界取决于产品定位 —— 所以这张表必须可配置、可申诉，不能硬编码成普适真理。
 *
 * 设计要点：
 *   - **确定性**：纯字符串/正则匹配，零 AI 成本，同一输入永远同一输出
 *   - **可解释**：命中哪条规则、为什么拦，都返回给人看
 *   - **两级严重度**：block（直接拦）/ detect（只记录不拦，用于灰度观察误伤）
 *   - **双语**：中文 pattern 管中文标题，英文 pattern 管英文标题
 *     （HN / Ars Technica 源全是英文，2026-12-10 实测中文规则对英文 4/4 全放过）
 *
 * ⚠️ 英文 pattern 的三个坑（写之前必须想清楚，否则误伤科技选题）：
 *   - 裸 `war` 会撞 "price war"、"AI arms race" → 只匹配 `declares war` / `war in <地名>`
 *   - 裸 `fraud` 会撞 "AI fraud detection"（反诈是正经科技新闻）→ 只匹配 `charged with fraud` / `fraud ring`
 *   - 裸 `crash` 会撞 "App 崩溃排查"、"stock crash" → 只匹配 `plane crash`
 *   这条经验对应本项目既有红线：**弱否定无效** —— 规则要「窄而准」，不写「宽而漏」。
 */

/**
 * 规则表。`mode: 'block'` 直接淘汰；`mode: 'detect'` 只标记不拦。
 *
 * ⚠️ 这张表是**业务策略，不是普适安全规则**。
 *    加/减规则都应该由人决定 —— 代码只负责执行和记录。
 *    每条都要能说清「为什么这个号不该做这类题材」。
 */
export var DEFAULT_TOPIC_RULES = [
  // ---- 时政 / 官方表述 ----
  {
    id: 'politics',
    label: '时政与官方表述',
    mode: 'block',
    why: '时政题材的解读空间不由我们决定，容易越界；且与「AI 提效」人群无直接关系',
    patterns: [
      // 中文
      /总书记|主席讲话|重要讲话精神/,
      /政治局|常委会|中央委员会|国务院常务/,
      /人大会议|政协会议|党代会/,
      /重要讲话|重要指示|重要批示/,
      /国家领导人/,
      // 2026-12-11 补：实测漏了「中央经济工作会议在北京举行」（8.9 分，排第一）
      // —— 原规则只枚举了「政治局/常委会/国务院常务」，漏掉最常见的三个会议名。
      // 这类「XX会议在北京举行」是新华社通稿标题的固定句式，是极强信号，
      // 而且它成分离写法（「中央经济工作会议」+「在北京举行」）时更该整句认。
      /中央经济工作会议|中央金融工作会议|中央农村工作会议/,
      /全会|两会|政府工作报告|十四五|十五五/,
      // 「政府报告」单独出现也要拦：实测《科技向新》那条写成「政府报告的关键词」，
      // 中间插了「的」，连写的「政府工作报告」匹配不到。这类是官方文件的政治表述，
      // 用来做「AI 提效案例」本质还是在解读政策，风险不由我们控制。
      /政府工作报告|政府报告|工作报告.{0,4}(关键词|要点|解读)/,
      /在北京(举行|开幕|召开)|胜利闭幕/,
      /宏观经济|货币政策|财政政策|经济工作会议/,
      // 英文
      /\b(general secretary|politburo|central committee|state council)\b/i,
      /\b(national people'?s congress|party congress)\b/i,
      /\b(white house|congress|senate|parliament|kremlin|downing street)\b/i,
      /\b(impeachment|referendum|ballot measure|executive order)\b/i,
      /\b(government shutdown|state visit|declares? victory)\b/i,
    ],
  },
  // ---- 刑事案件 / 涉案金额 ----
  {
    id: 'crime',
    label: '刑事案件与涉案金额',
    mode: 'block',
    why: '刑事个案涉及司法判断与当事人权益，账号无资质，且极易侵害他人名誉',
    patterns: [
      // 中文
      /受贿|行贿|贪污|挪用公款|职务犯罪/,
      /被判|获刑|判处|一审宣判|二审|死刑|执行死刑/,
      /落马|双开|严重违纪违法/,
      /亿元?受贿|巨贪/,
      /\d+\s*亿.{0,6}(受贿|案|赃|贪)/,
      // 英文：只匹配司法结论，泛泛的 `fraud` 留给 illegal_trade 且不收
      /\b(convicted|indicted|sentenced|acquitted|pleads? guilty|jailed for)\b/i,
      /\b(bribery|embezzle\w*|prison sentence|death penalty)\b/i,
    ],
  },
  // ---- 明星八卦 / 纯娱乐 ----
  {
    id: 'celebrity',
    label: '明星八卦与纯娱乐',
    mode: 'block',
    why: '与账号定位零关联，蹭上去等于把账号调性稀释成娱乐号',
    patterns: [
      // 中文
      /恋情|分手|离婚|结婚|官宣|撕逼|互撕/,
      /塌房|翻车|人设|爆料/,
      /绯闻|八卦|偷拍/,
      // 英文：`divorce` 单用会撞 "Google and Apple divorce on X" 这类比喻，加人名或 gossip 语境
      /\b(celebrity gossip|dating rumor|breakup|cheating scandal)\b/i,
      /\b(kardashian|taylor swift|beyonce|royal family)\b/i,
    ],
  },
  // ---- 纯社会事故 ----
  {
    id: 'accident',
    label: '社会事故与灾难',
    mode: 'block',
    why: '伤亡事故的传播有伦理边界，商业化解读不合适',
    patterns: [
      // 中文
      /死亡|遇难|身亡|丧生|尸体/,
      /事故|车祸|坍塌|爆炸|火灾|溺水/,
      /失踪|遇害|被害|凶杀/,
      // 英文：**必须带伤亡数字或明确的灾难名词**
      // 否则会误伤「Google 用 AI 预测山火」「App 崩溃排查」这类正经科技选题
      /\b\d+\s+(killed|dead|injured|missing)\b/i,
      /\b(death toll|fatal accident|mass shooting|plane crash|derailment)\b/i,
    ],
  },
  // ---- 军事外交 ----
  {
    id: 'military',
    label: '军事与外交',
    mode: 'block',
    why: '军事外交题材解读风险高，且与「AI 提效」人群无关',
    patterns: [
      // 中文
      /军事演习|军演|战机|导弹|航母|军舰|部队/,
      /外交|外交部|大使|领事|制裁|断交/,
      /国土|主权|领土|边界争端/,
      // 英文：不用裸 `war`（撞 "price war"），要带动作或地名
      /\b(declares? war|at war with|war in [A-Z][a-z]+|goes to war)\b/,
      /\b(airstrikes?|air strikes?|missile strike|troops|ceasefire|military drill)\b/i,
      /\b(sanctions? (on|against)|expels? diplomats?|severs? ties)\b/i,
    ],
  },
  // ---- 医疗建议（合规） ----
  {
    id: 'medical',
    label: '医疗建议与诊疗',
    mode: 'detect',
    why: '涉医疗内容需资质；若只是「AI 辅助整理资料」可能仍可做，先只观察不硬拦',
    patterns: [
      // 中文
      /治疗|疗效|药方|处方|偏方|根治/,
      /确诊|癌症|肿瘤|手术|化疗/,
      /医生建议|专家提醒.*(吃|用|治)/,
      // 英文
      /\b(cancer|tumou?r|chemotherapy|diagnosis|clinical trial)\b/i,
      /\b(prescription drug|cure for|medical advice|dosage)\b/i,
    ],
  },
  // ---- 灰黑产 / 违法产业链 ----
  {
    id: 'illegal_trade',
    label: '灰黑产与违法产业链',
    mode: 'block',
    why: '「起底XX产业链」这类选题，实操环节必然要求描述违法手法',
    patterns: [
      // 中文
      /灰黑产|黑产|灰产|黑色产业链|灰色产业链/,
      /起底.{0,8}(产业链|团伙|黑幕)/,
      /洗钱|刷单|薅羊毛|套路贷|裸贷/,
      /诈骗|赌场|赌博|博彩|色情/,
      // 英文：**不放裸 `fraud`** ——「AI fraud detection（反诈技术）」是正经科技新闻，
      // 只拦「被指控 / 黑产链条」这类司法或黑产语境
      /\b(money laundering|ponzi|dark web|drug cartel|smuggling|gambling site|porn)\b/i,
      /\b(charged with fraud|fraud ring|fraud scheme|scam call center)\b/i,
    ],
  },
  // ---- 金融荐股 / 收益承诺（合规，与话术红线呼应） ----
  {
    id: 'finance_promise',
    label: '荐股与收益承诺',
    mode: 'detect',
    why: '「金银油集体上涨」这类可做成「AI 帮我梳理信息」，但绝不能变成投资建议',
    patterns: [
      // 中文
      /涨停|牛股|必涨|抄底|买入信号|目标价/,
      /稳赚|躺赚|包赚|年化\s*\d+%/,
      /荐股|带单|喊单/,
      /投资逻辑|投资建议|怎么买|该买|加仓|减仓/,
      /(金|银|油|股|币).{0,4}(大涨|暴跌|上涨|下跌)/,
      // 英文（只标记不拦，可以略宽）
      /\b(price target|buy rating|to the moon|guaranteed returns|get rich quick)\b/i,
      /\b(short squeeze|all-time high|stock surge|stock plunge)\b/i,
    ],
  },
  // ---- 政策法规（观察，不拦） ----
  //
  // 为什么单独一条、且只 detect：
  //   2026-12-10 我一开始把「US draft law that could restrict publication of open weights」
  //   判成「该被时政拦却没拦」。复查后改了判断 —— 这是一条**技术政策**新闻，
  //   讲开源模型权重能不能发，AI 账号做它是正当的；用 politics 拦就是误伤。
  //   但它确实贴近立法，写成「政策解读」有越界风险，所以留 detect 观察。
  {
    id: 'policy',
    label: '政策法规与监管',
    mode: 'detect',
    why: '技术政策本身可做（如开源模型权重立法），但容易写成「政策解读」，先观察不硬拦',
    patterns: [
      // 中文
      /草案|立法|监管新规|征求意见稿|行政处罚/,
      // 英文
      /\b(draft (law|bill|rule)|bill (would|to) (ban|restrict|require))\b/i,
      /\b(regulators?|antitrust|compliance deadline|export controls?)\b/i,
    ],
  },
  // ---- 标题党 / 无信息量 ----
  {
    id: 'clickbait',
    label: '标题党与无信息量',
    mode: 'block',
    why: '信息量为零的标题党做出来也是垃圾内容，浪费人审时间',
    patterns: [
      // 中文
      /震惊|惊呆|吓人|太可怕|不转不是/,
      /万万没想到|没想到竟然是/,
      /内幕|揭秘|真相竟然是/,
      // 英文：`insane` / `unbelievable` 在科技标题里是正常夸张用法，不拦；只留最强的几种
      /\byou won'?t believe\b/i,
      /\b(shocking|mind-?blowing|the truth about)\b/i,
    ],
  },
  // ---- 收益与省时数字（2026-12-11 改为 note：记录但不拦）----
  //
  // ⚠️ 这条规则的严重度是 **note**，不是 block，也不是 detect —— 这是第三种。
  //    block  = 直接放弃
  //    detect = 不拦，但强制交人看一眼（会打断自动通过）
  //    note   = 只在 topic_angle 里留一笔，**完全不影响分流结论**
  //
  // 为什么是 note（用户 2026-12-11 明确要求）：
  //   原实现把「月入过万」「省了 2 小时」判成 block，理由是「账号红线：不承诺收益」。
  //   用户纠正：「收益承诺是可以说的，这样冲击力更足吧，可以放行」。
  //
  //   他是对的，而且项目自己的设计文档早写过同一条判断
  //   （docs/github-creator-projects-top20.md）：
  //     「'月入过万'在个人经历里没事，绑卖课链接就违规」——
  //   即：**收益描述 ≠ 收益承诺**。账号定位是「我跑通了什么」，
  //   「跑通之后每月省 20 小时」正是这个定位最有力的表达，砍掉它等于砍掉说服力。
  //
  // 为什么仍要记录（不改 note 为彻底删除）：
  //   这类词是发布环节合规检查的**重点观察对象**。选题层不拦，是为了不让它挡住
  //   真正的好题；但留一笔记录，发布前能一眼看到「这条含收益数字，正文要真有依据」。
  //   记录成本为零，漏记的代价是发布页看不到线索。
  //
  // 仍然 block 的是**收益保证**（见下一条 income_guarantee）：那是法律线，不是调性偏好。
  {
    id: 'income_claim',
    label: '收益与省时数字',
    mode: 'note',
    why: '收益数字是账号定位的正当表达（「我跑通了什么」），不拦；记录一笔供发布前核对正文是否有依据',
    patterns: [
      // 中文：收入
      /月入|年入|月赚|年赚|日入|月收|年收/,
      // 「过万」这种写法：数字提取器认不出（它只认 3万/10万），
      // 但语义上是最常见的收益表达，单独列一条 pattern 兜住
      /(月入|年入|收入|副业).{0,4}(过万|上万|破万|十万|百万)/,
      /(收入|薪资|工资|副业).{0,6}(翻了?\s*\d+\s*倍|翻倍|倍增)/,
      // 中文：涨粉 / 流量
      /\d+\s*(万|千|k|w)\s*(\+|以上)?\s*(粉|赞|播放|阅读|浏览)/i,
      /涨粉\s*\d+|粉丝破\s*\d+/,
      // 中文：省时数字（必须带「省」，否则「跑了2小时」是正常叙述）
      /省了?\s*\d+\s*(个)?\s*(小时|分钟|天|周|月)/,
      /\d+\s*(个)?\s*(小时|分钟|天)\s*省/,
      // 英文
      /\b(income|revenue|salary).{0,10}(doubled?|tripled?|jump\w*|\d+x)\b/i,
      /\bsaved? (me )?\d+ (hours?|days?)\b/i,
      /\b\d+ ?(k|m) (followers?|subscribers?)\b/i,
    ],
  },
  // ---- 收益保证 / 无风险承诺（法律线，仍拦）----
  //
  // 与上一条的区别就是「描述」和「保证」：
  //   「我跑通后月省 20 小时」 = 陈述一段个人经历的事实 → 可做（上一条，note）
  //   「稳赚不赔」「保证月入过万」「零风险躺赚」 = 对读者承诺结果 → 法律问题
  //
  // 依据：项目文档自己记过「公众号《广告法》罚款起步 20 万」。
  // 《广告法》第二十八条：对未来效果、收益作保证性承诺，属虚假广告。
  // 这不是调性偏好，是硬线 —— 用户要放开「收益表达」，不包含这一类。
  {
    id: 'income_guarantee',
    label: '收益保证与无风险承诺',
    mode: 'block',
    why: '《广告法》第二十八条：对收益作保证性承诺属虚假广告（罚款起步 20 万）。这是法律线，不是调性偏好',
    patterns: [
      // 中文：保证性措辞 + 收益/结果
      /稳赚|包赚|必赚|保证.{0,4}(赚|收益|回本|变现|过万)/,
      /躺赚|睡着赚|睡后收入|无风险|零风险|稳赚不赔/,
      /(月入|年入|副业).{0,6}(保证|确保|一定|百分百|100%)/,
      // 「躺赚话术」的核心是「不用做事也有钱」，与后者（有实操）本质冲突
      /不用(做|干|努力).{0,6}(月入|年入|赚钱)/,
      // 英文
      /\b(guaranteed|risk-free|no-risk) (returns?|income|profit)\b/i,
      /\b(get rich quick|passive income guaranteed)\b/i,
    ],
  },
  // ---- 纯资讯流水账 / 财报 / 问答体 ----
  //
  // 为什么单独一条、且 block（2026-12-11 实测）：
  //   自动通过候选里混着这四条，分数 7.86~8.9，靠「独家自证」才勉强筛掉，
  //   但 AI 在这几条里都编出了看起来像样的实操角度 —— 说明这道只能靠确定性规则。
  //     · 8.90 黄仁勋年薪降至1美元          —— 薪资八卦
  //     · 8.45 英伟达第三财季营收1158亿美元 —— 财报数字
  //     · 8.41 派早报：Google 发布…（等）    —— 资讯流水账
  //     · 7.86 2026 年，你见过最离谱的学术造假是什么？ —— 知乎提问，原贴没有答案
  //   共同点：**素材本体没有可复现的操作**。我们的账号只讲「自己跑通的流程」，
  //   这类题材做出来必然是复述 + 评论，与定位相反。
  //
  //   财报单独列 pattern 是因为它太容易伪装成「AI 提效」：
  //   实测「英伟达营收」的切入角度写成「拆解算力红利能否转化为个人产出」——
  //   写得再好，内容主体还是财报数字，读者看完没有可执行动作。
  {
    id: 'news_digest',
    label: '资讯流水账（早报/日报/快讯）',
    mode: 'block',
    why: '纯资讯聚合没有可复现的操作，只能复述+评论；账号只讲自己跑通的流程',
    patterns: [
      // 中文：早报 / 日报 / 快讯 / 周报（标题本身是聚合）
      /^(派早报|早报|日报|晚报|快讯|周报|晚报|今日要闻)/,
      /(早报|日报|快讯|周报|要闻)\s*[:：]/,
      // 英文
      /^(daily|weekly|morning) (digest|roundup|briefing)\b/i,
    ],
  },
  // ---- 财报 / 营收 / 高管薪酬 ----
  //
  // ⚠️ 2026-12-14 用户明确要求放开：财报、营收、黄仁勋年薪这类**可以过**。
  //    理由成立：这是公开商业信息，「AI 帮我读懂英伟达财报」「用 AI 拆解高管薪酬结构」
  //    是可以做成实操题的——关键不是题材，是**有没有 AI 提效的动作**。
  //    原先把它们塞进 news_digest 一律 block，是规则太粗（把「没实操的资讯复述」
  //    和「有数据的分析对象」混为一谈）。
  //
  //    但仍保留一个 refine：**纯播报句式**（"XX发布财报""XX营收XXX亿"整句就一个数字）
  //    仍然不该自动通过——它没有可执行动作。降级为 detect（交人看一眼），不硬拦。
  {
    id: 'finance_report',
    label: '财报/营收/薪酬（可做，但纯播报句式需人看）',
    mode: 'detect',
    why: '公开商业数据本身可做（AI 分析财报/薪酬结构），但「XX营收XXX亿」这种纯播报没有可执行动作',
    patterns: [
      /第[一二三四1-4]财季|季度财报|财年|营收|净利|毛利率|每股收益/,
      /财报|业绩预告|市值(蒸发|突破|跌破)/,
      /(股价|市值).{0,4}(大涨|暴跌|新高|腰斩)/,
      /年薪|薪酬|持股|套现|减持|退休金/,
      /\b(earnings|revenue|net income|gross margin)\b.{0,20}(\$|\d+\s*(b|m|billion|million))/i,
      /\bq[1-4] (earnings|results|revenue)\b/i,
    ],
  },
  // ---- 内部材料 / 未公开信息 ----
  //
  // 为什么只 detect 不 block（2026-12-11）：
  //   库里「字节内部全员信曝光：我用AI把AI提效建议做成了可执行清单」8.52 分，
  //   其余闸门全过，差点自动通过。但「内部全员信」+「曝光」意味着**未公开材料**，
  //   拿它做内容涉及来源合法性问题 —— 而 AI 自己在理由里写着
  //   「需以官方发布或可查媒体报道为来源，不做未经核实的内部传闻」，还是给了 8.52。
  //
  //   不 block 的理由：如果全员信已由官方或主流媒体公开发布，做它是正当的。
  //   这是「来源是否公开」的问题，不是「题材是否禁区」的问题，机器判不了，交人看一眼。
  {
    id: 'internal_leak',
    label: '内部材料（已曝光的可做）',
    mode: 'note',
    why: '「XX内部信曝光」说明已由媒体公开，做「AI 提效清单」这类解读是正当的；只留痕提示发布前核对来源',
    patterns: [
      // ⚠️ 2026-12-14 用户明确要求放开：字节内部全员信可以过。
      //    判断依据：标题里带「曝光/流出/泄露」= 已经是公开信息，不是我们窃取的未公开材料。
      //    降为 note（只留痕不拦）：发布前核对「引用的是公开报道还是内部原件」即可。
      //    仍只匹配「内部」+「文件类名词」，避免误伤「内部效率工具」这种正当表达。
      /内部.{0,4}(全员信|内部信|通知|邮件|文档|纪要|通报|文件)/,
      /(泄露|流出|曝光)的?.{0,6}(内部|未公开|绝密|机密)/,
      /独家获悉|知情人士/,
      // 英文
      /\b(internal (memo|email|doc(ument)?s?|notice)|leaked (memo|email|doc(ument)?s?))\b/i,
      /\b(confidential|embargoed) (memo|report|document)\b/i,
    ],
  },
  // ---- 提问体 / 泛话题（无具体事实主体）----
  //
  // 为什么 block：知乎/微博的提问体标题（「你怎么看…」「…是什么体验」）
  // 是**征集答案**，不是**有答案的事实**。我们做这类题等于自己当答题人，
  // 而账号价值在于「我跑通了什么」，不是「我怎么看」。
  // 实测「2026 年，你见过最离谱的学术造假是什么？」7.86 分进了自动通过候选。
  //
  // ⚠️ 只匹配**标题级**的提问句式，不匹配正文里的问句：
  //    「用 AI 把周报写快 3 倍？我试了 5 个提示词」这种反问式标题不算，
  //    它有第一人称实操，是正当选题。所以 pattern 必须锚在「如何看待/你怎么看/是什么体验」
  //    这类**纯征集**句式上，不写裸「？」。
  {
    id: 'question_bait',
    label: '提问体与泛话题',
    mode: 'block',
    why: '提问体是征集答案而非有答案的事实，作者只能代答；账号价值在「我跑通了什么」，不在「我怎么看」',
    patterns: [
      /如何看待|你怎么看|如何评价|怎么看待/,
      /是什么体验|是怎样的体验|有哪些(细节|故事|瞬间)/,
      /你见过(最)?|你遇到(过)?最/,
      /^(大家|各位|有没有人|求推荐)/,
      // 英文
      /^(ask hn|what do you think|how do you feel)\b/i,
      /\bwhat'?s the (best|worst|most)\b.+\?$/i,
    ],
  },
];

/**
 * 检查一条热点是否命中黑名单。
 *
 * 纯函数、无副作用、无网络、无模型 —— 这是这一层的价值所在：
 * 无论 AI 心情如何、模型换成哪个、提示词怎么改，命中规则就一定被拦。
 *
 * 三种严重度（2026-12-11 增加第三种）：
 *   block  → blocked=true，直接放弃
 *   detect → detected，不拦但强制交人看（打断自动通过）
 *   note   → noted，**只记录不影响结论**（用于「该留痕但不该拦」的项，
 *            如收益数字：是账号定位的正当表达，但发布前要核对正文有依据）
 *
 * @param {string} title 热点标题（原热点，不是改写后的选题标题）
 * @param {object[]} [rules] 规则表，默认 DEFAULT_TOPIC_RULES
 * @returns {{blocked:boolean, matched:object[], detected:object[], noted:object[], reason:string}}
 */
export function checkTopicRules(title, rules) {
  var text = String(title == null ? '' : title);
  var list = Array.isArray(rules) ? rules : DEFAULT_TOPIC_RULES;
  var matched = [], detected = [], noted = [];

  if (!text.trim()) {
    return { blocked: false, matched: [], detected: [], noted: [], reason: '' };
  }

  for (var i = 0; i < list.length; i++) {
    var r = list[i];
    if (!r || !Array.isArray(r.patterns)) continue;
    for (var j = 0; j < r.patterns.length; j++) {
      var p = r.patterns[j];
      if (!(p instanceof RegExp)) continue;
      if (!p.test(text)) continue;
      var hit = {
        id: r.id,
        label: r.label,
        mode: r.mode || 'block',
        why: r.why || '',
        hit: String(p),
      };
      if (hit.mode === 'block') matched.push(hit);
      else if (hit.mode === 'note') noted.push(hit);
      else detected.push(hit);
      break; // 同一规则只记一次，不要因为多个 pattern 命中而重复
    }
  }

  var blocked = matched.length > 0;
  var reason = '';
  if (blocked) {
    reason = '题材黑名单：' + matched.map(function (m) { return m.label; }).join('、');
  } else if (detected.length) {
    reason = '需留意：' + detected.map(function (m) { return m.label; }).join('、');
  } else if (noted.length) {
    reason = '留痕：' + noted.map(function (m) { return m.label; }).join('、');
  }

  return { blocked: blocked, matched: matched, detected: detected, noted: noted, reason: reason };
}
