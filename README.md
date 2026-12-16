# MediaOps

**以飞书多维表格为工作台、Mac 本地 Worker 为引擎的自媒体内容自动化系统。**

从热点采集、选题闸门、内容与封面生成，到排期、**人工点发布**、链接回读、数据回采、复盘与运营看板——一条完整闭环。
系统里**人只需要做两件事：发布时点一下按钮、在飞书看板看结果**。

> 接手/二次开发请先读 [AGENTS.md](AGENTS.md)（红线、架构速查、变更约定）。

---

## 功能特性

- **热点采集**：微博 / 抖音 / 知乎 / B站 / 百度 / 头条 内置热榜 + RSS，写入飞书「热点库」，按 `dedup_key` 去重。
- **选题自动分流**：每小时 AI 评估 + **8 道确定性闸门** + 配额（红线/黑名单/撞车/实操证据/双评稳定性…），不依赖人工审题。
- **内容生产**：自动生成母版与平台版本（标题、封面钩子、正文、话题标签），并自动配图（纯文字卡或 AI 底图 + 后期叠字，**底图零文字铁律**）。
- **发布排期**：按账号/平台每日限额与错峰时间槽建「发布日历」任务；`publish-check` 准备工程目录，**不自动点最终发布**。
- **人工发布**：通过本机 Chrome CDP 打开对应平台创作者后台并填好表单，停在提交前，由人核对后点「发布」。
- **数据回采**：每天 20:30 无头 Chrome 回采已发布作品，写入一帖一行的最新指标、D1/D3/D7/D30 节点、运营日汇总与最新 AI 复盘。
- **运营看板**：单屏 11 个组件——当日/近7日/近30日新增播放与互动值、粉丝总数、每日播放趋势、每日粉丝净增、账号×平台近7日新增、高表现作品 Top5。
- **运营日报**：每天 10:25 生成 Markdown 日报（昨日成果、今日待办、选题建议、撞车提醒）。

### 平台支持

| 平台 | 发布通道 | 指标采集 | 粉丝采集 |
|---|---|---|---|
| 小红书 | 图文 / 视频 / 长文 / 播客 | ✅ | ✅ 已验证 |
| 抖音 | 视频 / 图文 | ✅ | ✅ 已验证 |
| B站 | 视频 | ✅ | 代码已含，未完成实号验证 |
| 视频号 | 视频 | ✅ | 代码已含，未完成实号验证 |
| 快手 | 视频 | —（无采集器，自动跳过） | — |

> 海外平台与微信公众号已整体移出范围；当前发布底座只覆盖上述 5 个国内平台。

---

## 架构

```
┌────────────────────────── 飞书多维表格（唯一工作台） ──────────────────────────┐
│  账号管理 / 采集配置 / 热点库 / 选题库 / 内容资产库 / 发布日历               │
│  发布记录（一帖一行：最新值 + D1/D3/D7/D30 + 最近复盘结论）                  │
│  运营日汇总（账号×平台×天：当日新增）+ 单屏「运营看板」+ 使用手册文档块       │
└───────────────────────────────▲─────────────────────────────────────────────┘
                                │ lark-cli（用户 OAuth，7 天续期）
┌───────────────────────────────┴─────────────────────────────────────────────┐
│  MediaOps Worker（Mac 常驻，launchd 自启 + KeepAlive，SQLite 队列，11 个 job）│
│  services/ 业务编排  ·  adapters/ 飞书 / LLM / 图像 / 网络 / 热点采集        │
│  services/publisher/ 原生 CDP 发布底座 + 指标/粉丝采集器                     │
└──────────────────────────────────────────────────────────────────────────────┘
```

### 数据流

```
热点库 → (topic-plan + 8 道闸门 topic-review) → 选题库
      → (autoproduce：母版/平台版本/配图) → 内容资产库 + 发布日历(待发布)
      → (publish-check 准备工程) →【人工点发布】→ 发布记录
      → (metrics-check 每天 20:30 无头回采) → 发布记录(最新+节点+复盘) + 运营日汇总
      → 运营看板 / 运营日报 / 发布记录「作品复盘（人读）」
```

### 数据模型（8 张业务表 / 136 字段 / 3 自定义视图 / 1 屏看板）

| 表 | 性质 | 说明 |
|---|---|---|
| 账号管理 `accounts` | 配置 | 账号基础信息 + 写作风格 + 视觉预设 + 当前粉丝数/当日净增 |
| 采集配置 `sources` | 配置 | 每行一个采集源，勾选「是否启用」 |
| 热点库 `trends` | 自动 | 采集入库的热点 |
| 选题库 `topics` | 自动 | 选题与状态流转（待拍板→已通过/已放弃→创作中→已完成） |
| 内容资产库 `contents` | 自动/可改 | 母版与平台版本正文、封面文案、配图引用 |
| 发布日历 `content_calendar` | 人工待办 | **唯一待办中心**：待发布/已完成/放弃/失败 |
| 发布记录 `publish_records` | 主表（一帖一行） | 发布链接/状态 + 最新指标 + D1/D3/D7/D30 节点 + 最新 AI 复盘结论 |
| 运营日汇总 `content_metrics` | 日汇总 | 账号×平台×天一行，只存当日新增；>365 天自动按月合并归档 |

- 唯一真相源：`adapters/feishu/schema.mjs`；机器可读版：`docs/skills/feishu-bootstrap/schema.json`（`npm run feishu:export` 生成，勿手改）。
- 结构校验：`npm run feishu:verify`（缺字段、多字段、多余视图、缺看板组件都会失败）。

---

## 快速开始

### 环境要求

- **macOS**（使用 `launchd`、`sips`、自带 Chrome CDP；不支持 Linux/Windows）
- **Node.js ≥ 22.5**（使用内置 `node:sqlite`，**零 npm 依赖，无需 `npm install`**）
- **Python 3.10+**（热点采集器）
- **Google Chrome**
- **飞书 `lark-cli`** 并已完成用户授权（WorkBuddy 飞书连接器自带；其它环境见 [docs/feishu-quickstart.md](docs/feishu-quickstart.md)）

### 安装

```bash
git clone <your-repo-url> MediaOps
cd MediaOps

cp config/config.example.json config/config.json
cp config/account-matrix.example.json config/account-matrix.json

# 1) 飞书授权（每 7 天需续期一次）
lark-cli auth status || lark-cli auth login --recommend

# 2) 一键建 Base / 8 张表 / 3 个视图 / 单屏运营看板，并回填 table_id
npm run feishu:setup

# 3) 校验表结构
npm run feishu:verify

# 4) 配置模型 KEY（文本模型 + 生图模型，交互式中文菜单）
npm run config-wizard
# 或按 config/models/*.provider.json 模板创建 *.provider.json 并填 api_key / 环境变量

# 5) 安装开机自启（launchd）并自检
npm run daemon:install
npm run health
```

首次启动时**数据为空**：看板/表会显示 0，属正常。之后：

- 每天 10:00 / 20:00 采集热点；
- 每 10 分钟自动选题/生产/建发布日历；
- **你只需在「发布日历」到期时，用发布命令或按流程在浏览器里人工确认发布**；
- 每天 20:30 自动回采，次日 10:25 生成运营日报；看板自动展示当日 / 近7日 / 近30日数据。

> 飞书 OAuth 每 7 天到期。剩余不足 3 天 worker 会告警；到期前执行 `lark-cli auth login --recommend` 或 `npm run health` 按提示续期。

---

## 常用命令

```bash
npm start                     # 启动 Worker（常驻；daemon:install 后由 launchd 托管）
npm run health                # 自检：授权 / 配置 / 8 表连通性 / 队列 / worker 心跳
npm run status                # 队列与最近运行
npm run daemon:install        # 安装并启动 launchd 自启（KeepAlive）
npm run daemon:uninstall      # 卸载自启（停止自动运行）
npm run once                  # 所有 job 跑一遍再退出（改动后验证）

npm run card:set -- <content_id> --png --write   # 生成整套配图并上传飞书
npm run content -- --all <topic_id> xhs          # 手动生成平台版本
npm run publish -- <task_id>                     # 准备并打开发布（人工确认提交）
npm run metrics:mock                             # 不耗额度验证回采链路
npm run daily-report                             # 立即生成今日运营日报

npm run feishu:setup          # 建/补齐飞书 Base 结构（幂等）
npm run feishu:verify         # 校验飞书结构与看板
npm run feishu:export         # 导出 schema.json
npm run guide-doc             # 重新生成飞书内「使用手册」文档块
```

### Worker 定时表（11 个 job）

| job | 触发 | 做什么 |
|---|---|---|
| `health-check` | 每小时 :17 | 授权、表连通性、队列堆积、清理 |
| `scan-calendar` | 每 15 分钟 | 扫日历：逾期/今日待办；日历「放弃」反推选题已放弃 |
| `collect-trends` | 每天 10:00 / 20:00 | 热点采集写「热点库」 |
| `topic-plan` | 每小时 :00 | 新热点 AI 评估打分，写入「选题库」 |
| `topic-review` | 每小时 :20 | 8 道闸门自动分流 + 配额 |
| `autoproduce` | 每 10 分钟 | 内容生产 + 配图 + 建发布日历任务（每日每账号限额） |
| `publish-check` | 每小时 :00 | 准备到期发布任务工程目录（停在待人工确认） |
| `metrics-check` | 每天 20:30 | 无头 Chrome 回采作品/粉丝 → 发布记录节点 + 运营日汇总 + 最新 AI 复盘 |
| `daily-report` | 每天 10:25 | 运营日报（Markdown + 待办/选题建议） |
| `trend-archive` | 周日 03:30 | 热点归档清理 |
| `data-retention` | 周日 03:45 | 放弃选题/旧母版/工程图片/缓存清理；日汇总 >365 天按月合并归档 |

调度器补跑窗口 2 小时：短暂停机错过的任务会补跑一次；正常关机过夜不补（避免开机弹浏览器）。
加新 job：在 `worker/jobs/` 新建模块，并在 `worker/jobs/index.mjs` 注册即可，详见 [docs/worker.md](docs/worker.md)。

---

## 测试与校验

```bash
npm test          # 离线测试 16 组（需 macOS + python3 标准库；无飞书配置时集成用例自动跳过）
npm test:live     # 浏览器/实号组 9 项（需已登录的 Chrome + 调试端口 9333，部分需 local/publish 工程夹具）
npm run chain:check   # 发布→回采→汇总链路自检
npm run feishu:verify # 飞书 8 表 / 视图 / 看板结构校验
```

---

## 目录结构

```
MediaOps/
├── worker/                # 调度器、SQLite 队列、11 个 job
├── services/              # 业务层
│   ├── trend-service/     # 热点采集/评估
│   ├── topic-service/     # 选题生成、8 道闸门、打分
│   ├── content-service/   # 内容生成与文案审核（copy-audit / title-angles）
│   ├── image-service/     # 生图、封面模板、底图/叠字
│   ├── card/              # SVG 卡片渲染（10 套视觉预设）
│   ├── publish-service/   # 发布准备、链接回读、状态流转
│   ├── publisher/         # 原生 CDP 底座：5 平台发布适配 + 指标/粉丝采集器
│   ├── metrics-service/   # 数据回采编排（最新值/节点/日汇总/AI 复盘）
│   ├── metrics-retention.mjs # 日汇总归档压缩
│   ├── daily-report-service.mjs
│   └── dashboard-note.mjs # 看板文本块更新
├── adapters/              # feishu / llm / image / net / trend_collector(Python)
├── scripts/               # CLI 工具、飞书搭建/校验、dev 测试
├── config/                # 配置模板、模型 Provider、账号矩阵、采集源
├── docs/                  # 架构/操作文档、使用手册、skill、调研归档
├── AGENTS.md              # AI/协作者接手手册（红线与约定）
└── local/                 # 运行时产物（gitignore）：日志/队列/备份/发布工程
```

### 文档索引

| 文档 | 内容 |
|---|---|
| [docs/小白使用手册.md](docs/小白使用手册.md) | 运营/管理员日常操作（飞书内「使用手册」同步） |
| [docs/architecture.md](docs/architecture.md) | 分层架构与数据流 |
| [docs/feishu-schema.md](docs/feishu-schema.md) | 8 张表、视图与看板字段口径（由 schema 生成） |
| [docs/feishu-setup-guide.md](docs/feishu-setup-guide.md) / [docs/feishu-quickstart.md](docs/feishu-quickstart.md) | 飞书 Base 搭建与排障 |
| [docs/operations.md](docs/operations.md) | 日常运维、保留策略、排障 |
| [docs/worker.md](docs/worker.md) | Worker 机制与 job 开发 |
| [docs/发布操作清单.md](docs/发布操作清单.md) | 人工发布 SOP 与时序 |
| [docs/cover-system.md](docs/cover-system.md) / [docs/image-creation-guide.md](docs/image-creation-guide.md) | 封面系统与配图规范 |
| [docs/platform-capabilities.md](docs/platform-capabilities.md) | 平台能力与适配边界 |
| [docs/research/](docs/research/) | 历史调研归档（仅参考，口径以现行代码为准） |

---

## 设计原则与边界

- **发布必须人工确认**：国内平台最后一步由人点击，不自动点赞/评论/私信。
- **不伪造数据**：回采只写真实读到的数；缺失留空，不补 0；相对表现 R 需同账号样本 ≥5，否则留空。
- **极简数据面**：一帖一行主表 + 一张日汇总；不保留按作品的每日历史快照，长周期按月合并。
- **不把指标当预测**：R/T 分级仅用于安排查看优先级，不代表成功保证。
- **密钥不入库**：`config/config.json`、`config/models/*.provider.json`（含 KEY）、`local/` 均在 `.gitignore`；账号登录态只保存在本机专用 Chrome Profile。

### 已知限制 / Roadmap

- B站 / 视频号粉丝采集已有代码但未做真实账号验证；快手无指标/粉丝采集。
- 只有每天 20:30 一个回采窗口（D1/D3/D7/D30 为首次达到对应天数后的采集值，标注为约数）。
- 看板每日/近7日/近30日为账号×平台汇总；单篇看 D1/D3/D7/D30 节点。
- 选题/内容自动闸门依赖规则与模型，个别题材可能误判；发布前人工核对仍是最后质量关口。

---

## 参与贡献

欢迎 Issue / PR。提交前请阅读 [CONTRIBUTING.md](CONTRIBUTING.md) 并确保 `npm test`、`npm run feishu:verify` 通过；安全问题请按 [SECURITY.md](SECURITY.md) 私下反馈。

## 致谢

- [Easel](https://github.com/ZJU-REAL/Easel)：热点采集、账号画像、选题策划与 AI 内容生产的设计启发
- [麦田 Maitian](https://github.com/CzzzzzzJ/mdldm-maitian)：发布调度、防重、人工确认与数据采集的工程实践参考

## 许可证

[MIT](LICENSE) © MediaOps contributors
