# MediaOps

自媒体内容运营系统（V1.0）

以飞书为统一业务界面和数据中心，Mac 本地执行程序为自动化引擎，实现从信息采集到内容创作、多平台发布、数据分析和运营复盘的完整闭环。

## 项目目标

建设一套自己的自媒体内容运营系统，覆盖热点发现 → 选题策划 → 内容生产 → 图片生成 → 人工审核 → 发布排期 → 人工确认发布 → 数据回采 → 运营复盘 → 下一轮选题的完整业务闭环。

## 运营平台

支持 10 个平台：小红书、抖音、B站、视频号、微信公众号、YouTube、X、Instagram、Threads、知乎

平台 DOM 适配放在独立的 Chrome 扩展里，主仓库只保留调度框架和平台无关接口。详见 [platform-capabilities.md](docs/platform-capabilities.md)。

## 技术栈

- Node.js 22.5+
- Python 3.10+（按需）
- 飞书多维表格（通过官方连接器 `lark-cli`，用本人身份读写）
- 外部 LLM API 与图像生成 API
- Chrome 浏览器自动化（CDP）

## 核心原则

1. 所有成员使用同一个飞书团队工作空间
2. 不建设独立的用户登录系统
3. V1.0 不建设个人私人工作区，默认团队共享
4. 正式业务数据统一保存在飞书
5. Mac 仅负责采集、AI 调用、浏览器操作、发布和数据同步
6. 不运行本地大模型
7. 国内平台发布必须人工最终确认
8. 采用轻量单体 Worker，不引入微服务集群

## 目录结构

```
MediaOps/
├── worker/                # 任务调度、队列、任务执行
│   ├── scheduler/         # 定时调度
│   ├── queue/             # 任务队列（SQLite）
│   ├── jobs/              # 任务定义
│   └── runtime/           # 运行时
├── adapters/              # 外部能力适配层
│   ├── feishu/            # 飞书多维表格（经 lark-cli）
│   ├── trend-collector/   # 热点采集适配
│   ├── publisher/         # 发布引擎适配
│   ├── llm/               # 文本模型
│   ├── image/             # 图像模型
│   └── platforms/         # 平台适配器
│       ├── xhs/           # 小红书
│       ├── douyin/        # 抖音
│       └── wechat-mp/     # 微信公众号
├── services/              # 业务服务层
│   ├── trend-service/     # 热点服务
│   ├── topic-service/     # 选题服务
│   ├── content-service/   # 内容服务
│   ├── image-service/     # 图片服务
│   ├── publish-service/   # 发布服务
│   └── metrics-service/   # 数据指标服务
├── config/                # 配置
│   ├── models/            # 模型配置（官方/中转站可切换，见 docs/ai-models.md）
│   ├── collectors/        # 采集器配置
│   └── platforms/         # 平台配置
├── local/                 # 本地运行时（不入库）
│   ├── cache/             # 缓存
│   ├── logs/              # 日志
│   ├── queue.db           # 队列数据库
│   └── chrome-profile/    # Chrome 登录态
├── scripts/               # 辅助脚本
└── vendor/                # 上游代码参考副本
```

## 快速开始

飞书数据中心的接入方式按用户环境自动分流：**用 WorkBuddy 的走连接器（零配置），其它 AI agent 走飞书官方 MCP。**

| 环境 | 走哪条 | 前置成本 | 能建仪表盘吗 |
|------|--------|---------|-------------|
| WorkBuddy | 飞书连接器（`lark-cli`） | 点一下授权 | ✅ |
| Claude Code / Cursor / Codex / 其它 | 飞书官方 MCP | 建自建应用 + 开 `bitable:app` + 发布版本 | ❌ 只能手动建 |
| 本机有 Node + 连接器 | 跑脚本 | 一条命令 | ✅ |

三条路径产出的表结构完全一致：**10 业务表 + 1 使用说明表 / 166 字段（77 必需）/ 20 视图**，并把 `base_token` + 10 个 `table_id` 写进 `config/config.json`。

> **仪表盘是唯一的差异**：飞书 Open API 的仪表盘只有 `list` / `copy`，**没有创建接口**。所以走官方 MCP 的 agent 建不出 4 屏仪表盘，需在网页手动建（约 3 分钟，表和视图建完系统就能跑）。走 WorkBuddy 连接器的没有这个限制。

### 方式一：交给 AI（推荐）

`config/skills/feishu-bootstrap/` 是一个自包含的 skill：

- `SKILL.md` —— 给 AI 执行的操作手册。开头就是一条判断：**用 WorkBuddy → 连接器；不是 → 官方 MCP**，不用用户选。
- `schema.json` —— 平台无关的完整表结构（38 KB），每个字段同时给 `lark_cli`（字符串类型）和 `open_api`（数字码）两套映射。

把它放进任何支持 skill / 自定义指令的 agent，说一句"搭飞书"，它会自己探测环境、选路线、建完、校验、出报告。

**不要求目标机器有 Node。** `schema.json` 是纯数据。

`schema.json` 由 `node scripts/export-schema.mjs` 从 `adapters/feishu/schema.mjs` 生成，别手改。

### 方式二：跑脚本（WorkBuddy + Node 环境）

```bash
lark-cli auth status              # 确认已授权（identities.user.available: true）
npm run feishu:setup              # 建 Base + 10 业务表 + 1 使用说明表 + 166 字段 + 20 视图 + 4 屏仪表盘
npm run feishu:verify             # 逐字段校验
```

**可重复执行**，已存在的全部跳过，只补缺失项。

| 命令 | 作用 |
|------|------|
| `npm run feishu:setup` | 全新搭建（自动建 Base） |
| `node scripts/setup-feishu.mjs --base <token>` | 在已有 Base 上补齐 |
| `node scripts/setup-feishu.mjs --dry-run` | 只看会建什么，不实际动手 |
| `node scripts/setup-feishu.mjs --skip-dashboard` | 只建表和视图 |
| `npm run feishu:verify` | 五步校验，逐字段比对 |
| `node scripts/verify-feishu.mjs --table <key>` | 只校验某一张表 |
| `npm run feishu:export` | 重新导出 `schema.json` |

### 方式三：手动建

打开 `config/skills/feishu-bootstrap/schema.json`，按 `tables[].key` 建表（表名用中文名（如「账号管理」，代码里用英文 key 映射）），按 `fields[]` 建字段（第一项必须是主字段）。

> **字段类型有两套**，按你用的工具取：`lark_cli`（字符串，WorkBuddy 连接器）或 `open_api`（数字码，官方 MCP / Open API）。

### 文档

| 文档 | 内容 |
|------|------|
| [feishu-bootstrap/SKILL.md](config/skills/feishu-bootstrap/SKILL.md) | **AI 执行手册**（三条路径 + 已知的坑） |
| [feishu-quickstart.md](docs/feishu-quickstart.md) | 人读的快速上手（路径 B） |
| [feishu-setup-guide.md](docs/feishu-setup-guide.md) | 完整参考（表结构、视图、仪表盘、排查、lark-cli 速查） |
| [feishu-schema.md](docs/feishu-schema.md) | 表结构与字段设计思路 |
| [worker.md](docs/worker.md) | **Worker 机制**（队列、调度、job 开发、排查） |
| [architecture.md](docs/architecture.md) | 系统架构 |
| [platform-capabilities.md](docs/platform-capabilities.md) | 10 平台能力矩阵 |

> **授权会过期**：lark-cli 是 7 天 refresh 周期，到期执行 `lark-cli auth login --recommend`。Worker 启动时会检查，剩余不足 3 天会打警告。

## 运行 Worker

```bash
npm run once        # 立刻把所有 job 跑一遍再退出（改完代码先验证这个）
npm start           # 常驻运行
npm run status      # 看队列、正在执行、最近运行
npm run health      # 自检：授权 / 配置 / 10 表连通性 / 队列
npm run daemon:install   # 装成 macOS LaunchAgent，开机自启 + 崩溃重启
```

Worker 每 5 秒 tick 一次：到点的 job 投进队列 → 抢一个执行（并发 1）→ 回收租约过期的僵死任务。

队列基于本地 SQLite（`node:sqlite`，零 npm 依赖），业务数据仍然只在飞书。

| job | 触发 | 做什么 |
|-----|------|--------|
| `health-check` | 每 5 分钟 | 授权、10 表可读性、队列堆积、dead 任务 |
| `scan-calendar` | 每 2 分钟 | 扫发布日历，找出逾期 / 今日待办 / 等待人工发布 |
| `collect-trends` | 每 30 分钟 | 采集热点写 trends 表（按 dedup_key 幂等） |
| `publish-check` | 每小时 | 到期任务 dry-run 准备，等人工发布 |
| `metrics-check` | 每天 09:00 | 数据回采写 content_metrics + 到期复盘 |
| `topic-plan` | 每小时 | AI 评估新热点 → 七维打分选题（待人工决策） |
| `daily-report` | 每天 09:00 | 运营日报：昨日成果 + 今日待办 + 选题建议 + 撞车提醒 |

加新 job 只需在 `worker/jobs/` 建文件并在 `jobs/index.mjs` 注册，详见 [worker.md](docs/worker.md)。

## 开发阶段

| 阶段 | 内容 | 状态 |
|------|------|------|
| P0 | 源码审计和项目初始化 | ✅ |
| P1 | 飞书数据中心（Base + 10 张表 + 视图 + 仪表盘） | ✅ |
| P2 | MediaOps Worker（调度、队列、飞书适配） | ✅ |
| P3 | AI Gateway 和内容生产（文本/图片生成，官方/中转站可切换） | ✅ |
| P4 | 热点采集（内置 6 平台 + 自定义源，幂等写入） | ✅ |
| P5 | 发布系统（编排 + dry-run + 人工确认发布） | ✅ |
| P6 | 数据回采和复盘（采集/人工补录 + D1/D3/D7/D30 复盘） | ✅ |
| P7 | 整体测试和稳定运行（5 job 单轮全通） | ✅ |
| P8 | 吸收 Easel/CreatorHub/麦田：AI选题打分、竞品分析、模板排版、数据大屏、发布防重、断点续跑 | ✅ |

> P8 新增能力详见 [enhancements.md](docs/enhancements.md)。
>
> 实测说明：P3-P6 均已在本地跑通并真实写入飞书；`MEDIAOPS_AI_MOCK=1` 可不开额度验证 AI 链路；
> 内置热点平台与真实发布/数据回采依赖上游接口和专用 Chrome，本地环境不可达时代码链路仍可跑通
> （用 `MEDIAOPS_SKIP_BUILTIN=1` 跳过内置平台，或走 mock/人工补录路径）。

## 安全规则

- 平台账号密码不进飞书表格
- 平台登录状态只保存在 Mac 专用 Chrome Profile
- API Key 保存在 Mac 本地安全存储，严禁提交到 Git
- 国内平台不自动点击最终发布按钮，必须人工确认
- 不自动点赞、评论、私信、关注
- 所有数据回采标注来源，不可伪造指标

## 致谢

本项目在设计与实现上参考了两个优秀的开源项目，特此感谢原作者及开源社区：

- Easel（https://github.com/ZJU-REAL/Easel）：热点采集、账号画像、选题策划、AI 内容生产的设计思路
- 麦田 Maitian（https://github.com/CzzzzzzJ/mdldm-maitian）：发布调度、防重、人工确认、发布状态、数据采集的工程实践

## 许可证

本项目代码采用 MIT License，见根目录 `LICENSE`。
