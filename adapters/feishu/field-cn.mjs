/**
 * 飞书字段中英文映射
 *
 * 飞书表格给人看要全中文，但代码里用英文 key（r.publish_id）。
 * 本模块在 records.mjs 的读写边界做双向转换：
 *   - 读飞书：中文字段名 → 英文 key（toObjects）
 *   - 写飞书：英文 key → 中文字段名（create/update/upsert）
 *
 * 表名也一并映射（代码用英文 key 查 config 里的 table_id，飞书表名改中文不影响）。
 */

/** 表名：英文 key → 中文显示名 */
export const TABLE_CN = {
  accounts: '账号管理',
  sources: '采集配置',
  trends: '热点库',
  topics: '选题库',
  contents: '内容资产库',
  content_calendar: '发布日历',
  publish_records: '发布记录',
  content_metrics: '运营日汇总',
  reviews: '复盘库',
};

/** 通用词根（优先精确匹配，再按下划线拆分逐词翻译） */
const ROOT = {
  id: '编号', ids: '编号列表', name: '名称', url: '链接', title: '标题', body: '正文',
  desc: '简介', summary: '摘要', content: '内容', text: '文本', type: '类型', status: '状态',
  platform: '平台', account: '账号', source: '来源', topic: '选题', trend: '热点',
  style: '风格', owner: '负责人', reviewer: '审核人', publisher: '发布人',
  time: '时间', at: '时间', date: '日期', created: '创建', updated: '更新',
  published: '发布', collected: '采集', last: '最近', key: '键', score: '评分',
  path: '路径', model: '模型', provider: '提供方', version: '版本', prompt: '提示词',
  page: '页面', post: '帖子', file: '文件', token: '标识', error: '错误', message: '信息',
  message2: '信息', retry: '重试', count: '次数', enabled: '启用', refresh: '刷新',
  interval: '间隔', heat: '热度', keyword: '关键词', words: '词', tags: '标签',
  hashtags: '话题标签', cover: '封面', image: '图片', images: '图片', visual: '视觉',
  color: '配色', palette: '色板', audience: '人群', pain: '痛点', value: '价值',
  angle: '角度', priority: '优先级',
  approved: '审核通过', confirmed: '确认', manual: '人工', prepared: '准备',
  sync: '同步', actual: '实际', due: '截止', scheduled: '定时', start: '开始',
  views: '播放量', reads: '阅读量', likes: '点赞', comments: '评论', saves: '收藏',
  shares: '分享', followers: '粉丝', total: '总数', engagement: '互动',
  rate: '率', quality: '质量', data: '数据', day1: '第1天', day3: '第3天',
  day7: '第7天', day30: '第30天', snapshot: '快照', performance: '表现',
  comparison: '对比', strengths: '亮点', weaknesses: '不足', insights: '洞察',
  next: '下一步', actions: '行动', period: '周期', category: '分类',
  related: '关联', dedup: '去重', master: '母版', doc: '文档', link: '链接',
  position: '定位', pillars: '支柱', frequency: '频率', compliance: '合规',
  rules: '规则', reference: '参考', tone: '语气', writing: '写作', sentence: '句式',
  structure: '结构', opening: '开头', patterns: '范式', preferred: '偏好',
  forbidden: '禁用', frequency2: '频率', manual2: '人工', confirmed2: '确认',
  last2: '最近', status2: '状态', extra: '附加', number: '编号',
};

/** 特殊字段精确映射（覆盖通用规则无法准确表达的） */
const EXACT = {
  // 通用
  account_id: '账号编号', platform: '平台', status: '状态', owner: '负责人',
  created_at: '创建时间', updated_at: '更新时间', published_at: '发布时间',
  collected_at: '采集时间', error_message: '错误信息',
  // 账号管理（含原账号风格库字段，2026-12-15 合并）
  account_name: '账号名称', target_audience: '目标人群', content_pillars: '内容支柱',
  brand_positioning: '品牌定位', tone: '语气风格',
  writing_style: '写作风格', sentence_structure: '句式结构', title_patterns: '标题范式',
  opening_patterns: '开头范式', content_structure: '内容结构',
  preferred_words: '偏好用词', forbidden_words: '禁用词', compliance_rules: '合规规则',
  prompt_version: '提示词版本',
  // 视觉预设（2026-12-14 新增）：飞书里字段名就是英文 visual_preset，
  // 这里必须「中英同名」映射，否则 records.mjs 写入时按中文名找不到字段 →
  // 飞书返回 not_found 800030201（踩过一次：字段其实已建，但写不进去）。
  visual_preset: 'visual_preset',
  // 采集配置
  source_id: '来源编号', source_name: '来源名称', source_type: '来源类型',
  collector_path: '采集器路径', enabled: '是否启用',
  // 热点库
  trend_id: '热点编号', title: '标题', url: '链接',
  heat_score: '热度分值',
  dedup_key: '去重键', trend_status: '热点状态',
  // 选题库
  topic_id: '选题编号', trend_ids: '关联热点编号', topic_title: '选题标题',
  topic_angle: '切入角度', audience_pain: '人群痛点', content_value: '内容价值',
  trend_score: '热点评分', account_fit_score: '账号契合评分', risk_score: '风险评分',
  priority: '优先级',
  // 内容资产库
  content_id: '内容编号', content_title: '内容标题',
  content_type: '内容类型', platform_title: '平台标题', platform_body: '平台正文',
  // 画面描述：给生图用的「拍什么」，不含任何要写进图里的文字。
  // 必须走 EXACT —— 靠词根拼会成「视觉scene」（scene 不在 ROOT 表里）。
  visual_scene: '画面描述',
  // 封面文案（2026-12-14）：压在封面上的那句话，8~14 字，独立于标题和正文。
  // ⚠️ 飞书里字段名就是英文 cover_hook（不是「封面文案」），所以这里必须中英同名。
  //    踩过一次：映射成「封面文案」后写入报 not_found 800030201。
  cover_hook: 'cover_hook',
  // 封面模板（2026-12-14）：灰区仲裁结果落这里（AI 只能把它从 statement 升级）。
  // 同样是英文字段名，EXACT 中英同名 —— visual_preset/cover_hook 同一个坑第三次，
  // 规律已固化：新建英文字段必须在这里补一行，否则写入 not_found 800030201。
  cover_template: 'cover_template',
  hashtags: '话题标签', cover_file_token: '封面文件标识', image_file_tokens: '图片文件标识',
  version: '版本', model_provider: '模型提供方', model_name: '模型名称',
  review_status: '审核状态',
  // 发布日历
  task_id: '任务编号', task_title: '任务标题', due_at: '截止时间', scheduled_at: '定时时间',
 idempotency_key: '幂等键',
  // 发布记录
  publish_id: '发布编号', platform_post_id: '平台帖子编号', post_url: '帖子链接',
  publish_status: '发布状态', prepared_at: '准备时间',
  // 2026-12-16 新增：一帖一行的作品表现派生字段
  work_title: '作品标题', interaction_value: '互动值', views_delta: '播放增量',
  relative_score: '相对表现R', need_attention: '需关注',
  last_sync_at: '最近同步时间',
  // 作品数据
  metric_id: '数据编号', views: '播放量', likes: '点赞数',
  comments: '评论数', saves: '收藏数', shares: '分享数',
  engagement_rate: '互动率', data_source: '数据来源', data_quality: '数据质量',
  // 英文列名（同 visual_preset：飞书字段名就是英文，必须中英同名映射）
  extra_metrics: 'extra_metrics',
  // 账号日快照
  day: '日期', followers: '粉丝数', follower_gain: '当日净增', followers_at: '粉丝统计日',
  new_views: '新增播放', new_likes: '新增点赞', new_comments: '新增评论',
  new_saves: '新增收藏', new_shares: '新增分享', new_interaction_value: '新增互动值',
  is_today: '当日', is_7d: '近7日', is_30d: '近30日', data_quality: '数据质量',
  d1_views: 'D1播放', d1_interaction_value: 'D1互动值', d3_views: 'D3播放',
  d3_interaction_value: 'D3互动值', d7_views: 'D7播放', d7_interaction_value: 'D7互动值',
  d30_views: 'D30播放', d30_interaction_value: 'D30互动值',
  // 复盘库
  review_id: '复盘编号', review_period: '复盘周期', performance_summary: '表现总评',
  views_comparison: '播放量对比', engagement_comparison: '互动率对比',
  strengths: '亮点', weaknesses: '不足', topic_insights: '选题洞察',
  style_insights: '风格洞察', next_actions: '下一步行动', reviewed_at: '复盘时间',
  // 使用说明库（字段名已中文化）
  guide_id: '说明编号', section: '分组', steps: '操作步骤', tips: '提示',
};

/** 英文字段名 → 中文字段名 */
export function fieldCN(key) {
  if (!key) return '';
  if (EXACT[key]) return EXACT[key];
  // 词根组合：account_url → 账号链接；content_title → 内容标题
  const parts = String(key).split('_').filter(Boolean);
  const translated = parts.map((p) => ROOT[p] || p).join('');
  return translated || String(key);
}

/** 中文字段名 → 英文字段名（反向） */
const CN_FIELD = Object.fromEntries(
  Object.entries(EXACT).map(([en, cn]) => [cn, en])
);
export function fieldKey(cn) {
  if (!cn) return '';
  if (CN_FIELD[cn]) return CN_FIELD[cn];
  // 反向词根：中文串拆不回英文，只能靠 EXACT 全匹配
  return String(cn);
}

/** 英文表名 → 中文表名 */
/** 中文表名 → 英文表名 */
const CN_TABLE = Object.fromEntries(Object.entries(TABLE_CN).map(([en, cn]) => [cn, en]));
export const tableKey = (cn) => CN_TABLE[cn] || String(cn || '');
