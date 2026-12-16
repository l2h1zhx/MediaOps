# MediaOps 架构说明

## 架构定位

| 角色 | 承担方 | 职责 |
|------|--------|------|
| 业务控制中心 + 数据中心 | 飞书 | 成员权限、多维表格、云文档、云盘、日历 |
| 执行节点 | MacBook Pro（本地） | 采集、AI 调用、浏览器操作、发布准备、数据同步 |
| 内容能力提供方 | 外部 AI 服务 | 文本模型 API、图像模型 API |
| 代码托管 | GitHub | 版本控制、备份、开源分发 |

**不启用外部 VPS**（v0.1.0 起）。定时任务由 Mac 本地 LaunchAgent 执行，不依赖 GitHub Actions 或云服务器；GitHub Actions 只跑离线 CI。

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
| 进程管理 | macOS LaunchAgent |
