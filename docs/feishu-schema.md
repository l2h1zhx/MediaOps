# MediaOps 飞书数据结构设计

在飞书建立多维表格 Base：**MediaOps 内容运营中心**

所有团队成员使用同一份 Base。V1.0 默认共享空间，不建立独立私人工作区。

## 统一 ID 规则

所有业务对象使用稳定的可读前缀 ID，不使用表格行号作为业务 ID。

| 前缀 | 对象 |
|------|------|
| `acc_` | 账号 |
| `sty_` | 风格 |
| `src_` | 数据源 |
| `trd_` | 热点 |
| `top_` | 选题 |
| `cnt_` | 内容 |
| `tsk_` | 任务 |
| `pub_` | 发布记录 |
| `met_` | 指标 |
| `rev_` | 复盘 |

---

## 表 1：账号管理 `accounts`

每条记录对应一个实际运营账号。

| 字段 | 类型 | 说明 |
|------|------|------|
| `account_id` | 文本（主键） | 业务唯一 ID，如 `acc_xhs_001` |
| `platform` | 单选 | `xhs` / `douyin` / `wechat_mp` |
| `account_name` | 文本 | 账号名称 |
| `account_url` | 超链接 | 账号主页 |
| `account_positioning` | 文本 | 账号定位 |
| `target_audience` | 文本 | 目标受众 |
| `content_pillars` | 多选 | 内容支柱 |
| `style_id` | 关联 | 关联风格库 |
| `owner` | 人员 | 负责人 |
| `publish_frequency` | 文本 | 发布频率 |
| `status` | 单选 | 启用 / 停用 |

## 表 2：账号风格库 `account_styles`

AI 生成内容时必须读取的上下文。风格库支持持续更新。

| 字段 | 类型 | 说明 |
|------|------|------|
| `style_id` | 文本（主键） | 如 `sty_xhs_001` |
| `account_id` | 关联 | 关联账号 |
| `brand_positioning` | 文本 | 品牌定位 |
| `target_audience` | 文本 | 目标受众 |
| `tone` | 文本 | 语调 |
| `writing_style` | 文本 | 写作风格 |
| `sentence_structure` | 文本 | 句式特征 |
| `title_patterns` | 文本 | 标题模式 |
| `opening_patterns` | 文本 | 开头模式 |
| `content_structure` | 文本 | 内容结构 |
| `visual_style` | 文本 | 视觉风格 |
| `color_palette` | 文本 | 色盘 |
| `cover_style` | 文本 | 封面风格 |
| `image_prompt_template` | 文本 | 图片提示词模板 |
| `preferred_words` | 多选 | 偏好词 |
| `forbidden_words` | 多选 | 禁忌词 |
| `compliance_rules` | 文本 | 合规规则 |
| `reference_content` | 附件 | 参考内容 |
| `prompt_version` | 文本 | 提示词版本 |

## 表 3：采集配置 `sources`

| 字段 | 类型 | 说明 |
|------|------|------|
| `source_id` | 文本（主键） | 如 `src_weibo_hot` |
| `source_name` | 文本 | 数据源名称 |
| `source_type` | 单选 | `python` / `http` / `rss` |
| `platform` | 单选 | `weibo` / `douyin` / `zhihu` / `bilibili` / `baidu` / `toutiao` / `custom` |
| `keywords` | 多选 | 关键词 |
| `collector_path` | 文本 | 采集器路径或 URL |
| `enabled` | 复选框 | 是否启用 |
| `refresh_interval` | 数字 | 刷新间隔（分钟） |
| `last_collected_at` | 日期时间 | 最后采集时间 |
| `last_status` | 单选 | 成功 / 失败 |
| `error_message` | 文本 | 错误信息 |

## 表 4：热点库 `trends`

| 字段 | 类型 | 说明 |
|------|------|------|
| `trend_id` | 文本（主键） | 如 `trd_20261126_001` |
| `source_id` | 关联 | 关联数据源 |
| `platform` | 单选 | 来源平台 |
| `keyword` | 文本 | 关键词 |
| `title` | 文本 | 标题 |
| `url` | 超链接 | 原文链接 |
| `published_at` | 日期时间 | 发布时间 |
| `collected_at` | 日期时间 | 采集时间 |
| `heat_score` | 数字 | 热度评分 |
| `summary` | 文本 | AI 摘要 |
| `dedup_key` | 文本 | 去重键（URL 哈希） |
| `trend_status` | 单选 | 新采集 / 已分析 / 已采用 / 已忽略 |

**去重规则**：`dedup_key` 唯一，同一 URL 不重复入库。

## 表 5：选题库 `topics`

| 字段 | 类型 | 说明 |
|------|------|------|
| `topic_id` | 文本（主键） | 如 `top_20261126_001` |
| `trend_ids` | 关联 | 关联热点 |
| `account_id` | 关联 | 目标账号 |
| `topic_title` | 文本 | 选题标题 |
| `topic_angle` | 文本 | 选题角度 |
| `target_audience` | 文本 | 目标受众 |
| `audience_pain` | 文本 | 受众痛点 |
| `content_value` | 文本 | 内容价值 |
| `trend_score` | 数字 | 趋势评分 |
| `account_fit_score` | 数字 | 账号匹配评分 |
| `risk_score` | 数字 | 风险评分 |
| `priority` | 单选 | 高 / 中 / 低 |
| `owner` | 人员 | 负责人 |
| `decision` | 单选 | 待决策 / 通过 / 放弃 |
| `status` | 单选 | 待拍板 / 待确认 / 已通过 / 已放弃 / 创作中 / 已完成（`待拍板` 是与 `decision=待决策` 镜像的值，含义是"七维评分已出、等人拍板"，不是"等 AI 分析"） |
| `created_at` | 日期时间 | 创建时间 |

## 表 6：内容资产库 `contents`

一条母版内容可对应多个平台版本。公众号、小红书、抖音不共用未经适配的正文。

| 字段 | 类型 | 说明 |
|------|------|------|
| `content_id` | 文本（主键） | 如 `cnt_20261126_001` |
| `topic_id` | 关联 | 关联选题 |
| `account_id` | 关联 | 目标账号 |
| `content_title` | 文本 | 内容标题 |
| `master_doc_url` | 超链接 | 母版飞书云文档 |
| `content_type` | 单选 | 母版 / 平台版本 |
| `platform` | 单选 | `xhs` / `douyin` / `wechat_mp` |
| `platform_title` | 文本 | 平台标题 |
| `platform_body` | 文本 | 平台正文 |
| `hashtags` | 多选 | 话题标签 |
| `cover_file_token` | 文本 | 封面**飞书云盘链接**（`https://my.feishu.cn/file/...`），点开可预览/下载；发布时自动拉回工程目录 |
| `image_file_tokens` | 文本 | 多图飞书链接，逗号分隔，按顺序即阅读顺序 |
| `version` | 数字 | 版本号 |
| `model_provider` | 文本 | 生成模型提供商 |
| `model_name` | 文本 | 模型名称 |
| `prompt_version` | 文本 | 提示词版本 |
| `review_status` | 单选 | 待审核 / 通过 / 退回 |
| `approved_by` | 人员 | 审核人 |
| `created_at` | 日期时间 | 创建时间 |
| `updated_at` | 日期时间 | 更新时间 |

## 表 7：发布日历 `content_calendar`

**这是整个系统唯一的待办和排期中心，不建立独立的待办表。**

| 字段 | 类型 | 说明 |
|------|------|------|
| `task_id` | 文本（主键） | 如 `tsk_20261126_001` |
| `content_id` | 关联 | 关联内容 |
| `topic_id` | 关联 | 关联选题 |
| `account_id` | 关联 | 目标账号 |
| `platform` | 单选 | 发布平台 |
| `task_title` | 文本 | 任务标题 |
| `task_type` | 单选 | 选题 / 写文案 / 制作图片 / 审核 / 发布 / 复盘 |
| `owner` | 人员 | 负责人 |
| `priority` | 单选 | 高 / 中 / 低 |
| `start_at` | 日期时间 | 开始时间 |
| `due_at` | 日期时间 | 截止时间 |
| `scheduled_at` | 日期时间 | 计划发布时间 |
| `actual_published_at` | 日期时间 | 实际发布时间 |
| `status` | 单选 | 见下方状态流转 |
| `reviewer` | 人员 | 审核人 |
| `publisher` | 人员 | 发布执行人 |
| `publish_task_id` | 文本 | 发布任务 ID |
| `error_message` | 文本 | 错误信息 |
| `idempotency_key` | 文本 | 幂等键（防重复） |

**状态**（4 个，2026-12-14 从 14 个收敛）：
| 状态 | 谁写 | 含义 |
|---|---|---|
| `待发布` | autoproduce 建任务时写 | 内容已生产完，等 `publish-check` 到点准备 |
| `已完成` | publish-service 发布成功 / 链接回读成功 | 这条任务处理完了 |
| `放弃` | 人在飞书日历里点 | 这条不发了；scan-calendar 会反推选题也标「已放弃」 |
| `失败` | 预留 | 区分「跑完但失败」和「成功」，目前没有代码写它 |

删掉的 10 个（待选题/待写文案/待制作图片/待审核/待修改/已审核/待复盘/准备发布中/等待人工发布/已发布）：
前 7 个是「内容人工审核」取消前的流水线状态，现在 autoproduce 一次做完，中间没有人工卡点；
后 2 个从来没被任何代码写入过；「已发布」与「已完成」语义重复。
「表填好了等人点发布」记在 `publish_records.publish_status`（准备中/等待人工确认/已发布/失败），不属于日历。

**建议视图**：
1. 发布日历（`timebar` 起止都用 `scheduled_at`，只回答「接下来几点发什么」）
2. 按平台看板
3. 按优先级看板
4. 按状态看板

> 「本月发布了多少」不归日历管 —— 那是统计，走「发布记录」表按账号聚合。

## 表 8：发布记录 `publish_records`

每个平台的发布结果独立记录。同一内容发布到三个平台，应产生三条记录。

| 字段 | 类型 | 说明 |
|------|------|------|
| `publish_id` | 文本（主键） | 如 `pub_20261126_001` |
| `task_id` | 关联 | 关联任务 |
| `content_id` | 关联 | 关联内容 |
| `account_id` | 关联 | 目标账号 |
| `platform` | 单选 | 发布平台 |
| `platform_post_id` | 文本 | 平台作品 ID |
| `post_url` | 超链接 | 作品链接 |
| `publish_status` | 单选 | 准备中 / 等待人工确认 / 已发布 / 失败 |
| `prepared_at` | 日期时间 | 填写完成时间 |
| `published_at` | 日期时间 | 发布时间 |
| `last_sync_at` | 日期时间 | 最后同步时间 |
| `error_message` | 文本 | 错误信息 |

## 表 9：作品数据 `content_metrics`

| 字段 | 类型 | 说明 |
|------|------|------|
| `metric_id` | 文本（主键） | 如 `met_20261126_001` |
| `publish_id` | 关联 | 关联发布记录 |
| `account_id` | 关联 | 目标账号 |
| `platform` | 单选 | 平台 |
| `post_url` | 超链接 | 作品链接 |
| `views` | 数字 | 播放/曝光量 |
| `reads` | 数字 | 阅读量 |
| `likes` | 数字 | 点赞 |
| `comments` | 数字 | 评论 |
| `saves` | 数字 | 收藏 |
| `shares` | 数字 | 转发 |
| `followers_total` | 数字 | 粉丝总数 |
| `engagement_rate` | 数字 | 互动率 |
| `collected_at` | 日期时间 | 采集时间 |
| `data_source` | 单选 | 官方 API / 浏览器读取 / 人工补录 |
| `data_quality` | 单选 | 完整 / 部分 / 估算 |

**快照策略**：一条作品平台记录持续更新累计指标，同时记录 `day1` / `day3` / `day7` / `day30` 快照（可用多个数字字段或关联快照表）。不每隔几小时无限新增记录。

**互动率公式**：`(点赞 + 评论 + 收藏 + 转发) / 播放或阅读量`
不同平台统计口径不一致，不可直接等同比较。

## 表 10：复盘库 `reviews`

| 字段 | 类型 | 说明 |
|------|------|------|
| `review_id` | 文本（主键） | 如 `rev_20261126_001` |
| `content_id` | 关联 | 关联内容 |
| `publish_id` | 关联 | 关联发布记录 |
| `review_period` | 单选 | D1 / D3 / D7 / D30 / 周报 |
| `performance_summary` | 文本 | 表现总结 |
| `views_comparison` | 文本 | 播放/阅读对比 |
| `engagement_comparison` | 文本 | 互动对比 |
| `strengths` | 文本 | 优势 |
| `weaknesses` | 文本 | 不足 |
| `topic_insights` | 文本 | 选题洞察 |
| `style_insights` | 文本 | 风格洞察 |
| `next_actions` | 文本 | 后续动作 |
| `reviewer` | 人员 | 复盘人 |
| `reviewed_at` | 日期时间 | 复盘时间 |

---

## 运营仪表盘设计（四屏）

**第一屏：团队运营总览**
- 本月选题数量
- 本月发布数量
- 待发布数量
- 总播放/阅读量
- 总互动量
- 账号粉丝变化

**第二屏：平台表现**
- 小红书作品排行
- 抖音作品排行
- 公众号文章排行
- 各平台互动率
- 各平台增长趋势

**第三屏：内容效果**
- 选题类型表现
- 内容主题表现
- 标题类型表现
- 图片风格表现
- 发布时间表现
- 账号风格效果

**第四屏：复盘分析**
- 本周表现最好的内容
- 本周低表现内容
- 选题成功率
- 发布完成率
- 下周选题建议
