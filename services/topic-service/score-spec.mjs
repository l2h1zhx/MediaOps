/**
 * 选题评分规格：5 档锚点 + 双评口径。
 *
 * 为什么推倒重来（2026-12-08 实测诊断）：
 *   原实现让 AI 按七个维度各打 1-10 分，再按固定权重加权求和。
 *   各维**打得其实很认真**（标准差 0.71~1.01），但加权后的总分标准差只有 **0.24** ——
 *   167 条全挤在 7.0~8.05，门槛设 7.0 时 98/168 条通过（58%），过滤力为零。
 *
 *   根因是**算术**，不是提示词：
 *   七个维度互相抵消 —— 流量高的往往制作成本高、合规稳的往往变现弱，
 *   加权求和后总是回到中位数。这是独立随机变量求和的方差压缩，
 *   靠「让 AI 打得更狠一点」治不好。
 *
 * 换的做法（学 Horizon 的分档 rubric + AIHOT 的 SCORE_CALLS=2）：
 *   ① **先定档，再在档内微调**。档位是粗粒度判断（这题属于突破/高价值/噪声？），
 *      模型对「归类」的判断力远强于对「打分」的判断力 —— 打分要在 1-10 里挑一个数，
 *      归类只需回答「跟哪个锚点更像」，后者稳定得多。
 *   ② **档位决定分数区间**，档内微调只允许 ±0.4，防止又滑回中位数。
 *   ③ **同一选题独立评 2 次**，两次都过档才算过。单次评分方差大，
 *      两次独立评的方差会显著收窄（且能抓到模型自己拿不准的题）。
 *
 * 七维明细**保留**，但降级为「解释用」：给人看这题好在哪、差在哪，
 * 不再参与定生死。定生死的是档位。
 */

/**
 * 5 档定义。anchor 是给模型看的判断依据，**必须写成「什么样的选题属于这一档」，
 * 而不是「这一档多少分」** —— 后者只会让模型再次输出 7。
 *
 * 档位顺序从高到低，id 用于存储与比较。
 */
export var TIERS = [
  {
    id: 'breakthrough',
    label: '突破',
    min: 9.0,
    max: 10,
    // 这一档的门槛刻意写得很硬：宁可漏，不可滥。
    // 「突破」如果也能轻易拿到，整个分档就退化成第二个七维加权。
    anchor: '同题材里没人做过的角度，或拿到了别人拿不到的一手素材/数据；'
      + '发布后有明确的爆款结构（争议点清晰、人群痛点具体、能被一句话转述）；'
      + '且我们账号有独特优势（亲历、实测、独家信源）。'
      + '绝大多数选题不该在这一档 —— 一轮评估里出现 0~1 条是正常值。',
  },
  {
    id: 'high',
    label: '高价值',
    min: 7.6,
    max: 8.9,
    anchor: '题材明确、角度清晰、人群痛点具体，能直接开工；'
      + '但缺少「别人做不到」的部分（角度容易想到，或素材人人都有）。'
      + '这是正常好选题的档位，一轮 2~4 条。',
  },
  {
    id: 'interesting',
    label: '有意思',
    min: 6.0,
    max: 7.5,
    anchor: '方向成立但缺一环：角度泛（「用AI提效」这种谁都能写）、'
      + '人群不具体、或需要额外素材才成立。'
      + '可以做，但需要先补角度，直接照这个标题写会平庸。',
  },
  {
    id: 'low',
    label: '低优先',
    min: 3.0,
    max: 5.9,
    anchor: '热点本身有价值但与账号定位关系弱，或已被同题材写过很多遍；'
      + '又或者制作成本明显超出这一条能带来的收益。',
  },
  {
    id: 'noise',
    label: '噪音',
    min: 0,
    max: 2.9,
    anchor: '与我们完全无关（纯娱乐八卦、与我们人群不重叠的行业新闻）、'
      + '信息量为零的标题党、或合规上不能碰的内容。'
      + '**这一档要敢用**：库里 167 条里本来就该有一批是不该做的。',
  },
];

var TIER_BY_ID = {};
TIERS.forEach(function (t) { TIER_BY_ID[t.id] = t; });

/** 档内微调允许的幅度：防止「高价值」档被微调成 8.9 又变成新一轮中位数 */
export var TIER_JITTER = 0.4;

/**
 * 标题党检测：**不靠 AI 自觉，用规则硬拦**。
 *
 * 实测教训（2026-12-08）：提示词里写了「不奖励夸张标题，反而要往下压」，
 * 模型照样给「震惊！99%的人都不知道的AI秘密」打了「高价值 8.42」。
 * 这跟生图那边「弱否定提示词写着不等于生效」是同一个规律 ——
 * **凡是能写成规则的判断，就不要交给提示词**。
 *
 * 判据：命中 ≥2 个夸张信号，或命中「震惊/99%/无人知晓」这类极强信号，即判标题党。
 * 强烈的情绪词单用不算（「爆火」「翻车」是正常叙事词），必须成套出现才判。
 */
var CLICKBAIT_STRONG = [/震惊/, /99\s*%/, /100\s*%/, /无人知晓/, /没人知道/, /绝对不[能可]/, /必看/, /速看/,
  /彻底改变/, /颠覆/, /封神/, /天花板/, /史诗级/];
var CLICKBAIT_WEAK = [/秘密/, /内幕/, /真相/, /绝了/, /必学/, /收藏/, /干货满满/, /99%/, /都在用/, /偷偷/,
  /竟然/, /居然/, /后悔/, /错过/];

/**
 * @returns {{clickbait:boolean, hits:string[], severe:boolean}}
 */
export function detectClickbait(title) {
  var t = String(title || '');
  var hits = [];
  var severe = false;
  CLICKBAIT_STRONG.forEach(function (re) {
    var m = t.match(re);
    if (m) { hits.push(m[0]); severe = true; }
  });
  CLICKBAIT_WEAK.forEach(function (re) {
    var m = t.match(re);
    if (m) hits.push(m[0]);
  });
  // 去重（强弱表有重叠词）
  hits = hits.filter(function (x, i) { return hits.indexOf(x) === i; });
  return { clickbait: severe || hits.length >= 2, hits: hits, severe: severe };
}

/* ============================================================
 * 数字真实性校验
 * ============================================================
 *
 * 为什么必须有这一段（2026-12-09 实测）：
 *   REWRITE_SYSTEM 里已明令「不要为了凑数字编造，没数字就不写数字」，
 *   端到端跑出来仍然是：
 *     原热点「我装了20款AI浏览器扩展，只留下这7款」
 *     改写  「…只留下这7款：我测了3天，每天省出约1小时」  ← 3天、1小时是编的
 *     原热点「Qwen4开源首发：本地部署显存实测」
 *     改写  「…我用 24GB 显存本地跑通了」                  ← 24GB 是编的
 *   这是本项目反复验证的规律：**提示词写了不等于生效**。
 *   选题标题带一个编造的实测数据，等于逼着后面内容环节去圆谎 ——
 *   而内容环节只会把它当成真实素材往下写。必须在选题入口就掐掉。
 *
 * 判据刻意保守：只认**新标题出现、原热点没有**的数字。
 *   不判「数字对不对」，只判「这个数字有没有出处」。前者需要事实核查，
 *   后者纯字符串比对就能做 —— 而编造正是「没出处」这一种。
 */

var CN_DIGIT = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
var CN_UNIT = { 十: 10, 百: 100, 千: 1000, 万: 10000 };

/** 中文数字串转数值（只处理「二十」「三百」「十五」这类常规写法，认不出返回 null） */
function cnToNum(s) {
  var str = String(s || '');
  if (!str) return null;
  var total = 0, section = 0, num = 0, seen = false;
  for (var i = 0; i < str.length; i++) {
    var ch = str[i];
    if (CN_DIGIT[ch] != null) { num = CN_DIGIT[ch]; seen = true; continue; }
    var u = CN_UNIT[ch];
    if (u == null) return null;
    seen = true;
    if (u === 10000) { section = (section + (num || 0)) * u; total += section; section = 0; }
    else { section += (num || (u === 10 ? 1 : 0)) * u; }
    num = 0;
  }
  if (!seen) return null;
  return total + section + num;
}

/**
 * 抽标题里的「带单位数字」，归一成数值字符串集合。
 *
 * 为什么中文数字只在**紧跟量词**时才认：
 *   「一」在「一站式」「一起」「一些」里到处都是，不跟量词就抽会疯狂误报；
 *   「三天」「二十款」「一小时」才是数据。阿拉伯数字没有这个问题，全抽。
 */
var NUM_UNIT = '天|日|年|个月|月|小时|分钟|分钟|秒|倍|款|个|次|条|万|亿|GB|G|MB|KB|元|块|行|步|张|台|篇|页|期|周|人|点|档|成|折|岁|公里|米|克|斤';
function extractNumbers(title) {
  var t = String(title || '');
  var out = [];
  var push = function (v) {
    var n = Number(v);
    if (!isFinite(n)) return;
    var key = String(Math.round(n * 100) / 100);
    if (out.indexOf(key) < 0) out.push(key);
  };
  // ① 阿拉伯数字（含小数）。
  //    但要跳过**型号标识符里的数字**：Qwen4、GPT4o、iPhone15 里的数字是名字的一部分，
  //    不是「数据」。不跳过的话 orig 会把「Qwen4」抽成 ['4']，
  //    后面新标题里任何地方的 4 都被当成「有出处」，校验就漏了。
  var reNum = /(^|[^A-Za-z0-9.])([0-9]+(?:\.[0-9]+)?)/g;
  var nm;
  while ((nm = reNum.exec(t)) !== null) {
    // 序数 / 列表序号不算数据：「第 3 条」「3.5 步」「① 」这类是结构，不是事实主张。
    // 判据：前一个字是「第」就跳过（「第 3 天」是时间点不是数据主张）。
    var before = t.slice(Math.max(0, nm.index - 1), nm.index);
    if (before === '第') continue;
    push(nm[2]);
  }
  // ② 中文数字 + 量词：「三天」「二十款」「一小时」  //
  // ⚠️ 必须排除序数：「第一步」「第二点」「第 3 条」里的数字是**结构序号**，不是数据。
  //    实测（2026-12-09）：正文里「第一步/第二步/第三步」被抽成 1/2/3，
  //    全被当成「编造数字」报警 —— 而这三步本身一个数据都没有，属于纯误报。
  //    负向断言写在对**前一个字符**的判断上，因为量词（步/条/点）本身要在数字后面。
  var re = new RegExp('([零一二两三四五六七八九十百千万]+)(?=\\s*(?:' + NUM_UNIT + '))', 'g');
  var m;
  while ((m = re.exec(t)) !== null) {
    if (m.index > 0 && t[m.index - 1] === '第') continue;   // 序数，跳过
    // 泛指词不算数据：「一个功能」「一件事」是口语虚指，不是数量主张。
    // 「个 / 件 / 些」前面带「一」时几乎总是泛指；「一小时」「一款」才可能真是数据，
    // 所以只排这几个组合，不整类排掉「一+量词」。
    var unit = t.slice(m.index + m[1].length).match(new RegExp('^\\s*(' + NUM_UNIT + ')'));
    var isGeneric = (m[1] === '一' || m[1] === '两') && unit && /^(个|件|些|点|样)$/.test(unit[1]);
    if (isGeneric) continue;
    var n = cnToNum(m[1]);
    if (n != null) push(n);
  }
  // ③ 「过万 / 上万 / 破万」这类**不带前置数字**的模糊量词。
  //
  // 为什么单列（2026-12-11 抓到的真 bug）：
  //   「副业月入过万」是收益类标题里最常见的写法，但上面两步都抽不出来 ——
  //   「过万」前面没有数字，阿拉伯数字正则匹配不到；
  //   中文数字正则要求「数字+量词」，「过」也不是数字。
  //   实测 detectFabricatedNumbers('', '副业月入过万') → added=[]，**零检出**。
  //   也就是说这条最容易被 AI 编的写法，恰好是唯一逃过数字校验的。
  //
  // 处理：归一成下界值（过万→10000）。用下界而不是 10000 这种精确值，
  // 是因为它表达的是「一万以上」这个区间；比对时按数量级对齐即可。
  // ⚠️ 必须带「过/上/破/超」这类前导词，不能单独匹配「万」——
  //    「万」在「万一」「万物」里到处都是，裸匹配会疯狂误报。
  var APPROX = [['过万', 10000], ['上万', 10000], ['破万', 10000], ['超万', 10000],
    ['过亿', 100000000], ['上亿', 100000000], ['破亿', 100000000], ['超亿', 100000000]];
  for (var q = 0; q < APPROX.length; q++) {
    if (t.indexOf(APPROX[q][0]) >= 0) push(APPROX[q][1]);
  }
  return out;
}

/**
 * 判新标题里有没有**原热点没有的数字**。
 *
 * @returns {{fabricated:boolean, added:string[], orig:string[], neu:string[]}}
 */
export function detectFabricatedNumbers(origTitle, newTitle) {
  var orig = extractNumbers(origTitle);
  var neu = extractNumbers(newTitle);
  var added = neu.filter(function (x) { return orig.indexOf(x) < 0; });
  return { fabricated: added.length > 0, added: added, orig: orig, neu: neu };
}

/**
 * 剥离未证实数字：把含编造数字的**子句**删掉，尽量保住句子结构。
 *
 * 为什么不「把数字换成 XX」：
 *   「我测了XX天，每天省出约XX小时」读起来像表单占位符，比没有更糟。
 *
 * 切分粒度用「，：；、」这类**子句**级标点，不用「。」：
 *   实测「只留下这7款：我测了3天，每天省出约1小时」要能切成四段，
 *   只删后两段、保住「7款」这一段（它是原热点里真有的）。
 *
 * ⚠️ 但「删子句」不是无脑删 —— 实测发现位置决定安全性：
 *   A「装了20款…只留下这7款，每天节省约1小时」   删末尾 → 主干完整 ✓
 *   B「AI狂飙4年，我实测过的12个提效流程，哪些还能用」删中间 → 「AI狂飙4年，哪些还能用」✗
 *     钩子（我实测过12个流程）被删掉了，剩下的是个空洞的半句 —— 比原题还没吸引力。
 * 所以：
 *   - **末尾**的子句含编造数字 → 直接删（那是 AI 补的「可信度尾巴」，删掉不损失信息）
 *   - **中间/开头**的子句含编造数字 → 不删。它是标题的钩子，删了就散了。
 *     宁可整条退回原热点标题（原题至少是真实事件），也不要一个空洞残句。
 *
 * @returns {{title:string, removed:string[], degraded:boolean}}
 *   removed 为被删子句原文（带编造数字），留档可查
 *   degraded = true 表示「修不了」，调用方应退回原热点标题
 */
export function stripUnverifiedNumbers(origTitle, newTitle) {
  var neu = String(newTitle || '');
  if (!neu) return { title: neu, removed: [], degraded: true };
  // 保留分隔符一起切割，便于原样重连
  var parts = neu.split(/([，,：:；;、])/);
  var segs = [];   // [{ text, sepBefore }]
  var pendingSep = '';
  for (var i = 0; i < parts.length; i++) {
    var p = parts[i];
    if (/^[，,：:；;、]$/.test(p)) { pendingSep = p; continue; }
    if (!p.trim()) continue;
    segs.push({ text: p, sepBefore: pendingSep });
    pendingSep = '';
  }
  if (!segs.length) return { title: neu, removed: [], degraded: true };

  var removed = [];
  var keep = segs.map(function (s) { return true; });

  for (var k = segs.length - 1; k >= 0; k--) {
    var fab = detectFabricatedNumbers(origTitle, segs[k].text);
    if (!fab.fabricated) continue;
    // 只有末尾子句可以删。倒序扫，删掉末尾后新的末尾才允许继续删 ——
    // 「A，我测了3天，每天省1小时」这两段连着的尾巴都该删。
    if (k === segs.length - 1 || !keep.slice(k + 1).some(Boolean)) {
      keep[k] = false;
      removed.unshift(segs[k].text.trim() + '（' + fab.added.join('/') + '）');
      continue;
    }
    // 中间/开头含编造数字：不能删，判修不了。
    // 不硬删的原因见函数头注释 B 例：删完剩「AI狂飙4年，哪些还能用」，钩子没了。
    // 也要把这一段记进 removed —— 否则 degraded 但 removed 为空，
    // 飞书上只看到「退回原题」却看不出是哪个数字惹的，等于没法追。
    removed.unshift(segs[k].text.trim() + '（' + fab.added.join('/') + '·非末尾不能删）');
    return { title: neu, removed: removed, degraded: true };
  }

  // 重连：保住原分隔符，第一个保留段不带前置分隔符
  var title = '';
  var first = true;
  for (var j = 0; j < segs.length; j++) {
    if (!keep[j]) continue;
    if (!first && segs[j].sepBefore) title += segs[j].sepBefore;
    title += segs[j].text;
    first = false;
  }
  title = title
    .replace(/[，,：:；;、]{2,}/g, function (s) { return s[s.length - 1]; })
    .replace(/^[，,：:；;、]+/, '')
    .replace(/[，,：:；;、]+$/, '')
    .trim();

  // 降级判定：删完之后要是只剩半句，也别硬用残句。
  //   实测「Qwen4 开源后，我用 32GB 显卡跑了三天，vLLM 比 Ollama 快 4 倍」
  //   三个子句有两个含编造数字，删完只剩「Qwen4 开源后」—— 这不是标题，是半句话。
  // 判据：剩下的不到原题一半长，或不到 8 个字 → 判「修不了」。
  // 不在这里直接返回 origTitle，是因为「退回原题」是本流程的明确策略（与锚定失败同一处理），
  // 由主流程统一决定，比藏在校验函数里好追踪。
  var origLen = String(origTitle || '').replace(/\s+/g, '').length;
  var keptLen = title.replace(/\s+/g, '').length;
  var degraded = !title || keptLen < 8 || (origLen > 0 && keptLen < origLen * 0.5);

  return { title: title, removed: removed, degraded: degraded };
}

/**
 * 给正文类字段里的未证实数字**打标记**（不删，正文删了就读不成句）。
 *
 * 为什么标题用删、正文用标：
 *   标题不能带假数字 —— 假数字是标题的钩子，删掉不影响语义完整（「我测了3天」删掉，
 *   「只留下这7款」照样成立）。正文是说明性文字，「真实的耗时对比数据（8小时 vs 22分钟）」
 *   删掉后半句就读不通，只能就地标注，让人一眼看到「这几个数得自己核」。
 *
 * 实测漏点（2026-12-09）：标题的编造数字剥干净了，content_value 里
 * 「真实的耗时对比数据（8 小时 vs 22 分钟）」原样漏出 —— 同一批假数字换了个字段跑掉。
 *
 * ⚠️ 正文的误报率比标题高得多，判据必须更严：标题里的数字几乎都是「承诺的收益」，
 *   正文里的数字大量是「写法说明」（附 3 个示例、分 2 步、5 个要点）—— 那不是数据。
 *   所以这里只对**带度量单位的数字**报警：8 小时、22 分钟、3 天、4 倍、32GB、20 万、4500 元、90%。
 *   不带单位的裸数字（附 3 个示例、分 2 步）放过 —— 它们是结构描述，不是可验证的事实主张。
 *
 * @returns {string} 命中时在原文字前面加提示；不命中原样返回
 */
var MEASURED_UNIT = /(小时|分钟|秒钟|秒|天|周|个月|年|倍|GB|MB|KB|TB|元|万元|亿美元|亿|万|%|％|个百分点)/;
export function markUnverifiedNumbers(origTitle, text) {
  var s = String(text || '');
  if (!s) return s;
  var orig = extractNumbers(origTitle);
  // 抽「数字+紧跟单位」的度量表达，只有这类才算数据主张
  var measured = [];
  var re = /([0-9]+(?:\.[0-9]+)?)\s*([^\s，。、；：）)]{0,3})/g;
  var m;
  while ((m = re.exec(s)) !== null) {
    var n = Number(m[1]);
    if (!isFinite(n)) continue;
    // 数字后面紧跟的那一小段里出现了度量单位，才当作数据
    var tail = m[2] || '';
    if (!MEASURED_UNIT.test(tail)) continue;
    var key = String(Math.round(n * 100) / 100);
    if (orig.indexOf(key) < 0 && measured.indexOf(key) < 0) measured.push(key);
  }
  if (!measured.length) return s;
  return '⚠️ 含未核实数字（' + measured.join('/') + '，原热点无此数据，需自行验证）：' + s;
}

/**
 * 档位与事实的**自洽约束**。
 *
 * 实测发现：AI 会给出「噪音」档但事实全是 true，或给出「高价值」档但事实全是 false——
 * 档位和事实各说各话（两次独立评里甚至互相矛盾）。
 * 档位是「结论」，事实是「理由」，理由和结论冲突时**以理由为准**往下压：
 * 一个连「人群明确」「标题结构」都不成立的选题，不可能真是高价值。
 *
 * 这不是为了「修正模型」，而是拒绝接受自相矛盾的评估结果。
 *
 * @param {string} tierId AI 给的档位
 * @param {object} flags normalize 后的事实
 * @returns {{tier:string, adjusted:boolean, why:string}}
 */
export function reconcileTier(tierId, flags) {
  var t = TIER_BY_ID[tierId];
  if (!t) return { tier: null, adjusted: false, why: '档位无效' };

  // ⓿ 标题党硬拦：提示词写了「不奖励夸张标题」实测无效（「震惊！99%…」拿到 8.42），
  //    这条必须用规则算，不能指望模型自觉。命中即整体降一档，极强信号直接压到低优先。
  var cb = detectClickbait(flags._title);
  if (cb.clickbait) {
    if (cb.severe) {
      return { tier: 'low', adjusted: true, why: '标题党（' + cb.hits.join('/') + '），压到低优先档' };
    }
    var downOne = { breakthrough: 'high', high: 'interesting', interesting: 'low', low: 'noise', noise: 'noise' };
    return { tier: downOne[t.id] || t.id, adjusted: true,
      why: '标题党（' + cb.hits.join('/') + '），降一档' };
  }

  // 数成立了几项
  var hitCount = 0, total = 0;
  POSITION_SIGNALS.forEach(function (sig) { total += 1; if (flags[sig.key]) hitCount += 1; });

  // 硬约束按「压得最狠」到「压得最轻」排 —— 顺序不能反：
  // 事实全 false 时 structure 也必然 false，若先查 structure 只会压到「有意思」，
  // 一个连人群、素材、时效、结构全都不成立的选题却停在「有意思」，压得不够。
  var isHigh = t.id === 'breakthrough' || t.id === 'high';

  // ① 合规有隐患：最高优先，直接到底
  if (!flags.risk && isHigh) {
    return { tier: 'low', adjusted: true, why: '合规有隐患，压到低优先档' };
  }
  // ② 事实几乎全不成立却给了高档 = 自相矛盾
  if (hitCount <= 2 && isHigh) {
    return { tier: 'low', adjusted: true, why: '仅 ' + hitCount + '/' + total + ' 项事实成立，不支撑高档' };
  }
  // ③ 标题结构不成立 = 看不出讲什么，不能进高档
  if (!flags.structure && isHigh) {
    return { tier: 'interesting', adjusted: true, why: '标题结构不成立，压到有意思档' };
  }
  // 「突破」档必须四项以上成立且含一手素材（突破的门槛是别人做不到）
  if (t.id === 'breakthrough' && (!flags.material || hitCount < 5)) {
    return { tier: 'high', adjusted: true, why: '突破档要求一手素材且事实基本全立，降为高价值' };
  }
  return { tier: t.id, adjusted: false, why: '' };
}

/**
 * 热点阶段的档位自洽约束（与 reconcileTier 分开，别混用）。
 *
 * 为什么必须单独一份（2026-12-09 端到端实测抓到的 bug）：
 *   第 1 段判完热点后，主流程拿 `g.flags`（4 项**热点**判据）去调 `reconcileTier`，
 *   而 `reconcileTier` 是按 6 项**选题**判据统计 hitCount 的。
 *   `angle/material/structure/risk/timeWindow` 全是 undefined → hitCount=1 →
 *   触发「hitCount<=2 却给了高档 = 自相矛盾」→ 压到低优先 → 被 passTier 判死。
 *   实测病例：「Claude Code 新增子代理编排，长任务可拆成并行分支」
 *   4 项热点判据全立、可做度 1.0，却输出「不做 / 低优先 / 5.9」。
 *   一个赛道正中、读者关心、事件真实的 AI 工具更新，在自洽约束这一步被误杀。
 *
 *   根因不是某一项判据写错，而是**两套判据的字段名重叠了一部分（audience）、
 *   语义又不同**（选题的「人群明确」问的是「这条选题有没有写清给谁看」，
 *   热点的「人群关切」问的是「这类读者会不会关心这件事」）。
 *   共享一个校验函数就必然串味。
 *
 * 热点阶段的自洽逻辑比选题阶段简单得多 —— 因为此时只有 4 项，且都直接可答：
 *   - 赛道不相关却给了高档 → 自相矛盾，压到低优先（这是最要命的一条）
 *   - 人群不关心却给了高档 → 压到「有意思」
 *   - 事件不真实（传闻/标题党）→ 直接压到噪音
 *   - 「突破」档要求 4 项全立（热点阶段没有「一手素材」可言，不拿它卡突破）
 *
 * @param {string} tierId AI 给的档位
 * @param {object} flags normalizeHotspotFlags 后的 4 项
 * @returns {{tier:string, adjusted:boolean, why:string}}
 */
export function reconcileHotspotTier(tierId, flags) {
  var t = TIER_BY_ID[tierId];
  if (!t) return { tier: null, adjusted: false, why: '档位无效' };
  var f = flags || {};

  var isHigh = t.id === 'breakthrough' || t.id === 'high';

  // ① 事件不真实：传闻/标题党 → 噪音。这条压得最狠，先判。
  if (!f.real) {
    return { tier: 'noise', adjusted: true, why: '事件不真实（传闻/标题党），压到噪音档' };
  }
  // ② 赛道不相关却给高档：自相矛盾。赛道是账号定位的根，跑偏必须到底。
  if (!f.lane && isHigh) {
    return { tier: 'low', adjusted: true, why: '赛道不相关，不支撑高档' };
  }
  // ③ 人群不关心却给高档：压一档到「有意思」
  if (!f.audience && isHigh) {
    return { tier: 'interesting', adjusted: true, why: '人群关切不成立，压到有意思档' };
  }
  // ④ 「突破」要求 4 项全立。热点阶段不查「一手素材」——
  //    那是选题阶段的概念，此时标题还没写，问了也只会拿到 false。
  if (t.id === 'breakthrough' && (!f.real || !f.audience || !f.lane || !f.window)) {
    return { tier: 'high', adjusted: true, why: '突破档要求 4 项热点判据全立，降为高价值' };
  }
  return { tier: t.id, adjusted: false, why: '' };
}

/**
 * 双评口径。
 *
 * SCORE_CALLS=2：同一选题独立评两次，取「保守合并」而非平均：
 *   - 两次都落到同一档 → 用该档，微调取两次的较小值（悲观）
 *   - 两次落在相邻档 → 取较低那档（保守：拿不准就不往上抬）
 *   - 两次相差 ≥2 档 → 判「不稳定」，不自动通过，交人工
 *
 * 为什么不取平均：平均会把「一次说突破、一次说噪音」算成「有意思」，
 * 那是把一个明显的判断分歧抹平成中间值 —— 正是原七维加权犯的同一个错。
 */
export var SCORE_CALLS = 2;
export var MAX_TIER_GAP = 1;

/** 按 id 取档 */
export function tierOf(id) {
  return TIER_BY_ID[id] || null;
}

/** 按分数反查档（老数据没有 tier 字段时用） */
export function tierOfScore(score) {
  var s = Number(score || 0);
  for (var i = 0; i < TIERS.length; i++) {
    if (s >= TIERS[i].min) return TIERS[i];
  }
  return TIERS[TIERS.length - 1];
}

/** 档位 id → 中文标签 */
export function tierLabel(id) {
  var t = TIER_BY_ID[id];
  return t ? t.label : id;
}

/**
 * 档内给分：把「档位 + 档内位置(0-1)」换成最终分。
 * @param {string} tierId
 * @param {number} pos 0=档底 1=档顶
 */
export function scoreInTier(tierId, pos) {
  var t = TIER_BY_ID[tierId];
  if (!t) return 0;
  var p = Math.max(0, Math.min(1, Number(pos) || 0));
  var v = t.min + (t.max - t.min) * p;
  return Math.round(v * 100) / 100;
}

/**
 * 由**可观察的事实**推档内位置，不再让 AI 自己给。
 *
 * 为什么（2026-12-08 实测）：把「档内位置 0~1」交给 AI，它清一色给 0.5~0.7 ——
 * 8 条测试里 0.6 出现 4 次、0.65 出现 3 次。这跟「直接打 1-10 分」掉进同一个坑：
 * 模型面对无锚定的连续量必然回中位数，只是这次小数更小、更隐蔽。
 *
 * 换成数**可数的事实**：下面每一项都是能从选题里读出「有/没有」的，
 * 有就加分。这样档内位置是算出来的，同一输入必然同一输出（可复现），
 * 也解释了为什么是这个分 —— 人能看懂每个 +0.15 从哪来。
 */
export var POSITION_SIGNALS = [
  // field = **JSON 里用的精确键名**，必须和提示词一字不差；
  // label = 给人看的说明，允许带括号补充。
  // 曾拿 label 切括号当键名去匹配（label 是「人群明确到可指认」，JSON 键是「人群明确」），
  // 结果 6 项里 3 项永远读不到 → 所有选题 pos 恒为 0.3，看着像「模型判断稳定」。
  { key: 'angle', field: '角度具体', label: '角度具体（不是「用AI提效」这种谁都能写的）', weight: 0.22 },
  { key: 'audience', field: '人群明确', label: '人群明确（具体到可指认的职业/处境）', weight: 0.18 },
  { key: 'material', field: '一手素材', label: '一手素材（亲测数据、现场照片、独家信源）', weight: 0.22 },
  { key: 'timeWindow', field: '时效窗口', label: '时效窗口（现在做还有意义）', weight: 0.15 },
  { key: 'structure', field: '标题结构', label: '标题结构（能看出讲什么、给谁看、钩子在哪）', weight: 0.15 },
  { key: 'risk', field: '合规无隐患', label: '合规无隐患（不涉隐私/医疗/荐股）', weight: 0.08 },
];

/**
 * 按事实算档内位置。
 * @param {object} flags { angle:true, audience:true, ... } 缺省视为 false
 * @returns {{pos:number, hits:string[], misses:string[]}}
 */
export function positionFromFacts(flags) {
  var f = flags || {};
  var pos = 0, hits = [], misses = [];
  POSITION_SIGNALS.forEach(function (s) {
    if (f[s.key]) { pos += s.weight; hits.push(s.label); }
    else misses.push(s.label);
  });
  return {
    pos: Math.round(Math.min(1, pos) * 100) / 100,
    hits: hits,
    misses: misses,
  };
}

/**
 * 两次独立评分合并。
 *
 * @param {Array<{tier:string, pos?:number}>} calls 长度应为 SCORE_CALLS
 * @returns {{tier:string|null, score:number, stable:boolean, reason:string, calls:Array}}
 */
export function mergeCalls(calls) {
  var list = (Array.isArray(calls) ? calls : []).filter(function (c) {
    return c && TIER_BY_ID[c.tier];
  });
  if (!list.length) {
    return { tier: null, score: 0, stable: false, reason: '两次都没给出有效档位', calls: [] };
  }
  if (list.length === 1) {
    var only = list[0];
    return {
      tier: only.tier,
      // 单次评分的可信度低，取档底（悲观）
      score: scoreInTier(only.tier, 0),
      stable: false,
      reason: '只拿到 1 次有效评分，取档底保守处理',
      calls: list,
    };
  }

  var a = list[0], b = list[1];
  var ia = TIERS.findIndex(function (t) { return t.id === a.tier; });
  var ib = TIERS.findIndex(function (t) { return t.id === b.tier; });
  var gap = Math.abs(ia - ib);

  if (gap === 0) {
    var posMin = Math.min(Number(a.pos) || 0, Number(b.pos) || 0);
    return {
      tier: a.tier,
      score: scoreInTier(a.tier, posMin),
      stable: true,
      reason: '两次同档',
      calls: list,
    };
  }
  if (gap <= MAX_TIER_GAP) {
    // 相邻档：取较低那档的档顶（保守但不至于一棍打死）
    var lower = ia > ib ? a : b;
    return {
      tier: lower.tier,
      score: scoreInTier(lower.tier, 1),
      stable: true,
      reason: '两次落在相邻档，取较低档',
      calls: list,
    };
  }
  // 相差 ≥2 档：模型自己都不确定，不自动通过
  return {
    tier: null,
    score: 0,
    stable: false,
    reason: '两次评分相差 ' + gap + ' 档，判断不稳定，需人工',
    calls: list,
  };
}

/**
 * 给提示词用的档位说明（自动生成，避免手写漂移）。
 */
export function tierPromptBlock() {
  return TIERS.map(function (t) {
    return '- ' + t.label + '（' + t.min + '~' + t.max + '）：' + t.anchor;
  }).join('\n');
}

// ============================================================
// 两阶段：热点门槛 + 选题改写
// ============================================================
//
// 为什么拆（2026-12-09 诊断，实测证据）：
//   旧流程在同一次 AI 调用里做两件事：**先改写标题、再给改写结果打分**。
//   输出 JSON 里 `选题标题` 和 `档位` 一起出来。这等于让模型给自己的作业打分 ——
//   它照着自己的要求写标题，再评这个标题「角度具体」「人群明确」「标题结构」，
//   必然三项都 true。实测 214 条里 94.9% 的 6 项事实成立 ≥5 项，
//   79.9% 恰好是 pos=0.78（只缺「一手素材」），分数塌缩到 8.61。
//
//   更严重的是**流程里没有否决权**：AI 的任务是「把这条热点包装成我们的选题」，
//   没有「这条热点不该做」这个选项。于是库里出现了
//     「金正恩逛天津麻花」→「用AI拆解金正恩天津行程：30分钟生成商业分析报告」
//     「中国从法国追索被盗文物」→「AI 追文物：用 4 个提示词…」
//   这些新闻和「AI 提效」账号毫无关系，却被硬套成选题。
//
// 拆成两段：
//   第 1 段「热点门槛」：只看原热点，回答「这个号能不能做」+ `可做(true/false)`。
//     不可做的直接出局，**不做改写** —— 这是旧流程缺的那个否决权。
//   第 2 段「选题改写」：只对过门槛的热点，产出标题/角度/人群。
//
// 第二段不再评「角度具体/标题结构」—— 那些是它自己写出来的，自评没有信息量。
// 评的是「这条热点的可利用素材够不够」，这是客观的、不由改写质量决定的。

/**
 * 热点级判据（第 1 段用）。
 *
 * 与 POSITION_SIGNALS 的区别（别混用）：
 *   POSITION_SIGNALS 评的是「**一条选题**值不值得做」，所以有「标题结构」「角度具体」——
 *   这些在选题已成形时才有意义。
 *   HOTSPOT_SIGNALS 评的是「**一条原热点**能不能被这个号用」，此时标题还没写、
 *   角度还没定，所以判的是素材本体：事件是否真实、是否有可指的读者关切、
 *   是否在账号赛道内、是否有时效。
 *
 * 每项都必须是**看热点本身就能回答**的，不能依赖「我们打算怎么写」。
 */
export var HOTSPOT_SIGNALS = [
  { key: 'real', field: '事件真实', label: '事件真实（有明确主体和事实，不是传闻/标题党）', weight: 0.25 },
  { key: 'audience', field: '人群关切', label: '人群关切（我们的读者会关心这件事）', weight: 0.30 },
  { key: 'lane', field: '赛道相关', label: '赛道相关（能落在账号定位的题材范围内）', weight: 0.30 },
  { key: 'window', field: '时效在场', label: '时效在场（现在做还有意义）', weight: 0.15 },
];

/**
 * 按热点判据算「可做度」。
 *
 * 用途不是为了排序（排序靠档位+热度），而是**给否决一个量化依据**：
 * `lane`（赛道相关）权重 0.30 + `audience`（人群关切）0.30 合计 0.60，
 * 意味着「赛道不相关」或「读者不关心」任一项为 false，最高只有 0.70，
 * 达不到 0.8 的准入门槛 —— 这是刻意设计的「一票否决」效果。
 *
 * @returns {{usability:number, hits:string[], misses:string[]}}
 */
export function hotspotUsability(flags) {
  var f = flags || {};
  var score = 0, hits = [], misses = [];
  HOTSPOT_SIGNALS.forEach(function (s) {
    if (f[s.key]) { score += s.weight; hits.push(s.label); }
    else misses.push(s.label);
  });
  return {
    usability: Math.round(Math.min(1, score) * 100) / 100,
    hits: hits,
    misses: misses,
  };
}

/**
 * 热点准入门槛：可做度低于这个值直接淘汰，不进第 2 段。
 *
 * 0.8 的来由：4 项权重和 = 1.0，
 *   - 全立 = 1.00 → 进
 *   - 缺时效(0.15) = 0.85 → 进（热点稍旧但仍可做）
 *   - 缺真实(0.25) = 0.75 → **出局**（传闻/标题党不该做）
 *   - 缺人群关切(0.30) = 0.70 → **出局**
 *   - 缺赛道(0.30) = 0.70 → **出局**
 * 即：真实/人群/赛道 三项任一缺失即出局，只有「时效」是宽容项。
 * 这个分配是刻意的 —— 时序会自己解决（旧热点下次采集不再进来），
 * 而赛道跑偏做出来的内容会直接伤害账号定位。
 */
export var HOTSPOT_MIN_USABILITY = 0.8;

/** 热点事实归一化（与 _normalizeFacts 同一套保守规则：认不出当 false） */
export function normalizeHotspotFlags(raw) {
  var obj = raw && typeof raw === 'object' ? raw : {};
  var out = {};
  var truthy = function (v) {
    return v === true || v === 'true' || v === 1 || v === '是' || v === '有';
  };
  HOTSPOT_SIGNALS.forEach(function (sig) {
    var v = obj[sig.key];
    if (v == null) v = obj[sig.field];
    out[sig.key] = truthy(v);
  });
  return out;
}

/**
 * 档内位置：**由热度排名决定，与门槛解耦**。
 *
 * 为什么必须换掉「拿可做度当档内位置」（2026-12-10 实测诊断）：
 *   原实现 `pos = g.usability`（热点可做度），而可做度同时是**准入门槛**（>=0.8 才进）。
 *   4 项判据权重 real .25 / audience .30 / lane .30 / window .15 加起来正好 1.00，
 *   穷举 16 种组合后，**能过 0.8 门槛的只有两种**：
 *     0.85 = real+audience+lane（缺时效）
 *     1.00 = 全立
 *   于是 pos 恒为 0.85 或 1.00，映射到「高价值」档（7.6~8.9）后只剩 **8.71 / 8.9** 两个值。
 *   实测库里 27 条：8.9 有 8 条、8 有 4 条、7 有 14 条、5 有 1 条 —— 分数彻底失去区分度，
 *   人没法从分数看出该先做哪条。
 *
 *   根因是**一个量承担了两个职责**：门槛要的是「过/不过」（天然二值），
 *   档内位置要的是「同档里排多前」（必须有分布）。用二值量当连续量，必然坍缩。
 *   这跟最初七维加权「方差压缩」是同一类错误的不同表现：都指望一个被压缩的量提供排序信息。
 *
 * 换成**排名分位**（percentile rank），不假设分布：
 *   热度分从 28 万到 2731 万，跨两个数量级且严重右偏，线性归一化会让 90% 的题挤在底部；
 *   排名分位只用「比多少条高」，天然均匀铺满 0~1，且同一批输入必然同一输出（可复现）。
 *
 * @param {number} heat 本条热度分
 * @param {Array<number>} pool 同批参与评估的全部热度分
 * @returns {number} 0~1，0=本批最冷 1=本批最热；数据不足时回 0.5（中性，不惩罚）
 */
export function positionFromHeat(heat, pool) {
  var h = Number(heat);
  var arr = (Array.isArray(pool) ? pool : []).map(Number).filter(function (v) {
    return isFinite(v) && v > 0;
  });
  // 只有一条或没有热度数据：给中性位置，不要编造区分度
  if (!isFinite(h) || h <= 0 || arr.length < 2) return 0.5;
  var below = 0, equal = 0;
  for (var i = 0; i < arr.length; i++) {
    if (arr[i] < h) below += 1;
    else if (arr[i] === h) equal += 1;
  }
  // 并列取平均位次，避免同热度因遍历顺序不同得到不同分
  var pos = (below + equal / 2) / arr.length;
  return Math.round(Math.max(0, Math.min(1, pos)) * 100) / 100;
}

/**
 * 按「新鲜度」算档内位置 —— 给**没有热度字段**的源用（RSS 资讯流）。
 *
 * 为什么需要另一把尺子（2026-12-10 实测）：
 *   RSS 2.0 / Atom 标准里**没有热度字段**，sspai / ithome / HN 三个源
 *   采回来 heat_score 恒为 null（实测 80 条里 0 条有热度）。
 *   这类选题原来一律落到 positionFromHeat 兜底的 0.5 → 全部挤在同一个分 8.25，
 *   半个选题库（17/34 条）在排序上等于没有信息。
 *
 *   但 RSS 有一条可靠且真实的信号：`published_at`。资讯的价值本就在于时效，
 *   「3 小时前发的」确实该排在「3 天前发的」前面。用它不编造、有依据。
 *
 * 口径：越新 → 位置越高。并列按名次均分，保证可复现。
 *
 * @param {string|number} publishedAt ISO 时间串或毫秒时间戳
 * @param {Array<string|number>} pool 同源参与评估的全部发布时间
 * @returns {number} 0~1，1=最新；数据不足时回 0.5（中性，不惩罚）
 */
export function positionFromRecency(publishedAt, pool) {
  var t = _toMs(publishedAt);
  var arr = (Array.isArray(pool) ? pool : [])
    .map(_toMs)
    .filter(function (v) { return isFinite(v) && v > 0; });
  if (!isFinite(t) || t <= 0 || arr.length < 2) return 0.5;
  var below = 0, equal = 0;
  for (var i = 0; i < arr.length; i++) {
    if (arr[i] < t) below += 1;
    else if (arr[i] === t) equal += 1;
  }
  // 比它旧的越多 → 它越新 → 位置越高。
  // ⚠️ 符号别写反：旧 = arr[i] < t，所以「更新的数量」= 池里比它小的个数即 below 的对立面。
  //    正确写法就是 below/arr.length —— below 统计的是「比它旧的条数」，
  //    旧条数越多说明它越新，位置越高。第一版写成 (length - below) 正好把方向翻反，
  //    最新一条拿到 0.1、最旧一条拿到 0.9（[P] 组断言当场抓到）。
  var pos = (below + equal / 2) / arr.length;
  return Math.round(Math.max(0, Math.min(1, pos)) * 100) / 100;
}

function _toMs(v) {
  if (v == null || v === '') return NaN;
  if (typeof v === 'number') return v;
  var s = String(v).trim();
  if (!s) return NaN;
  // 飞书日期字段返回毫秒数或 ISO 串，两种都要吃
  if (/^\d+$/.test(s)) return Number(s);
  var d = Date.parse(s);
  return isFinite(d) ? d : NaN;
}

/**
 * 合并「热度分位」与「可做度」得到最终档内位置。
 *
 * ⚠️ 这里踩过一次坑，记下来（2026-12-10 自测抓到的）：
 *   第一版写 `pos = 热度分位*0.8 + 可做度归一*0.2`，结果出现**倒挂**：
 *   热度 p25 但可做度 0.85 的题（pos 0.17）排到了
 *   热度 p0 但可做度 1.0 的题（pos 0.24）后面 —— 更热的反而靠后。
 *   根因：可做度的 0.2 权重**大于**相邻两名之间的排名间距（1/池大小），
 *   于是它能把一条题跨过好几名。而「先做哪条」这个决策里，热度是主序，可做度只能是并列时的次序。
 *
 * 修法：让可做度的贡献**严格小于一个名次间距**，它就只能在「热度相同/极近」时才起作用。
 *   tieBreak = (名次间距) * 0.5 * 可做度归一
 *   → 可做度为 1.0 时最多提升半个名次，永远不会跨过下一个人。
 *   这样既保证「热度优先」不倒挂，又保留「同样热的两条，判据更全的靠前」。
 *
 * @param {number} heatPos positionFromHeat 的结果
 * @param {number} usability 热点可做度（0~1，门槛 0.8）
 * @param {number} poolSize 本批热度条目数（决定名次间距 1/poolSize）
 */
export function blendPosition(heatPos, usability, poolSize) {
  var hp = Math.max(0, Math.min(1, Number(heatPos) || 0));
  var u = Number(usability);
  // 可做度归一到「过门槛之后」的区间：0.8 → 0，1.0 → 1
  var un = isFinite(u) ? Math.max(0, Math.min(1, (u - HOTSPOT_MIN_USABILITY) / (1 - HOTSPOT_MIN_USABILITY))) : 0;
  var n = Number(poolSize);
  var gap = (isFinite(n) && n > 1) ? 1 / n : 0;
  // 最多半个名次，保证不倒挂
  var pos = hp + gap * 0.5 * un;
  return Math.round(Math.max(0, Math.min(1, pos)) * 100) / 100;
}


/**
 * 档位 → 飞书 priority 选项（只能是 高/中/低）。
 *
 * 为什么单独抽出来（2026-12-10 实测）：
 *   原写法 `priority = total >= 8 ? '高' : total >= 6 ? '中' : '低'`，
 *   但「高价值」档的分值区间是 7.6~8.9，>=8 占 76% ——
 *   实测库里 34/34 条全是「高」，字段等于没有。
 *   根因还是同一个：**用连续量去切语义档**，阈值必然随分布漂移。
 *
 *   档位是语义判断（突破/高价值/有意思/低价值），priority 就该直接映射，
 *   不再经过分数这个中间量。
 */
export var PRIORITY_BY_TIER = {
  breakthrough: '高',
  high: '高',
  interesting: '中',
  low: '低',
  noise: '低',
};

/** 反向映射，只给「老数据只有 priority」的重算脚本用 */
export var TIER_BY_PRIORITY = { 高: 'high', 中: 'interesting', 低: 'low' };

/**
 * 打破并列的二级排序（2026-12-10，治「4 条并列第 1」）。
 *
 * 问题：`trend_score` 是「档位 + 档内位置(0~1)」映射出来的。
 *   档内位置用的是**按源分池的排名分位**（上午修的跨平台混池 bug），
 *   于是「微博第 1 名」和「HN 第 1 名」分位都是 1.0 → 都是 8.9 → 4 条并列第一。
 *   这是分池修法的必然代价：公平了（不比绝对值），但顶部会撞。
 *
 * 行业做法（yonatangross/prioritization skill，303 star）：
 *   「Everything is top priority」的修法是 **Force ranking, no ties**，
 *   但**不许回到跨目标比较**（"Only compare within the same objective"）。
 *
 * 所以这里不用「热度绝对值」（那正是上午修掉的 bug：微博 28 万 vs 头条 2731 万），
 * 而用三个**同维度、可解释、已有数据**的信号依次比较：
 *   ① 可做度（account_fit_score）—— 同样热的两条，判据更全的先做
 *   ② 新鲜度（published_at）      —— 同样可做，更新的先做
 *   ③ 信源可信度（T1 > T2）        —— 前两项都相同，一手源优先于热榜聚合
 *
 * 三项都是「这条内容本身的属性」，不是「它所在平台有多大」，所以不会重蹈混池覆辙。
 *
 * @param {object} a 选题（需含 trend_score / account_fit_score / published_at / source_tier）
 * @param {object} b 同上
 * @returns {number} 负数 a 在前（降序排序用 b - a）
 */
/**
 * account_fit_score 的量纲归一（2026-12-11）。
 *
 * 这一列历史上混过两种口径，`compareTopics` 直接比数字会得出相反结论：
 *   ① 老数据（rescore.mjs 七维流程）：存的是**账号匹配 1~10 分**，越大越好
 *   ② 新数据（evaluateTrends 两段流程）：存的是**可做度 0~1**（gateUsability），越大越好
 * 两者都是「越大越好」，但 0~1 里的 1 是满分，1~10 里的 1 是最低分 ——
 * 实测前四条 `fit=1`（可做度 100%，该排前面）与后两条 `fit=7`（账号匹配 7 分，中等）
 * 放在一起直比，1 < 7，「满分的」被排到「中等的」后面，破并列逻辑直接反了。
 *
 * 判据（不做模型调用，纯确定性）：
 *   - 值在 0~1 之间 → 可做度口径，直接用它
 *   - 值 > 1        → 1~10 口径，除以 10 归一到 0~1
 *   - 缺失/非数     → 0（排最后，不假装知道）
 *
 * ⚠️ 边界：恰好等于 1 时按可做度解释（1.0 = 满分）。1~10 口径下的 1 分是极低分，
 *    但那种选题本来就不会进库（minScore=7），所以这里取「可做度满分」是无害的偏保守选择。
 */
function _fitValue(v) {
  var n = Number(v);
  if (!isFinite(n) || n <= 0) return 0;
  if (n <= 1) return n;          // 可做度口径（0~1）
  return Math.min(1, n / 10);    // 账号匹配口径（1~10）
}

export function compareTopics(a, b) {
  // 字段名兼容：trend_score 是权威字段名，score 是日报/看板的展示名。
  // 2026-12-11 踩过一次坑：调用方 map 出 `score`，这里只读 `trend_score`，
  // 于是两边都是 0 → 主序失效 → 排序退化成「按可做度、新鲜度」，
  // 高分选题被排到低分后面（8.51 掉到第 6，7.86 排第 1）。加回退后再不会静默失效。
  var sa = Number(a && (a.trend_score != null ? a.trend_score : a.score)) || 0;
  var sb = Number(b && (b.trend_score != null ? b.trend_score : b.score)) || 0;
  if (sa !== sb) return sb - sa;                       // ① 主序：分数

  var ua = _fitValue(a && a.account_fit_score);
  var ub = _fitValue(b && b.account_fit_score);
  if (ua !== ub) return ub - ua;                       // ② 可做度

  var ta = _toMs(a && a.published_at);
  var tb = _toMs(b && b.published_at);
  if (isFinite(ta) && isFinite(tb) && ta !== tb) return tb - ta;   // ③ 新鲜度
  if (isFinite(ta) && !isFinite(tb)) return -1;        // 有时间的优先于没时间的
  if (!isFinite(ta) && isFinite(tb)) return 1;

  var ra = (a && a.source_tier) === 'T1' ? 1 : 0;      // ④ 信源可信度
  var rb = (b && b.source_tier) === 'T1' ? 1 : 0;
  if (ra !== rb) return rb - ra;

  // 全同：按标题稳定排序，避免同一批数据每次排出不同顺序（可复现）
  // 字段名兼容同 trend_score/score：选题记录叫 topic_title，日报里叫 title。
  // 2026-12-11 实测：只读 topic_title 时，日报传的是 title，两边都取到空串，
  // localeCompare('','') === 0 → 这一层兜底完全不干活，排序结果随输入顺序漂移。
  var la = String((a && (a.topic_title || a.title)) || '');
  var lb = String((b && (b.topic_title || b.title)) || '');
  return la.localeCompare(lb);
}
