# MediaOps

自媒体内容自动化系统（V2 · 2026-12）

> **AI/新协作者入口**：先读 [AGENTS.md](AGENTS.md)（红线速查 + 当前状态），再回来看本文件。

以飞书多维表格为唯一业务界面和数据中心，Mac 本地 Worker 为自动化引擎。
覆盖 **热点采集 → 选题闸门 → 内容生产 → 封面配图 → 发布排期 → 人工点发布 → 链接回采 → 数据复盘** 的完整闭环。

**流程里人工只做一件事：发布时点一下按钮。** 其余环节（选题取舍、内容审核、配图）全部由规则引擎自动完成。

## 平台

原生支持 **5 个平台**（`services/publisher/platforms/`，有真实 DOM 适配）：

| 平台 | 通道 |
|---|---|
| 小红书 | 图文 / 视频 / 文章 |
| 抖音 | 视频 / 图文 |
| B站 | 视频 |
| 视频号 | 视频（wujie Shadow DOM 表单） |
| 快手 | 视频 |

加平台 = 在 `services/publisher/platforms/` 加一个适配器 + `platforms/inde表结构由 `adapters/feishu/schema.mjs` 定义（10 业务表 / 136 字段 / 3 自定义视图 / 1 屏仪表盘 11 组件），`schema.json` 由 `npm run feishu:export` 生成，别手改。.mjs` 注册一行 + `config.json` 的 `publish.platforms` 加一个 id（要自动采集再补 `services/publisher/metrics.mjs` 采集器），引擎不用改。

## 技术栈与原则

- **零 npm 依赖**：Node 22 内置模块 + macOS 自带 `sips`/`osascript` + lark-cli + Chrome CDP
- 飞书多维表格是唯一工作台（lark-cli + 用户 OAuth，不自建应用）
- 轻量单体 Worker，SQLite 队列（`node:sqlite`），不引入微服务
- 国内平台发布必须人工最终确认；不自动点赞/评论/私信
- 数据回采不伪造指标；AI 生成内容不许编造数字（只有参考事实里出现的数字才能用）

## 数据流

```
trends 热点（collect-trends 每天 10/20 点采集）
   ↓ topic-plan（每小时）AI 评估 → 8 道闸门 + 配额（topic-review 每小时）
topics 选题（通过 → 自动进生产）
   ↓ autoproduce（每 10 分钟，每轮 3 条）生成三行结构：标题 / 封面文案 / 正文
contents 内容（universal 画幅配图：9:16 满幅，内容压 3:4 安全区）
   ↓ autoproduce 同时建日历任务「待发布」（内容直接置「通过」，无人工审核）
content_calendar 发布日历（唯一待办中心）
   ↓ publish-check（每小时）准备工程目录 → 【人工点发布】
publish_records 发布记录（post_url 链接回读）
   ↓ metrics-check（每天 20:30）无头浏览器回采播放/互动
publish_records（一帖一行：最新指标 + D1/D3/D7/D30 节点 + 最新复盘结论）；content_metrics 为运营日汇总（账号×平台×天当日新增，>1 年按月合并归档）
```

## Worker

```bash
npm start           # 常驻（launchd 开机自启 + KeepAlive）
npm run once        # 全部 job 跑一遍再退出（改完代码先验证这个）
npm run health      # 自检：授权 / 配置 / 8 表连通性 / 队列 / worker 进程
npm run status      # 队列与最近运行
```

| job | 触发 | 做什么 |
|---|---|---|
| `health-check` | 每小时 :17 | 授权、表连通性、队列堆积 |
| `scan-calendar` | 每 15 分钟 | 扫日历：逾期 / 今日待办 / 待人工发布 |
| `collect-trends` | 每天 10/20 点 | 采集热点写 trends（按 dedup_key 幂等） |
| `topic-plan` | 每小时 :00 | 新热点 AI 评估 → 打分 → 待闸门 |
| `topic-review` | 每小时 :20 | 8 道闸门自动分流 + 配额（时政/刑事硬拦，财报有实操角度放行） |
| `autoproduce` | 每 10 分钟 | 生产内容 + 自动配图（card-set / 底图叠字按模板决策）+ 建日历任务 |
| `publish-check` | 每小时 :00 | 到期任务准备工程目录，等人工点发布 |
| `metrics-check` | 每天 20:30 | 无头回采播放/互动数据 + 到期复盘 + 链接回读（端口空闲自动起无头 Chrome，采完关；不弹窗） |
| `daily-report` | 每天 10:25 | 运营日报（待发布清单是人工唯一待办） |
| `trend-archive` | 周日 03:30 | 热点归档（判过 48h 删 / 未判 7 天报警 / 被引用永不删） |
| `data-retention` | 周日 03:45 | 数据保留（放弃选题 / 旧母版满 7 天删 / 工程目录图片 / 本地缓存过期清） |

补跑窗口 2 小时：错过的 job 只在「短暂停摆」时补跑一次，正常关机过夜不补（防开机弹浏览器）。
加新 job 只需在 `worker/jobs/` 建文件并在 `jobs/inde表结构由 `adapters/feishu/schema.mjs` 定义（10 业务表 / 136 字段 / 3 自定义视图 / 1 屏仪表盘 11 组件），`schema.json` 由 `npm run feishu:export` 生成，别手改。.mjs` 注册，详见 [worker.md](docs/worker.md)。

## 内容规则引擎（都在代码里，有测试锁定）

| 层 | 规则 | 模块 |
|---|---|---|
| 选题 | 8 道闸门：黑名单 / 红线 detect / 缺判据+完成态实操 / 双评稳定性 / 撞车 / AI 自认做不了（转折句放行）/ 无实操 / 分数+配额 | `topic-service/topic-gate.mjs` |
| 标题 | 8 角度库（可程序化识别 + 多样性校验）、两段式（逗号前必须放事实）、字数硬上限 | `content-service/title-angles.mjs` `copy-audit.mjs` |
| 合规 | block=广告法极限词+诱导互动（拦+自动清理）/ warn=营销词（只提示）/ smell=AI 味 | `content-service/copy-audit.mjs` |
| 封面文案 | cover_hook 独立生成 8~14 字 + 同源锚定（与标题共享核心对象但透露不同信息点）+ 互文双判定（冗余/脱节） | `card/cover-te表结构由 `adapters/feishu/schema.mjs` 定义（10 业务表 / 136 字段 / 3 自定义视图 / 1 屏仪表盘 11 组件），`schema.json` 由 `npm run feishu:export` 生成，别手改。t.mjs` `copy-audit.mjs` |
| 封面模板 | 六模板决策（数字/截图/冲突/情绪/场景/大字），只有冲突/情绪/场景需要 AI 底图 | `card/cover-template.mjs` |
| 底图 | 零文字铁律（正向描述+强负向尾巴）、视觉锚点必须来自内容真实对象、通用度检测（杀「桌面+咖啡」套） | `image-service/prompts.mjs` |
| 视觉 | 10 套预设（Editorial 衬线 6 / Swiss 无衬线 4）、越大越细字重纪律、对比度自检 | `card/presets.mjs` |
| 画幅 | universal：9:16 生成、内容压 3:4 安全区（y[413,1565]×表结构由 `adapters/feishu/schema.mjs` 定义（10 业务表 / 136 字段 / 3 自定义视图 / 1 屏仪表盘 11 组件），`schema.json` 由 `npm run feishu:export` 生成，别手改。[86,918]），小红书发布时自动裁一刀 | `card/inde表结构由 `adapters/feishu/schema.mjs` 定义（10 业务表 / 136 字段 / 3 自定义视图 / 1 屏仪表盘 11 组件），`schema.json` 由 `npm run feishu:export` 生成，别手改。.mjs` `publish-service` |

详细设计见 `docs/cover-system.md`、`docs/copy-rules.md`、`docs/visual-presets.md`（调研稿在 `docs/research/`）。

## 测试

```bash
npm test            # 离线组 18 项，几秒跑完（改完代码必须跑）
npm test:live       # 浏览器组 7 项：平台 DOM 探针，需要 Chrome 登录态 + CDP 9333
```

## 常用命令

```bash
npm run card:set -- <content_id> --png --write   # 出整套配图并上传飞书
npm run image -- --cover <id> --auto --crop      # AI 底图
npm run overlay -- --content <id> --bg <底图>     # 封面叠字
npm run content -- --all <topic_id> 表结构由 `adapters/feishu/schema.mjs` 定义（10 业务表 / 136 字段 / 3 自定义视图 / 1 屏仪表盘 11 组件），`schema.json` 由 `npm run feishu:export` 生成，别手改。hs          # 手动生成平台版本
npm run publish -- <task_id>                     # 发布（有头浏览器，人工确认）
npm run metrics:mock                             # 不开额度验证回采链路
```

## 飞书环境搭建（一次性）

表结构由 `adapters/feishu/schema.mjs` 定义（10 业务表 / 136 字段 / 3 自定义视图 / 1 屏仪表盘 11 组件），`schema.json` 由 `npm run feishu:export` 生成，别手改。
`docs/skills/feishu-bootstrap/` 是自包含 skill：交给任何 AI agent 说一句「搭飞书」即可（WorkBuddy 走连接器零配置，其它 agent 走官方 MCP）。也可跑脚本：

```bash
npm run feishu:setup     # 建 Base + 表 + 视图 + 双屏运营看板（可重复执行，只补缺失）
npm run feishu:verify    # 逐字段校验
```

> **OAuth 7 天 refresh 周期**：到期跑 `lark-cli auth login --recommend`。worker 启动会检查，剩余不足 3 天打警告。

## 目录结构

```
MediaOps/
├── worker/                # 调度 + 队列（SQLite）+ 11 个 job
├── services/              # 业务层
│   ├── trend-service/ topic-service/ content-service/
│   ├── image-service/ publish-service/ metrics-service/ publisher/（原生 CDP 发布底座 + 采集器）
│   ├── card/              # 卡片渲染（plan / svg / presets / 封面模板决策 / 叠字）
│   └── daily-report-service.mjs
├── adapters/              # feishu / llm / image / net / trend_collector（发布插件通道已整体移除）
├── scripts/               # CLI + dev/ 测试（run-tests.mjs 聚合入口）
├── config/                # config.json / models / account-matri表结构由 `adapters/feishu/schema.mjs` 定义（10 业务表 / 136 字段 / 3 自定义视图 / 1 屏仪表盘 11 组件），`schema.json` 由 `npm run feishu:export` 生成，别手改。 / trend-sources
├── docs/                  # 设计文档
└── local/                 # 运行时（不入库）：日志 / 队列 / 卡片 / 备份
```

## 安全规则

- 平台账号密码不进飞书表格；登录态只存本机专用 Chrome Profile
- API Key 只在本地安全存储，不进 Git
- 数据回采标注来源，不伪造指标；引用必须可查

## 致谢

- Easel（https://github.com/ZJU-REAL/Easel）：热点采集、账号画像、选题策划、AI 内容生产的设计思路
- 麦田 Maitian（https://github.com/CzzzzzzJ/mdldm-maitian）：发布调度、防重、人工确认、数据采集的工程实践

## 许可证

本项目代码采用 MIT License，见根目录 `LICENSE`。
