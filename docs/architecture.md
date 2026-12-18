# MediaOps 架构说明

## 架构定位

| 角色 | 承担方 | 职责 |
|------|--------|------|
| 业务控制中心 + 数据中心 | 在线表格（内置适配：飞书多维表格） | 成员权限、多维表格、云文档、云盘、日历 |
| 执行节点 | 你的电脑（当前内置适配 macOS） | 采集、AI 调用、浏览器操作、发布准备、数据同步 |
| 内容能力提供方 | 外部 AI 服务 | 文本模型 API、图像模型 API |
| 代码托管 | GitHub | 版本控制、备份、开源分发 |

**不启用外部 VPS**。定时任务由本机 LaunchAgent 执行，不依赖 GitHub Actions 或云服务器；GitHub Actions 只跑离线 CI。

> 适配层现状：表格读写全部经 `adapters/feishu/`，本机自启与图片处理依赖 macOS；表格适配层（腾讯文档/钉钉/Notion 等）与系统适配层（Windows/Linux）在 Roadmap 中。

## 数据流

```
团队成员（2-3 人）
        │
        ▼
   飞书工作空间
   ├── 多维表格（8 张业务表）
   ├── 云文档（母版长文）
   ├── 云盘（图片素材）
   ├── 日历视图（发布排期）
        │  lark-cli（飞书官方连接器，用户身份）
        ▼
   MediaOps Worker（Mac 常驻进程）
   ├── 任务调度器（cron / 间隔）
   ├── 任务队列（SQLite）
   ├── 采集模块 → 外部热点源
   ├── AI Gateway → LLM API / 图像 API
   ├── 发布引擎 → Chrome CDP → 平台后台
   └── 数据同步 → 飞书回写
        │
        ▼
   小红书 / 抖音 / 微信公众号
```

## 数据模型

**8 张业务表 / 136 字段 / 3 个自定义视图 / 1 屏看板**（唯一真相源：`adapters/feishu/schema.mjs`，完整字段表见 [feishu-schema.md](feishu-schema.md)）：

| # | 表（key） | 粒度 | 用途 |
|---|---|---|---|
| 1 | 账号管理 `accounts` | 账号 | 账号/平台、写作风格、视觉预设、当前粉丝数/当日净增/统计时间 |
| 2 | 采集配置 `sources` | 采集源 | 每行一个源，勾「是否启用」即生效 |
| 3 | 热点库 `trends` | 热点 | 采集入库、去重 |
| 4 | 选题库 `topics` | 选题 | 评估打分、状态流转（待拍板→已通过/已放弃→创作中→已完成） |
| 5 | 内容资产库 `contents` | 内容 | 母版与平台版本、封面文案、配图引用 |
| 6 | 发布日历 `content_calendar` | 任务 | **唯一人工待办**：待发布 / 去发布 / 已完成 / 放弃 / 失败（`去发布` = 人在表格里发令，系统起浏览器填表停在提交前） |
| 7 | 发布记录 `publish_records` | **一帖一行** | 发布事务 + 最新指标 + D1/D3/D7/D30 播放/互动值 + 最新 AI 复盘结论 |
| 8 | 运营日汇总 `content_metrics` | 账号×平台×天 | 当日新增播放/赞/评/藏/分享/互动值、粉丝数/净增、当日/近7日/近30日标记；365 天后按月合并 |

**关键取舍**

- 一帖一行是给人和看板用的主表；**不再保留按作品的日快照 / 账号日快照**，避免表膨胀。
- 需要"每日 / 近7日 / 近30日"时读运营日汇总；单篇作品看 D1/D3/D7/D30 节点。
- 缺失指标留空，不补 0；相对表现 `R = 当前播放 ÷ 同账号作品中位数`，样本不足 5 条留空。

## 分层设计

### 1. Worker 层（`worker/`）

常驻进程，负责所有自动化执行。

- `scheduler/`：定时调度，按配置触发各类任务
- `queue/`：基于 SQLite 的任务队列，支持执行锁与幂等
- `jobs/`：具体任务定义（采集、生成、发布、回采、复盘）
- `runtime/`：进程生命周期、日志、健康检查

**运行约束**：
- 默认并发 1，避免 8GB 内存压力
- 任务执行锁，同一任务不重复执行
- 失败自动记录并支持人工重执行
- Mac 不开放公网端口

### 2. Adapter 层（`adapters/`）

所有外部能力通过 Adapter 接入，供应商更换不影响核心业务。

| 适配器 | 职责 |
|--------|------|
| `feishu/` | 飞书多维表格：经 `lark-cli` 读写记录、上传附件、操作云盘与云文档 |
| `trend_collector/` | 热点采集：Python 脚本 / HTTP 服务 / RSS 三种协议 |
| `llm/` | 文本模型统一接口，支持多 Provider 切换 |
| `image/` | 图像模型统一接口 |

### 3. Service 层（`services/`）

业务逻辑编排，串联 Adapter 完成完整流程。

| 服务 | 职责 |
|------|------|
| `trend-service/` | 采集调度、标准化、去重、热度评分、AI 摘要 |
| `topic-service/` | 选题生成、评分、账号匹配 |
| `content-service/` | 母版生成、多平台改写、版本管理 |
| `image-service/` | 视觉策划、提示词生成、图片生产、模板排版 |
| `publisher/` | 原生 CDP 发布底座（5 个国内平台适配器 + `metrics.mjs` 采集器），不含任何浏览器插件 |
| `publish-service/` | 发布准备（生成 publish.json）、幂等校验、人工确认流程、结果回写 |
| `metrics-service/` | 指标采集、快照记录、互动率计算 |

### 4. Config 层（`config/`）

- `models/`：模型 Provider 配置与任务路由
- `account-matrix.json`：账号错峰矩阵
- `trend-sources.json`：采集源离线兜底（运行时优先读飞书「采集配置」表）
- `docs/skills/`：AI 技能提示词与模板（文档资产，运行时不读取）
- `docs/profiles/`：账号画像模板（文档资产）

### 5. Local 层（`local/`）

运行时数据，不入 Git。

- `cache/`：临时缓存
- `logs/`：运行日志
- `queue.db`：任务队列数据库
- `chrome-profile/`：专用 Chrome 登录态

## 后台任务与默认时间表

注册表在 `worker/jobs/index.mjs`，共 **8 个 job**（由最初 11 个合并而来，行为不变）：

| job | 默认 cron | 做什么 |
|---|---|---|
| `health-check` | `17 * * * *` | 授权/表连通/队列清理 |
| `dispatch` | `*/15 * * * *` | 扫日历、逾期提醒、放弃反推 + 准备到期发布工程（原 `scan-calendar` + `publish-check`） |
| `collect-trends` | `0 10,20 * * *` | 热点采集 |
| `topics` | `0 * * * *` | 热点 AI 评估 → 8 道闸门自动分流（原 `topic-plan` + `topic-review`） |
| `autoproduce` | `*/10 * * * *` | 生产内容/配图/建日历任务 |
| `metrics-check` | `30 20 * * *` | 回采 + 节点 + 日汇总 + 最新复盘 |
| `daily-report` | `25 10 * * *` | 运营日报 |
| `maintenance` | `30 3 * * 0` | 热点归档 → 数据保留 + 日汇总按月压缩（原 `trend-archive` + `data-retention`） |

所有时间都可在 `config/schedules.json` 覆盖（不改代码）；完整说明与自定义方法见 [operations.md](operations.md#默认时间表) 与 [worker.md](worker.md)。

## 目录结构

```
MediaOps/
├── worker/                # 调度器、SQLite 队列、runtime、8 个 job（+ 被合并的 3 个子 job 模块）
├── services/              # 业务层：trend/topic/content/image/card/publisher
│   ├── publish-service/   # 发布准备、链接回读、结果同步
│   ├── metrics-service/   # 回采：最新值 + 节点 + 日汇总 + 最新复盘
│   ├── metrics-retention.mjs # 日汇总按月压缩
│   ├── daily-report-service.mjs
│   └── dashboard-note.mjs
├── adapters/              # feishu / llm / image / net / trend_collector(Python)
├── scripts/               # CLI、飞书搭建/校验、dev 测试
├── config/                # 配置模板、schedules.example.json、模型 Provider 模板
├── docs/                  # 架构、运维、手册、skills、调研归档、示意图
├── .github/workflows/     # GitHub Actions CI（只跑离线测试）
├── AGENTS.md              # AI/协作者接手手册
├── CONTRIBUTING.md / SECURITY.md / DISCLAIMER.md / LICENSE
└── local/                 # 运行时产物（不入库）
```

## 关键设计决策

### 飞书为唯一正式数据中心

不重新开发：
- 用户登录系统
- 独立内容数据库
- 在线文档系统
- 任务管理系统
- 独立数据大屏

本地 SQLite 只存队列、缓存、日志，不是正式业务数据源。

### 发布必须人工确认

国内平台自动填写标题、正文、标签、图片后**停止自动化**，由发布操作员人工检查并点击最终发布。

不开发：自动点赞、评论、私信、关注；不绕过验证码和平台风控。

### 轻量化

- 不部署完整 Web 前端（原项目 web/assets 共 400M+ 已剔除）
- 不运行本地大模型
- 不建设复杂视频生产系统
- 不引入 Redis / Kafka / 微服务
- 依赖按需安装，避免 8GB Mac 内存压力

## 技术栈

| 层 | 技术 |
|----|------|
| 运行时 | Node.js 22.5+（主）、Python 3.10+（采集器） |
| 队列 | SQLite（node:sqlite 内置模块） |
| 浏览器 | Chrome + CDP |
| 飞书 | `lark-cli` 连接器（用户 OAuth 身份，7 天 refresh） |
| AI | OpenAI / Anthropic / Gemini / 兼容 API |
| 进程管理 | macOS LaunchAgent（本机自启 + KeepAlive） |

## 测试与持续集成

```bash
npm test              # 离线测试（macOS + python3 标准库；无飞书配置时集成用例自动跳过）
npm test:live         # 浏览器/实号测试（需已登录 Chrome + CDP 9333，部分需本地发布工程）
npm run chain:check   # 发布→回采→汇总链路自检（空库自动跳过并返回 0）
npm run feishu:verify # 飞书结构校验：8 表/136 字段/3 视图/1 屏看板
```

**GitHub Actions 只做 CI，不做业务定时**：`.github/workflows/ci.yml` 在 push / PR 时于 macOS runner 上跑 `npm test`。业务定时留在本机 Worker，因为它需要本机的在线表格身份和 Chrome 登录态。
