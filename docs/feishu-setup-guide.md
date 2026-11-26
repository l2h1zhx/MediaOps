# 飞书数据中心搭建手册（P1 阶段）

本文档指导你从零搭建 MediaOps 的飞书数据中心。全程在飞书网页端操作，预计耗时 40–60 分钟。

完成后你会得到：
- 一个多维表格 Base（10 张业务表）
- 一个飞书自建应用（Worker 用它读写数据）
- 填好的 `config.json`

---

# 第一步：创建多维表格 Base

1. 打开飞书，左侧导航点「云文档」→「新建」→「多维表格」
2. 命名为 **MediaOps 内容运营中心**
3. 创建后，**从浏览器地址栏记下 App Token**

地址格式长这样：

```
https://xxx.feishu.cn/base/BAZxxxxxxxxxxxxxx?table=tblYYYYYYYY
                            └──── 这一段就是 App Token ────┘
```

记下来，后面要填进配置。

> ⚠️ **重要**：Base 必须由**你本人（团队成员账号）**创建，不要让应用创建。这样团队成员才能正常管理，应用只是被授权访问。

---

# 第二步：创建飞书自建应用

1. 打开飞书开放平台：https://open.feishu.cn/app
2. 用你的飞书账号登录
3. 点右上角「创建企业自建应用」
4. 填写：
   - 应用名称：`MediaOps Worker`
   - 应用描述：`MediaOps 自媒体运营系统自动化执行程序`
   - 图标：随便传一个或跳过
5. 点「创建」

## 获取凭证

创建后进入应用详情页，左侧点「凭证与基础信息」，记下两项：

| 名称 | 格式 | 说明 |
|------|------|------|
| **App ID** | `cli_` 开头 | 公开标识 |
| **App Secret** | 长字符串 | **密钥，只显示一次，立即复制保存** |

> 🔐 App Secret 泄露等于别人能操作你的飞书数据。存到密码管理器或本机安全位置，不要发群里、不要提交 Git。

---

# 第三步：配置应用权限

左侧点「权限管理」，在搜索框逐个搜索并开通以下权限：

## 必需权限

| 权限名称 | 权限标识 | 用途 |
|---------|---------|------|
| 查看、评论、编辑和管理多维表格 | `bitable:app` | 读写 10 张业务表（核心） |
| 查看、评论、编辑和管理云空间 | `drive:drive` | 上传图片到云盘、创建云文档 |

## 建议权限

| 权限名称 | 权限标识 | 用途 |
|---------|---------|------|
| 获取与发送单聊、群组消息 | `im:message` | 任务失败/发布完成时发飞书通知 |
| 以应用身份发消息 | `im:message:send_as_bot` | 机器人通知 |
| 查看、评论、编辑和管理文档 | `docx:document` | 母版长文存为飞书云文档 |

## 操作方式

每搜到一个权限，点右侧「开通权限」按钮。全部开通后：

1. 点页面顶部「版本管理与发布」
2. 点「创建版本」
3. 填写：
   - 版本号：`1.0.0`
   - 更新说明：`首次发布，开通多维表格与云盘权限`
   - **可用范围**：选「仅企业内成员可用」
4. 点「保存」→「申请线上发布」

> 💡 **自用场景**：选「仅企业内成员可用」通常无需飞书官方审核，直接生效。如果提示需管理员审批，找你的飞书管理员点一下同意。

---

# 第四步：把应用加为 Base 协作者（最关键，最容易漏）

**即使开了权限，应用也必须被邀请进具体表格才能访问数据。**

1. 打开你刚创建的 **MediaOps 内容运营中心** Base
2. 点右上角「协作者」图标（人像图标），或「···」→「添加协作者」
3. 搜索框输入应用名称 `MediaOps Worker`
4. 选中它，权限选 **「可管理」**
5. 点「添加」/「完成」

> ❗ 这一步没做，后面所有 API 调用都会报 `NOTEXIST` 或 `FORBIDDEN` 错误。

---

# 第五步：创建 10 张数据表

在 Base 里，点底部「+」新建数据表。每张表的**表名必须完全一致**（英文），因为程序按表名查找。

> 💡 **建表时建议开一个终端窗口**，随时打印字段清单对照，比翻文档快：
>
> ```bash
> cd /Users/lzh/MediaOps
> node scripts/verify-feishu.mjs --schema
> ```
>
> 它会列出 10 张表共 160 个字段、每个字段的类型和选项，标红的是 `[必需]` 字段。

## 表结构速查

创建时建议：
- **第一列自动是「文本」类型，把它重命名为 `主键ID` 字段名**
- 其余字段按下面清单逐个添加
- 字段类型对照：文本 / 数字 / 单选 / 多选 / 日期 / 复选框 / 人员 / 超链接 / 附件 / 关联

---

## 表 1：`accounts`（账号管理）

| 字段名 | 类型 | 选项/说明 |
|--------|------|-----------|
| `account_id` | 文本 | 主键，如 `acc_xhs_001` |
| `platform` | 单选 | 选项：`xhs`、`douyin`、`bilibili`、`channels`、`wechat-mp`、`youtube`、`x`、`instagram`、`threads`、`zsz` |
| `account_name` | 文本 | 账号名称 |
| `account_url` | 超链接 | 账号主页 |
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

> 💡 `dedup_key` 建议设为**唯一索引**（表格右上「···」→ 字段设置里可加索引），防重复入库。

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

### status 单选选项（按顺序填）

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
| `engagement_rate` | 数字 | 互动率（保留 4 位小数） |
| `collected_at` | 日期 | 采集时间 |
| `data_source` | 单选 | 选项：`官方API`、`浏览器读取`、`人工补录` |
| `data_quality` | 单选 | 选项：`完整`、`部分`、`估算` |

### 快照字段（同表增加 4 个文本字段）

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

# 第六步：创建视图

打开 `content_calendar` 表，点左侧视图区「+」新建视图。

## 1. 月度发布日历

- 视图类型：**日历**
- 日期字段：`scheduled_at`
- 显示：`task_title` + `platform`

## 2. 本周发布日历

- 类型：日历
- 日期字段：`scheduled_at`
- 筛选：`scheduled_at` 在本周内

## 3. 今日待办

- 类型：表格
- 筛选：`due_at` = 今天 AND `status` 不等于「已完成」

## 4. 我的任务

- 类型：表格
- 筛选：`owner` = 当前用户

## 5. 待审核内容

- 类型：表格
- 筛选：`status` = 「待审核」

## 6. 等待人工发布

- 类型：表格
- 筛选：`status` = 「等待人工发布」

## 7. 已发布内容

- 类型：表格
- 筛选：`status` = 「已发布」

## 8. 延期任务

- 类型：表格
- 筛选：`due_at` < 今天 AND `status` 不等于「已完成」

## 9–10. 按平台 / 按账号

- 类型：**看板**
- 分组字段：`platform` / `account_id`

---

# 第七步：创建运营仪表盘

Base 左侧点「仪表盘」→「新建仪表盘」。

## 第一屏：团队运营总览

添加**统计卡片**：

| 卡片 | 数据源 | 计算方式 |
|------|--------|----------|
| 本月选题数 | `topics` | 计数，筛选 `created_at` 在本月 |
| 本月发布数 | `publish_records` | 计数，筛选 `published_at` 在本月 |
| 待发布数 | `content_calendar` | 计数，筛选 `status` = 待发布 |
| 总播放/阅读 | `content_metrics` | 求和 `views` + `reads` |
| 总互动量 | `content_metrics` | 求和 `likes`+`comments`+`saves`+`shares` |
| 粉丝变化 | `content_metrics` | 求和 `followers_total` |

## 第二屏：平台表现

- **柱状图**：`content_metrics` 按 `platform` 分组，求和 `views`
- **条形图**：作品排行，`content_metrics` 按 `post_url` 降序取前 10
- **折线图**：各平台互动率趋势，按 `collected_at`

## 第三屏：内容效果

- **饼图**：`topics` 按 `content_category` 分布
- **柱状图**：`content_metrics` 按发布时间段分组平均播放

## 第四屏：复盘分析

- **表格**：`reviews` 按 `reviewed_at` 降序
- **指标卡**：选题成功率 = 已完成选题 / 总选题

---

# 第八步：填写配置文件

在项目目录创建 `config/config.json`：

```bash
cd /Users/lzh/MediaOps
cp config/config.example.json config/config.json
```

然后编辑 `config/config.json`，只改 `feishu` 这一段，其余（模型、Worker、发布平台）保持不动：

```json
{
  "feishu": {
    "app_id": "cli_xxxxxxxxxxxx",
    "app_secret": "你复制的 App Secret",
    "base_app_token": "BAZxxxxxxxxxxxxxx",
    "tables": {
      "accounts": "tblXXXXXX01",
      "account_styles": "tblXXXXXX02",
      "sources": "tblXXXXXX03",
      "trends": "tblXXXXXX04",
      "topics": "tblXXXXXX05",
      "contents": "tblXXXXXX06",
      "content_calendar": "tblXXXXXX07",
      "publish_records": "tblXXXXXX08",
      "content_metrics": "tblXXXXXX09",
      "reviews": "tblXXXXXX10"
    }
  }
}
```

> ⚠️ **JSON 不能写注释**。不要加 `//` 或 `#`，不要用中文引号「」，最后一组值后面不要留多余逗号。写完保存，编辑器如果提示 JSON 格式错误，先修好再继续。

## 怎么拿每张表的 Table ID

在 Base 里点开任意一张表，看地址栏：

```
https://xxx.feishu.cn/base/BAZxxxx?table=tblYYYY&view=vewZZZZ
                                          └─ 这个就是 Table ID ─┘
```

逐张表点开，把 10 个 `tbl` 开头的 ID 填进对应位置。

> 💡 **省力做法**：不确定每张表 ID 对应哪个字段没关系。先随便填，跑第九步的验证脚本，它会列出 Base 里所有表的真实 ID 和表名，你照着对回去即可。

---

# 第九步：验证连通性

填完配置后，运行验证：

```bash
cd /Users/lzh/MediaOps
node scripts/verify-feishu.mjs
```

这个脚本做五件事：

| 步骤 | 检查内容 |
|------|---------|
| 1 | App ID / Secret / Token 格式是否正常 |
| 2 | 能否换到 tenant_access_token（凭证对不对） |
| 3 | 能否读到 Base（协作者加没加） |
| 4 | 列出 Base 里所有表（帮你核对 Table ID） |
| 5 | **逐字段比对** 10 张表的 160 个字段：缺哪个、类型错哪个、单选选项漏哪些 |

全部通过时输出：

```
== 结果 ==
✓ 10 张表结构完整：accounts、account_styles、...、reviews
✓ 飞书数据中心校验通过，可以进入 P2 阶段（Worker 开发）
```

## 三个实用参数

```bash
# 建表前先看看每张表该有哪些字段（不联网）
node scripts/verify-feishu.mjs --schema

# 只重验某一张表
node scripts/verify-feishu.mjs --table content_calendar

# 展开每个字段的比对明细（含多余字段提示）
node scripts/verify-feishu.mjs --verbose
```

> 💡 `--schema` 特别适合建表时对照着看，比翻文档快。

## 结果怎么读

| 输出 | 含义 | 要不要处理 |
|------|------|-----------|
| `✓ 结构完整` | 字段全对 | 不用 |
| `! 主体完整，缺 N 个可选字段` | 核心字段够用，辅助字段缺 | 可以先跑，功能受限 |
| `✗ 结构有偏差` | 缺必需字段 / 类型错 / 选项不全 | **必须修** |

标 `[必需]` 的字段缺失会直接阻断，必须补。

## 报错排查表

| 错误码 / 提示 | 原因 | 解决 |
|------|------|------|
| `[10003] invalid param` | 凭证错误 | 重新复制 App ID / Secret；Secret 丢了去「凭证与基础信息」点重置 |
| `解析失败 Unexpected token '#'` | JSON 里写了注释或中文引号 | 删掉注释，检查引号 |
| `[99991663]` / `no permission` | 权限未开通 | 回第三步检查 `bitable:app`，改完要重新发布版本 |
| `[1254040]` / `NOTEXIST` | Base 或 Table ID 错误 | 重新复制地址栏，注意别把 `&view=` 带进去 |
| `[1254036]` / `FORBIDDEN` | 应用不是 Base 协作者 | 回第四步添加协作者「可管理」 |
| `版本未生效` | 应用未发布 | 回第三步「创建版本」并发布 |

脚本遇到错误会直接给出针对性的下一步提示，不用自己查文档。

---

# 完成检查清单

- [ ] 创建了 Base「MediaOps 内容运营中心」
- [ ] 记下了 Base App Token
- [ ] 创建了自建应用 `MediaOps Worker`
- [ ] 记下了 App ID 和 App Secret
- [ ] 开通了 `bitable:app`、`drive:drive`、`im:message`、`docx:document`
- [ ] 创建版本并发布（可用范围：仅企业内成员）
- [ ] 把应用加为 Base 协作者，权限「可管理」
- [ ] 创建了 10 张表，表名完全一致
- [ ] 每张表字段与 `--schema` 输出一致（共 160 个字段，73 个必需）
- [ ] `content_calendar` 的 status 有 13 个选项
- [ ] 创建了 10 个视图
- [ ] 创建了 4 屏仪表盘
- [ ] 填写了 `config/config.json`
- [ ] 运行 `verify-feishu.mjs` 全部通过

全部打勾后，P1 阶段完成，可以进入 P2（Worker 开发）。
