<div align="center">

<img src="docs/assets/logo.svg" alt="MediaOps" width="120" height="120">

# MediaOps

**在线表格当工作台，电脑当引擎 —— 把自媒体运营跑成一条自动流水线。**

[![License](https://img.shields.io/badge/license-MIT-2ea44f.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-macOS-000000.svg?logo=apple&logoColor=white)](#需要什么)
[![Dependencies](https://img.shields.io/badge/npm%20dependencies-0-2ea44f.svg)](#需要什么)
[![PRs](https://img.shields.io/badge/PRs-welcome-ff69b4.svg)](CONTRIBUTING.md)

[它帮你做什么](#它帮你做什么) · [核心能力](#核心能力) · [支持平台](#支持平台) · [快速开始](#快速开始) · [自定义节奏](#自定义节奏) · [文档](#文档) · [免责声明](#免责声明)

</div>

---

## 它帮你做什么

一个人或小团队做自媒体，真正耗时间的不是"写一条内容"，而是围绕它的七件事：刷热点、筛选题、写多平台版本、做封面配图、排发布时间、点发布后回填链接、盯数据做复盘。

**MediaOps 帮你做前六件，最后"点发布"留给你自己。**

- **不用装 App**：运营和审题都在你的在线表格里完成，团队成员打开表格或手机就能看
- **不用买服务器**：一台电脑常驻一个后台程序，没有云服务器、没有公网端口
- **不用 `npm install`**：不依赖任何第三方代码包，拉下来就能跑
- **不藏数据**：表格、素材、统计都在你自己的账号里，随时能导出、手改、加字段
- **不造假数字**：只记录真实读到的指标，没有就留空，不补 0

## 预览

<div align="center">

<img src="docs/assets/preview-dashboard.svg" alt="运营看板示意图" width="100%">

<img src="docs/assets/preview-calendar.svg" alt="发布日历示意图" width="100%">

</div>

> 以上为界面示意图，实际界面以你使用的在线表格为准。

## 核心能力

| 环节 | 你能得到什么 |
|---|---|
| **热点采集** | 微博 / 抖音 / 知乎 / B站 / 百度 / 头条热榜 + RSS 自动入库去重，不用再手动刷 |
| **选题筛选** | AI 先打分，再过 8 道硬规则自动分流：该做的进「已通过」，不该做的直接「已放弃」 |
| **内容生产** | 每条选题自动出母版 + 各平台版本（标题、封面钩子、正文、话题标签），带合规词表与 AI 味检查 |
| **封面配图** | 按内容类型（数字 / 截图 / 冲突 / 情绪 / 场景 / 大字）自动选模板，一套图出齐竖向、横向、方形 |
| **发布排期** | 按账号和平台的每日限额自动排到错峰时间槽；到点先做预演准备，你在表格里把状态改成「去发布」，系统才起浏览器填好表单、停在提交按钮前 |
| **人工发布** | 你核对后自己点发布；系统不做自动点赞、评论、私信，也不碰验证码 |
| **数据回采** | 每天自动回后台读取作品数据：最新指标、D1/D3/D7/D30、粉丝数与当日净增 |
| **复盘与看板** | AI 复盘结论写回作品行；一屏看板看当日 / 近7日 / 近30日表现；每天早上出运营日报 |

## 支持平台

| 平台 | 发布通道 | 指标采集 | 粉丝采集 |
|---|---|---|---|
| 小红书 | 图文 / 视频 / 长文 / 播客 | 支持 | 支持（已验证） |
| 抖音 | 视频 / 图文 | 支持 | 支持（已验证） |
| B站 | 视频 | 支持 | 待实号验证 |
| 视频号 | 视频 | 支持 | 待实号验证 |
| 快手 | 视频 | 自动跳过 | — |

> 平台页面改版后适配器可能需要维护，已知边界见 [docs/platform-capabilities.md](docs/platform-capabilities.md)。

## 快速开始

### 需要什么

| 依赖 | 说明 |
|---|---|
| 一台 macOS 电脑 | 后台常驻、图片处理、Chrome 自动化都在这台电脑上 |
| Node.js ≥ 22.5 | 自带 SQLite，不用 `npm install` |
| Python ≥ 3.10 | 跑内置热点采集器（只用标准库） |
| Google Chrome | 发布与回采复用专用 Profile 的登录态 |
| 在线表格账号 | **内置适配：飞书多维表格**，需要已授权的 `lark-cli`；其它在线表格见 [Roadmap](#边界与-roadmap) |

### 五步启动

```bash
git clone <your-repo-url> MediaOps
cd MediaOps

# 1) 生成两份本机配置（config/config.json 不入库）
cp config/config.example.json config/config.json
cp config/account-matrix.example.json config/account-matrix.json

# 2) 确认在线表格已授权（飞书走 lark-cli 用户 OAuth，7 天续期）
lark-cli auth status || lark-cli auth login --recommend

# 3) 一键建好 8 张业务表、3 个视图和 1 屏运营看板
npm run feishu:setup
npm run feishu:verify

# 4) 填文本模型与生图模型的 KEY（中文菜单）
npm run config-wizard

# 5) 装成开机自启，并做一次自检
npm run daemon:install
npm run health
```

**第一次打开表格是空的，这是正常的**：之后每天 10:00 / 20:00 采集热点，每小时筛选选题，每 10 分钟自动生产并建发布任务；到点任务在表里显示「待发布」，把要发的状态改成「去发布」，系统就起浏览器把表单填好；你核对后点发布；20:30 自动回采，次日 10:25 生成日报。

> 飞书授权每 7 天到期：`npm run health` 会显示剩余天数，不足 3 天会提醒；到期前执行 `lark-cli auth login --recommend` 续期即可。

## 自定义节奏

后台任务的时间都能改，**不用改代码**，写进 `config/schedules.json` 即可（5 段 cron：分 时 日 月 周，本机时区）。不配置就用默认值。

```bash
npm run schedule                                     # 看所有任务的时间、下次触发
npm run schedule -- --set metrics-check "30 21 * * *"  # 把回采改到每天 21:30
npm run schedule -- --off autoproduce                # 节假日暂停自动生产
npm run schedule -- --reset                          # 全部恢复默认
```

完整的默认时间表和每个任务做什么，见 [docs/operations.md](docs/operations.md#默认时间表)。改完重启后台程序生效。

## 文档

| 文档 | 内容 |
|---|---|
| [docs/小白使用手册.md](docs/小白使用手册.md) | 日常操作：看什么、点什么 |
| [docs/发布操作清单.md](docs/发布操作清单.md) | 人工发布步骤 |
| [docs/feishu-quickstart.md](docs/feishu-quickstart.md) | 飞书建表与授权 |
| [docs/architecture.md](docs/architecture.md) | 架构、数据模型、技术栈、取舍 |
| [docs/operations.md](docs/operations.md) | 定时表、运维、备份、排障 |
| [docs/worker.md](docs/worker.md) | 后台程序机制、命令、扩展开发 |
| [CONTRIBUTING.md](CONTRIBUTING.md) | 本地开发与测试 |

## 边界与 Roadmap

**当前边界**

- 仅支持 macOS 电脑；在线表格的**内置适配是飞书多维表格**（经 `lark-cli`）
- B站 / 视频号粉丝采集已内置代码但待真实账号验证；快手不采集指标
- 平台改版可能导致采集或填表失效，需要更新适配器
- 不提供云端多租户、Web 后台或 SaaS 服务

**Roadmap**

- 表格适配层：把表格读写抽成统一接口，除飞书外接入腾讯文档智能表、钉钉、Notion 等
- 系统适配层：支持 Windows / Linux 开机自启与图片处理，不再绑定 macOS

## 免责声明

本项目是**非官方开源辅助工具**，与飞书及任何内容平台无隶属或合作关系。自动化操作存在账号风控、限流、封号、平台改版等风险；AI 生成内容可能有误，发布前必须由人工核对合规与事实。使用即表示你已阅读并同意 [DISCLAIMER.md](DISCLAIMER.md)。

## 参与贡献

欢迎 Issue / PR，提交前请阅读 [CONTRIBUTING.md](CONTRIBUTING.md)。安全问题请按 [SECURITY.md](SECURITY.md) 私下反馈。

## 致谢

- [Easel](https://github.com/ZJU-REAL/Easel)：热点采集、账号画像、选题策划与 AI 内容生产的设计启发
- [麦田 Maitian](https://github.com/CzzzzzzJ/mdldm-maitian)：发布调度、防重、人工确认与数据采集的工程实践参考
- [TrendRadar](https://github.com/sansan0/TrendRadar)：热榜聚合与配置组织方式

## 许可证

[MIT](LICENSE) © MediaOps contributors
