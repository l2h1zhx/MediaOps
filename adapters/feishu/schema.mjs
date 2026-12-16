/**
 * 飞书多维表格表结构定义（单一真相源）
 *
 * 用途：
 *   1. scripts/setup-feishu.mjs 用它自动建全部表 + 字段 + 视图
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
 * 业务表定义（当前 9 张）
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
      { name: 'status', type: T.SELECT, options: ['启用', '停用'], core: true },
      { name: 'followers', type: T.NUMBER, core: false },
      { name: 'content_pillars', type: T.SELECT, multiple: true, core: false },
      { name: 'target_audience', type: T.TEXT, core: false },
      // —— 原「账号风格库」字段（2026-12-15 并入本表：一个账号一行，风格跟着账号走）——
      { name: 'brand_positioning', type: T.TEXT, core: true },
      { name: 'tone', type: T.TEXT, core: true },
      { name: 'writing_style', type: T.TEXT, core: true },
      { name: 'sentence_structure', type: T.TEXT, core: false },
      { name: 'title_patterns', type: T.TEXT, core: true },
      { name: 'opening_patterns', type: T.TEXT, core: true },
      { name: 'content_structure', type: T.TEXT, core: true },
      { name: 'preferred_words', type: T.SELECT, multiple: true, options: ['具体', '可执行'], core: false },
      { name: 'forbidden_words', type: T.SELECT, multiple: true, options: ['夸大', '绝对化', '虚假', '震惊', '稳赚'], core: true },
      { name: 'compliance_rules', type: T.TEXT, core: true },
      { name: 'prompt_version', type: T.TEXT, core: false },
      { name: 'visual_preset', type: T.SELECT, options: ['swiss-ikb', 'swiss-lemon', 'swiss-orange', 'swiss-green', 'ink', 'indigo', 'kraft', 'dune', 'forest', 'midnight'], core: false },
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
      { name: 'collector_path', type: T.TEXT, core: true },
      { name: 'enabled', type: T.CHECKBOX, core: true },
    ],
  },

  trends: {
    cn: '热点库',
    primary: 'trend_id',
    fields: [
      { name: 'trend_id', type: T.TEXT, core: true },
      { name: 'source_id', type: T.TEXT, core: true },
      { name: 'platform', type: T.SELECT, options: TREND_PLATFORM_OPTIONS, core: true },
      { name: 'title', type: T.TEXT, core: true },
      { name: 'url', type: T.TEXT, style: 'url', core: true },
      { name: 'published_at', type: T.DATETIME, core: false },
      { name: 'collected_at', type: T.DATETIME, core: true },
      { name: 'heat_score', type: T.NUMBER, core: true },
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
      // 封面文案（独立于标题/正文，8~14 字）、封面模板（灰区仲裁结果）—— 飞书里字段名就是英文
      { name: 'cover_hook', type: T.TEXT, core: true },
      { name: 'cover_template', type: T.TEXT, core: false },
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
      { name: 'priority', type: T.SELECT, options: ['高', '中', '低'], core: true },
      { name: 'due_at', type: T.DATETIME, core: true },
      { name: 'scheduled_at', type: T.DATETIME, core: true },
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
      // ---- 最新作品表现（一帖一行，采集时写入；历史快照仍在 content_metrics）----
      { name: 'work_title', type: T.TEXT, core: false },
      { name: 'views', type: T.NUMBER, core: false },
      { name: 'likes', type: T.NUMBER, core: false },
      { name: 'comments', type: T.NUMBER, core: false },
      { name: 'saves', type: T.NUMBER, core: false },
      { name: 'shares', type: T.NUMBER, core: false },
      { name: 'engagement_rate', type: T.NUMBER, precision: 4, core: false },
      { name: 'interaction_value', type: T.NUMBER, core: false },
      { name: 'views_delta', type: T.NUMBER, core: false },
      { name: 'relative_score', type: T.NUMBER, precision: 2, core: false },
      { name: 'need_attention', type: T.CHECKBOX, core: false },
      { name: 'content_pillars', type: T.SELECT, multiple: true, core: false },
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
      { name: 'likes', type: T.NUMBER, core: false },
      { name: 'comments', type: T.NUMBER, core: false },
      { name: 'saves', type: T.NUMBER, core: false },
      { name: 'shares', type: T.NUMBER, core: false },
      { name: 'engagement_rate', type: T.NUMBER, precision: 4, core: false },
      { name: 'collected_at', type: T.DATETIME, core: true },
      { name: 'data_source', type: T.SELECT, options: ['官方API', '浏览器读取', '人工补录', '历史压缩'], core: false },
      { name: 'data_quality', type: T.SELECT, options: ['完整', '部分', '估算'], core: false },
      // 上游指标（B站投币/弹幕、YouTube 等）统一塞进这一个 JSON 字段保留，
      // 不丢原始数据。metrics-service:142 有实际写入分支，不能删。
      { name: 'extra_metrics', type: T.TEXT, core: false },
      // 本次采集相比上一次快照的播放增量（首次快照留空）
      { name: 'views_delta', type: T.NUMBER, core: false },
    ],
  },

  // 账号级日快照（与作品日快照不同粒度）：粉丝数/净增，每天一行，历史可回溯
  account_metrics: {
    cn: '账号日快照',
    primary: 'metric_id',
    fields: [
      { name: 'metric_id', type: T.TEXT, core: true },
      { name: 'account_id', type: T.TEXT, core: true },
      { name: 'platform', type: T.SELECT, options: PLATFORM_OPTIONS, core: true },
      { name: 'day', type: T.TEXT, core: true },
      { name: 'followers', type: T.NUMBER, core: true },
      { name: 'follower_gain', type: T.NUMBER, core: false },
      { name: 'following', type: T.NUMBER, core: false },
      { name: 'total_posts', type: T.NUMBER, core: false },
      { name: 'collected_at', type: T.DATETIME, core: true },
      { name: 'source', type: T.SELECT, options: ['浏览器读取', '历史回填'], core: true },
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
  // 极简后只保留一个自定义视图：发布日历（排期主视角）。
  // 其余表格一律用默认「表格」视图（列已在线上裁剪为关键列）；看板视图已删（2026-12-15 审核精简）。
  // 发布日历：只回答「接下来几点发什么」，筛掉终态（已完成/放弃/失败）。
  content_calendar: [
    {
      name: '发布日历',
      type: 'calendar',
      timebar: { start: 'scheduled_at', end: 'scheduled_at', title: 'task_title' },
      filter: {
        logic: 'and',
        conditions: [['状态', 'disjoint', ['已完成', '放弃', '失败']]],
      },
    },
  ],
  publish_records: [
    { name: '作品表现（人读）', type: 'grid',
      visible_fields: ['作品标题', '账号编号', '平台', '播放量', '点赞数', '评论数', '收藏数', '分享数', '互动值', '互动率', '播放增量', '相对表现R', '最近同步时间'] },
    { name: '需要关注', type: 'grid',
      filter: { logic: 'and', conditions: [['需关注', '==', true]] },
      visible_fields: ['作品标题', '平台', '播放增量', '互动值', '相对表现R', '最近同步时间'] },
  ],
};

/**
 * 运营双屏仪表盘（2026-12-16 重设计）：盯盘（实时/异常/动作）与复盘（趋势/对比/结论）分开。
 * data_config 用飞书真实中文表名/列名；text 块由 metrics-check / daily-report job 更新。
 */
export const DASHBOARDS = [
  {
    name: '运营盯盘',
    blocks: [
      { name: '状态条', type: 'text', position: { x: 0, y: 0, w: 12, h: 1 }, config: { text: '数据加载中…' } },
      { name: '最近新增播放', type: 'statistics', position: { x: 0, y: 1, w: 3, h: 2 },
        config: { table_name: '发布记录', series: [{ field_name: '播放增量', rollup: 'SUM' }], number_format: { formatName: 'digital', precision: 0 } } },
      { name: '已发布作品', type: 'statistics', position: { x: 3, y: 1, w: 3, h: 2 },
        config: { table_name: '发布记录', count_all: true, filter: { conjunction: 'and', conditions: [{ field_name: '发布状态', operator: 'is', value: '已发布' }] } } },
      { name: '平均互动率', type: 'statistics', position: { x: 6, y: 1, w: 3, h: 2 },
        config: { table_name: '发布记录', series: [{ field_name: '互动率', rollup: 'AVERAGE' }], number_format: { formatName: 'digital', precision: 4 } } },
      { name: '需关注作品', type: 'statistics', position: { x: 9, y: 1, w: 3, h: 2 },
        config: { table_name: '发布记录', count_all: true, filter: { conjunction: 'and', conditions: [{ field_name: '需关注', operator: 'is', value: true }] } } },
      { name: '账号×平台播放', type: 'bar', position: { x: 0, y: 3, w: 6, h: 4 },
        config: { table_name: '发布记录', series: [{ field_name: '播放量', rollup: 'SUM' }], group_by: [{ field_name: '账号编号', mode: 'integrated' }, { field_name: '平台', mode: 'integrated' }] } },
      { name: '各平台新增播放', type: 'column', position: { x: 6, y: 3, w: 6, h: 4 },
        config: { table_name: '发布记录', series: [{ field_name: '播放增量', rollup: 'SUM' }], group_by: [{ field_name: '平台', mode: 'integrated', sort: { type: 'value', order: 'desc' } }] } },
      { name: '近期起量 Top5', type: 'ranking', position: { x: 0, y: 7, w: 12, h: 4 },
        config: { table_name: '发布记录', series: [{ field_name: '播放增量', rollup: 'MAX' }], group_by: [{ field_name: '作品标题', mode: 'integrated' }], limit_size: 5, filter: { conjunction: 'and', conditions: [{ field_name: '发布状态', operator: 'is', value: '已发布' }] } } },
    ],
  },
  {
    name: '复盘汇报',
    blocks: [
      { name: '周叙事', type: 'text', position: { x: 0, y: 0, w: 12, h: 2 }, config: { text: '每周生成：数据复盘 + 核心发现 + 选题建议 P0/P1/P2 + 行动计划' } },
      { name: '累计播放', type: 'statistics', position: { x: 0, y: 2, w: 3, h: 2 },
        config: { table_name: '发布记录', series: [{ field_name: '播放量', rollup: 'SUM' }], number_format: { formatName: 'digital', precision: 0 } } },
      { name: '平均互动率', type: 'statistics', position: { x: 3, y: 2, w: 3, h: 2 },
        config: { table_name: '发布记录', series: [{ field_name: '互动率', rollup: 'AVERAGE' }], number_format: { formatName: 'digital', precision: 4 } } },
      { name: '高表现作品数', type: 'statistics', position: { x: 6, y: 2, w: 3, h: 2 },
        config: { table_name: '发布记录', count_all: true, filter: { conjunction: 'and', conditions: [{ field_name: '相对表现R', operator: 'isGreaterEqual', value: 2 }] } } },
      { name: '粉丝总数', type: 'statistics', position: { x: 9, y: 2, w: 3, h: 2 },
        config: { table_name: '账号日快照', series: [{ field_name: '粉丝数', rollup: 'MAX' }], number_format: { formatName: 'digital', precision: 0 } } },
      { name: '播放增量趋势', type: 'line', position: { x: 0, y: 4, w: 6, h: 4 },
        config: { table_name: '作品数据', series: [{ field_name: '播放增量', rollup: 'SUM' }], group_by: [{ field_name: '采集时间', mode: 'integrated', sort: { type: 'group', order: 'asc' } }] } },
      { name: '各平台互动值', type: 'column', position: { x: 6, y: 4, w: 6, h: 4 },
        config: { table_name: '发布记录', series: [{ field_name: '互动值', rollup: 'SUM' }], group_by: [{ field_name: '平台', mode: 'integrated', sort: { type: 'value', order: 'desc' } }] } },
      { name: '高表现作品 Top5', type: 'ranking', position: { x: 0, y: 8, w: 6, h: 4 },
        config: { table_name: '发布记录', series: [{ field_name: '相对表现R', rollup: 'MAX' }], group_by: [{ field_name: '作品标题', mode: 'integrated' }], limit_size: 5 } },
      { name: '内容支柱平均互动值', type: 'bar', position: { x: 6, y: 8, w: 6, h: 4 },
        config: { table_name: '发布记录', series: [{ field_name: '互动值', rollup: 'AVERAGE' }], group_by: [{ field_name: '内容支柱', mode: 'enumerated', sort: { type: 'value', order: 'desc' } }] } },
    ],
  },
];
