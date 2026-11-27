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

/** 发布日历 13 种状态（顺序即流转顺序） */
export const CALENDAR_STATUS = [
  '待选题',
  '待写文案',
  '待制作图片',
  '待审核',
  '待修改',
  '已审核',
  '待发布',
  '准备发布中',
  '等待人工发布',
  '已发布',
  '待复盘',
  '已完成',
  '失败',
];

/** 采集数据源可选平台 */
export const SOURCE_PLATFORM_OPTIONS = [
  'weibo',
  'douyin',
  'zhihu',
  'bilibili',
  'baidu',
  'toutiao',
  'custom',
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
      { name: 'owner', type: T.USER, core: false },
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
    cn: '采集数据源',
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
      { name: 'platform', type: T.SELECT, options: SOURCE_PLATFORM_OPTIONS, core: true },
      { name: 'keyword', type: T.TEXT, core: false },
      { name: 'title', type: T.TEXT, core: true },
      { name: 'url', type: T.TEXT, style: 'url', core: true },
      { name: 'published_at', type: T.DATETIME, core: false },
      { name: 'collected_at', type: T.DATETIME, core: true },
      { name: 'heat_score', type: T.NUMBER, core: true },
      { name: 'summary', type: T.TEXT, core: false },
      { name: 'content_category', type: T.SELECT, core: false },
      { name: 'related_accounts', type: T.SELECT, multiple: true, core: false },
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
      { name: 'owner', type: T.USER, core: false },
      { name: 'decision', type: T.SELECT, options: ['待决策', '通过', '放弃'], core: true },
      { name: 'status', type: T.SELECT, options: ['待分析', '待确认', '已通过', '已放弃', '创作中', '已完成'], core: true },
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
      { name: 'master_doc_url', type: T.TEXT, style: 'url', core: false },
      { name: 'content_type', type: T.SELECT, options: ['母版', '平台版本'], core: true },
      { name: 'platform', type: T.SELECT, options: PLATFORM_OPTIONS, core: false },
      { name: 'platform_title', type: T.TEXT, core: true },
      { name: 'platform_body', type: T.TEXT, core: true },
      { name: 'hashtags', type: T.SELECT, multiple: true, core: false },
      { name: 'cover_file_token', type: T.TEXT, core: false },
      { name: 'image_file_tokens', type: T.TEXT, core: false },
      { name: 'version', type: T.NUMBER, core: true },
      { name: 'model_provider', type: T.TEXT, core: false },
      { name: 'model_name', type: T.TEXT, core: false },
      { name: 'prompt_version', type: T.TEXT, core: false },
      { name: 'review_status', type: T.SELECT, options: ['待审核', '通过', '退回'], core: true },
      { name: 'approved_by', type: T.USER, core: false },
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
      { name: 'owner', type: T.USER, core: false },
      { name: 'priority', type: T.SELECT, options: ['高', '中', '低'], core: true },
      { name: 'start_at', type: T.DATETIME, core: false },
      { name: 'due_at', type: T.DATETIME, core: true },
      { name: 'scheduled_at', type: T.DATETIME, core: true },
      { name: 'actual_published_at', type: T.DATETIME, core: false },
      { name: 'status', type: T.SELECT, options: CALENDAR_STATUS, core: true },
      { name: 'checklist', type: T.TEXT, core: false },
      { name: 'reviewer', type: T.USER, core: false },
      { name: 'approved_at', type: T.DATETIME, core: false },
      { name: 'publisher', type: T.USER, core: false },
      { name: 'publish_task_id', type: T.TEXT, core: true },
      { name: 'error_message', type: T.TEXT, core: false },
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
      { name: 'manual_confirmed_by', type: T.USER, core: false },
      { name: 'published_at', type: T.DATETIME, core: false },
      { name: 'last_sync_at', type: T.DATETIME, core: false },
      { name: 'error_message', type: T.TEXT, core: false },
      { name: 'retry_count', type: T.NUMBER, core: false },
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
      { name: 'day1_snapshot', type: T.TEXT, core: false },
      { name: 'day3_snapshot', type: T.TEXT, core: false },
      { name: 'day7_snapshot', type: T.TEXT, core: false },
      { name: 'day30_snapshot', type: T.TEXT, core: false },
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
      { name: 'reviewer', type: T.USER, core: false },
      { name: 'reviewed_at', type: T.DATETIME, core: true },
    ],
  },

  guide: {
    cn: '使用说明',
    primary: '说明编号',
    fields: [
      { name: '说明编号', type: T.TEXT, core: true },
      { name: '分组', type: T.SELECT, options: ['必读：能改与不能改', '快速上手', '日常运营', '发布操作', '数据复盘', '配置管理'], core: true },
      { name: '标题', type: T.TEXT, core: true },
      { name: '操作步骤', type: T.TEXT, core: true },
      { name: '提示', type: T.TEXT, core: false },
      { name: '更新时间', type: T.DATETIME, core: false },
    ],
  },
};

/** 表名清单（顺序与建表顺序一致） */
export const TABLE_KEYS = Object.keys(TABLES);

/** 统计字段数 */
export const countFields = (k) => TABLES[k]?.fields.length ?? 0;
export const countCoreFields = (k) => TABLES[k]?.fields.filter((f) => f.core).length ?? 0;
export const fieldNames = (k) => (TABLES[k]?.fields ?? []).map((f) => f.name);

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
  content_calendar: [
    { name: '月度发布日历', type: 'calendar', calendarField: 'scheduled_at' },
    { name: '本周发布日历', type: 'calendar', calendarField: 'scheduled_at' },
    { name: '今日待办', type: 'grid' },
    { name: '我的任务', type: 'grid' },
    { name: '待审核内容', type: 'grid' },
    { name: '等待人工发布', type: 'grid' },
    { name: '已发布内容', type: 'grid' },
    { name: '延期任务', type: 'grid' },
    { name: '按平台看板', type: 'kanban', groupField: 'platform' },
    { name: '按账号看板', type: 'kanban', groupField: 'account_id' },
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
