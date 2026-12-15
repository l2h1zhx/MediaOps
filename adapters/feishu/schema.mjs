/**
 * 飞书多维表格表结构定义（单一真相源）
 *
 * 用途：
 *   1. scripts/setup-feishu.mjs 用它自动建 10 张表 + 字段 + 视图 + 仪表盘
 *   2. scripts/verify-feishu.mjs 用它逐字段校验已有的 Base
 *   3. Worker 用它做字段映射，避免代码里散落硬编码字段名
 *
 * 字段类型遵循 lark-cli 规范（字符串类型 + style 区分细分样式）：
 *   text       文本；超链接/电话/邮箱属于 text，用 style.type 区分
 *   number     数字；可配 precision
 *   select     单选/多选；multiple 区分
 *   datetime   日期时间
 *   checkbox   复选框
 *   user       人员
 *   attachment 附件
 *
 * 维护约定：改字段只改这里；文档 docs/feishu-schema.md 同步更新。
 */

import { fieldCN } from './field-cn.mjs';

/** lark-cli 字段类型（字符串） */
export const T = {
  TEXT: 'text',
  NUMBER: 'number',
  SELECT: 'select',
  DATETIME: 'datetime',
  CHECKBOX: 'checkbox',
  USER: 'user',
  ATTACHMENT: 'attachment',
};

/** 字段类型中文名，用于输出展示 */
export const TYPE_CN = {
  text: '文本',
  'text:url': '超链接',
  number: '数字',
  'select:single': '单选',
  'select:multi': '多选',
  datetime: '日期',
  checkbox: '复选框',
  user: '人员',
  attachment: '附件',
};

/**
 * 全平台清单（账号 / 任务 / 内容表的 platform 字段共用）
 * 飞书下拉里只显示中文名——同事不会看到 xhs/小红书 两个选项。
 * 代码内部仍用英文 key（xhs/douyin…），由 labels.mjs 的 platformKey 双向转换。
 */
export const PLATFORM_OPTIONS = [
  '小红书',
  '抖音',
  'B站',
  '视频号',
  '公众号',
  'YouTube',
  'X',
  'Instagram',
  'Threads',
  '知识站',
];

/**
 * 发布日历 4 种状态（顺序即流转顺序）
 *
 * 2026-12-14 从 14 个收敛到 4 个。依据是实测：代码只写 待发布 / 已完成，
 * 人只点 放弃，其余 11 个从来没进过库。
 *
 * 删掉的 10 个和为什么：
 *   待选题/待写文案/待制作图片/待审核/待修改/已审核/待复盘
 *     —— 「内容人工审核」取消前的流水线状态。现在 autoproduce 一次做完
 *        选题→文案→配图→建任务，中间没有人工卡点，这些状态永远不会有值。
 *   准备发布中/等待人工发布
 *     —— 只在 metrics-service 的 PENDING 数组里被**读**，从来没有被**写**。
 *        「表填好了等人点发布」这个事实记在 publish_records.publish_status
 *        （值：准备中/等待人工确认/已发布/失败），不属于日历状态。
 *   已发布
 *     —— 与「已完成」语义重复。日历只回答「这个任务处理完没有」，
 *        发布成功与否看 publish_records。两个状态并存导致回写时要判断写哪个。
 *
 * 保留 4 个的理由：
 *   待发布 —— 建任务即此状态，publish-check 据此捞任务
 *   已完成 —— 发布成功（或链接回读成功）后推进
 *   放弃   —— 人在日历里点「不做这条」，scan-calendar 据此反推选题也已放弃
 *   失败   —— 预留：将来若要区分「处理完但失败」和「成功」，不用再改 schema
 *
 * ⚠️ 改这个数组时要同步改飞书表里的单选选项（lark-cli 不读代码只认表定义），
 *    否则写入被删掉的值会被服务端静默丢弃，表现为「状态改了但表里没变」。
 */
export const CALENDAR_STATUS = [
  '待发布',
  '已完成',
  '放弃',
  '失败',
];

/**
 * 采集配置可选平台
 *
 * 注意：这张表存的是**英文 key**，不是中文。
 * 原因：trend-service 用它区分内置采集器（BUILTIN_IDS 判定的也是英文 id），
 * 写进热点库时才经 platformCN() 转成中文。
 * 所以这里必须保持英文，且要覆盖系统支持的全部来源类型。
 */
export const SOURCE_PLATFORM_OPTIONS = [
  // 社交/内容平台（内置采集器）
  'weibo',
  'douyin',
  'zhihu',
  'bilibili',
  'baidu',
  'toutiao',
  'x',
  'youtube',
  'xiaohongshu',
  'wechat',
  'instagram',
  'threads',
  // 资讯类（RSS / API 自建源，统一显示为「知识站」）
  'hackernews',
  'reddit',
  'rss',
  'custom',
];

/**
 * 热点库可选平台（中文）
 *
 * 与 PLATFORM_OPTIONS 不同：热点库多了资讯来源聚合的「知识站」，
 * 且存的就是中文（采集时经 platformCN 转好再写）。
 */
export const TREND_PLATFORM_OPTIONS = [
  '微博',
  '抖音',
  '知乎',
  'B站',
  '百度',
  '头条',
  '小红书',
  '视频号',
  '公众号',
  'YouTube',
  'X',
  'Instagram',
  'Threads',
  '知识站',
];

/**
 * 10 张业务表定义
 *
 * 字段属性：
 *   name      字段名（必须与飞书中完全一致）
 *   type      lark-cli 类型字符串
 *   style     text 细分样式（url/phone/email），仅 text 用
 *   multiple  select 是否多选
 *   options   select 选项
 *   precision number 小数位
 *   core      true = Worker 运行必需，缺失即阻断
 *
 * 每张表第一项字段会成为主字段（飞书要求主字段必须是文本）。
 */
export const TABLES = {
  accounts: {
    cn: '账号管理',
    primary: 'account_id',
    fields: [
      { name: 'account_id', type: T.TEXT, core: true },
      { name: 'platform', type: T.SELECT, options: PLATFORM_OPTIONS, core: true },
      { name: 'account_name', type: T.TEXT, core: true },
      { name: 'account_url', type: T.TEXT, style: 'url', core: false },
      { name: 'account_positioning', type: T.TEXT, core: false },
      { name: 'target_audience', type: T.TEXT, core: false },
      { name: 'content_pillars', type: T.SELECT, multiple: true, core: false },
      { name: 'style_id', type: T.TEXT, core: false },
      { name: 'publish_frequency', type: T.TEXT, core: false },
      { name: 'status', type: T.SELECT, options: ['启用', '停用'], core: true },
    ],
  },

  account_styles: {
    cn: '账号风格库',
    primary: 'style_id',
    fields: [
      { name: 'style_id', type: T.TEXT, core: true },
      { name: 'account_id', type: T.TEXT, core: true },
      { name: 'brand_positioning', type: T.TEXT, core: false },
      { name: 'target_audience', type: T.TEXT, core: false },
      { name: 'tone', type: T.TEXT, core: true },
      { name: 'writing_style', type: T.TEXT, core: true },
      { name: 'sentence_structure', type: T.TEXT, core: false },
      { name: 'title_patterns', type: T.TEXT, core: true },
      { name: 'opening_patterns', type: T.TEXT, core: true },
      { name: 'content_structure', type: T.TEXT, core: true },
      { name: 'visual_style', type: T.TEXT, core: false },
      { name: 'color_palette', type: T.TEXT, core: false },
      { name: 'cover_style', type: T.TEXT, core: false },
      { name: 'image_prompt_template', type: T.TEXT, core: false },
      { name: 'preferred_words', type: T.SELECT, multiple: true, core: false },
      { name: 'forbidden_words', type: T.SELECT, multiple: true, core: true },
      { name: 'compliance_rules', type: T.TEXT, core: true },
      { name: 'reference_content', type: T.ATTACHMENT, core: false },
      { name: 'prompt_version', type: T.TEXT, core: false },
    ],
  },

  sources: {
    cn: '采集配置',
    primary: 'source_id',
    fields: [
      { name: 'source_id', type: T.TEXT, core: true },
      { name: 'source_name', type: T.TEXT, core: true },
      { name: 'source_type', type: T.SELECT, options: ['python', 'http', 'rss'], core: true },
      { name: 'platform', type: T.SELECT, options: SOURCE_PLATFORM_OPTIONS, core: true },
      { name: 'keywords', type: T.SELECT, multiple: true, core: false },
      { name: 'collector_path', type: T.TEXT, core: true },
      { name: 'enabled', type: T.CHECKBOX, core: true },
      { name: 'refresh_interval', type: T.NUMBER, core: false },
      { name: 'last_collected_at', type: T.DATETIME, core: false },
      { name: 'last_status', type: T.SELECT, options: ['成功', '失败'], core: false },
      { name: 'error_message', type: T.TEXT, core: false },
    ],
  },

  trends: {
    cn: '热点库',
    primary: 'trend_id',
    fields: [
      { name: 'trend_id', type: T.TEXT, core: true },
      { name: 'source_id', type: T.TEXT, core: true },
      { name: 'platform', type: T.SELECT, options: TREND_PLATFORM_OPTIONS, core: true },
      { name: 'keyword', type: T.TEXT, core: false },
      { name: 'title', type: T.TEXT, core: true },
      { name: 'url', type: T.TEXT, style: 'url', core: true },
      { name: 'published_at', type: T.DATETIME, core: false },
      { name: 'collected_at', type: T.DATETIME, core: true },
      { name: 'heat_score', type: T.NUMBER, core: true },
      { name: 'summary', type: T.TEXT, core: false },
      { name: 'dedup_key', type: T.TEXT, core: true },
      { name: 'trend_status', type: T.SELECT, options: ['新采集', '已分析', '已采用', '已忽略'], core: true },
    ],
  },

  topics: {
    cn: '选题库',
    primary: 'topic_id',
    fields: [
      { name: 'topic_id', type: T.TEXT, core: true },
      { name: 'trend_ids', type: T.SELECT, multiple: true, core: false },
      { name: 'account_id', type: T.TEXT, core: true },
      { name: 'topic_title', type: T.TEXT, core: true },
      { name: 'topic_angle', type: T.TEXT, core: false },
      { name: 'target_audience', type: T.TEXT, core: false },
      { name: 'audience_pain', type: T.TEXT, core: false },
      { name: 'content_value', type: T.TEXT, core: false },
      { name: 'trend_score', type: T.NUMBER, core: false },
      { name: 'account_fit_score', type: T.NUMBER, core: false },
      { name: 'risk_score', type: T.NUMBER, core: false },
      { name: 'priority', type: T.SELECT, options: ['高', '中', '低'], core: true },
      { name: 'decision', type: T.SELECT, options: ['待决策', '通过', '放弃'], core: true },
      { name: 'status', type: T.SELECT, options: ['待拍板', '待确认', '已通过', '已放弃', '创作中', '已完成'], core: true },
      { name: 'created_at', type: T.DATETIME, core: true },
    ],
  },

  contents: {
    cn: '内容资产库',
    primary: 'content_id',
    fields: [
      { name: 'content_id', type: T.TEXT, core: true },
      { name: 'topic_id', type: T.TEXT, core: false },
      { name: 'account_id', type: T.TEXT, core: true },
      { name: 'content_title', type: T.TEXT, core: true },
      { name: 'content_type', type: T.SELECT, options: ['母版', '平台版本'], core: true },
      { name: 'platform', type: T.SELECT, options: PLATFORM_OPTIONS, core: false },
      { name: 'platform_title', type: T.TEXT, core: true },
      { name: 'platform_body', type: T.TEXT, core: true },
      { name: 'hashtags', type: T.SELECT, multiple: true, core: false },
      // 画面描述：给生图用的「拍什么」。AI 只出纯净底图，这张图的画面由这一行决定，
      // 标题/文字一律后期 overlay 叠 —— 所以这一栏里**不许写要出现在图上的字**。
      { name: 'visual_scene', type: T.TEXT, core: false },
      { name: 'cover_file_token', type: T.TEXT, core: false },
      { name: 'image_file_tokens', type: T.TEXT, core: false },
      { name: 'version', type: T.NUMBER, core: true },
      { name: 'model_provider', type: T.TEXT, core: false },
      { name: 'model_name', type: T.TEXT, core: false },
      { name: 'prompt_version', type: T.TEXT, core: false },
      { name: 'review_status', type: T.SELECT, options: ['待审核', '通过', '退回'], core: true },
      { name: 'created_at', type: T.DATETIME, core: true },
      { name: 'updated_at', type: T.DATETIME, core: false },
    ],
  },

  content_calendar: {
    cn: '发布日历',
    primary: 'task_id',
    fields: [
      { name: 'task_id', type: T.TEXT, core: true },
      { name: 'content_id', type: T.TEXT, core: true },
      { name: 'topic_id', type: T.TEXT, core: false },
      { name: 'account_id', type: T.TEXT, core: true },
      { name: 'platform', type: T.SELECT, options: PLATFORM_OPTIONS, core: true },
      { name: 'task_title', type: T.TEXT, core: true },
      { name: 'task_type', type: T.SELECT, options: ['选题', '写文案', '制作图片', '审核', '发布', '复盘'], core: true },
      { name: 'priority', type: T.SELECT, options: ['高', '中', '低'], core: true },
      { name: 'start_at', type: T.DATETIME, core: false },
      { name: 'due_at', type: T.DATETIME, core: true },
      { name: 'scheduled_at', type: T.DATETIME, core: true },
      { name: 'actual_published_at', type: T.DATETIME, core: false },
      { name: 'status', type: T.SELECT, options: CALENDAR_STATUS, core: true },
      { name: 'idempotency_key', type: T.TEXT, core: true },
    ],
  },

  publish_records: {
    cn: '发布记录',
    primary: 'publish_id',
    fields: [
      { name: 'publish_id', type: T.TEXT, core: true },
      { name: 'task_id', type: T.TEXT, core: true },
      { name: 'content_id', type: T.TEXT, core: true },
      { name: 'account_id', type: T.TEXT, core: true },
      { name: 'platform', type: T.SELECT, options: PLATFORM_OPTIONS, core: true },
      { name: 'platform_post_id', type: T.TEXT, core: true },
      { name: 'post_url', type: T.TEXT, style: 'url', core: true },
      { name: 'publish_status', type: T.SELECT, options: ['准备中', '等待人工确认', '已发布', '失败'], core: true },
      { name: 'prepared_at', type: T.DATETIME, core: false },
      { name: 'published_at', type: T.DATETIME, core: false },
      { name: 'last_sync_at', type: T.DATETIME, core: false },
      { name: 'error_message', type: T.TEXT, core: false },
    ],
  },

  content_metrics: {
    cn: '作品数据',
    primary: 'metric_id',
    fields: [
      { name: 'metric_id', type: T.TEXT, core: true },
      { name: 'publish_id', type: T.TEXT, core: true },
      { name: 'account_id', type: T.TEXT, core: false },
      { name: 'platform', type: T.SELECT, options: PLATFORM_OPTIONS, core: true },
      { name: 'post_url', type: T.TEXT, style: 'url', core: false },
      { name: 'views', type: T.NUMBER, core: false },
      { name: 'reads', type: T.NUMBER, core: false },
      { name: 'likes', type: T.NUMBER, core: false },
      { name: 'comments', type: T.NUMBER, core: false },
      { name: 'saves', type: T.NUMBER, core: false },
      { name: 'shares', type: T.NUMBER, core: false },
      { name: 'followers_total', type: T.NUMBER, core: false },
      { name: 'engagement_rate', type: T.NUMBER, precision: 4, core: false },
      { name: 'collected_at', type: T.DATETIME, core: true },
      { name: 'data_source', type: T.SELECT, options: ['官方API', '浏览器读取', '人工补录'], core: false },
      { name: 'data_quality', type: T.SELECT, options: ['完整', '部分', '估算'], core: false },
      // 上游指标（B站投币/弹幕、YouTube 等）统一塞进这一个 JSON 字段保留，
      // 不丢原始数据。metrics-service:142 有实际写入分支，不能删。
      { name: 'day1_snapshot', type: T.TEXT, core: false },
    ],
  },

  reviews: {
    cn: '复盘库',
    primary: 'review_id',
    fields: [
      { name: 'review_id', type: T.TEXT, core: true },
      { name: 'content_id', type: T.TEXT, core: true },
      { name: 'publish_id', type: T.TEXT, core: false },
      { name: 'review_period', type: T.SELECT, options: ['D1', 'D3', 'D7', 'D30', '周报', '日报'], core: true },
      { name: 'performance_summary', type: T.TEXT, core: false },
      { name: 'views_comparison', type: T.TEXT, core: false },
      { name: 'engagement_comparison', type: T.TEXT, core: false },
      { name: 'strengths', type: T.TEXT, core: false },
      { name: 'weaknesses', type: T.TEXT, core: false },
      { name: 'topic_insights', type: T.TEXT, core: false },
      { name: 'style_insights', type: T.TEXT, core: false },
      { name: 'next_actions', type: T.TEXT, core: true },
      { name: 'reviewed_at', type: T.DATETIME, core: true },
    ],
  },

};

/** 表名清单（顺序与建表顺序一致） */
export const TABLE_KEYS = Object.keys(TABLES);

/** 统计字段数 */
export const countFields = (k) => TABLES[k]?.fields.length ?? 0;
export const countCoreFields = (k) => TABLES[k]?.fields.filter((f) => f.core).length ?? 0;

/** 展示用类型名 */
export function typeLabel(def) {
  if (def.type === T.TEXT && def.style === 'url') return TYPE_CN['text:url'];
  if (def.type === T.SELECT) return def.multiple ? TYPE_CN['select:multi'] : TYPE_CN['select:single'];
  return TYPE_CN[def.type] || def.type;
}

/**
 * 把 schema 字段定义转成 lark-cli 的字段 JSON
 * 规范见 lark-base-field-schema.md
 */
export function toLarkField(def) {
  // 飞书表里字段名一律中文（代码用英文 key，靠 field-cn 映射）。
  // guide 表的 def.name 本身就是中文，fieldCN 对中文原样返回，无需特判。
  const out = { name: fieldCN(def.name), type: def.type };

  if (def.type === T.TEXT && def.style) {
    out.style = { type: def.style };
  }
  if (def.type === T.NUMBER && def.precision !== undefined) {
    out.style = { type: 'plain', precision: def.precision };
  }
  if (def.type === T.SELECT) {
    out.multiple = Boolean(def.multiple);
    if (def.options?.length) {
      out.options = def.options.map((name) => ({ name }));
    }
  }
  return out;
}

/**
 * 视图定义（每张表要建哪些视图）
 * type: grid | kanban | gallery | calendar | gantt
 *
 * calendar 视图需要指定日期字段；
 * kanban 视图需要指定分组字段。
 */
export const VIEWS = {
  // 发布日历共 5 个视图：1 全量表 + 3 分组看板 + 1 日历。
  //
  // 方案 A（2026-12-03 定）：**只留一个日历**。
  // 原有两个日历（月度=开始→截止、本周=开始→定时），但 autoproduce 把
  // due_at 和 scheduled_at 都设成当天 20:00，两个视图的时间条几乎完全重合，
  // 「月度看负载、本周看排期」的分工是假的，纯冗余。
  // 保留的这个只回答一个问题：**接下来几点发什么**。
  //
  // ⚠ 日历视图的 filter 天然是 null —— 它靠 timebar（起止日期）在时间轴上摆记录，
  //   不是靠筛选记录集合。**不能用 filter 是否为 null 判断它是不是空壳**
  //   （这里踩过：把日历当空壳删了，实际它是发布排期的主力视图）。
  //
  // ⚠ timebar 的 start/end 都填 scheduled_at（同一字段）—— 表示「一个时间点」，
  //   而不是「一段区间」。飞书要求 start_time/end_time 必填且为日期字段，
  //   同字段在服务端是合法的（实测通过），画出来就是单点而不是长条。
  //
  // 「本月发布了多少」不归日历管 —— 那是统计，走「发布记录」表按账号聚合。
  //
  // 原「今日待办 / 我的任务 / 待审核内容 / 等待人工发布 / 已发布内容 / 延期任务」
  // 6 个 grid 视图确实存在过空壳（filter=null 且无 timebar，条数等于全表），已删。
  content_calendar: [
    {
      name: '发布日历',
      type: 'calendar',
      timebar: { start: 'scheduled_at', end: 'scheduled_at', title: 'task_title' },
      // 只回答「接下来发什么」：终态（已完成/放弃/失败）不该再占版面。
      // 2026-12-14 状态收敛：已发布/准备发布中/等待人工发布 三个选项已删，
      // 筛选条件里的「已发布」同步去掉 —— 留着它指向不存在的选项，飞书会拒。
      filter: {
        logic: 'and',
        conditions: [
          ['status', 'isNot', '已完成'],
          ['status', 'isNot', '放弃'],
          ['status', 'isNot', '失败'],
        ],
      },
    },
    { name: '按平台看板', type: 'kanban', groupField: 'platform' },
    // 看板只能按**单选**字段分组；账号编号是纯文本，飞书直接拒（code 800010526）。
    // 所以这里按优先级分，不要写 groupField: 'account_id'。
    { name: '按优先级看板', type: 'kanban', groupField: 'priority' },
    { name: '按状态看板', type: 'kanban', groupField: 'status' },
  ],
  topics: [
    { name: '按优先级看板', type: 'kanban', groupField: 'priority' },
    { name: '按状态看板', type: 'kanban', groupField: 'status' },
  ],
  contents: [
    { name: '按平台看板', type: 'kanban', groupField: 'platform' },
    { name: '按审核状态看板', type: 'kanban', groupField: 'review_status' },
  ],
  publish_records: [
    { name: '按平台看板', type: 'kanban', groupField: 'platform' },
    { name: '按发布状态看板', type: 'kanban', groupField: 'publish_status' },
  ],
  trends: [
    { name: '按状态看板', type: 'kanban', groupField: 'trend_status' },
    { name: '按平台看板', type: 'kanban', groupField: 'platform' },
  ],
  content_metrics: [
    { name: '按平台看板', type: 'kanban', groupField: 'platform' },
  ],
  accounts: [
    { name: '按平台看板', type: 'kanban', groupField: 'platform' },
  ],
};

/**
 * 仪表盘定义（四屏）
 * block type: statistics | column | bar | line | pie | ring | ranking | text
 */
export const DASHBOARDS = [
  {
    name: '第一屏 · 团队运营总览',
    blocks: [
      { name: '选题总数', type: 'statistics', config: { table_name: 'topics', count_all: true } },
      { name: '发布记录数', type: 'statistics', config: { table_name: 'publish_records', count_all: true } },
      { name: '任务总数', type: 'statistics', config: { table_name: 'content_calendar', count_all: true } },
      { name: '总播放量', type: 'statistics', config: { table_name: 'content_metrics', series: [{ field_name: 'views', rollup: 'SUM' }] } },
      { name: '总互动量', type: 'statistics', config: { table_name: 'content_metrics', series: [{ field_name: 'likes', rollup: 'SUM' }] } },
    ],
  },
  {
    name: '第二屏 · 平台表现',
    blocks: [
      { name: '各平台播放量', type: 'column', config: { table_name: 'content_metrics', group_by: [{ field_name: 'platform' }], series: [{ field_name: 'views', rollup: 'SUM' }] } },
      { name: '各平台互动量', type: 'column', config: { table_name: 'content_metrics', group_by: [{ field_name: 'platform' }], series: [{ field_name: 'likes', rollup: 'SUM' }] } },
      { name: '平台播放占比', type: 'pie', config: { table_name: 'content_metrics', group_by: [{ field_name: 'platform' }], series: [{ field_name: 'views', rollup: 'SUM' }] } },
    ],
  },
  {
    name: '第三屏 · 内容效果',
    blocks: [
      { name: '选题状态分布', type: 'ring', config: { table_name: 'topics', group_by: [{ field_name: 'status' }], count_all: true } },
      { name: '内容类型分布', type: 'pie', config: { table_name: 'contents', group_by: [{ field_name: 'content_type' }], count_all: true } },
      { name: '任务状态分布', type: 'column', config: { table_name: 'content_calendar', group_by: [{ field_name: 'status' }], count_all: true } },
    ],
  },
  {
    name: '第四屏 · 复盘分析',
    blocks: [
      { name: '复盘总数', type: 'statistics', config: { table_name: 'reviews', count_all: true } },
      { name: '复盘周期分布', type: 'pie', config: { table_name: 'reviews', group_by: [{ field_name: 'review_period' }], count_all: true } },
    ],
  },
];
