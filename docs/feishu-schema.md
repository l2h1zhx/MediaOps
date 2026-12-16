# MediaOps 飞书数据结构设计

> **唯一真相源**：`adapters/feishu/schema.mjs`（本文档由它生成；字段不一致以代码为准）。> 机器可读：`docs/skills/feishu-bootstrap/schema.json`（`npm run feishu:export` 重导）。

共 **10 张业务表 / 144 个字段（77 必需）/ 3 个自定义视图 / 2 屏仪表盘 17 组件**（另有每表默认「表格」视图）。

## 统一约定

- 一帖一行：`发布记录` 是作品主表（最新表现 + 标题/账号/平台/R/需关注），给人读、给仪表盘聚合。
- 历史用快照：`作品数据` 每作品每天一行；`账号日快照` 每账号每天一行；每周由 data-retention 压缩（7 天内日快照 + D1/D3/D7/D30 + 最近行，8–90 天按周、91–365 天按月、>1 年归档到本地），无需人工清理。
- 缺失数据留空，不伪造成 0；跨平台原始口径保留，互动值按平台权重计算。

## 表 1：账号管理 `accounts`

| 字段 | 飞书列名 | 类型 | 说明 |
|---|---|---|---|
| `account_id` | 账号编号 | 文本 | ；主键；必需 |
| `platform` | 平台 | 单选 | 选项：`小红书`、`抖音`、`B站`、`视频号`、`公众号`、`YouTube`、`X`、`Instagram`、`Threads`、`知识站`；必需 |
| `account_name` | 账号名称 | 文本 | ；必需 |
| `status` | 状态 | 单选 | 选项：`启用`、`停用`；必需 |
| `content_pillars` | 内容支柱 | 多选 | ；多选 |
| `target_audience` | 目标人群 | 文本 |  |
| `brand_positioning` | 品牌定位 | 文本 | ；必需 |
| `tone` | 语气风格 | 文本 | ；必需 |
| `writing_style` | 写作风格 | 文本 | ；必需 |
| `sentence_structure` | 句式结构 | 文本 |  |
| `title_patterns` | 标题范式 | 文本 | ；必需 |
| `opening_patterns` | 开头范式 | 文本 | ；必需 |
| `content_structure` | 内容结构 | 文本 | ；必需 |
| `preferred_words` | 偏好用词 | 多选 | 选项：`具体`、`可执行`；多选 |
| `forbidden_words` | 禁用词 | 多选 | 选项：`夸大`、`绝对化`、`虚假`、`震惊`、`稳赚`；多选；必需 |
| `compliance_rules` | 合规规则 | 文本 | ；必需 |
| `prompt_version` | 提示词版本 | 文本 |  |
| `visual_preset` | visual_preset | 单选 | 选项：`swiss-ikb`、`swiss-lemon`、`swiss-orange`、`swiss-green`、`ink`、`indigo`、`kraft`、`dune`、`forest`、`midnight` |

## 表 2：采集配置 `sources`

| 字段 | 飞书列名 | 类型 | 说明 |
|---|---|---|---|
| `source_id` | 来源编号 | 文本 | ；主键；必需 |
| `source_name` | 来源名称 | 文本 | ；必需 |
| `source_type` | 来源类型 | 单选 | 选项：`python`、`http`、`rss`；必需 |
| `platform` | 平台 | 单选 | 选项：`weibo`、`douyin`、`zhihu`、`bilibili`、`baidu`、`toutiao`、`x`、`youtube`、`xiaohongshu`、`wechat`、`instagram`、`threads`、`hackernews`、`reddit`、`rss`、`custom`；必需 |
| `collector_path` | 采集器路径 | 文本 | ；必需 |
| `enabled` | 是否启用 | 复选框 | ；必需 |

## 表 3：热点库 `trends`

| 字段 | 飞书列名 | 类型 | 说明 |
|---|---|---|---|
| `trend_id` | 热点编号 | 文本 | ；主键；必需 |
| `source_id` | 来源编号 | 文本 | ；必需 |
| `platform` | 平台 | 单选 | 选项：`微博`、`抖音`、`知乎`、`B站`、`百度`、`头条`、`小红书`、`视频号`、`公众号`、`YouTube`、`X`、`Instagram`、`Threads`、`知识站`；必需 |
| `title` | 标题 | 文本 | ；必需 |
| `url` | 链接 | 超链接 | ；必需 |
| `published_at` | 发布时间 | 日期 |  |
| `collected_at` | 采集时间 | 日期 | ；必需 |
| `heat_score` | 热度分值 | 数字 | ；必需 |
| `dedup_key` | 去重键 | 文本 | ；必需 |
| `trend_status` | 热点状态 | 单选 | 选项：`新采集`、`已分析`、`已采用`、`已忽略`；必需 |

## 表 4：选题库 `topics`

| 字段 | 飞书列名 | 类型 | 说明 |
|---|---|---|---|
| `topic_id` | 选题编号 | 文本 | ；主键；必需 |
| `trend_ids` | 关联热点编号 | 多选 | ；多选 |
| `account_id` | 账号编号 | 文本 | ；必需 |
| `topic_title` | 选题标题 | 文本 | ；必需 |
| `topic_angle` | 切入角度 | 文本 |  |
| `target_audience` | 目标人群 | 文本 |  |
| `audience_pain` | 人群痛点 | 文本 |  |
| `content_value` | 内容价值 | 文本 |  |
| `trend_score` | 热点评分 | 数字 |  |
| `account_fit_score` | 账号契合评分 | 数字 |  |
| `risk_score` | 风险评分 | 数字 |  |
| `priority` | 优先级 | 单选 | 选项：`高`、`中`、`低`；必需 |
| `status` | 状态 | 单选 | 选项：`待拍板`、`待确认`、`已通过`、`已放弃`、`创作中`、`已完成`；必需 |
| `created_at` | 创建时间 | 日期 | ；必需 |

## 表 5：内容资产库 `contents`

| 字段 | 飞书列名 | 类型 | 说明 |
|---|---|---|---|
| `content_id` | 内容编号 | 文本 | ；主键；必需 |
| `topic_id` | 选题编号 | 文本 |  |
| `account_id` | 账号编号 | 文本 | ；必需 |
| `content_title` | 内容标题 | 文本 | ；必需 |
| `content_type` | 内容类型 | 单选 | 选项：`母版`、`平台版本`；必需 |
| `platform` | 平台 | 单选 | 选项：`小红书`、`抖音`、`B站`、`视频号`、`公众号`、`YouTube`、`X`、`Instagram`、`Threads`、`知识站` |
| `platform_title` | 平台标题 | 文本 | ；必需 |
| `platform_body` | 平台正文 | 文本 | ；必需 |
| `hashtags` | 话题标签 | 多选 | ；多选 |
| `visual_scene` | 画面描述 | 文本 |  |
| `cover_hook` | cover_hook | 文本 | ；必需 |
| `cover_template` | cover_template | 文本 |  |
| `cover_file_token` | 封面文件标识 | 文本 |  |
| `image_file_tokens` | 图片文件标识 | 文本 |  |
| `version` | 版本 | 数字 | ；必需 |
| `model_provider` | 模型提供方 | 文本 |  |
| `model_name` | 模型名称 | 文本 |  |
| `prompt_version` | 提示词版本 | 文本 |  |
| `review_status` | 审核状态 | 单选 | 选项：`待审核`、`通过`、`退回`；必需 |
| `created_at` | 创建时间 | 日期 | ；必需 |
| `updated_at` | 更新时间 | 日期 |  |

## 表 6：发布日历 `content_calendar`

| 字段 | 飞书列名 | 类型 | 说明 |
|---|---|---|---|
| `task_id` | 任务编号 | 文本 | ；主键；必需 |
| `content_id` | 内容编号 | 文本 | ；必需 |
| `topic_id` | 选题编号 | 文本 |  |
| `account_id` | 账号编号 | 文本 | ；必需 |
| `platform` | 平台 | 单选 | 选项：`小红书`、`抖音`、`B站`、`视频号`、`公众号`、`YouTube`、`X`、`Instagram`、`Threads`、`知识站`；必需 |
| `task_title` | 任务标题 | 文本 | ；必需 |
| `priority` | 优先级 | 单选 | 选项：`高`、`中`、`低`；必需 |
| `due_at` | 截止时间 | 日期 | ；必需 |
| `scheduled_at` | 定时时间 | 日期 | ；必需 |
| `status` | 状态 | 单选 | 选项：`待发布`、`已完成`、`放弃`、`失败`；必需 |
| `idempotency_key` | 幂等键 | 文本 | ；必需 |

## 表 7：发布记录 `publish_records`

| 字段 | 飞书列名 | 类型 | 说明 |
|---|---|---|---|
| `publish_id` | 发布编号 | 文本 | ；主键；必需 |
| `task_id` | 任务编号 | 文本 | ；必需 |
| `content_id` | 内容编号 | 文本 | ；必需 |
| `account_id` | 账号编号 | 文本 | ；必需 |
| `platform` | 平台 | 单选 | 选项：`小红书`、`抖音`、`B站`、`视频号`、`公众号`、`YouTube`、`X`、`Instagram`、`Threads`、`知识站`；必需 |
| `platform_post_id` | 平台帖子编号 | 文本 | ；必需 |
| `post_url` | 帖子链接 | 超链接 | ；必需 |
| `publish_status` | 发布状态 | 单选 | 选项：`准备中`、`等待人工确认`、`已发布`、`失败`；必需 |
| `prepared_at` | 准备时间 | 日期 |  |
| `published_at` | 发布时间 | 日期 |  |
| `last_sync_at` | 最近同步时间 | 日期 |  |
| `error_message` | 错误信息 | 文本 |  |
| `work_title` | 作品标题 | 文本 |  |
| `views` | 播放量 | 数字 |  |
| `likes` | 点赞数 | 数字 |  |
| `comments` | 评论数 | 数字 |  |
| `saves` | 收藏数 | 数字 |  |
| `shares` | 分享数 | 数字 |  |
| `engagement_rate` | 互动率 | 数字 |  |
| `interaction_value` | 互动值 | 数字 |  |
| `views_delta` | 播放增量 | 数字 |  |
| `relative_score` | 相对表现R | 数字 |  |
| `need_attention` | 需关注 | 复选框 |  |
| `content_pillars` | 内容支柱 | 多选 | ；多选 |

## 表 8：作品数据 `content_metrics`

| 字段 | 飞书列名 | 类型 | 说明 |
|---|---|---|---|
| `metric_id` | 数据编号 | 文本 | ；主键；必需 |
| `publish_id` | 发布编号 | 文本 | ；必需 |
| `account_id` | 账号编号 | 文本 |  |
| `platform` | 平台 | 单选 | 选项：`小红书`、`抖音`、`B站`、`视频号`、`公众号`、`YouTube`、`X`、`Instagram`、`Threads`、`知识站`；必需 |
| `post_url` | 帖子链接 | 超链接 |  |
| `views` | 播放量 | 数字 |  |
| `likes` | 点赞数 | 数字 |  |
| `comments` | 评论数 | 数字 |  |
| `saves` | 收藏数 | 数字 |  |
| `shares` | 分享数 | 数字 |  |
| `engagement_rate` | 互动率 | 数字 |  |
| `collected_at` | 采集时间 | 日期 | ；必需 |
| `data_source` | 数据来源 | 单选 | 选项：`官方API`、`浏览器读取`、`人工补录` |
| `data_quality` | 数据质量 | 单选 | 选项：`完整`、`部分`、`估算` |
| `extra_metrics` | extra_metrics | 文本 |  |
| `views_delta` | 播放增量 | 数字 |  |

## 表 9：账号日快照 `account_metrics`

| 字段 | 飞书列名 | 类型 | 说明 |
|---|---|---|---|
| `metric_id` | 数据编号 | 文本 | ；主键；必需 |
| `account_id` | 账号编号 | 文本 | ；必需 |
| `platform` | 平台 | 单选 | 选项：`小红书`、`抖音`、`B站`、`视频号`、`公众号`、`YouTube`、`X`、`Instagram`、`Threads`、`知识站`；必需 |
| `day` | 快照日期 | 文本 | ；必需 |
| `followers` | 粉丝数 | 数字 | ；必需 |
| `follower_gain` | 当日净增 | 数字 |  |
| `following` | 关注数 | 数字 |  |
| `total_posts` | 作品数 | 数字 |  |
| `collected_at` | 采集时间 | 日期 | ；必需 |
| `source` | 数据来源 | 单选 | 选项：`浏览器读取`、`历史回填`；必需 |

## 表 10：复盘库 `reviews`

| 字段 | 飞书列名 | 类型 | 说明 |
|---|---|---|---|
| `review_id` | 复盘编号 | 文本 | ；主键；必需 |
| `content_id` | 内容编号 | 文本 | ；必需 |
| `publish_id` | 发布编号 | 文本 |  |
| `review_period` | 复盘周期 | 单选 | 选项：`D1`、`D3`、`D7`、`D30`、`周报`、`日报`；必需 |
| `performance_summary` | 表现总评 | 文本 |  |
| `views_comparison` | 播放量对比 | 文本 |  |
| `engagement_comparison` | 互动率对比 | 文本 |  |
| `strengths` | 亮点 | 文本 |  |
| `weaknesses` | 不足 | 文本 |  |
| `topic_insights` | 选题洞察 | 文本 |  |
| `style_insights` | 风格洞察 | 文本 |  |
| `next_actions` | 下一步行动 | 文本 | ；必需 |
| `reviewed_at` | 复盘时间 | 日期 | ；必需 |

## 视图

| 表 | 视图 | 类型 |
|---|---|---|
| `content_calendar` | 发布日历 | calendar |
| `publish_records` | 作品表现（人读） | grid |
| `publish_records` | 需要关注 | grid |

## 仪表盘

### 运营盯盘

| 组件 | 类型 | 数据口径 |
|---|---|---|
| 状态条 | text | `{"text":"数据加载中…"}` |
| 最近新增播放 | statistics | `{"table_name":"发布记录","series":[{"field_name":"播放增量","rollup":"SUM"}],"number_format":{"formatName":"digital","precision":0}}` |
| 已发布作品 | statistics | `{"table_name":"发布记录","count_all":true,"filter":{"conjunction":"and","conditions":[{"field_name":"发布状态","operator":"is","value":"已发布"}]}}` |
| 平均互动率 | statistics | `{"table_name":"发布记录","series":[{"field_name":"互动率","rollup":"AVERAGE"}],"number_format":{"formatName":"digital","precision":4}}` |
| 需关注作品 | statistics | `{"table_name":"发布记录","count_all":true,"filter":{"conjunction":"and","conditions":[{"field_name":"需关注","operator":"is","value":true}]}}` |
| 账号×平台播放 | bar | `{"table_name":"发布记录","series":[{"field_name":"播放量","rollup":"SUM"}],"group_by":[{"field_name":"账号编号","mode":"integrated"},{"field_name":"平台","mode":"integrated"}]}` |
| 各平台新增播放 | column | `{"table_name":"发布记录","series":[{"field_name":"播放增量","rollup":"SUM"}],"group_by":[{"field_name":"平台","mode":"integrated","sort":{"type":"value","order":"desc"}}]}` |
| 近期起量 Top5 | ranking | `{"table_name":"发布记录","series":[{"field_name":"播放增量","rollup":"MAX"}],"group_by":[{"field_name":"作品标题","mode":"integrated"}],"limit_size":5,"filter":{"conjunction":"and","conditions":[{"field_name":"发布状态","operator":"is","value":"已发布"}]}}` |

### 复盘汇报

| 组件 | 类型 | 数据口径 |
|---|---|---|
| 周叙事 | text | `{"text":"每周生成：数据复盘 + 核心发现 + 选题建议 P0/P1/P2 + 行动计划"}` |
| 累计播放 | statistics | `{"table_name":"发布记录","series":[{"field_name":"播放量","rollup":"SUM"}],"number_format":{"formatName":"digital","precision":0}}` |
| 平均互动率 | statistics | `{"table_name":"发布记录","series":[{"field_name":"互动率","rollup":"AVERAGE"}],"number_format":{"formatName":"digital","precision":4}}` |
| 高表现作品数 | statistics | `{"table_name":"发布记录","count_all":true,"filter":{"conjunction":"and","conditions":[{"field_name":"相对表现R","operator":"isGreaterEqual","value":2}]}}` |
| 粉丝总数 | statistics | `{"table_name":"账号日快照","series":[{"field_name":"粉丝数","rollup":"MAX"}],"number_format":{"formatName":"digital","precision":0}}` |
| 播放增量趋势 | line | `{"table_name":"作品数据","series":[{"field_name":"播放增量","rollup":"SUM"}],"group_by":[{"field_name":"采集时间","mode":"integrated","sort":{"type":"group","order":"asc"}}]}` |
| 各平台互动值 | column | `{"table_name":"发布记录","series":[{"field_name":"互动值","rollup":"SUM"}],"group_by":[{"field_name":"平台","mode":"integrated","sort":{"type":"value","order":"desc"}}]}` |
| 高表现作品 Top5 | ranking | `{"table_name":"发布记录","series":[{"field_name":"相对表现R","rollup":"MAX"}],"group_by":[{"field_name":"作品标题","mode":"integrated"}],"limit_size":5}` |
| 内容支柱平均互动值 | bar | `{"table_name":"发布记录","series":[{"field_name":"互动值","rollup":"AVERAGE"}],"group_by":[{"field_name":"内容支柱","mode":"enumerated","sort":{"type":"value","order":"desc"}}]}` |

---

**改结构流程**：改 `schema.mjs` → `npm run feishu:export` → `node scripts/setup-feishu.mjs` 补齐 → `node scripts/verify-feishu.mjs`（缺字段/多字段/多余视图/缺或多看板组件都失败）。

