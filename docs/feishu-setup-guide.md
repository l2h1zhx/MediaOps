# 飞书数据中心搭建手册（P1 阶段）

本文档是 MediaOps 飞书数据中心的**完整参考手册**。日常搭建只需要看 [feishu-quickstart.md](feishu-quickstart.md)（两步搞定），本文用于查阅表结构、视图、仪表盘的每一项设计。

完成后你会得到：

- 一个多维表格 Base「MediaOps 内容运营中心」
- 10 张业务表、160 个字段、20 个视图、4 屏仪表盘
- 自动填好的 `config/config.json`

---

# 路线说明：为什么优先用连接器，而不是自建应用

P1 最初的设计是「创建企业自建应用 + 开通 API 权限 + 把应用加为 Base 协作者」，那套流程要走 4 步、耗时 10 分钟，而且常在第 4 步（加协作者）卡住。

现在**按环境分流**：

| 环境 | 走哪条 | 成本 | 仪表盘 |
|------|--------|------|--------|
| WorkBuddy | 飞书连接器（底层 `lark-cli`） | 点一下授权 | ✅ 能建 |
| Claude Code / Cursor / Codex 等 | 飞书官方 MCP（`@larksuiteoapi/lark-mcp`） | 建应用 + 开权限 + 发布版本 | ❌ 需手动建 |

连接器用**你本人的 OAuth 身份**操作飞书，等价于你在网页上手动点，因此省掉三步：

| 对比项 | 自建应用 + Open API | lark-cli 连接器 |
|--------|---------------------|------------------|
| 建应用 | 要 | 不要 |
| 开权限 | 要（`bitable:app` 等 4 个） | 不要（连接器已含） |
| 加 Base 协作者 | 要，漏了就 FORBIDDEN | 不要 |
| 发布应用版本 | 要 | 不要 |
| 建表命令 | 自己写 HTTP 请求 | `lark-cli base +table-create` |
| 建仪表盘 | **接口不支持**（只有 list/copy） | 支持 |
| 授权有效期 | 长期（App Secret） | 7 天 refresh，需定期刷新 |

代价只有一个：**授权会过期，需要定期刷新**（见文末「授权维护」）。

> **非 WorkBuddy 环境**的完整配置步骤（建应用 → 开权限 → 发布 → 配 MCP → `-t` 工具参数）写在
> [`config/skills/feishu-bootstrap/SKILL.md`](../config/skills/feishu-bootstrap/SKILL.md) 的「路线 B」章节，
> 本文只讲连接器这条线。

---

# 第一步：确认连接器授权

两种方式，任选其一。

**方式 A：图形界面**

WorkBuddy 左下角「+」→ 连接器 → 找到**飞书** → 状态应为**已连接 / 确认链接**。

**方式 B：终端验证（推荐）**

```bash
lark-cli auth status
```

期望输出（关键字段）：

```json
{
  "ok": true,
  "identities": {
    "user": {
      "available": true,
      "userName": "李子豪",
      "status": "ready",
      "refreshExpiresAt": "2026-12-03T11:47:57+08:00"
    }
  }
}
```

判读：

| 字段 | 期望 | 不对怎么办 |
|------|------|-----------|
| `ok` | `true` | `lark-cli auth login --recommend` |
| `identities.user.available` | `true` | 同上，重新授权 |
| `status` | `ready` 或 `needs_refresh` | `needs_refresh` 不用管，首次调用会自动刷新 |
| `refreshExpiresAt` | 未来时间 | 已过期则必须重新登录 |

> `lark-cli` 在连接器目录里：`/Users/lzh/.workbuddy/binaries/node/cli-connector-packages/bin/lark-cli`
> 如果终端里 `command not found`，用绝对路径，或把所在目录加进 `PATH`。

---

# 第二步：一条命令建完

```bash
cd /Users/lzh/MediaOps
node scripts/setup-feishu.mjs
```

脚本走七步：

| 步骤 | 做什么 |
|------|--------|
| 1 | 检查 `lark-cli` 与授权状态 |
| 2 | 确定目标 Base（没有就新建，有就复用） |
| 3 | 建 10 张表 + 160 个字段（含单选/多选选项） |
| 4 | 建 20 个视图 |
| 5 | 建 4 屏仪表盘 + 13 个图表卡片 |
| 6 | 回填 `base_token` 和 10 个 `table_id` 到 `config/config.json` |
| 7 | 汇总结果 |

参数：

```bash
node scripts/setup-feishu.mjs --dry-run            # 预览，不写入
node scripts/setup-feishu.mjs --base <base_token>  # 指定已有 Base，不新建
node scripts/setup-feishu.mjs --skip-dashboard     # 跳过仪表盘
node scripts/setup-feishu.mjs --schema             # 打印完整字段清单（不联网）
```

**幂等保证**：表按表名匹配、视图按名称匹配、仪表盘按名称匹配，已存在的全部跳过。表存在但字段不全时，会自动补建缺失字段（`fillMissingFields`）。所以跑多少次都安全。

---

# 表结构参考

> 这是**唯一真相源**在 `adapters/feishu/schema.mjs`。本文档是它的可读说明，两者不一致时以代码为准。
>
> 想随时打印最新清单：`node scripts/setup-feishu.mjs --schema`

共 **10 张表 / 160 个字段**，其中 **73 个必需**字段。字段类型用 lark-cli 的字符串类型：`text` / `number` / `select` / `datetime` / `checkbox` / `user` / `attachment`。

## 表 1：`accounts`（账号管理）

| 字段名 | 类型 | 选项/说明 |
|--------|------|-----------|
| `account_id` | 文本 | 主键，如 `acc_xhs_001` |
| `platform` | 单选 | 选项：`xhs`、`douyin`、`bilibili`、`channels`、`wechat-mp`、`youtube`、`x`、`instagram`、`threads`、`zsz` |
| `account_name` | 文本 | 账号名称 |
| `account_url` | 超链接 | 账号主页（`text` + `style.type=url`） |
| `account_positioning` | 文本 | 账号定位 |
| `target_audience` | 文本 | 目标受众 |
| `content_pillars` | 多选 | 内容支柱 |
| `style_id` | 文本 | 关联风格库的 style_id |
| `owner` | 人员 | 负责人 |
| `publish_frequency` | 文本 | 如「每周 3 篇」 |
| `status` | 单选 | 选项：`启用`、`停用` |

---

## 表 2：`account_styles`（账号风格库）

| 字段名 | 类型 | 说明 |
|--------|------|------|
| `style_id` | 文本 | 主键，如 `sty_xhs_001` |
| `account_id` | 文本 | 对应账号 ID |
| `brand_positioning` | 文本 | 品牌定位 |
| `target_audience` | 文本 | 目标受众 |
| `tone` | 文本 | 语调，如「亲切、专业」 |
| `writing_style` | 文本 | 写作风格 |
| `sentence_structure` | 文本 | 句式特征 |
| `title_patterns` | 文本 | 标题模式，可写多个示例 |
| `opening_patterns` | 文本 | 开头 Hook 模式 |
| `content_structure` | 文本 | 内容结构模板 |
| `visual_style` | 文本 | 视觉风格 |
| `color_palette` | 文本 | 色盘，如 `#FF6B6B, #4ECDC4` |
| `cover_style` | 文本 | 封面风格 |
| `image_prompt_template` | 文本 | 图片提示词模板 |
| `preferred_words` | 多选 | 偏好词 |
| `forbidden_words` | 多选 | 禁忌词 |
| `compliance_rules` | 文本 | 合规规则 |
| `reference_content` | 附件 | 参考内容文件 |
| `prompt_version` | 文本 | 如 `v1.0` |

---

## 表 3：`sources`（采集数据源）

| 字段名 | 类型 | 说明 |
|--------|------|------|
| `source_id` | 文本 | 主键，如 `src_weibo_hot` |
| `source_name` | 文本 | 数据源名称 |
| `source_type` | 单选 | 选项：`python`、`http`、`rss` |
| `platform` | 单选 | 选项：`weibo`、`douyin`、`zhihu`、`bilibili`、`baidu`、`toutiao`、`custom` |
| `keywords` | 多选 | 关键词 |
| `collector_path` | 文本 | 采集器路径或 URL |
| `enabled` | 复选框 | 是否启用 |
| `refresh_interval` | 数字 | 刷新间隔（分钟） |
| `last_collected_at` | 日期 | 最后采集时间（含时分） |
| `last_status` | 单选 | 选项：`成功`、`失败` |
| `error_message` | 文本 | 错误信息 |

---

## 表 4：`trends`（热点库）

| 字段名 | 类型 | 说明 |
|--------|------|------|
| `trend_id` | 文本 | 主键 |
| `source_id` | 文本 | 来源 ID |
| `platform` | 单选 | 来源平台 |
| `keyword` | 文本 | 关键词 |
| `title` | 文本 | 标题 |
| `url` | 超链接 | 原文链接 |
| `published_at` | 日期 | 发布时间 |
| `collected_at` | 日期 | 采集时间 |
| `heat_score` | 数字 | 热度评分 |
| `summary` | 文本 | AI 摘要 |
| `content_category` | 单选 | 内容分类 |
| `related_accounts` | 多选 | 关联账号 ID |
| `dedup_key` | 文本 | 去重键 |
| `trend_status` | 单选 | 选项：`新采集`、`已分析`、`已采用`、`已忽略` |

> 💡 `dedup_key` 建议在飞书网页端设为唯一索引（表格右上「···」→ 字段设置），防止重复入库。这一步 API 不支持，需手动。

---

## 表 5：`topics`（选题库）

| 字段名 | 类型 | 说明 |
|--------|------|------|
| `topic_id` | 文本 | 主键 |
| `trend_ids` | 多选 | 关联热点 ID |
| `account_id` | 文本 | 目标账号 |
| `topic_title` | 文本 | 选题标题 |
| `topic_angle` | 文本 | 选题角度 |
| `target_audience` | 文本 | 目标受众 |
| `audience_pain` | 文本 | 受众痛点 |
| `content_value` | 文本 | 内容价值 |
| `trend_score` | 数字 | 趋势评分 0-100 |
| `account_fit_score` | 数字 | 账号匹配 0-100 |
| `risk_score` | 数字 | 风险评分 0-100 |
| `priority` | 单选 | 选项：`高`、`中`、`低` |
| `owner` | 人员 | 负责人 |
| `decision` | 单选 | 选项：`待决策`、`通过`、`放弃` |
| `status` | 单选 | 选项：`待分析`、`待确认`、`已通过`、`已放弃`、`创作中`、`已完成` |
| `created_at` | 日期 | 创建时间 |

---

## 表 6：`contents`（内容资产库）

| 字段名 | 类型 | 说明 |
|--------|------|------|
| `content_id` | 文本 | 主键 |
| `topic_id` | 文本 | 关联选题 |
| `account_id` | 文本 | 目标账号 |
| `content_title` | 文本 | 内容标题 |
| `master_doc_url` | 超链接 | 母版云文档链接 |
| `content_type` | 单选 | 选项：`母版`、`平台版本` |
| `platform` | 单选 | 目标平台 |
| `platform_title` | 文本 | 平台标题 |
| `platform_body` | 文本 | 平台正文长文本 |
| `hashtags` | 多选 | 话题标签 |
| `cover_file_token` | 文本 | 封面文件 Token |
| `image_file_tokens` | 文本 | 图片 Token 列表（逗号分隔） |
| `version` | 数字 | 版本号 |
| `model_provider` | 文本 | 如 `openai` |
| `model_name` | 文本 | 如 `gpt-4o` |
| `prompt_version` | 文本 | 提示词版本 |
| `review_status` | 单选 | 选项：`待审核`、`通过`、`退回` |
| `approved_by` | 人员 | 审核人 |
| `created_at` | 日期 | 创建时间 |
| `updated_at` | 日期 | 更新时间 |

---

## 表 7：`content_calendar`（发布日历）★ 核心表

> 这是**唯一的待办和排期中心**。不要另建待办表。

| 字段名 | 类型 | 说明 |
|--------|------|------|
| `task_id` | 文本 | 主键 |
| `content_id` | 文本 | 关联内容 |
| `topic_id` | 文本 | 关联选题 |
| `account_id` | 文本 | 目标账号 |
| `platform` | 单选 | 发布平台 |
| `task_title` | 文本 | 任务标题 |
| `task_type` | 单选 | 选项：`选题`、`写文案`、`制作图片`、`审核`、`发布`、`复盘` |
| `owner` | 人员 | 负责人 |
| `priority` | 单选 | 选项：`高`、`中`、`低` |
| `start_at` | 日期 | 开始时间 |
| `due_at` | 日期 | 截止时间 |
| `scheduled_at` | 日期 | **计划发布时间（日历视图用这个字段）** |
| `actual_published_at` | 日期 | 实际发布时间 |
| `status` | 单选 | 选项见下方 |
| `checklist` | 文本 | 检查清单 |
| `reviewer` | 人员 | 审核人 |
| `approved_at` | 日期 | 审核通过时间 |
| `publisher` | 人员 | 发布执行人 |
| `publish_task_id` | 文本 | 发布任务 ID |
| `error_message` | 文本 | 错误信息 |
| `idempotency_key` | 文本 | 幂等键（防重复） |

### status 单选选项（13 个，按顺序）

```
待选题
待写文案
待制作图片
待审核
待修改
已审核
待发布
准备发布中
等待人工发布
已发布
待复盘
已完成
失败
```

> 这个字段的选项顺序有意义：Worker 的状态机按顺序推进，选项不能少、不能改名。

---

## 表 8：`publish_records`（发布记录）

| 字段名 | 类型 | 说明 |
|--------|------|------|
| `publish_id` | 文本 | 主键 |
| `task_id` | 文本 | 关联任务 |
| `content_id` | 文本 | 关联内容 |
| `account_id` | 文本 | 目标账号 |
| `platform` | 单选 | 平台 |
| `platform_post_id` | 文本 | 平台作品 ID |
| `post_url` | 超链接 | 作品链接 |
| `publish_status` | 单选 | 选项：`准备中`、`等待人工确认`、`已发布`、`失败` |
| `prepared_at` | 日期 | 填写完成时间 |
| `manual_confirmed_by` | 人员 | 人工确认人 |
| `published_at` | 日期 | 发布时间 |
| `last_sync_at` | 日期 | 最后同步时间 |
| `error_message` | 文本 | 错误信息 |
| `retry_count` | 数字 | 重试次数 |

> 同一内容发 3 个平台 = 3 条记录。

---

## 表 9：`content_metrics`（作品数据）

| 字段名 | 类型 | 说明 |
|--------|------|------|
| `metric_id` | 文本 | 主键 |
| `publish_id` | 文本 | 关联发布记录 |
| `account_id` | 文本 | 账号 |
| `platform` | 单选 | 平台 |
| `post_url` | 超链接 | 作品链接 |
| `views` | 数字 | 播放/曝光 |
| `reads` | 数字 | 阅读量 |
| `likes` | 数字 | 点赞 |
| `comments` | 数字 | 评论 |
| `saves` | 数字 | 收藏 |
| `shares` | 数字 | 转发 |
| `followers_total` | 数字 | 粉丝总数 |
| `engagement_rate` | 数字 | 互动率（`precision: 4`） |
| `collected_at` | 日期 | 采集时间 |
| `data_source` | 单选 | 选项：`官方API`、`浏览器读取`、`人工补录` |
| `data_quality` | 单选 | 选项：`完整`、`部分`、`估算` |

### 快照字段（同表 4 个文本字段）

| 字段名 | 类型 | 说明 |
|--------|------|------|
| `day1_snapshot` | 文本 | 第 1 天指标 JSON |
| `day3_snapshot` | 文本 | 第 3 天指标 JSON |
| `day7_snapshot` | 文本 | 第 7 天指标 JSON |
| `day30_snapshot` | 文本 | 第 30 天指标 JSON |

> 采用「更新累计记录」方式，不每小时新增行，节省免费版 2000 行限制。

---

## 表 10：`reviews`（复盘库）

| 字段名 | 类型 | 说明 |
|--------|------|------|
| `review_id` | 文本 | 主键 |
| `content_id` | 文本 | 关联内容 |
| `publish_id` | 文本 | 关联发布记录 |
| `review_period` | 单选 | 选项：`D1`、`D3`、`D7`、`D30`、`周报` |
| `performance_summary` | 文本 | 表现总结 |
| `views_comparison` | 文本 | 播放/阅读对比 |
| `engagement_comparison` | 文本 | 互动对比 |
| `strengths` | 文本 | 优势 |
| `weaknesses` | 文本 | 不足 |
| `topic_insights` | 文本 | 选题洞察 |
| `style_insights` | 文本 | 风格洞察 |
| `next_actions` | 文本 | 后续动作 |
| `reviewer` | 人员 | 复盘人 |
| `reviewed_at` | 日期 | 复盘时间 |

---

# 视图设计（20 个，脚本自动建）

定义在 `adapters/feishu/schema.mjs` 的 `VIEWS`。脚本用 `lark-cli base +view-create` 逐个创建，按名称去重。

| 表 | 视图名 | 类型 | 说明 |
|----|--------|------|------|
| `content_calendar` | 月度发布日历 | 日历 | 按 `scheduled_at` |
| | 本周发布日历 | 日历 | 按 `scheduled_at` |
| | 今日待办 | 表格 | |
| | 我的任务 | 表格 | |
| | 待审核内容 | 表格 | |
| | 等待人工发布 | 表格 | |
| | 已发布内容 | 表格 | |
| | 延期任务 | 表格 | |
| | 按平台看板 | 看板 | 分组 `platform` |
| | 按账号看板 | 看板 | 分组 `account_id` |
| `topics` | 按优先级看板 | 看板 | 分组 `priority` |
| | 按状态看板 | 看板 | 分组 `status` |
| `contents` | 按平台看板 | 看板 | 分组 `platform` |
| | 按审核状态看板 | 看板 | 分组 `review_status` |
| `publish_records` | 按平台看板 | 看板 | 分组 `platform` |
| | 按发布状态看板 | 看板 | 分组 `publish_status` |
| `trends` | 按状态看板 | 看板 | 分组 `trend_status` |
| | 按平台看板 | 看板 | 分组 `platform` |
| `content_metrics` | 按平台看板 | 看板 | 分组 `platform` |
| `accounts` | 按平台看板 | 看板 | 分组 `platform` |

**视图类型只有 5 种**：`grid`（表格）/ `kanban`（看板）/ `gallery`（画册）/ `calendar`（日历）/ `gantt`（甘特）。表单视图走单独的 form 命令。

> **筛选条件无法通过 API 设置**。脚本建的是「空筛选」的视图骨架，筛选需要你在网页端手动加（比如「今日待办」加 `due_at = 今天`）。这属于飞书 API 的能力边界，不是脚本的问题。

---

# 仪表盘设计（4 屏 / 13 图表，脚本自动建）

定义在 `DASHBOARDS`。脚本用 `+dashboard-create` 建屏，`+dashboard-block-create` 建图表卡片。

| 屏 | 图表 | 类型 | 数据 |
|----|------|------|------|
| 第一屏 · 团队运营总览 | 选题总数 | 指标卡 | `topics` 计数 |
| | 发布记录数 | 指标卡 | `publish_records` 计数 |
| | 任务总数 | 指标卡 | `content_calendar` 计数 |
| | 总播放量 | 指标卡 | `content_metrics.views` SUM |
| | 总互动量 | 指标卡 | `content_metrics.likes` SUM |
| 第二屏 · 平台表现 | 各平台播放量 | 柱状图 | 按 `platform` 分组 SUM `views` |
| | 各平台互动量 | 柱状图 | 按 `platform` 分组 SUM `likes` |
| | 平台播放占比 | 饼图 | 按 `platform` 分组 SUM `views` |
| 第三屏 · 内容效果 | 选题状态分布 | 环形图 | `topics` 按 `status` |
| | 内容类型分布 | 饼图 | `contents` 按 `content_type` |
| | 任务状态分布 | 柱状图 | `content_calendar` 按 `status` |
| 第四屏 · 复盘分析 | 复盘总数 | 指标卡 | `reviews` 计数 |
| | 复盘周期分布 | 饼图 | `reviews` 按 `review_period` |

**15 种可用图表类型**：`column` / `bar` / `line` / `pie` / `ring` / `area` / `combo` / `scatter` / `funnel` / `wordCloud` / `radar` / `ranking` / `statistics` / `nps` / `text`。

> 数据为空时图表显示「暂无数据」是正常的。往表里写几条记录就有了。

---

# 配置文件说明

**不用手填。** 脚本第 6 步会自动回填 `base_app_token` 和 10 个 `table_id`。

`config/config.json` 里 `feishu` 段的结构：

```json
{
  "feishu": {
    "app_id": "",
    "app_secret": "",
    "base_app_token": "BP2RbsIeEapzLFs6qT4c7xjvnnx",
    "tables": {
      "accounts": "tblMzcJEiU3ARaic",
      "account_styles": "tblsNZkssvk32LDL",
      "sources": "tblBCoO1T2wMB1ZB",
      "trends": "tbl04ypyXFNuLFe3",
      "topics": "tblz54076YF89eXf",
      "contents": "tblu8jAgejCkVksd",
      "content_calendar": "tbldXgGSsfOTmT5I",
      "publish_records": "tblhJODbW91E7rCU",
      "content_metrics": "tblB6K4Oj76HvYhJ",
      "reviews": "tblH8rvVpE5Ge4Ss"
    }
  }
}
```

> `app_id` / `app_secret` 现在**留空即可**，lark-cli 路线不需要它们。字段保留是为了兼容早期配置，未来可以删。
>
> `config/config.json` 已在 `.gitignore` 里，不会提交 Git。

**怎么手动拿 Table ID**：在 Base 里点开任意一张表，看地址栏

```
https://my.feishu.cn/base/BP2RbsIeEapzLFs6qT4c7xjvnnx?table=tblMzcJEiU3ARaic
                                                        └─ Table ID ─┘
```

或者直接跑 `lark-cli base +table-list --base-token <token> --as user --format json`。

---

# 校验

```bash
node scripts/verify-feishu.mjs
```

五步：

| 步骤 | 检查内容 |
|------|---------|
| 1 | `lark-cli auth status`，用户身份是否可用 |
| 2 | Base 是否可访问，打印名称和 URL |
| 3 | 列出 Base 里所有数据表 |
| 4 | **逐字段比对** 160 个字段：缺必需、缺可选、类型错、选项漏、多余字段 |
| 5 | 视图数量（20/20）、仪表盘数量（4/4） |

参数：

```bash
node scripts/verify-feishu.mjs --schema                    # 不联网，打印字段清单
node scripts/verify-feishu.mjs --table content_calendar    # 只验一张表
node scripts/verify-feishu.mjs --verbose                   # 展开每个字段的明细
```

## 结果怎么读

| 输出 | 含义 | 要不要处理 |
|------|------|-----------|
| `✓ 结构完整` | 字段全对 | 不用 |
| `! 主体完整，缺 N 个可选字段` | 核心字段够用，辅助字段缺 | 可以先跑，功能受限 |
| `✗ 结构有偏差` | 缺必需字段 / 类型错 / 选项不全 | **必须修**，重跑 `setup-feishu.mjs` 补齐 |

校验通过时脚本会自动把 `table_id` 同步回 `config.json`，所以即使你手动改过 Base 也不会错位。

---

# 报错排查

## lark-cli 层

| 现象 | 原因 | 解决 |
|------|------|------|
| `command not found: lark-cli` | 连接器未启用 / PATH 未包含 | 启用飞书连接器，或用绝对路径 |
| `unauthorized` / `token expired` | 授权过期 | `lark-cli auth login --recommend` |
| `scope` / `permission` / `forbidden` | 授权范围不够 | 同上，`--recommend` 会补全 scope |
| `lark-cli 返回非 JSON` | 参数写错，输出了帮助文本 | `DEBUG=1` 重跑看完整堆栈 |
| `unsafe file path` | `--json @` 用了绝对路径 | 改成 cwd 下的相对路径 |
| 退出码 10 | `risk: "high-risk-write"` | 命令加 `--yes` |

## 数据层

| 现象 | 原因 | 解决 |
|------|------|------|
| `Base 不可访问` | token 错 / 不属于你 | 换 `--base <token>`，或去掉让它自动建 |
| 建表成功但字段少几个 | 某字段类型不被 API 支持 | 看 warning，手动在网页补 |
| 图表创建失败 | 仪表盘 API 对字段/聚合有限制 | 手动在网页补，不影响主流程 |
| `record-list` 返回 0 条 | **分页参数问题，不是没写进去** | 用 `+record-get --record-id` 精确查 |
| 写完立刻读不到最新值 | 多维表格写入是异步生效的 | 等 1-2 秒再读 |
| `config.json 不是合法 JSON` | 有注释 / 中文引号 / 多余逗号 | 删掉 `#`、`//`，换成英文引号 |

## 字段类型的坑

| 想建的类型 | 实际怎么建 |
|-----------|-----------|
| 超链接 / URL | `type: text` + `style: { type: 'url' }` |
| 电话 / 邮箱 | `type: text` + `style: { type: 'phone' \| 'email' }` |
| 数字带小数 | `type: number` + `style: { type: 'plain', precision: 0..4 }` |
| 单选 | `type: select` + `multiple: false` + `options` |
| 多选 | `type: select` + `multiple: true` + `options` |

---

# 授权维护（重要）

lark-cli 的用户授权是 **7 天 refresh**（`refreshExpiresAt`）。到期后所有命令会报 `unauthorized`。

**手动刷新**：

```bash
lark-cli auth login --recommend
```

**自动检查**（建议加进 Worker 启动流程，P2 阶段实现）：

```js
// 每次启动 Worker 前检查，快过期就提醒
const st = await lark(['auth', 'status'], { globalFlags: false });
const exp = new Date(st.identities.user.refreshExpiresAt);
const daysLeft = (exp - Date.now()) / 86400000;
if (daysLeft < 2) console.warn(`飞书授权 ${daysLeft.toFixed(1)} 天后过期，请执行 lark-cli auth login --recommend`);
```

授权里已包含 `offline_access` scope，所以**只要在过期前刷新一次就能续上**，不会掉登录。

---

# lark-cli 命令速查

脚本没覆盖到的场景，直接手敲：

```bash
# 全局约定：--as user --format json；成功判据 ok === true

# 身份
lark-cli auth status
lark-cli auth login --recommend

# Base
lark-cli base +base-list
lark-cli base +base-get --base-token <token>
lark-cli base +base-create --name "名称" --table-name init --fields '[{"name":"id","type":"text"}]'

# 表
lark-cli base +table-list --base-token <token>
lark-cli base +table-create --base-token <token> --name contents --fields @fields.json
lark-cli base +table-delete --base-token <token> --table-id <tid> --yes

# 字段
lark-cli base +field-list --base-token <token> --table-id <tid>
lark-cli base +field-create --base-token <token> --table-id <tid> --json @fields.json

# 记录
lark-cli base +record-batch-create --base-token <token> --table-id <tid> \
  --json '{"create_records":[{"platform":["xhs"],"account_name":"测试账号"}]}'
lark-cli base +record-list --base-token <token> --table-id <tid>
lark-cli base +record-get --base-token <token> --table-id <tid> --record-id <rid>

# 视图
lark-cli base +view-list --base-token <token> --table-id <tid>
lark-cli base +view-create --base-token <token> --table-id <tid> \
  --json '{"name":"按平台看板","type":"kanban"}'

# 仪表盘
lark-cli base +dashboard-list --base-token <token>
lark-cli base +dashboard-create --base-token <token> --name "第一屏"
lark-cli base +dashboard-block-create --base-token <token> --dashboard-id <did> \
  --name "总播放量" --type statistics --data-config @cfg.json
```

**写记录时的坑**：单选字段的值必须是**数组**

```jsonc
// ✓ 对
{ "platform": ["xhs"], "status": ["启用"] }

// ✗ 错
{ "platform": "xhs" }
```

---

# 完整字段规范（SSOT）

如果上面表格和代码不一致，以代码为准：

- `adapters/feishu/schema.mjs` —— 表结构、视图、仪表盘的**唯一定义**
- `lark-base-field-schema.md`（连接器内置）—— lark-cli 字段类型的官方规范

---

# 完成检查清单

- [ ] `lark-cli auth status` 返回 `ok: true` 且 `user.available: true`
- [ ] 跑了 `node scripts/setup-feishu.mjs`，10 张表全部建成
- [ ] `config/config.json` 里 `base_app_token` 和 10 个 `table_id` 都是真实值（不是 `BAZxxx` / `tblXXXX`）
- [ ] 跑了 `node scripts/verify-feishu.mjs`，**10 张表结构完整、视图 20/20、仪表盘 4/4**
- [ ] 打开 Base 能看到 4 屏仪表盘
- [ ] `content_calendar` 的 `status` 有 13 个选项且顺序正确
- [ ] 记下了 `refreshExpiresAt`，知道 7 天内要刷新一次授权

全部打勾后，P1 阶段完成，可以进入 P2（Worker 开发）。
