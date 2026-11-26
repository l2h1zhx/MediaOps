/**
 * 飞书多维表格表结构定义（单一真相源）
 *
 * 用途：
 *   1. scripts/verify-feishu.mjs 用它逐字段校验手动搭建的 Base
 *   2. 后续 Worker 用它做字段映射，避免代码里散落硬编码字段名
 *
 * 维护约定：
 *   改字段只改这里，文档 docs/feishu-schema.md 与 docs/feishu-setup-guide.md 同步更新。
 */

/** 飞书多维表格字段类型码 */
export const FIELD_TYPE = {
  TEXT: 1,
  NUMBER: 2,
  SINGLE_SELECT: 3,
  MULTI_SELECT: 4,
  DATE: 5,
  CHECKBOX: 7,
  USER: 11,
  URL: 15,
  ATTACHMENT: 17,
  SINGLE_LINK: 18,
  TWO_WAY_LINK: 21,
};

export const FIELD_TYPE_CN = {
  1: '文本',
  2: '数字',
  3: '单选',
  4: '多选',
  5: '日期',
  7: '复选框',
  11: '人员',
  15: '超链接',
  17: '附件',
  18: '单向关联',
  21: '双向关联',
  1001: '创建时间',
  1002: '最后更新时间',
  1003: '创建人',
  1004: '修改人',
  1005: '自动编号',
};

/** 全平台清单（账号 / 任务 / 内容表的 platform 字段共用） */
export const PLATFORM_OPTIONS = [
  'xhs',
  'douyin',
  'bilibili',
  'channels',
  'wechat-mp',
  'youtube',
  'x',
  'instagram',
  'threads',
  'zsz',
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
 * 字段属性说明：
 *   name     字段名（必须与飞书中完全一致）
 *   type     字段类型码
 *   options  单选/多选的选项值（校验时检查是否全部存在）
 *   core     true = Worker 运行必需，缺失即视为配置不完整；false = 辅助字段，缺失仅提示
 */
export const TABLES = {
  accounts: {
    cn: '账号管理',
    primary: 'account_id',
    fields: [
      { name: 'account_id', type: FIELD_TYPE.TEXT, core: true },
      { name: 'platform', type: FIELD_TYPE.SINGLE_SELECT, options: PLATFORM_OPTIONS, core: true },
      { name: 'account_name', type: FIELD_TYPE.TEXT, core: true },
      { name: 'account_url', type: FIELD_TYPE.URL, core: false },
      { name: 'account_positioning', type: FIELD_TYPE.TEXT, core: false },
      { name: 'target_audience', type: FIELD_TYPE.TEXT, core: false },
      { name: 'content_pillars', type: FIELD_TYPE.MULTI_SELECT, core: false },
      { name: 'style_id', type: FIELD_TYPE.TEXT, core: false },
      { name: 'owner', type: FIELD_TYPE.USER, core: false },
      { name: 'publish_frequency', type: FIELD_TYPE.TEXT, core: false },
      { name: 'status', type: FIELD_TYPE.SINGLE_SELECT, options: ['启用', '停用'], core: true },
    ],
  },

  account_styles: {
    cn: '账号风格库',
    primary: 'style_id',
    fields: [
      { name: 'style_id', type: FIELD_TYPE.TEXT, core: true },
      { name: 'account_id', type: FIELD_TYPE.TEXT, core: true },
      { name: 'brand_positioning', type: FIELD_TYPE.TEXT, core: false },
      { name: 'target_audience', type: FIELD_TYPE.TEXT, core: false },
      { name: 'tone', type: FIELD_TYPE.TEXT, core: true },
      { name: 'writing_style', type: FIELD_TYPE.TEXT, core: true },
      { name: 'sentence_structure', type: FIELD_TYPE.TEXT, core: false },
      { name: 'title_patterns', type: FIELD_TYPE.TEXT, core: true },
      { name: 'opening_patterns', type: FIELD_TYPE.TEXT, core: true },
      { name: 'content_structure', type: FIELD_TYPE.TEXT, core: true },
      { name: 'visual_style', type: FIELD_TYPE.TEXT, core: false },
      { name: 'color_palette', type: FIELD_TYPE.TEXT, core: false },
      { name: 'cover_style', type: FIELD_TYPE.TEXT, core: false },
      { name: 'image_prompt_template', type: FIELD_TYPE.TEXT, core: false },
      { name: 'preferred_words', type: FIELD_TYPE.MULTI_SELECT, core: false },
      { name: 'forbidden_words', type: FIELD_TYPE.MULTI_SELECT, core: true },
      { name: 'compliance_rules', type: FIELD_TYPE.TEXT, core: true },
      { name: 'reference_content', type: FIELD_TYPE.ATTACHMENT, core: false },
      { name: 'prompt_version', type: FIELD_TYPE.TEXT, core: false },
    ],
  },

  sources: {
    cn: '采集数据源',
    primary: 'source_id',
    fields: [
      { name: 'source_id', type: FIELD_TYPE.TEXT, core: true },
      { name: 'source_name', type: FIELD_TYPE.TEXT, core: true },
      { name: 'source_type', type: FIELD_TYPE.SINGLE_SELECT, options: ['python', 'http', 'rss'], core: true },
      { name: 'platform', type: FIELD_TYPE.SINGLE_SELECT, options: SOURCE_PLATFORM_OPTIONS, core: true },
      { name: 'keywords', type: FIELD_TYPE.MULTI_SELECT, core: false },
      { name: 'collector_path', type: FIELD_TYPE.TEXT, core: true },
      { name: 'enabled', type: FIELD_TYPE.CHECKBOX, core: true },
      { name: 'refresh_interval', type: FIELD_TYPE.NUMBER, core: false },
      { name: 'last_collected_at', type: FIELD_TYPE.DATE, core: false },
      { name: 'last_status', type: FIELD_TYPE.SINGLE_SELECT, options: ['成功', '失败'], core: false },
      { name: 'error_message', type: FIELD_TYPE.TEXT, core: false },
    ],
  },

  trends: {
    cn: '热点库',
    primary: 'trend_id',
    fields: [
      { name: 'trend_id', type: FIELD_TYPE.TEXT, core: true },
      { name: 'source_id', type: FIELD_TYPE.TEXT, core: true },
      { name: 'platform', type: FIELD_TYPE.SINGLE_SELECT, options: SOURCE_PLATFORM_OPTIONS, core: true },
      { name: 'keyword', type: FIELD_TYPE.TEXT, core: false },
      { name: 'title', type: FIELD_TYPE.TEXT, core: true },
      { name: 'url', type: FIELD_TYPE.URL, core: true },
      { name: 'published_at', type: FIELD_TYPE.DATE, core: false },
      { name: 'collected_at', type: FIELD_TYPE.DATE, core: true },
      { name: 'heat_score', type: FIELD_TYPE.NUMBER, core: true },
      { name: 'summary', type: FIELD_TYPE.TEXT, core: false },
      { name: 'content_category', type: FIELD_TYPE.SINGLE_SELECT, core: false },
      { name: 'related_accounts', type: FIELD_TYPE.MULTI_SELECT, core: false },
      { name: 'dedup_key', type: FIELD_TYPE.TEXT, core: true },
      { name: 'trend_status', type: FIELD_TYPE.SINGLE_SELECT, options: ['新采集', '已分析', '已采用', '已忽略'], core: true },
    ],
  },

  topics: {
    cn: '选题库',
    primary: 'topic_id',
    fields: [
      { name: 'topic_id', type: FIELD_TYPE.TEXT, core: true },
      { name: 'trend_ids', type: FIELD_TYPE.MULTI_SELECT, core: false },
      { name: 'account_id', type: FIELD_TYPE.TEXT, core: true },
      { name: 'topic_title', type: FIELD_TYPE.TEXT, core: true },
      { name: 'topic_angle', type: FIELD_TYPE.TEXT, core: false },
      { name: 'target_audience', type: FIELD_TYPE.TEXT, core: false },
      { name: 'audience_pain', type: FIELD_TYPE.TEXT, core: false },
      { name: 'content_value', type: FIELD_TYPE.TEXT, core: false },
      { name: 'trend_score', type: FIELD_TYPE.NUMBER, core: false },
      { name: 'account_fit_score', type: FIELD_TYPE.NUMBER, core: false },
      { name: 'risk_score', type: FIELD_TYPE.NUMBER, core: false },
      { name: 'priority', type: FIELD_TYPE.SINGLE_SELECT, options: ['高', '中', '低'], core: true },
      { name: 'owner', type: FIELD_TYPE.USER, core: false },
      { name: 'decision', type: FIELD_TYPE.SINGLE_SELECT, options: ['待决策', '通过', '放弃'], core: true },
      { name: 'status', type: FIELD_TYPE.SINGLE_SELECT, options: ['待分析', '待确认', '已通过', '已放弃', '创作中', '已完成'], core: true },
      { name: 'created_at', type: FIELD_TYPE.DATE, core: true },
    ],
  },

  contents: {
    cn: '内容资产库',
    primary: 'content_id',
    fields: [
      { name: 'content_id', type: FIELD_TYPE.TEXT, core: true },
      { name: 'topic_id', type: FIELD_TYPE.TEXT, core: false },
      { name: 'account_id', type: FIELD_TYPE.TEXT, core: true },
      { name: 'content_title', type: FIELD_TYPE.TEXT, core: true },
      { name: 'master_doc_url', type: FIELD_TYPE.URL, core: false },
      { name: 'content_type', type: FIELD_TYPE.SINGLE_SELECT, options: ['母版', '平台版本'], core: true },
      { name: 'platform', type: FIELD_TYPE.SINGLE_SELECT, options: PLATFORM_OPTIONS, core: false },
      { name: 'platform_title', type: FIELD_TYPE.TEXT, core: true },
      { name: 'platform_body', type: FIELD_TYPE.TEXT, core: true },
      { name: 'hashtags', type: FIELD_TYPE.MULTI_SELECT, core: false },
      { name: 'cover_file_token', type: FIELD_TYPE.TEXT, core: false },
      { name: 'image_file_tokens', type: FIELD_TYPE.TEXT, core: false },
      { name: 'version', type: FIELD_TYPE.NUMBER, core: true },
      { name: 'model_provider', type: FIELD_TYPE.TEXT, core: false },
      { name: 'model_name', type: FIELD_TYPE.TEXT, core: false },
      { name: 'prompt_version', type: FIELD_TYPE.TEXT, core: false },
      { name: 'review_status', type: FIELD_TYPE.SINGLE_SELECT, options: ['待审核', '通过', '退回'], core: true },
      { name: 'approved_by', type: FIELD_TYPE.USER, core: false },
      { name: 'created_at', type: FIELD_TYPE.DATE, core: true },
      { name: 'updated_at', type: FIELD_TYPE.DATE, core: false },
    ],
  },

  content_calendar: {
    cn: '发布日历',
    primary: 'task_id',
    fields: [
      { name: 'task_id', type: FIELD_TYPE.TEXT, core: true },
      { name: 'content_id', type: FIELD_TYPE.TEXT, core: true },
      { name: 'topic_id', type: FIELD_TYPE.TEXT, core: false },
      { name: 'account_id', type: FIELD_TYPE.TEXT, core: true },
      { name: 'platform', type: FIELD_TYPE.SINGLE_SELECT, options: PLATFORM_OPTIONS, core: true },
      { name: 'task_title', type: FIELD_TYPE.TEXT, core: true },
      { name: 'task_type', type: FIELD_TYPE.SINGLE_SELECT, options: ['选题', '写文案', '制作图片', '审核', '发布', '复盘'], core: true },
      { name: 'owner', type: FIELD_TYPE.USER, core: false },
      { name: 'priority', type: FIELD_TYPE.SINGLE_SELECT, options: ['高', '中', '低'], core: true },
      { name: 'start_at', type: FIELD_TYPE.DATE, core: false },
      { name: 'due_at', type: FIELD_TYPE.DATE, core: true },
      { name: 'scheduled_at', type: FIELD_TYPE.DATE, core: true },
      { name: 'actual_published_at', type: FIELD_TYPE.DATE, core: false },
      { name: 'status', type: FIELD_TYPE.SINGLE_SELECT, options: CALENDAR_STATUS, core: true },
      { name: 'checklist', type: FIELD_TYPE.TEXT, core: false },
      { name: 'reviewer', type: FIELD_TYPE.USER, core: false },
      { name: 'approved_at', type: FIELD_TYPE.DATE, core: false },
      { name: 'publisher', type: FIELD_TYPE.USER, core: false },
      { name: 'publish_task_id', type: FIELD_TYPE.TEXT, core: true },
      { name: 'error_message', type: FIELD_TYPE.TEXT, core: false },
      { name: 'idempotency_key', type: FIELD_TYPE.TEXT, core: true },
    ],
  },

  publish_records: {
    cn: '发布记录',
    primary: 'publish_id',
    fields: [
      { name: 'publish_id', type: FIELD_TYPE.TEXT, core: true },
      { name: 'task_id', type: FIELD_TYPE.TEXT, core: true },
      { name: 'content_id', type: FIELD_TYPE.TEXT, core: true },
      { name: 'account_id', type: FIELD_TYPE.TEXT, core: true },
      { name: 'platform', type: FIELD_TYPE.SINGLE_SELECT, options: PLATFORM_OPTIONS, core: true },
      { name: 'platform_post_id', type: FIELD_TYPE.TEXT, core: true },
      { name: 'post_url', type: FIELD_TYPE.URL, core: true },
      { name: 'publish_status', type: FIELD_TYPE.SINGLE_SELECT, options: ['准备中', '等待人工确认', '已发布', '失败'], core: true },
      { name: 'prepared_at', type: FIELD_TYPE.DATE, core: false },
      { name: 'manual_confirmed_by', type: FIELD_TYPE.USER, core: false },
      { name: 'published_at', type: FIELD_TYPE.DATE, core: false },
      { name: 'last_sync_at', type: FIELD_TYPE.DATE, core: false },
      { name: 'error_message', type: FIELD_TYPE.TEXT, core: false },
      { name: 'retry_count', type: FIELD_TYPE.NUMBER, core: false },
    ],
  },

  content_metrics: {
    cn: '作品数据',
    primary: 'metric_id',
    fields: [
      { name: 'metric_id', type: FIELD_TYPE.TEXT, core: true },
      { name: 'publish_id', type: FIELD_TYPE.TEXT, core: true },
      { name: 'account_id', type: FIELD_TYPE.TEXT, core: false },
      { name: 'platform', type: FIELD_TYPE.SINGLE_SELECT, options: PLATFORM_OPTIONS, core: true },
      { name: 'post_url', type: FIELD_TYPE.URL, core: false },
      { name: 'views', type: FIELD_TYPE.NUMBER, core: false },
      { name: 'reads', type: FIELD_TYPE.NUMBER, core: false },
      { name: 'likes', type: FIELD_TYPE.NUMBER, core: false },
      { name: 'comments', type: FIELD_TYPE.NUMBER, core: false },
      { name: 'saves', type: FIELD_TYPE.NUMBER, core: false },
      { name: 'shares', type: FIELD_TYPE.NUMBER, core: false },
      { name: 'followers_total', type: FIELD_TYPE.NUMBER, core: false },
      { name: 'engagement_rate', type: FIELD_TYPE.NUMBER, core: false },
      { name: 'collected_at', type: FIELD_TYPE.DATE, core: true },
      { name: 'data_source', type: FIELD_TYPE.SINGLE_SELECT, options: ['官方API', '浏览器读取', '人工补录'], core: false },
      { name: 'data_quality', type: FIELD_TYPE.SINGLE_SELECT, options: ['完整', '部分', '估算'], core: false },
      { name: 'day1_snapshot', type: FIELD_TYPE.TEXT, core: false },
      { name: 'day3_snapshot', type: FIELD_TYPE.TEXT, core: false },
      { name: 'day7_snapshot', type: FIELD_TYPE.TEXT, core: false },
      { name: 'day30_snapshot', type: FIELD_TYPE.TEXT, core: false },
    ],
  },

  reviews: {
    cn: '复盘库',
    primary: 'review_id',
    fields: [
      { name: 'review_id', type: FIELD_TYPE.TEXT, core: true },
      { name: 'content_id', type: FIELD_TYPE.TEXT, core: true },
      { name: 'publish_id', type: FIELD_TYPE.TEXT, core: false },
      { name: 'review_period', type: FIELD_TYPE.SINGLE_SELECT, options: ['D1', 'D3', 'D7', 'D30', '周报'], core: true },
      { name: 'performance_summary', type: FIELD_TYPE.TEXT, core: false },
      { name: 'views_comparison', type: FIELD_TYPE.TEXT, core: false },
      { name: 'engagement_comparison', type: FIELD_TYPE.TEXT, core: false },
      { name: 'strengths', type: FIELD_TYPE.TEXT, core: false },
      { name: 'weaknesses', type: FIELD_TYPE.TEXT, core: false },
      { name: 'topic_insights', type: FIELD_TYPE.TEXT, core: false },
      { name: 'style_insights', type: FIELD_TYPE.TEXT, core: false },
      { name: 'next_actions', type: FIELD_TYPE.TEXT, core: true },
      { name: 'reviewer', type: FIELD_TYPE.USER, core: false },
      { name: 'reviewed_at', type: FIELD_TYPE.DATE, core: true },
    ],
  },
};

/** 表名清单（顺序与建表顺序一致） */
export const TABLE_KEYS = Object.keys(TABLES);

/** 统计每张表的字段总数 */
export function countFields(tableKey) {
  return TABLES[tableKey]?.fields.length ?? 0;
}

/** 统计核心字段数 */
export function countCoreFields(tableKey) {
  return TABLES[tableKey]?.fields.filter((f) => f.core).length ?? 0;
}

/** 某张表全部字段名 */
export function fieldNames(tableKey) {
  return (TABLES[tableKey]?.fields ?? []).map((f) => f.name);
}
