# MediaOps 飞书数据结构设计

> **唯一真相源**：`adapters/feishu/schema.mjs`（本文档由它生成/校对；字段不一致时以代码为准）。
> 机器可读版：`docs/skills/feishu-bootstrap/schema.json`（`npm run feishu:export` 重新导出，别手改）。
> 想直接打印清单：`node scripts/setup-feishu.mjs --schema`

共 **9 张业务表 / 120 个字段（70 个必需）/ 1 个自定义视图 / 1 屏仪表盘（7 组件）**（另有每表 1 个默认「表格」视图，共 10 个标签页）。

## 统一约定

- 主键用稳定的业务编号（如 `xhs_main` / `c_...`），**建好后尽量不改**：账号、内容、选题、日历任务、发布记录全部按编号关联。
- 飞书列名一律中文，代码里用英文字段名，由 `adapters/feishu/field-cn.mjs` 双向映射；英文列名字段（`visual_preset`/`cover_hook`/`cover_template`/`extra_metrics`）必须在 EXACT 里中英同名映射，否则写入报 not_found 800030201。
- 单选/多选的值同样是中文显示、代码里用中文常量；改选项要同步改 `schema.mjs` 对应 `options` 与飞书表。
- **账号风格已并入账号管理表**（2026-12-15）：一个账号一行，基础信息 + 写作风格 + 视觉预设都在 `accounts`，不再有 `account_styles` 表。
- **选题只有一列 `status`**（待拍板/待确认/已通过/已放弃/创作中/已完成）；原 `decision` 列已删（2026-12-15），AI 审核直接写 status。

## 表 1：账号管理 `accounts`

| 字段（代码 key） | 飞书列名 | 类型 | 选项 / 说明 |
|---|---|---|---|
| `account_id` | 账号编号 | 文本 | 主键；必需字段 |
| `platform` | 平台 | 单选 | 选项：`小红书`、`抖音`、`B站`、`视频号`、`公众号`、`YouTube`、`X`、`Instagram`、`Threads`、`知识站`；必需字段 |
| `account_name` | 账号名称 | 文本 | 必需字段 |
| `status` | 状态 | 单选 | 选项：`启用`、`停用`；必需字段 |
| `content_pillars` | 内容支柱 | 多选 | 多选 |
| `target_audience` | 目标人群 | 文本 |  |
| `brand_positioning` | 品牌定位 | 文本 | 必需字段 |
| `tone` | 语气风格 | 文本 | 必需字段 |
| `writing_style` | 写作风格 | 文本 | 必需字段 |
| `sentence_structure` | 句式结构 | 文本 |  |
| `title_patterns` | 标题范式 | 文本 | 必需字段 |
| `opening_patterns` | 开头范式 | 文本 | 必需字段 |
| `content_structure` | 内容结构 | 文本 | 必需字段 |
| `preferred_words` | 偏好用词 | 多选 | 选项：`具体`、`可执行`；多选 |
| `forbidden_words` | 禁用词 | 多选 | 选项：`夸大`、`绝对化`、`虚假`、`震惊`、`稳赚`；多选；必需字段 |
| `compliance_rules` | 合规规则 | 文本 | 必需字段 |
| `prompt_version` | 提示词版本 | 文本 |  |
| `visual_preset` | visual_preset | 单选 | 选项：`swiss-ikb`、`swiss-lemon`、`swiss-orange`、`swiss-green`、`ink`、`indigo`、`kraft`、`dune`、`forest`、`midnight` |

## 表 2：采集配置 `sources`

| 字段（代码 key） | 飞书列名 | 类型 | 选项 / 说明 |
|---|---|---|---|
| `source_id` | 来源编号 | 文本 | 主键；必需字段 |
| `source_name` | 来源名称 | 文本 | 必需字段 |
| `source_type` | 来源类型 | 单选 | 选项：`python`、`http`、`rss`；必需字段 |
| `platform` | 平台 | 单选 | 选项：`weibo`、`douyin`、`zhihu`、`bilibili`、`baidu`、`toutiao`、`x`、`youtube`、`xiaohongshu`、`wechat`、`instagram`、`threads`、`hackernews`、`reddit`、`rss`、`custom`；必需字段 |
| `collector_path` | 采集器路径 | 文本 | 必需字段 |
| `enabled` | 是否启用 | 复选框 | 必需字段 |

## 表 3：热点库 `trends`

| 字段（代码 key） | 飞书列名 | 类型 | 选项 / 说明 |
|---|---|---|---|
| `trend_id` | 热点编号 | 文本 | 主键；必需字段 |
| `source_id` | 来源编号 | 文本 | 必需字段 |
| `platform` | 平台 | 单选 | 选项：`微博`、`抖音`、`知乎`、`B站`、`百度`、`头条`、`小红书`、`视频号`、`公众号`、`YouTube`、`X`、`Instagram`、`Threads`、`知识站`；必需字段 |
| `title` | 标题 | 文本 | 必需字段 |
| `url` | 链接 | 超链接 | 必需字段 |
| `published_at` | 发布时间 | 日期 |  |
| `collected_at` | 采集时间 | 日期 | 必需字段 |
| `heat_score` | 热度分值 | 数字 | 必需字段 |
| `dedup_key` | 去重键 | 文本 | 必需字段 |
| `trend_status` | 热点状态 | 单选 | 选项：`新采集`、`已分析`、`已采用`、`已忽略`；必需字段 |

## 表 4：选题库 `topics`

| 字段（代码 key） | 飞书列名 | 类型 | 选项 / 说明 |
|---|---|---|---|
| `topic_id` | 选题编号 | 文本 | 主键；必需字段 |
| `trend_ids` | 关联热点编号 | 多选 | 多选 |
| `account_id` | 账号编号 | 文本 | 必需字段 |
| `topic_title` | 选题标题 | 文本 | 必需字段 |
| `topic_angle` | 切入角度 | 文本 |  |
| `target_audience` | 目标人群 | 文本 |  |
| `audience_pain` | 人群痛点 | 文本 |  |
| `content_value` | 内容价值 | 文本 |  |
| `trend_score` | 热点评分 | 数字 |  |
| `account_fit_score` | 账号契合评分 | 数字 |  |
| `risk_score` | 风险评分 | 数字 |  |
| `priority` | 优先级 | 单选 | 选项：`高`、`中`、`低`；必需字段 |
| `status` | 状态 | 单选 | 选项：`待拍板`、`待确认`、`已通过`、`已放弃`、`创作中`、`已完成`；必需字段 |
| `created_at` | 创建时间 | 日期 | 必需字段 |

## 表 5：内容资产库 `contents`

| 字段（代码 key） | 飞书列名 | 类型 | 选项 / 说明 |
|---|---|---|---|
| `content_id` | 内容编号 | 文本 | 主键；必需字段 |
| `topic_id` | 选题编号 | 文本 |  |
| `account_id` | 账号编号 | 文本 | 必需字段 |
| `content_title` | 内容标题 | 文本 | 必需字段 |
| `content_type` | 内容类型 | 单选 | 选项：`母版`、`平台版本`；必需字段 |
| `platform` | 平台 | 单选 | 选项：`小红书`、`抖音`、`B站`、`视频号`、`公众号`、`YouTube`、`X`、`Instagram`、`Threads`、`知识站` |
| `platform_title` | 平台标题 | 文本 | 必需字段 |
| `platform_body` | 平台正文 | 文本 | 必需字段 |
| `hashtags` | 话题标签 | 多选 | 多选 |
| `visual_scene` | 画面描述 | 文本 |  |
| `cover_hook` | cover_hook | 文本 | 必需字段 |
| `cover_template` | cover_template | 文本 |  |
| `cover_file_token` | 封面文件标识 | 文本 |  |
| `image_file_tokens` | 图片文件标识 | 文本 |  |
| `version` | 版本 | 数字 | 必需字段 |
| `model_provider` | 模型提供方 | 文本 |  |
| `model_name` | 模型名称 | 文本 |  |
| `prompt_version` | 提示词版本 | 文本 |  |
| `review_status` | 审核状态 | 单选 | 选项：`待审核`、`通过`、`退回`；必需字段 |
| `created_at` | 创建时间 | 日期 | 必需字段 |
| `updated_at` | 更新时间 | 日期 |  |

## 表 6：发布日历 `content_calendar`

| 字段（代码 key） | 飞书列名 | 类型 | 选项 / 说明 |
|---|---|---|---|
| `task_id` | 任务编号 | 文本 | 主键；必需字段 |
| `content_id` | 内容编号 | 文本 | 必需字段 |
| `topic_id` | 选题编号 | 文本 |  |
| `account_id` | 账号编号 | 文本 | 必需字段 |
| `platform` | 平台 | 单选 | 选项：`小红书`、`抖音`、`B站`、`视频号`、`公众号`、`YouTube`、`X`、`Instagram`、`Threads`、`知识站`；必需字段 |
| `task_title` | 任务标题 | 文本 | 必需字段 |
| `priority` | 优先级 | 单选 | 选项：`高`、`中`、`低`；必需字段 |
| `due_at` | 截止时间 | 日期 | 必需字段 |
| `scheduled_at` | 定时时间 | 日期 | 必需字段 |
| `status` | 状态 | 单选 | 选项：`待发布`、`已完成`、`放弃`、`失败`；必需字段 |
| `idempotency_key` | 幂等键 | 文本 | 必需字段 |

## 表 7：发布记录 `publish_records`

| 字段（代码 key） | 飞书列名 | 类型 | 选项 / 说明 |
|---|---|---|---|
| `publish_id` | 发布编号 | 文本 | 主键；必需字段 |
| `task_id` | 任务编号 | 文本 | 必需字段 |
| `content_id` | 内容编号 | 文本 | 必需字段 |
| `account_id` | 账号编号 | 文本 | 必需字段 |
| `platform` | 平台 | 单选 | 选项：`小红书`、`抖音`、`B站`、`视频号`、`公众号`、`YouTube`、`X`、`Instagram`、`Threads`、`知识站`；必需字段 |
| `platform_post_id` | 平台帖子编号 | 文本 | 必需字段 |
| `post_url` | 帖子链接 | 超链接 | 必需字段 |
| `publish_status` | 发布状态 | 单选 | 选项：`准备中`、`等待人工确认`、`已发布`、`失败`；必需字段 |
| `prepared_at` | 准备时间 | 日期 |  |
| `published_at` | 发布时间 | 日期 |  |
| `last_sync_at` | 最近同步时间 | 日期 |  |
| `error_message` | 错误信息 | 文本 |  |

## 表 8：作品数据 `content_metrics`

| 字段（代码 key） | 飞书列名 | 类型 | 选项 / 说明 |
|---|---|---|---|
| `metric_id` | 数据编号 | 文本 | 主键；必需字段 |
| `publish_id` | 发布编号 | 文本 | 必需字段 |
| `account_id` | 账号编号 | 文本 |  |
| `platform` | 平台 | 单选 | 选项：`小红书`、`抖音`、`B站`、`视频号`、`公众号`、`YouTube`、`X`、`Instagram`、`Threads`、`知识站`；必需字段 |
| `post_url` | 帖子链接 | 超链接 |  |
| `views` | 播放量 | 数字 |  |
| `likes` | 点赞数 | 数字 |  |
| `comments` | 评论数 | 数字 |  |
| `saves` | 收藏数 | 数字 |  |
| `shares` | 分享数 | 数字 |  |
| `engagement_rate` | 互动率 | 数字 |  |
| `collected_at` | 采集时间 | 日期 | 必需字段 |
| `data_source` | 数据来源 | 单选 | 选项：`官方API`、`浏览器读取`、`人工补录` |
| `data_quality` | 数据质量 | 单选 | 选项：`完整`、`部分`、`估算` |
| `extra_metrics` | extra_metrics | 文本 |  |

## 表 9：复盘库 `reviews`

| 字段（代码 key） | 飞书列名 | 类型 | 选项 / 说明 |
|---|---|---|---|
| `review_id` | 复盘编号 | 文本 | 主键；必需字段 |
| `content_id` | 内容编号 | 文本 | 必需字段 |
| `publish_id` | 发布编号 | 文本 |  |
| `review_period` | 复盘周期 | 单选 | 选项：`D1`、`D3`、`D7`、`D30`、`周报`、`日报`；必需字段 |
| `performance_summary` | 表现总评 | 文本 |  |
| `views_comparison` | 播放量对比 | 文本 |  |
| `engagement_comparison` | 互动率对比 | 文本 |  |
| `strengths` | 亮点 | 文本 |  |
| `weaknesses` | 不足 | 文本 |  |
| `topic_insights` | 选题洞察 | 文本 |  |
| `style_insights` | 风格洞察 | 文本 |  |
| `next_actions` | 下一步行动 | 文本 | 必需字段 |
| `reviewed_at` | 复盘时间 | 日期 | 必需字段 |

## 视图（1 个自定义）

| 表 | 视图 | 类型 | 配置 |
|---|---|---|---|
| `content_calendar` | 发布日历 | calendar | timebar=scheduled_at / scheduled_at（按状态筛掉终态） |

> 每张表另带 1 个默认「表格」视图（已用 `view-set-visible-fields` 只显示关键列）；其余未声明的视图会被 `verify-feishu` 判为失败。

## 仪表盘（1 屏 / 7 组件）

### 运营总览

| 组件 | 类型 | 位置(x,y,w,h) | 数据口径 |
|---|---|---|---|
| 待发布任务 | statistics | 0,0,3,2 | `{"table_name":"发布日历","count_all":true,"filter":{"conjunction":"and","conditions":[{"field_name":"状态","operator":"is","value":"待发布"}]}}` |
| 已发布作品 | statistics | 3,0,3,2 | `{"table_name":"发布记录","count_all":true,"filter":{"conjunction":"and","conditions":[{"field_name":"发布状态","operator":"is","value":"已发布"}]}}` |
| 累计播放量 | statistics | 6,0,3,2 | `{"table_name":"作品数据","series":[{"field_name":"播放量","rollup":"SUM"}],"number_format":{"formatName":"digital","precision":0}}` |
| 累计点赞数 | statistics | 9,0,3,2 | `{"table_name":"作品数据","series":[{"field_name":"点赞数","rollup":"SUM"}],"number_format":{"formatName":"digital","precision":0}}` |
| 任务状态分布 | column | 0,2,4,4 | `{"table_name":"发布日历","count_all":true,"group_by":[{"field_name":"状态","mode":"integrated","sort":{"type":"group","order":"asc"}}]}` |
| 各平台播放量 | column | 4,2,4,4 | `{"table_name":"作品数据","series":[{"field_name":"播放量","rollup":"SUM"}],"group_by":[{"field_name":"平台","mode":"integrated","sort":{"type":"value","order":"desc"}}]}` |
| 各平台点赞数 | column | 8,2,4,4 | `{"table_name":"作品数据","series":[{"field_name":"点赞数","rollup":"SUM"}],"group_by":[{"field_name":"平台","mode":"integrated","sort":{"type":"value","order":"desc"}}]}` |

---

**改表结构流程**：只改 `adapters/feishu/schema.mjs` → `npm run feishu:export` 更新 schema.json → 飞书表按需用 `setup-feishu.mjs`/`lark-cli base +field-*` 同步 → `npm run feishu:verify` 必须 9/9 全绿（缺字段/多字段/多余视图/缺或多仪表盘组件都算失败）。

