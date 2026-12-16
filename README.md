<div align="center">

<img src="docs/assets/banner.svg" alt="MediaOps — 飞书原生的自媒体内容自动化引擎" width="100%">

# MediaOps

**不装 App、不买服务器、不用 npm install —— 飞书当工作台，你的 Mac 当引擎，把自媒体运营跑成一条自动流水线。**

[![License](https://img.shields.io/badge/license-MIT-2ea44f.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A522.5-339933.svg?logo=nodedotjs&logoColor=white)](https://nodejs.org)
[![macOS](https://img.shields.io/badge/platform-macOS-000000.svg?logo=apple&logoColor=white)](#环境要求)
[![Dependencies](https://img.shields.io/badge/npm%20dependencies-0-2ea44f.svg)](#为什么轻量)
[![Feishu](https://img.shields.io/badge/Feishu-8%20tables%20%C2%B7%201%20dashboard-3370FF.svg)](#数据模型)
![Version](https://img.shields.io/badge/version-v0.1.0-blue.svg)
[![PRs](https://img.shields.io/badge/PRs-welcome-ff69b4.svg)](CONTRIBUTING.md)

[为什么轻量](#为什么轻量) · [功能特性](#功能特性) · [架构](#架构) · [快速开始](#快速开始) · [自定义定时](#自定义定时你的节奏) · [数据模型](#数据模型) · [命令](#常用命令) · [文档](#文档索引) · [免责声明](#免责声明)

</div>

---

## 这是什么

一个人做自媒体，真正耗时间的不是"写一条内容"，而是围绕它的七件事：刷热点、筛选题、写多平台版本、做封面配图、排发布时间、点发布后回填链接、盯数据做复盘。

**MediaOps 把前六件交给自动化，把"最终发布"留给人。**

- **工作台是飞书**：数据、排期、复盘、看板都在一个飞书多维表格 Base 里；团队成员打开飞书就能看，**不用装任何 App**。
- **引擎在你自己的 Mac**：零 npm 依赖的 Node Worker 常驻本机，用你的 Chrome 登录态只读自己账号的后台。
- **不买服务器**：不开公网端口、没有 Web 服务、没有 Docker；关机即停，开机继续。
- **不做黑盒 SaaS**：密钥、Cookie、登录态、运行数据都在你本机；代码 MIT 开源，可审计、可改造。
- **不伪造任何数字**：回采只写真实读到的指标，缺失留空不补 0；相对表现样本不足就留空。

> 当前版本 **v0.1.0**（发布前版本号恒为 v0.1.0）：8 张业务表 / 136 字段 / 3 个自定义视图 / 1 屏「运营看板」/ 8 个后台 job。

## 为什么轻量

和"再搭一套内容中台"相比，MediaOps 的取舍是把能借的都借掉、能省的全省掉：

| 维度 | MediaOps | 常见做法 |
|---|---|---|
| **前端 / 界面** | 复用**飞书多维表格**——表格即后台，仪表盘即看板，权限/协作/手机端飞书自带 | 自建 Web 后台 + 登录 + 前端 |
| **要装什么** | 不装 App、不装客户端；运营同学只在飞书里点 | 桌面客户端 / 小程序 / 独立 App |
| **要部署什么** | 不部署服务器、不开公网端口、无 Docker、无数据库服务；本机 `launchd` 常驻 | 云服务器 + Docker + Postgres/Redis |
| **npm 依赖** | **0 个**，不用 `npm install`；只靠 Node ≥ 22.5 内置模块 | 几百个 `node_modules` |
| **数据存在哪** | 全在你自己的飞书 Base 里，随时可导出、可手改、可加字段 | 平台数据库，导出受限 |
| **调度** | 本机一个 Worker + SQLite 队列，**8 个 job**，cron 可在 `config/schedules.json` 里自己改 | 定时集群 / 消息队列 / 工作流引擎 |
| **登录态** | 直接用本机 Chrome 专用 Profile 的登录态，不存任何平台密码 | 存 Cookie / 扫码托管 / 开放平台审核 |
| **发布** | 浏览器表单帮你填好，**停在提交按钮前由你点** | 代发布，账号风险不可控 |
| **成本** | 代码 MIT 免费；只付你选的模型 API（可换任意兼容服务） | 按月订阅 / 按条计费 |

**它没有帮你省掉的**（如实说明）：一台 Mac、Node ≥ 22.5、python3（内置热点采集器用标准库）、Google Chrome、以及一个已授权的飞书（`lark-cli`）。第一次跑要执行 `npm run feishu:setup` 建 Base，之后就只剩"在飞书里审题、在浏览器里点发布"。

## 功能特性

| 环节 | 能力 |
|---|---|
| **热点采集** | 微博 / 抖音 / 知乎 / B站 / 百度 / 头条 内置热榜 + RSS；按 `dedup_key` 去重，写入「热点库」 |
| **选题闸门** | 每小时 AI 评估；8 道确定性闸门（黑名单、红线、缺判据、双评稳定性、撞车、AI 自认做不了、无第一人称实操、分数+配额）自动分流，无需人工审题 |
| **内容生产** | 自动生成母版 + 平台版本（标题 / 封面钩子 / 正文 / 话题标签）；标题角度库、合规词表、AI 味审计 |
| **封面配图** | 六模板决策（数字/截图/冲突/情绪/场景/大字）；AI 底图零文字铁律；10 套视觉预设；9:16 满幅 + 3:4 安全区；竖向/横向/方形/Q 版一键出齐 |
| **发布排期** | 按账号/平台每日限额与错峰时间槽自动建「发布日历」任务；`dispatch` 每 15 分钟扫日历并准备工程目录与 `publish.json` |
| **人工发布** | 原生 Chrome CDP 填好各平台表单（标题/正文/话题/封面），**停在提交前等人点发布**；不自动点赞/评论/私信 |
| **数据回采** | 每天 20:30 无头 Chrome 回采：作品最新指标、D1/D3/D7/D30 节点、粉丝数与当日净增、账号×平台当日新增汇总 |
| **复盘与看板** | AI 复盘结论写回作品行；单屏「运营看板」展示当日/近7日/近30日新增、粉丝、高表现 Top5；每日 10:25 运营日报 |
| **数据治理** | 365 天后日汇总自动按月合并归档；日/近7/近30日标记由 job 维护，适配飞书仪表盘静态筛选限制 |

### 支持平台

| 平台 | 发布通道 | 指标采集 | 粉丝采集 |
|---|---|---|---|
| 小红书 | 图文 / 视频 / 长文 / 播客 | 支持 | 支持（已验证） |
| 抖音 | 视频 / 图文 | 支持 | 支持（已验证） |
| B站 | 视频 | 支持 | 采集代码已含，待实号验证 |
| 视频号 | 视频（wujie Shadow DOM） | 支持 | 采集代码已含，待实号验证 |
| 快手 | 视频 | 无采集器（自动跳过） | — |

> 海外平台与微信公众号已移出范围。平台页面/接口改版后适配器可能需要维护，见 [docs/platform-capabilities.md](docs/platform-capabilities.md)。

## 架构

**只有两块**：飞书（工作台）+ 你这台 Mac 上的一个 Worker（引擎）。

```mermaid
flowchart LR
  subgraph Feishu["飞书多维表格（唯一工作台 · 团队只打开这个）"]
    direction TB
    T1["热点库 → 选题库 → 内容资产库"]
    T2["发布日历（唯一人工待办）"]
    T3["发布记录（一帖一行）"]
    T4["运营日汇总（账号×平台×天）"]
    D["运营看板（1 屏 11 组件）"]
    T1 --> T2 --> T3 --> T4 --> D
  end

  subgraph Mac["Mac 本地 Worker（常驻本机 · launchd 自启 · 零公网端口）"]
    J["8 个定时 job · SQLite 队列"]
    S["services/ 业务编排"]
    P["publisher/ 原生 CDP + 采集器"]
    A["adapters/ 飞书 · LLM · 图像 · 热点采集"]
  end

  J --> S --> A --> Feishu
  S --> P
  P -. "填表后停在提交前" .-> Human(("人工点发布"))
  P -. "无头回采" .-> T3
```

**数据流**

```
热点库 → (topics：AI 评估 + 8 道闸门分流) → 选题库
      → (autoproduce：母版/平台版本/配图) → 内容资产库 + 发布日历(待发布)
      → (dispatch 准备工程) →【人工点发布】→ 发布记录
      → (metrics-check 每天 20:30 无头回采) → 发布记录(最新+D1/D3/D7/D30+复盘)
                                              + 运营日汇总(账号×平台×天)
      → 运营看板 / 运营日报 / 发布记录「作品复盘（人读）」视图
```

### 技术栈

- **零 npm 依赖**：Node.js ≥ 22.5 内置模块 + macOS `sips`/`osascript` + `lark-cli` + Chrome CDP
- **存储**：飞书多维表格（业务数据）+ 本机 SQLite `node:sqlite`（任务队列）
- **模型**：文本/生图 Provider 可在 `config/models/` 自由切换（NIM / OpenAI 兼容 / 中转站 / Seedream / Qwen-Image 等）
- **部署**：macOS `launchd`（开机自启 + KeepAlive）；无 Docker、无公网端口、无独立服务端

## 数据模型

**8 张业务表 / 136 字段 / 3 个自定义视图 / 1 屏看板**（唯一真相源：`adapters/feishu/schema.mjs`）：

| # | 表（key） | 粒度 | 用途 |
|---|---|---|---|
| 1 | 账号管理 `accounts` | 账号 | 账号/平台、写作风格、视觉预设、当前粉丝数/当日净增/统计时间 |
| 2 | 采集配置 `sources` | 采集源 | 每行一个源，勾「是否启用」即生效 |
| 3 | 热点库 `trends` | 热点 | 采集入库、去重 |
| 4 | 选题库 `topics` | 选题 | 评估打分、状态流转（待拍板→已通过/已放弃→创作中→已完成） |
| 5 | 内容资产库 `contents` | 内容 | 母版与平台版本、封面文案、配图引用 |
| 6 | 发布日历 `content_calendar` | 任务 | **唯一人工待办**：待发布 / 已完成 / 放弃 / 失败 |
| 7 | 发布记录 `publish_records` | **一帖一行** | 发布事务 + 最新指标 + D1/D3/D7/D30 播放/互动值 + 最新 AI 复盘结论 |
| 8 | 运营日汇总 `content_metrics` | 账号×平台×天 | 当日新增播放/赞/评/藏/分享/互动值、粉丝数/净增、当日/近7日/近30日标记；365 天后按月合并 |

**关键取舍**

- 一帖一行是给人和看板用的主表；**不再保留按作品的日快照 / 账号日快照**，避免表膨胀。
- 需要"每日 / 近7日 / 近30日"时读运营日汇总；单篇作品看 D1/D3/D7/D30 节点。
- 缺失指标留空，不补 0；相对表现 `R = 当前播放 ÷ 同账号作品中位数`，样本不足 5 条留空。

## 快速开始

### 环境要求

| 依赖 | 说明 |
|---|---|
| macOS | `launchd`、`sips`、Chrome CDP |
| Node.js ≥ 22.5 | 内置 `node:sqlite`；无需 `npm install` |
| Python ≥ 3.10 | 热点采集器（仅标准库） |
| Google Chrome | 发布/采集复用专用 Profile 登录态 |
| 飞书 `lark-cli` 且已授权 | WorkBuddy 飞书连接器自带；其它环境见 [docs/feishu-quickstart.md](docs/feishu-quickstart.md) |

### 五步启动

```bash
git clone <your-repo-url> MediaOps
cd MediaOps

# 1) 本机配置模板（config/config.json 不入库）
cp config/config.example.json config/config.json
cp config/account-matrix.example.json config/account-matrix.json

# 2) 飞书授权（OAuth 7 天续期）
lark-cli auth status || lark-cli auth login --recommend

# 3) 一键建 Base / 8 表 / 3 视图 / 单屏运营看板，回填 table_id
npm run feishu:setup
npm run feishu:verify

# 4) 配置文本/生图模型 KEY（交互式中文菜单）
npm run config-wizard

# 5) 安装开机自启并自检
npm run daemon:install
npm run health
```

**第一次运行数据为空是正常的**：看板与业务表显示 0。之后每天 10:00 / 20:00 采集热点，每小时评估并分流选题，每 10 分钟自动生产并建发布任务；到点你只需在浏览器核对后点发布；20:30 自动回采，次日 10:25 生成日报。

> **飞书 OAuth 每 7 天到期**：`npm run health` 会显示剩余天数；不足 3 天 Worker 会告警。到期前执行 `lark-cli auth login --recommend` 续期。

### 自定义定时（你的节奏）

所有 job 的触发时间都可以**不改代码**，通过 `config/schedules.json` 覆盖（5 段 cron：分 时 日 月 周，本机时区）。不配置则使用代码默认值。

```bash
# 查看当前全部定时、是否自定义、下次触发时间
npm run schedule

# 改一个：例如把回采改到每天 21:30
npm run schedule -- --set metrics-check "30 21 * * *"

# 停用某个 job（如节假日暂停自动生产）
npm run schedule -- --off autoproduce

# 恢复默认（单个 / 全部）
npm run schedule -- --reset metrics-check
npm run schedule -- --reset

# 生成 config/schedules.json（含全部默认值，便于手工编辑）
npm run schedule -- --init
```

默认节奏（8 个 job，由原来的 11 个合并而来，行为不变）：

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

> 定时是全局节奏：建议保持 `metrics-check` 在发布结束之后、`daily-report` 在次日早上；其它按你的作息调整即可。**改完需重启 Worker 生效**（`npm run daemon:install` 或 `npm run start`）。非法 cron 会被拒绝/回退默认并告警。

## 常用命令

| 命令 | 作用 |
|---|---|
| `npm start` / `npm run once` | 前台常驻 / 全部 job 跑一遍再退出 |
| `npm run health` / `npm run status` | 自检 / 队列与最近运行 |
| `npm run daemon:install` / `daemon:uninstall` | 安装 / 卸载 launchd 自启 |
| `npm run schedule` | 查看/自定义定时（见上节） |
| `npm run feishu:setup` / `feishu:verify` / `feishu:export` | 建/补齐 Base、校验、导出 schema |
| `npm run card:set -- <content_id> --png --write` | 生成整套配图并上传飞书 |
| `npm run content -- --all <topic_id> xhs` | 手动生成平台版本 |
| `npm run publish -- <task_id>` | 准备发布（浏览器停在提交前） |
| `npm run daily-report` | 立即生成运营日报 |
| `npm run guide-doc` | 重新生成飞书内「使用手册」文档块 |

## 测试与持续集成

```bash
npm test              # 离线测试（macOS + python3 标准库；无飞书配置时集成用例自动跳过）
npm test:live         # 浏览器/实号测试（需已登录 Chrome + CDP 9333，部分需本地发布工程）
npm run chain:check   # 发布→回采→汇总链路自检（空库自动跳过并返回 0）
npm run feishu:verify # 飞书结构校验：8 表/136 字段/3 视图/1 屏看板
```

**GitHub Actions 只做 CI，不做业务定时。** 推送 / PR 时在 macOS runner 上跑离线测试（`.github/workflows/ci.yml`）——业务 job 需要你的 `lark-cli` 飞书身份和本机 Chrome 登录态，放在云端 runner 既要配一整套凭证，也会把登录态搬出本机；而本机 Worker 随开机自启、无公网端口，更安全也更省事。

## 安全与配置

- `config/config.json`、`config/models/*.provider.json`（含 KEY）、`config/account-matrix.json`、`config/schedules.json`、`local/` 均在 `.gitignore`，**不要提交**。
- 平台登录态只保存在本机专用 Chrome Profile（默认 `~/publish-hub/chrome-profile`，可用 `PUBLISH_CHROME_PROFILE` 覆盖），不写入飞书、不进 Git。
- 平台发布前必须人工确认；不实现自动点赞、评论、私信或绕过验证码。
- 发现安全问题请查看 [SECURITY.md](SECURITY.md)。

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
├── docs/                  # 架构、运维、手册、skills、调研归档、banner
├── .github/workflows/     # GitHub Actions CI（仅离线测试）
├── AGENTS.md              # AI/协作者接手手册
├── CONTRIBUTING.md / SECURITY.md / DISCLAIMER.md / LICENSE
└── local/                 # 运行时产物（不入库）
```

## 文档索引

| 文档 | 内容 |
|---|---|
| [docs/小白使用手册.md](docs/小白使用手册.md) | 运营/管理员日常操作（飞书内「使用手册」同步） |
| [docs/architecture.md](docs/architecture.md) | 分层架构与数据流 |
| [docs/feishu-schema.md](docs/feishu-schema.md) | 8 表 / 136 字段 / 视图 / 看板字段口径（由 schema 生成） |
| [docs/feishu-setup-guide.md](docs/feishu-setup-guide.md) · [docs/feishu-quickstart.md](docs/feishu-quickstart.md) | 飞书 Base 搭建与排障 |
| [docs/operations.md](docs/operations.md) | 运维、保留策略、排障 |
| [docs/worker.md](docs/worker.md) | Worker 机制、job 开发 |
| [docs/发布操作清单.md](docs/发布操作清单.md) | 人工发布 SOP |
| [docs/cover-system.md](docs/cover-system.md) · [docs/image-creation-guide.md](docs/image-creation-guide.md) | 封面系统与配图规范 |
| [docs/platform-capabilities.md](docs/platform-capabilities.md) | 平台能力与边界 |
| [docs/research/](docs/research/) | 历史调研归档（口径以现行代码为准） |

## 边界与 Roadmap

- 仅支持 **macOS**（依赖 launchd / sips / 本机 Chrome）。
- B站 / 视频号粉丝采集代码已内置但待真实账号验证；快手无指标/粉丝采集器。
- 每日/近7日/近30日看板为账号×平台汇总；单篇只看 D1/D3/D7/D30 节点；模板/规则可自行按 [AGENTS.md](AGENTS.md) 调整。
- 第三方平台 DOM/API 变动会导致采集或填表失效，需要按平台适配器维护。
- 不提供云端多租户、Web UI 或 SaaS 版本。

## 免责声明

本项目是**非官方开源辅助工具**，与飞书及任何内容平台无隶属或合作关系。自动化操作存在账号风控、限流、封号、平台改版等风险；AI 生成内容可能存在错误，发布前必须由人工核对合规与事实。使用本项目即表示你已阅读并同意 [DISCLAIMER.md](DISCLAIMER.md) 的全部内容。

## 参与贡献

欢迎 Issue / PR！提交前请阅读 [CONTRIBUTING.md](CONTRIBUTING.md)，并确保 `npm test`、`npm run feishu:verify`（如涉及 schema）通过。安全问题请按 [SECURITY.md](SECURITY.md) 私下反馈。

## 致谢

设计与工程上参考过的开源项目：

- [Easel](https://github.com/ZJU-REAL/Easel)：热点采集、账号画像、选题策划与 AI 内容生产的设计启发
- [麦田 Maitian](https://github.com/CzzzzzzJ/mdldm-maitian)：发布调度、防重、人工确认与数据采集的工程实践参考
- [TrendRadar](https://github.com/sansan0/TrendRadar)：热榜聚合与配置组织方式
- [LocalSend](https://github.com/localsend/localsend) · [it-tools](https://github.com/CorentinTh/it-tools)：README 的"一句话定位 + 轻量对比 + 分平台说明"结构参考
- [n8n](https://github.com/n8n-io/n8n) · [Uptime Kuma](https://github.com/louislam/uptime-kuma)：自托管项目的功能清单与快速开始写法参考
- [MoneyPrinterTurbo](https://github.com/harry0703/MoneyPrinterTurbo)：创作类工具的开源组织方式参考

以上均为各自的版权与许可；本项目不包含其代码或素材。

## 许可证

[MIT](LICENSE) © MediaOps contributors
