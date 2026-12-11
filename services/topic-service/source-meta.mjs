/**
 * 信源元数据：一条热点「从哪来」的三个标注。
 *
 * 为什么需要（2026-12-10 用户的最终裁决）：
 *   用户问「如果不混排，分为中国区和外国区是不是更优，还是说更麻烦」。
 *   结论是**不分组、混排**，因为：
 *     ① 3 个支柱（AI工具/效率方法/副业实操）交叉严重，同一条选题常同时属于工具和副业，
 *        硬分组会让它无处安放 —— 这是「分组」这件事本身的问题，换成「国内/海外」也一样：
 *        HN 上的 Claude 用法对国内读者同样有用，硬塞进「海外区」反而降低了它的曝光。
 *     ② 分组是**替人做决定**：系统预设「国内优先」或「海外优先」，都是主观偏好。
 *        用户要的是「我自己决定要不要跨平台比」—— 那就把信息摆出来，筛选器交给人。
 *   所以做法是：**混排 + 每条打三个标注 + 提供筛选维度**。
 *
 * 三个标注分别回答三个不同的问题，缺一不可：
 *   ① region  中国 / 海外 —— 「这条新闻发生在哪个语境」
 *   ② platform 微博 / 知乎 / HN —— 「这条是热榜八卦还是垂直技术资讯」
 *   ③ tier    T1 / T2 —— 「这条一手编辑把关过，还是平台热度掺水的」
 *
 * 为什么地区放代码常量表、不动飞书 sources 表（2026-12-10 决定）：
 *   - 10 个源是**代码里写死的采集器**，不是在飞书里动态增删的。
 *     加字段要改 schema + 跑迁移 + 补 10 条记录，收益为零。
 *   - 同一原则：越能确定表达的规则，越该用确定性代码（AWS 护栏规范）。
 *   - ⚠️ 但**新增源时必须同步这张表**，否则默认落 'unknown'。
 *     为了不让它静默漏掉，sourceMetaOf 对未知源返回 region='unknown' 而不是瞎猜 'CN'，
 *     日报也会把 unknown 单独列出来 —— 宁可显示「未归类」，也不要假装知道。
 *
 * 地区归属判据（不是猜的，按「新闻事件发生的语境」判）：
 *   - CN：源本身是中国大陆平台，内容主体是中国的事
 *   - GLOBAL：源是英文科技媒体，内容主体是海外/全球的事
 *   - ⚠️ 这是**源级别的粗略归属**，不是逐条判定。一条微博热搜也可能是「OpenAI 发布」，
 *     那时 region 标 CN 是不精确的 —— 但用户要的是「按国内/外筛选」这个粗筛，
 *     粗筛有 90% 准确率就够了；逐条判需要用模型，违背确定性原则。
 *     真要精确，靠 platform + 原标题语言就能人工看出来，不需要再上一次模型。
 */

/**
 * 源 id → { region, platform, tier }
 *
 * ⚠️ 这里的 source_id 必须与 `sources` 表逐一对齐。
 *    2026-12-10 核对：sources 共 10 个源。
 */
export var SOURCE_META = {
  // ---- 中国大陆平台热榜（T2：热度真实但掺标题党和八卦）----
  weibo:     { region: 'CN',     platform: '微博',    tier: 'T2' },
  toutiao:   { region: 'CN',     platform: '今日头条', tier: 'T2' },
  baidu:     { region: 'CN',     platform: '百度热搜', tier: 'T2' },
  douyin:    { region: 'CN',     platform: '抖音',    tier: 'T2' },
  zhihu:     { region: 'CN',     platform: '知乎',    tier: 'T2' },
  bilibili:  { region: 'CN',     platform: 'B站',     tier: 'T2' },

  // ---- 科技媒体（T1：编辑把关过，热点基本是真事）----
  rss_ithome: { region: 'CN',     platform: 'IT之家',      tier: 'T1' },
  rss_sspai:  { region: 'CN',     platform: '少数派',      tier: 'T1' },
  rss_hn:     { region: 'GLOBAL', platform: 'Hacker News', tier: 'T1' },
  rss_ars:    { region: 'GLOBAL', platform: 'Ars Technica', tier: 'T1' },

  // ---- 兼容别名（早期采集器用的 id，别删，历史数据里还留着）----
  hackernews: { region: 'GLOBAL', platform: 'Hacker News', tier: 'T1' },
};

/** 地区显示名。unknown 不写成「中国」，宁可显示「未归类」让人一眼看出要补表 */
export var REGION_LABEL = {
  CN: '中国',
  GLOBAL: '海外',
  unknown: '未归类',
};

/**
 * 取一条热点的三个标注。
 *
 * 纯函数、无副作用。认不出来源时：
 *   region   = 'unknown'（不瞎猜，让它在「未归类」里显形）
 *   platform = 原 source_id（至少人能看出是哪个源）
 *   tier     = 'T2'（保守：要多证明自己一分）
 *
 * @param {string} sourceId sources 表的 source_id
 * @returns {{region:string, region_label:string, platform:string, tier:string, known:boolean}}
 */
export function sourceMetaOf(sourceId) {
  var id = String(sourceId == null ? '' : sourceId).trim();
  var m = SOURCE_META[id];
  if (!m) {
    return {
      region: 'unknown',
      region_label: REGION_LABEL.unknown,
      platform: id || '未知来源',
      tier: 'T2',
      known: false,
    };
  }
  return {
    region: m.region,
    region_label: REGION_LABEL[m.region] || REGION_LABEL.unknown,
    platform: m.platform,
    tier: m.tier,
    known: true,
  };
}

/** 只要档位（topic-service 老接口用，保持向后兼容，行为和原来一致） */
export function sourceTierOf(sourceId) {
  return sourceMetaOf(sourceId).tier;
}

/**
 * 按地区筛选。`region` 传 'CN' / 'GLOBAL' / 'all'（或空 → 不筛）。
 *
 * 为什么筛选在代码里做、不在飞书建视图：
 *   混排是「同一个列表按分数排」，筛选是「看混排结果的一个子集」。
 *   飞书视图是**静态保存的筛选条件**，人在列表里切换要先切视图；
 *   这里做成参数，CLI / 日报 / 以后的前端都能复用它，不用来回建视图。
 *   （VIEWS 里那两个看板已经够用，再加「按地区」视图会和混排理念冲突：
 *     建了视图等于暗示「应该分组看」。）
 *
 * @param {object[]} items 每条需含 region 字段（或 source_id，会现算）
 * @param {string} region 'CN' | 'GLOBAL' | 'unknown' | 'all'
 * @returns {object[]} 新数组，不改原数组
 */
export function filterByRegion(items, region) {
  var want = String(region == null ? '' : region).trim();
  if (!want || want === 'all') return Array.isArray(items) ? items.slice() : [];
  var list = Array.isArray(items) ? items : [];
  return list.filter(function (it) {
    var r = (it && it.region) || sourceMetaOf(it && it.source_id).region;
    return String(r) === want;
  });
}

/**
 * 统计各地区条数，给日报抬头用。
 * @param {object[]} items
 * @returns {{CN:number, GLOBAL:number, unknown:number, total:number}}
 */
export function countByRegion(items) {
  var out = { CN: 0, GLOBAL: 0, unknown: 0, total: 0 };
  var list = Array.isArray(items) ? items : [];
  for (var i = 0; i < list.length; i++) {
    var it = list[i];
    var r = (it && it.region) || sourceMetaOf(it && it.source_id).region;
    if (r === 'CN' || r === 'GLOBAL') out[r]++;
    else out.unknown++;
    out.total++;
  }
  return out;
}
