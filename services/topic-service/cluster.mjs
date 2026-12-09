/**
 * 选题撞车检测：主体词抽取 + 主题簇聚类。
 *
 * 为什么推倒重来（2026-12-08 实测）：
 *   原实现用 2-gram 字符交集算相似度，对中文长标题**根本失效**。
 *   库里 7 条航展选题，两两最高才 0.42（阈值 0.55），全部漏判：
 *     「航展现场拍了100张飞机照片，用AI一键批量抠图…」
 *     「航展现场拍了100张照片，用AI 30分钟出完…」
 *   两条明明是同一件事，2-gram 只有 0.42 —— 因为字数越多、措辞差异越稀释交集。
 *   信息量越大、相似度越低，方向是反的。
 *
 * 换的思路：**先认「这事在说什么」，再比「怎么说」**。
 *   ① 主体词：从标题里抽出限定性名词（航展/雪景/Qwen/副业…），这是「在说什么」
 *   ② 主题簇：主体词相同的归为一簇
 *   ③ 簇内判重：只有同簇才需要比角度；不同簇天然是不同选题
 *
 * 关键取舍：**宁可少判撞车，不可把不同选题并到一簇**。
 *   误判撞车会让人丢掉好选题（很难发现）；漏判只是库里多一条（看得见）。
 *   所以主体词表宁窄不宽，宁可用「无主体」标出认不出的，也不硬猜。
 */

// 档位是排序第一依据（见 quotaPick 里的长注释：分数被布尔粒度挤成了几个固定值）。
// score-spec 不反向 import cluster，无循环依赖。
import { tierOfScore, TIERS } from './score-spec.mjs';

/**
 * 主体词表：题材实体。
 * 只收**能把选题区分开**的词 —— 像「AI」「自媒体」这种几乎每条标题都有的词不算主体，
 * 它们是背景词（全库 89% 带「AI」，拿它当主体等于所有选题一簇，毫无意义）。
 *
 * 顺序有意义：靠前的更具体，抽主体词时优先取第一个命中的具体词。
 */
var SUBJECTS = [
  // 具体事件/对象（最能区分选题）
  { key: '航展', re: /航展|珠海航展|飞行表演/, label: '航展' },
  // 雪景：**只收真讲雪景本身的词**。
  // 「大雪」「下雪」「雪天」全部剔除 —— 实测库里 7 条带「大雪」的选题
  // （大雪当天做节气海报 / 大雪后找不到车 / 大雪天不用通勤 / 大雪节气摸鱼 / 大雪节气餐单）
  // 没有一条在讲雪景，全是把「大雪」当**时间由头**讲别的事。
  // 把它们吸进雪景簇会连带吃掉整个「节气」簇（原来 10 条里只有 1 条是真雪景）。
  // 歧义词的判据：一个词能把「海报/找车/通勤/摸鱼」都吸进来，它就是坏的。
  { key: '雪景', re: /雪景|雪乡|雪人/, label: '雪景' },
  { key: '节气', re: /节气|立春|冬至|小寒|大寒|雨水|惊蛰|清明|谷雨/, label: '节气' },
  { key: '国乒', re: /国乒|乒乓|混团|奥运|夺冠/, label: '国乒' },
  { key: '芯片', re: /芯片|半导体|光刻|晶圆|台积电|英伟达.*?芯/, label: '芯片' },
  { key: '显卡', re: /显卡|显存|GPU|RTX|4090|5090/, label: '显卡' },
  { key: '汽车', re: /汽车|特斯拉|比亚迪|宝来|FSD|自动驾驶|车企|新能源车/, label: '汽车' },
  { key: '手机', re: /手机|iPhone|华为|小米|安卓|iOS/, label: '手机' },
  { key: '电脑', re: /电脑|笔记本|Mac(?!\w)|装机|主机/, label: '电脑' },
  { key: '模型', re: /Qwen|GPT|Claude|Gemini|DeepSeek|Llama|大模型|开源模型|本地部署/, label: '大模型' },
  { key: '绘图中', re: /Midjourney|MJ|Stable ?Diffusion|SDXL|文生图|AI ?绘画|AI ?绘图/, label: 'AI绘图' },
  { key: '视频生', re: /Runway|可灵|Sora|文生视频|AI ?视频|视频生成/, label: 'AI视频' },
  { key: '数字人', re: /数字人|克隆音|换脸|直播带货|虚拟主播/, label: '数字人' },
  { key: '播客', re: /播客|podcast|音频节目|电台/, label: '播客' },
  { key: '公众号', re: /公众号|微信推文|订阅号/, label: '公众号' },
  { key: '小红书', re: /小红书|薯条|薯队长|笔记流量/, label: '小红书' },
  { key: '抖音', re: /抖音|DOU\+|抖加|图文带货/, label: '抖音' },
  { key: '副业', re: /副业|搞钱|变现|兼职|睡后收入|第二收入/, label: '副业' },
  // 「职场」「效率」曾是主体词，实测**太泛**：167 条里 18 条命中「职场」、12 条命中「效率」，
  // 因为几乎所有标题都能套「职场人」「提效」。它们没有区分力，已降级为背景词，
  // 换成更具体的「办公」（合同/周报/备课/会议/邮件）和「效率工具」。
  { key: '办公', re: /合同|周报|备课|会议|邮件|办公(?:软件|App|应用)|加班|下班|早下班|述职报告|PPT模板|文档整理/, label: '办公提效' },
  { key: '体育', re: /赛事|球队|比分|联赛|球员|Major|世界杯|欧冠|中超|NBA|MVP|篮球|足球|比赛数据|三分榜|选手/, label: '体育' },
  { key: '娱乐', re: /代言|综艺|新片|电影|电视剧|剧情|角色|明星|网红|塌房|演唱会|主桌|改名|影评|预告/, label: '娱乐' },
  { key: '硬件', re: /开发板|算力|树莓派|OrangePi|昇腾|主板|服务器|内存条|固态|散热|装机/, label: '硬件' },
  { key: '电商', re: /跨境电商|店铺|选品|带货|淘宝|拼多多|独立站|私域/, label: '电商' },
  { key: '监控', re: /监控|预警系统|信息源|舆情|追踪(?:热点|新闻)|盯盘|自动抓取/, label: '信息监控' },
  { key: '考研', re: /考研|考公|考编|备考|雅思|托福|四六级/, label: '考试' },
  { key: '理财', re: /理财|基金|股票|A股|大盘|投资|收益率|定投/, label: '理财' },
  { key: '健身', re: /健身|减脂|增肌|瘦|跑步|撸铁|体脂/, label: '健身' },
  { key: '美食', re: /美食|做饭|菜谱|餐厅|烘焙|咖啡|探店/, label: '美食' },
  { key: '育儿', re: /育儿|带娃|宝宝|亲子|早教|辅食/, label: '育儿' },
  // 「攻略」不是出行专属：它是**内容体裁**（逛展攻略/原创攻略/打 Boss 攻略），
  // 实测两条带「攻略」的只有一条是旅行（另一条是游戏赛事剪辑），踢出去
  { key: '旅行', re: /旅行|旅游|民宿|自驾|行程|出差|citywalk/i, label: '旅行出行' },
  { key: '游戏', re: /电竞|金铲铲|TGA|GTA|Steam|游戏|主机游戏|赛博朋克|原神|王者荣耀/i, label: '游戏电竞' },
  { key: '摄影', re: /摄影|拍照|构图|出片|相机|镜头/, label: '摄影' },
  { key: '家居', re: /家居|装修|收纳|断舍离|房间改造/, label: '家居' },
  { key: '穿搭', re: /穿搭|显瘦|衣橱|搭配|单品/, label: '穿搭' },
  { key: '美妆', re: /美妆|护肤|口红|底妆|化妆/, label: '美妆' },
  { key: '文物', re: /文物|博物馆|考古|非遗|古籍/, label: '文物' },
  { key: '航天', re: /航天|火箭|卫星|空间站|探月/, label: '航天' },
  { key: '卫星图', re: /卫星图|遥感|地理信息|GIS|地图数据/i, label: '卫星图' },
  { key: '时政', re: /解放军|战备|巡航|军演|国防|市委书记|履新|政治局|政策|楼市|联合调查组|通报/, label: '时政政策' },
  { key: '写作', re: /写作|文案|写稿|改稿|标题党|润色/, label: '写作' },
  { key: 'PPT', re: /PPT|幻灯片|路演|演示文稿/i, label: 'PPT' },
  { key: '表格', re: /Excel|表格|数据透视|台账|报表/i, label: '表格' },
  { key: '编程', re: /编程|代码|开发者|Python|JavaScript|前端|后端|调试|线程|并发|GitHub/i, label: '编程' },
  { key: '数学', re: /数学|猜想|几何|代数|概率|微积分/, label: '数学' },
  // 工具测评：装机/订阅/App 的「留哪几个」是自媒体很主流的一类选题
  { key: '工具测评', re: /浏览器扩展|插件|App|SaaS|订阅|替代.*?工具|只留下这|装(?:了)?\d+ ?款/i, label: '工具测评' },
  { key: '提示词', re: /提示词|prompt|咒语/i, label: '提示词' },
  // 「效率」不是主体词：它是个**形容词性目标**，什么选题都能说「提效」。
  // 实测库里命中「效率/提效/省时」的 10 条内容风马牛不相及
  // （月报压时、盯盘、省钱买股、家务时间），并成一簇反而掩盖真撞车。
  // 真正该在「时间被压缩」上比的是「办公提效」那种带具体场景的簇。
  { key: '阅读器', re: /阅读器|看书|读书|书单|读报/, label: '阅读' },
  { key: '设计', re: /界面设计|UI|UX|海报|字体|排版|视觉设计/i, label: '设计' },
];

/**
 * 背景词：几乎每条标题都带，不算主体。
 * 抽主体词前先从标题里剔掉，避免「AI 副业」和「AI 航展」因为共有「AI」被误并成一簇。
 * 这个清单**只用于提示词与调试展示**，不参与聚类键计算 —— 聚类键只看命中哪个主体词。
 *
 * 「职场」「效率」也在里面：实测它们出现在 20% 以上的标题里，
 * 当主体词会把完全不相干的选题并成一簇（职场+航展、职场+减肥都能命中），反而掩盖真撞车。
 */
export var BACKGROUND_WORDS = [
  'AI', 'ai', '人工智能', '大模型', '自媒体', '内容', '工具', '方法', '技巧',
  '保姆级', '干货', '职场', '打工人', '上班族', '提效', '省时',
  // 时令/天气状语：几乎可以挂在任何选题前面当由头（「大雪当天做海报」「寒潮来了做餐单」），
  // 说的是「什么时候」而不是「说什么事」，不能当主体。
  '大雪', '下雪', '雪天', '暴雪', '寒潮', '降温', '冬至', '立冬',
];

/**
 * 从标题抽取主体词。
 *
 * 返回主体词 key 列表（可能多个：一条标题可能同时讲「航展」和「摄影」），
 * 按在表里的顺序（具体→宽泛）。认不出返回空数组 —— **空数组不代表没主体，
 * 只代表词表覆盖不到**，调用方要区别对待（见 classify()）。
 *
 * @param {string} title
 * @returns {string[]}
 */
export function extractSubjects(title) {
  var t = String(title || '');
  if (!t.trim()) return [];
  var out = [];
  for (var i = 0; i < SUBJECTS.length; i++) {
    if (SUBJECTS[i].re.test(t)) out.push(SUBJECTS[i].key);
  }
  return out;
}

/** 主体词 key → 中文标签 */
export function subjectLabel(key) {
  for (var i = 0; i < SUBJECTS.length; i++) {
    if (SUBJECTS[i].key === key) return SUBJECTS[i].label;
  }
  return key;
}

/**
 * 角度特征：同簇内判断「是不是同一个选题」看角度是否重复。
 * 这些是「怎么讲」的维度，同主体 + 同角度 = 真撞车；同主体 + 不同角度 = 可以并存。
 *
 * ⚠️ **角度也分「有区分力」和「泛」两档**（2026-12-08 实测踩到的坑）。
 * 全库 168 条的角度出现频率：
 *     耗时 52%   教程 31%   拆解 24%   成本 14%   清单 11%   测评 9%   踩坑 5%   成果 2%   观点 1%
 * 「耗时」过半标题都有（「3小时」「30分钟」是自媒体标配句式），「教程」也接近三分之一。
 * 拿它们当「同角度」证据，等于宣判半个库互为撞车 ——
 * 实测因此误判了 0.43~0.56 这一整段：
 *     AI女主虚拟穿搭 vs 用AI拍中餐文化片（只共享 教程+成本）
 *     Midjourney 军事徽章 vs 月壤图生成器（只共享 教程）
 * 这跟早先「职场/效率」当主体词是同一个坑，只是换了个地方复发。
 *
 * 所以：泛角度**仍然记录**（排序、展示有用），但**不能单独构成撞车证据**，
 * 必须至少有一个区分性角度重合，或字面高度重合。
 */
var GENERIC_ANGLES = ['耗时', '教程'];

/** 判断一组角度里有没有区分性的（非泛角度） */
function hasDistinctive(angles) {
  return (angles || []).some(function (a) { return GENERIC_ANGLES.indexOf(a) < 0; });
}
var ANGLES = [
  { key: '教程', re: /怎么|如何|教程|步骤|流程|手把手|保姆级|攻略|指南|方法/ },
  { key: '成本', re: /成本|价格|花了|省钱|元|预算|免费|多少钱/ },
  { key: '耗时', re: /小时|分钟|天|周|月|3 ?小时|30 ?分钟|效率|省时/ },
  { key: '踩坑', re: /踩坑|翻车|失败|教训|避坑|别|错误|坑/ },
  { key: '测评', re: /测评|实测|对比|横评|哪个好|值不值|推荐/ },
  { key: '拆解', re: /拆解|复盘|分析|解读|背后|逻辑|原理/ },
  { key: '清单', re: /几个|条|种|款|盘点|合集|榜|个方法/ },
  { key: '成果', re: /涨粉|赚到|收入|破万|爆了|做到|交付|完成/ },
  { key: '观点', re: /为什么|本质|真相|我认为|其实|别再|错了/ },
];

/**
 * 抽取角度特征。
 * @param {string} title
 * @returns {string[]}
 */
export function extractAngles(title) {
  var t = String(title || '');
  var out = [];
  for (var i = 0; i < ANGLES.length; i++) {
    if (ANGLES[i].re.test(t)) out.push(ANGLES[i].key);
  }
  return out;
}

/**
 * 归类：把一条选题分配到主题簇。
 *
 * 设计要点：
 *   - 一条标题可能命中多个主体（航展 + 摄影），**取第一个具体词**作为主簇键，
 *     其余作为次键。主键决定它跟谁比，次键用于提示「这两条有交叉但角度不同」。
 *   - 一个主体都认不出 → cluster='其他/未识别'，**单独成簇、不参与撞车判定**。
 *     宁可不判，也不能把认不出的硬塞进别的簇里。
 *
 * @param {string} title
 * @returns {{cluster:string, label:string, subjects:string[], angles:string[], recognized:boolean}}
 */
export function classify(title) {
  var subjects = extractSubjects(title);
  var angles = extractAngles(title);
  if (!subjects.length) {
    return { cluster: '未识别', label: '未识别', subjects: [], angles: angles, recognized: false };
  }
  var primary = subjects[0];
  return {
    cluster: primary,
    label: subjectLabel(primary),
    subjects: subjects,
    angles: angles,
    recognized: true,
  };
}

/**
 * 标题字面相似度（0-1）：**去重字符集**交集，而非 2-gram。
 *
 * 为什么不用 2-gram：中文长标题措辞一换，2-gram 交集就掉到 0.1~0.4，
 * 完全区分不出「说的是同一件事」。
 * 改用单字符集：对「航展现场拍了100张照片」和「航展现场拍了100张飞机照片」，
 * 字符集几乎是子集关系，能稳定拿到 0.8+。
 *
 * ⚠️ 单字符集的缺点是容易高估（同主题不同事也会像），所以它**只用于同簇内排序**，
 * 不单独当撞车判据。跨簇一律不比较 —— 这是本模块的核心约束。
 *
 * @returns {number} 0-1
 */
export function titleOverlap(a, b) {
  var norm = function (s) {
    return String(s || '')
      .replace(/[\s，。！？、,.!?：:；;“”"'（）()【】\[\]《》<>—\-·…|]/g, '')
      .replace(/\d+/g, '#');
  };
  var ta = norm(a), tb = norm(b);
  if (!ta || !tb) return 0;
  if (ta === tb) return 1;
  var setA = new Set(ta.split(''));
  var setB = new Set(tb.split(''));
  var inter = 0;
  setA.forEach(function (c) { if (setB.has(c)) inter += 1; });
  // 用较小集合做分母（包含度而非 Jaccard）：
  // 「航展拍照攻略」与「航展拍照攻略完整版」应该判为几乎重复，
  // Jaccard 会因为多了几个字掉到 0.7 以下，包含度能拿到 1.0
  return inter / Math.min(setA.size, setB.size);
}

/**
 * 主题簇聚类：把一批选题按主体词分簇，并标出簇内疑似撞车对。
 *
 * @param {Array<{title:string, topic_id?:string, [k:string]:any}>} items
 * @param {object} [opts] { dupThreshold?: number 簇内判重阈值（默认 0.62）, angleOverlap?: boolean }
 * @returns {{
 *   clusters: Array<{cluster:string, label:string, items:Array, duplicated:Array}>,
 *   unrecognized: Array,
 *   stats: {total:number, clusters:number, dupPairs:number, unrecognized:number}
 * }}
 */
export function clusterTopics(items, opts) {
  var o = opts || {};
  var dupThreshold = typeof o.dupThreshold === 'number' ? o.dupThreshold : 0.62;
  var list0 = Array.isArray(items) ? items : [];

  var buckets = new Map();
  var unrecognized = [];

  for (var i = 0; i < list0.length; i++) {
    var it = list0[i];
    var c = classify(it.title);
    if (!c.recognized) { unrecognized.push(it); continue; }
    if (!buckets.has(c.cluster)) buckets.set(c.cluster, []);
    buckets.get(c.cluster).push({ item: it, cls: c });
  }

  var clusters = [];
  var dupPairs = 0;

  buckets.forEach(function (members, key) {
    // 簇内两两比较：字面重合度 + 角度重叠
    var pairs = [];
    for (var a = 0; a < members.length; a++) {
      for (var b = a + 1; b < members.length; b++) {
        var overlap = titleOverlap(members[a].item.title, members[b].item.title);
        var sharedAngles = members[a].cls.angles.filter(function (x) {
          return members[b].cls.angles.indexOf(x) >= 0;
        });
        // 判重口径（三档，缺一不可放松）：
        //   ① 字面高度重合（≥0.62）—— 不看角度，光是措辞像到这个程度基本就是同一件事
        //   ② 有区分性角度重合 + 字面中等重合（≥0.45）
        //   ③ 只有泛角度重合（耗时/教程）+ 字面相当高（≥0.58）才认
        //      「耗时」单独重合绝不能判重，否则半个库互为撞车
        var isDup = overlap >= dupThreshold ||
          (hasDistinctive(sharedAngles) && overlap >= 0.45) ||
          (sharedAngles.length > 0 && overlap >= 0.58);
        if (isDup) {
          pairs.push({
            a: members[a].item.title, b: members[b].item.title,
            overlap: Math.round(overlap * 100) / 100,
            sharedAngles: sharedAngles,
            aId: members[a].item.topic_id || '',
            bId: members[b].item.topic_id || '',
          });
          dupPairs += 1;
        }
      }
    }

    // 簇内按「被撞次数」排，撞得最多的那条作为推荐保留，其余标记为重复
    var dupCount = new Map();
    pairs.forEach(function (p) {
      dupCount.set(p.a, (dupCount.get(p.a) || 0) + 1);
      dupCount.set(p.b, (dupCount.get(p.b) || 0) + 1);
    });

    var sorted = members.slice().sort(function (x, y) {
      var cx = dupCount.get(x.item.title) || 0;
      var cy = dupCount.get(y.item.title) || 0;
      if (cy !== cx) return cy - cx;                 // 撞得多 → 更像代表
      return String(x.item.title).length - String(y.item.title).length;  // 更短/更利落优先
    });

    clusters.push({
      cluster: key,
      label: subjectLabel(key),
      items: sorted.map(function (m) {
        // 必须把原始字段（score/record_id 等）带出去：
        // 早先只回 title/topic_id/angles，quotaPick 按 score 排序时全是 undefined，
        // 排序静默失效 → 推荐的全是随机那一条。字段透传是这一层唯一职责。
        return {
          ...m.item,
          title: String(m.item.title || ''),
          topic_id: m.item.topic_id || '',
          angles: m.cls.angles,
          dupCount: dupCount.get(m.item.title) || 0,
        };
      }),
      duplicated: pairs,
    });
  });

  // 簇按条数降序：条数多的先看（那才是真正堆积的地方）
  clusters.sort(function (a, b) { return b.items.length - a.items.length; });

  return {
    clusters: clusters,
    unrecognized: unrecognized,
    stats: {
      total: list0.length,
      clusters: clusters.length,
      dupPairs: dupPairs,
      unrecognized: unrecognized.length,
    },
  };
}

/**
 * 按题材簇配额挑选候选（批量初筛的核心）。
 *
 * 规则（治「167 条全是 AI 题材都进库」）：
 *   - 每个簇最多取 perCluster 条（默认 1 条 —— 一轮一个题材只推一条，
 *     这是防止「同一天做 5 条航展」的唯一有效办法）
 *   - 全局总量封顶 maxTotal（默认 12 条 —— 人一次能认真看的不超过这个数）
 *   - 簇内选代表：先按传入的分数降序，分数相同则取标题更利落的
 *
 * @param {Array<{title:string, score?:number}>} items
 * @param {object} [opts] { perCluster?:number, maxTotal?:number, minScore?:number, dupThreshold?:number }
 * @returns {{ picked:Array, skipped:Array, stats:object }}
 */
/**
 * 从候选池里剔除「已在审核队列」的选题（status=待确认）。
 *
 * 为什么要有这一步（2026-12-09）：
 *   `--pick --write` 把推荐的 12 条标成「待确认」后，如果不剔除它们，
 *   下次再跑还是选同一批 12 条 —— 写回结果一样，清单看着没变化，
 *   容易被误读成「写回没生效」，实际是「每次都推同一批」。
 *   剔除后每跑一次就推进一批，库里的 202 条才真的流动起来。
 *
 * @param {Array} items 候选（需带 status 字段）
 * @param {object} opts { includeQueued:false } 为 true 时不过滤（想重看当前批次时用）
 * @returns {{pool:Array, queued:number}} queued = 被剔除的条数
 */
export function splitQueued(items, opts) {
  var o = opts || {};
  var arr = Array.isArray(items) ? items : [];
  if (o.includeQueued) return { pool: arr, queued: 0 };
  var pool = arr.filter(function (x) {
    // status 可能读成数组（飞书单选），两种形态都要认
    var s = x && (Array.isArray(x.status) ? x.status[0] : x.status);
    return s !== '待确认';
  });
  return { pool: pool, queued: arr.length - pool.length };
}

export function quotaPick(items, opts) {
  var o = opts || {};
  var perCluster = typeof o.perCluster === 'number' ? o.perCluster : 1;
  var maxTotal = typeof o.maxTotal === 'number' ? o.maxTotal : 12;
  var minScore = typeof o.minScore === 'number' ? o.minScore : 0;

  var arr = (Array.isArray(items) ? items : []).filter(function (x) {
    return x && String(x.title || '').trim();
  });

  var c = clusterTopics(arr, { dupThreshold: o.dupThreshold });
  var picked = [];
  var skipped = [];

  // 档位序号：0 = 突破 … 4 = 噪音，越小越好。
  // 用 score 反推档位，避免要求调用方多传一个字段（quotaPick 的入参是外部拼的）。
  var tierRank = function (x) {
    var t = tierOfScore(Number(x.score || 0));
    return TIERS.findIndex(function (z) { return z.id === t.id; });
  };
  var cmpByTierThenHeat = function (x, y) {
    var rx = tierRank(x), ry = tierRank(y);
    if (rx !== ry) return rx - ry;
    var hx = Number(x.heat || 0), hy = Number(y.heat || 0);
    if (hy !== hx) return hy - hx;
    var sx = Number(x.score || 0), sy = Number(y.score || 0);
    if (sy !== sx) return sy - sx;
    return String(x.title).length - String(y.title).length;
  };

  c.clusters.forEach(function (cl) {
    // 簇内排序：**档位 → 热度 → 分数 → 标题利落度**。
    //
    // 为什么分数从第一位降到第三位（2026-12-08 全量重评后改）：
    //   213 条重评完，分数只落在 10 个值上，其中 123 条（58%）同分 8.61；
    //   反推 pos 发现 171 条（79.9%）都是 pos=0.78 = **只缺「一手素材」这一项**。
    //   而一手素材（亲测数据、现场照片）在**选题阶段必然不存在** —— 那是动工之后才有的。
    //   等于拿「未来才有」的指标卡「当下的选题」，全员恒扣 0.22 分；
    //   偶尔模型判它 true，分数就跳到 8.90，反而把真正有热度的选题压下去。
    //   所以：**档位可信**（AI 对粗粒度判断稳定，两评一致率 95%），
    //   **分数不可信**（同一档内被布尔粒度挤成几个固定值）。
    //   排序就按已经定下的分工来：档位管「值不值得做」，热度管「值得做的先做哪条」，
    //   分数只在同档同热度时做微弱区分。
    //
    // 不为此去改提示词重跑的理由：档位已经能判生死，分数只影响档内微调，
    //   而重跑要 428 次调用 + 44 分钟。收益低、成本高 —— 极简原则不该在这里花力气。
    // 热度缺失（32% 的源没有热榜数据）不淘汰，排到同档有热度的后面即可。
    var sorted = cl.items.slice().sort(cmpByTierThenHeat);

    var taken = 0;
    sorted.forEach(function (it) {
      var sc = Number(it.score || 0);
      if (sc < minScore) {
        skipped.push({ ...it, reason: `分数 ${sc.toFixed(2)} 低于门槛 ${minScore}`, cluster: cl.label });
        return;
      }
      if (taken < perCluster && picked.length < maxTotal) {
        picked.push({ ...it, cluster: cl.cluster, clusterLabel: cl.label,
          dupWith: (cl.duplicated || []).filter(function (d) { return d.a === it.title || d.b === it.title; })
            .map(function (d) { return d.a === it.title ? d.b : d.a; }) });
        taken += 1;
      } else {
        skipped.push({ ...it, cluster: cl.cluster, clusterLabel: cl.label,
          reason: taken >= perCluster
            ? `同题材已选 ${taken} 条（配额 ${perCluster}）`
            : `总量已满 ${maxTotal} 条` });
      }
    });
  });

  // 未识别的选题：**必须参与推荐**，只是打上「题材待判」标记。
  // 早先的写法是「认不出→不进推荐」，实测 168 条里 43 条认不出，其中 7 条分数 ≥7.5
  // （最高 7.80「2026中国经济数据拆解」），等于系统按词表覆盖率静默丢掉了最好的选题 ——
  // 这比误判撞车更难发现：误判还能在簇里看到，丢弃连影子都没有。
  // 词表是「辅助判重」的工具，不是「准入许可」，认不出只代表无法比撞车，不代表不值得做。
  var unrec = c.unrecognized.map(function (it) {
    return { ...it, cluster: '未识别', clusterLabel: '题材待判', angles: [] };
  });
  // 未识别之间无法聚簇（不知道题材），所以彼此不判重，全部作为独立候选；
  // 但仍受总量封顶约束，按分数排序取前若干个。
  var unrecSorted = unrec.slice().sort(cmpByTierThenHeat);
  var unrecTaken = 0;
  unrecSorted.forEach(function (it) {
    var sc = Number(it.score || 0);
    if (sc < minScore) {
      skipped.push({ ...it, reason: `分数 ${sc.toFixed(2)} 低于门槛 ${minScore}` });
      return;
    }
    // 先全收，最后统一按分数截断 —— 不能在这里按先来后到截：
    // 未识别一律排在簇代表之后，maxTotal 一满就先砍它们，
    // 结果 7.80 分的候选人被 7.45 分的挤掉，还是「关键词覆盖决定排名」那套毛病。
    picked.push({ ...it, dupWith: [], pendingClassify: true });
    unrecTaken += 1;
  });

  // 统一排序 + 截断：簇代表和未识别候选放一起，按「档位 → 热度 → 分数 → 题材归属」说话。
  // 同档同热度同分时，有题材归属的（已判过撞车）优先于题材待判的 —— 前者信息更完整。
  picked.sort(function (x, y) {
    var d = cmpByTierThenHeat(x, y);
    if (d !== 0) return d;
    if (!!x.pendingClassify !== !!y.pendingClassify) return x.pendingClassify ? 1 : -1;
    return 0;
  });
  if (picked.length > maxTotal) {
    picked.slice(maxTotal).forEach(function (it) {
      skipped.push({ ...it, reason: `总量已满 ${maxTotal} 条（按分数截断）` });
    });
    picked = picked.slice(0, maxTotal);
  }
  // 重新统计实际进推荐的未识别条数（截断后可能变少）
  unrecTaken = picked.filter(function (x) { return x.pendingClassify; }).length;

  return {
    picked: picked,
    skipped: skipped,
    unrecognized: unrec,
    stats: {
      input: arr.length,
      picked: picked.length,
      skipped: skipped.length,
      unrecognized: unrec.length,
      // 未识别但被推荐出去的条数：这个数不为 0 说明词表需要补，
      // 而不是「这些选题不该做」。留在这里让每次初筛都能看见缺口。
      pickedUnrecognized: unrecTaken,
      clusters: c.clusters.length,
      dupPairs: c.stats.dupPairs,
      perCluster: perCluster,
      maxTotal: maxTotal,
    },
    clusters: c.clusters,
  };
}
