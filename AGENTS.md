# AGENTS.md — AI 接手手册

**任何 AI（Claude Code / Cursor / Codex / WorkBuddy / 其他）接手本项目，先读完这一页。**
最后更新：2026-12-21。历史决策依据在 `docs/`，架构总览在 `docs/architecture.md`，`README.md` 只面向使用者。
代码仓库：`/Users/lzh/MediaOps`（`main` 分支，origin `l2h1zhx/MediaOps`）。本页 + 仓库内文件就是全部交接材料，不依赖任何聊天记录。

## 接手前置：环境与本机状态（代码在仓库里，这些不在）

以下都是**运行依赖**，不在 git 里；新机器或授权过期时按这里恢复，别猜：

1. **Node >= 22.5.0**（用到 `node:sqlite`）；零 npm 依赖，不用 `npm install`。
2. **飞书 CLI**：`~/.workbuddy/binaries/node/cli-connector-packages/bin/lark-cli`（env `LARK_CLI` / `MEDIAOPS_LARK_CLI` 可覆盖）。用用户身份 OAuth（凭据由 CLI 存在 macOS Keychain，DPoP）；查状态 `lark-cli auth status`，续期 `lark-cli auth login --recommend`。Worker 所有飞书读写都经它，不自建应用。
3. **本机配置（gitignore，换机器必须重建）**：
   - `config/config.json` —— 真实 `feishu.base_app_token` / 8 个 `table_id` / `guide_block_doc_token` / `assets_folder_token`；模板 `config/config.example.json`，建表 `npm run feishu:setup`，校验 `npm run feishu:verify`，改完导出 `npm run feishu:export`。
   - `config/account-matrix.json`（真实账号编号，模板 `*-example.json`）、`config/schedules.json`（自定义 cron，模板同上）。
   - AI KEY 走环境变量（`config.models.*.api_key_env`，默认 `MEDIAOPS_TEXT_API_KEY` / `MEDIAOPS_IMAGE_API_KEY`）；无 KEY 用 `MEDIAOPS_AI_MOCK=1` 跑通链路。
   - `local/` 全部是运行产物（队列 `queue.db`、日志、Chrome profile、工程目录、备份），**不是代码**，删了不影响源码，但会丢队列历史/登录态/草稿。
4. **Worker 托管**：macOS launchd label `com.mediaops.worker`，plist `~/Library/LaunchAgents/com.mediaops.worker.plist`，日志 `local/logs/launchd.out.log` / `launchd.err.log`。装机 `npm run daemon:install`；重启 `launchctl kickstart -k gui/$(id -u)/com.mediaops.worker`；查状态 `npm run status` / `npm run alive` / `npm run daemon:status`；队列 `npm run dead` / `npm run retry`。
5. **Chrome**：专用 profile `local/chrome-profile`，CDP 端口 9333；有头=发布（人工点按钮），无头=采集（自动关）。端口被占时复用、绝不关用户的浏览器。
6. **接手第一步自检**（删聊天/换机器后跑）：`npm test` → `npm run health` → `npm run feishu:verify` → 看 `local/logs/launchd.out.log` 最后 20 行。四项全绿再动代码。

## 版本号规则（内部，不写入 README/About）

- 正式发布前，版本号恒为 `0.1.0`（`package.json`）。
- 用户确认可发布后，大版本按 `V0.X.0` 更迭（如 0.2.0），小版本在末位递增（如 0.1.1）。

## 项目一句话

自媒体内容自动化系统：热点采集 → 选题闸门 → 内容生产 → 封面配图 → 排期 → **人工点发布** → 链接回读 → 数据回采 → 复盘。飞书多维表格是唯一数据中心，本地 Worker 是引擎。**流程里人工只做一件事：点发布。**

## 最高频红线（踩过坑的，别再踩）

1. **AI 底图零文字**：必须「正向描述 + 强负向尾巴 + 显式禁止空白占位区」，service 层统一补。弱否定无效（「不要出现文字」单独出现挡不住）。
2. **发布「假成功」**：`setFileInputFiles` 静默忽略不存在的路径；判据选错元素恒真/恒假。报「找不到 X」先 dump 真实 DOM，别猜。
3. **绝不 `toISOString()`** 做页面时间；标识符落盘前必 grep 垃圾串。
4. **浏览器两种**：发布=有头（人工点按钮），回采/采集=**无头**（`cdp.ensureChrome({headless})`，采完 `shutdownChrome()`）。采集前查 9333：空闲才启无头、采完关；被占复用不关。**绝不允许后台路径开有头浏览器**（开机弹 Chrome 就是这个事故）—— 唯一例外是「去发布」：它是人在表格里点的明确指令（只处理一条、`goTask` 先查端口上不是无头实例才起有头、失败就推「失败」绝不反复弹）。
5. **飞书英文字段名坑**：新建英文字段（如 `cover_template`）必须在 `adapters/feishu/field-cn.mjs` 的 EXACT 表里**中英同名**映射，否则写入报 not_found 800030201。已踩三次。
6. **飞书 list 有缓存快照**：刚写完立刻 list 可能读到旧数据，验证读写要拉新。
7. **规则类代码必须用真实数据实测**：正则误判（单字「别」「从…到」）只看代码看不出来，跑真实样例才暴露。误判案例固化进测试。
8. **补跑窗口 2 小时**：错过的 job 只补一次，正常关机过夜不补（防开机弹浏览器）。
9. **`local/` 里的东西不算代码**：`local/` 整个在 `.gitignore`，任何「业务依赖」放进去都等于换机器就静默失效（踩过：洗水印工具放在 `local/tools/`，`existsSync` 为 false 时不报错直接跳过）。工具要放 `services/` 或 `tools/` 入库。
10. **每日发布上限是「建任务时」的闸门，不是「已排任务」的闸门**：`MEDIAOPS_DAILY_PUBLISH` 只拦新建，存量积压要用 `scripts/reschedule-calendar.mjs` 重排。

## 常用命令

```bash
npm test                # 离线测试 18 项，改完代码必须跑（几秒）
npm test:live           # 浏览器组 9 项（需 Chrome 登录态 + CDP 9333）
npm run once            # 全部 job 跑一遍再退出（改完 worker 代码先验证）
npm run health          # 自检（授权/表/队列）
npm run feishu:verify   # 校验 8 表结构 + 视图 + 仪表盘
npm run status          # Worker 队列状态；npm run dead / retry 看与重跑死任务
npm run card:set -- <id> --png --write    # 出整套配图
npm run publish -- <task_id>              # CLI 手动真实准备（默认方式是飞书里改状态为「去发布」）
```

## 架构速查（详见 docs/architecture.md）

- **8 个 job** 在 `worker/jobs/index.mjs` 注册（dispatch / topics / maintenance 为合并聚合 job）；调度器补跑窗口 2h
- **发布底座只有一套**：`services/publisher`（原生 CDP，无插件通道、无 driver 分派）；采集器在 `services/publisher/metrics.mjs`，平台开关在 `config.publish.disabled`
- **状态机（已简化）**：topics.status（待拍板 → AI 审核 → 已通过/已放弃 → 创作中 → 已完成；decision 列与 topic-sync 已删）→ contents.review_status（autoproduce 直写「通过」）→ calendar.status（待发布 → 去发布 → 已完成/放弃/失败；**去发布 = 表驱动的发布开关**：人把状态改成它，dispatch 才真实执行 goTask 起有头 Chrome 填表停在提交前，程序不点发布按钮；失败推「失败」，等待确认留在「去发布」靠防重防重复起浏览器）
- **链接回读已接线**：metrics-check → collectAll 内 `_syncStaleLinks`（过 30 分钟没 post_url 自动无头回读）→ 回读成功当天即采数据
- **每日上限**：`MEDIAOPS_DAILY_PUBLISH`（默认 3）节流建任务；排期槽 20:00/20:15/20:30…
- **封面三层 cascade**：正则强信号直接判 → statement 兜底=灰区 → AI 批量仲裁只升不降 fail-open（`cover_template` 字段）
- **视觉**：10 套预设（`card/presets.mjs`）、SVG 直出（刻意不用 HTML+Chrome，见 docs/cover-system.md）

## 文档索引

| 文档 | 内容 |
|---|---|
| README.md | 面向用户：定位、核心能力、平台、快速开始、文档入口（架构/数据模型/定时表已下沉到 docs/） |
| docs/cover-system.md | 封面系统（模板决策/色块版式/通用画布） |
| docs/copy-rules.md | 文案规则（禁用词三级/AI 味/两段式） |
| docs/visual-presets.md | 10 套视觉预设 |
| docs/worker.md | worker 机制与 job 开发 |
| docs/feishu-setup-guide.md | 飞书表结构 |
| docs/发布操作清单.md | 人工发布步骤 |
| docs/research/ | 调研稿归档（对标结论在 content-rules-benchmark） |

## 当前状态快照（2026-12-21）

- 测试 18/18 离线 + 9 项浏览器组；worker 8 job 全绿；飞书 8 表 / 136 字段 / 3 自定义视图（+8 默认表格）/ 1 屏仪表盘「运营看板」11 组件（verify 全绿）
- 代码全部已提交并推送（`main` = `origin/main`），GitHub Actions CI success；本地 launchd Worker running（`com.mediaops.worker`）
- 发布状态机：`待发布 → 去发布 → 已完成 / 放弃 / 失败`（5 状态；`去发布` 已同步到线上表选项）
- 待观察：灰区仲裁真实触发效果（等新热点进生产）；互文校验 60% 阈值待样本校准
- **硬时间点**：飞书 user token `expiresAt=2026-12-21 16:00 +08:00`、`refreshExpiresAt=2026-12-28 14:00 +08:00`（`lark-cli auth status` 查）；过期跑 `lark-cli auth login --recommend`
- **业务未闭环**：代码链路齐；线上 topics 当前 13 条全为终态（已完成 5 / 已放弃 8），**无待拍板 / 待决策**（选题全自动分流已生效，人不用审）；账号登录态/KEY 属本机资源；新热点进来才会验证灰区仲裁与互文阈值
- **状态值口径**：飞书 topics.status 只有 `待拍板 / 待确认 / 已通过 / 已放弃 / 创作中 / 已完成`，**没有「待决策」这个选项** —— 代码注释/历史文档里出现的「待决策」是旧称（= 待拍板），不是运行时状态；别去表里找它

## 最近变更（倒序，每条一行）

- **12-21 冗余清理**：删 5 个模块里 9 个从未调用的 import（publish-service 的 get/create/encNumber/fmtDate、daily-report-service 的 F/where/encSelect/encDatetime/create/update、metrics-service 的 periodKey、daily-report job 的 updateTextBlock、go-publish 测试的 path）+ 已完成待办；版本号保持 0.1.0，18/18 测试与 CI 全绿（commit `62b08e8`）

- **12-18 「去发布」表驱动发布**：日历加第 5 状态「去发布」（`CALENDAR_STATUS` + 线上字段 `+field-update` 加 Green 选项）；`publish-service` 新增 `findGoTasks()` / `goTask()`（准备中占位 + `INFLIGHT_MIN=45` 宽限期防重、无头占用时 `deferred`、失败推日历「失败」、`realSchedule()` 真实执行一律立即发布）；`publish-check` 每轮只真实执行最早一条「去发布」；`metrics-service._syncStaleLinks` 的 PENDING 加去发布；日报 / metrics-check / autoproduce / reschedule-calendar 口径同步；guide-content（飞书手册重生成）、docs（feishu-schema/setup-guide/architecture/operations/worker/小白使用手册/发布操作清单）、preview-calendar.svg、schema.json 同步；新增离线测试 `test-go-publish`（18 项）

- **12-16 job 精简 11→8 + 版本号统一 v0.1.0 + README 加轻量对比**：新增聚合 job `dispatch`（scan-calendar + publish-check，`*/15 * * * *`）/ `topics`（topic-plan + topic-review，`0 * * * *`，评估完立刻分流）/ `maintenance`（trend-archive + data-retention，`30 3 * * 0` 顺序执行）；`worker/jobs/index.mjs` 注册表 11→8，子 job 文件保留作为可 import 模块；`config/schedules.example.json` 同步 8 个 job；`package.json` 1.0.0→0.1.0；README/docs 同步 8 job 与 v0.1.0，README 新增「为什么轻量」对比表；文档/脚本中旧 job 名示例改为新 job 名

- **12-16 自定义定时 + 免责声明 + README 开源化重写**：新增 config/schedules.example.json + config/schedules.json（gitignore）+ `npm run schedule`（--set/--off/--reset/--init，非法 cron 回退告警）；main 启动时 applyJobSchedule；wizard 菜单 4 改实际值；新增 DISCLAIMER.md（README/使用手册/小白手册同步）；新增 docs/assets/banner.svg；README 按热门开源项目风格重写（banner+徽章+目录+mermaid+快速开始+自定义定时+数据模型+文档）；测试 17 组（新增 test-schedule-config）；GitHub MCP 本轮工具未暴露/调用 isError，待重连

- **12-16 上线前清理与开源整理**：备份后清空飞书业务表（trends 321/topics 55/contents 50/calendar 19/publish_records 2/content_metrics 6）与本地运行时/旧备份/队列；保留账号（重置粉丝统计+去后缀）与采集配置；测试/脱敏/空库兼容（chain-check 空库跳过）；重写 README，新增 CONTRIBUTING/SECURITY，个人路径/姓名/真实 Base/Table ID 脱敏，package 元数据；离线测试 16 组（2 个实号 links 测试归入 live 组）

- **12-16 终局精简：8 表 + 运营看板单屏**：删 account_metrics/reviews，复盘结论并入发布记录（最新周期/表现总评/下一步动作/复盘时间）+ D1/D3/D7/D30 播放/互动值 8 个里程碑列；content_metrics 改造成「运营日汇总」（账号×平台×天一行，只存当日新增 + 当日/近7日/近30日标记，365 天后按月合并归档）；回采改每天 20:30；看板合为 1 屏「运营看板」11 组件；旧快照/复盘已备份 local/backup/2026-12-16-final/

- **12-16 双屏运营看板 + 快照治理**：新增账号日快照表与粉丝采集（移植历史 4 平台只读 CDP 采集器）；发布记录补 12 个一帖一行的派生字段（标题/播放/点赞/评论/收藏/分享/互动率/互动值/播放增量/R/需关注/内容支柱），作品数据补播放增量；看板拆为「运营盯盘」8 组件 +「复盘汇报」9 组件，状态条/周叙事由 job 写文本块；日快照按 7 天 + D1/D3/D7/D30 + 最近行保留，8–90 天按周、91–365 天按月、>1 年归档 local/backup/metrics-archive（data-retention 每周自动）

- **12-15 运营总览仪表盘回归（极简 1 屏 7 组件）**：删除原 4 屏 13 卡后按「驱动动作」重设计——4 指标卡（待发布任务=日历状态待发布 / 已发布作品=发布记录已发布 / 累计播放量 / 累计点赞数，均走真实中文表名列名+filter/SUM）+ 3 柱状（任务状态分布 / 各平台播放量 / 各平台点赞数）；schema.DASHBOARDS + setup/verify/export 同步（verify 检缺屏/多屏/缺组件/多组件）；清理 39 个历史 dead 队列任务与 1 条测试遗留发布记录 p_t_synckeep（备份 local/backup/2026-12-15-slim2/）

- **12-15 审核精简 2（1+2+3）**：视图 25→10（删 15 个看板/旧标签页，schema VIEWS 只留发布日历，verify 检多余视图，9 张表格视图各裁到 6–9 个关键列）；字段 127→120（删 trends 关键词/摘要、sources 刷新间隔/错误信息、metrics 阅读量/粉丝总数、topics 决策；day1_snapshot 改名 extra_metrics）；**topics decision 合并进 status**（删 topic-sync job，12→11 job）；删 4 屏仪表盘与 dashboard-service/脚本；删 manual-pack 备用通道；health-check 两套合并共用 services/health.mjs；飞书使用手册重写为一页并重生成；侧边栏改为两个文件夹「日常 / 系统表（自动维护）」；说明文档计数同步（9 表/120 字段/1 视图/0 仪表盘）

- **12-15 审核精简（A/B/C）**：删 3 个根目录 .command + scripts/launcher 副本 + watchdog + 一次性脚本 + 旧残留；清 config 死键与 `browser_off` 死分支；**飞书表对齐**：schema 补 `cover_hook/cover_template/visual_preset`、verify 多出字段也算失败；**账号风格库并入账号管理**（删除 account_styles 表，accounts 18 列），删 14 个无代码使用字段 → **9 表 / 127 字段 / 14 视图**；修 buildMatrix 读 content_pillars、chain-check 计数、快手无采集器跳过；`data/`→`scripts/guide-content.mjs`、`config/skills|profiles`→`docs/skills|profiles`；card 6 个分部并成 svg-parts + svg-pages；小白手册重写为 launchd 自启口径
- **12-15 极简收尾 #85-#91**：发布准备加 MAX/PREPARE 上限与超期闸门；日志 14 天 TTL + launchd 日志 2MB 截断；日历状态 14→4 同步飞书；删死分支/死文件；card+template 合并进 card-set；**整体移除 adapters/publisher（24 文件 ~2900 行，含插件通道/make-publish/hub）**——publish.json 改由 publish-service 直接生成，采集器迁到 services/publisher/metrics.mjs，平台开关挪到 config.publish.disabled；修回 cdp.mjs 被误删的 DEFAULT_PROFILE（ensureChrome 之前一调用就 ReferenceError）

- **12-14 空间与清洗收敛**：删 `local/tools/remove-ai-watermarks`（1.1GB 死重）+ `watermarks-remover`（3.7MB，改用自带 `strip-meta.mjs`，输出与 Python 版逐字节一致）；项目 1.1GB→48MB
- **12-14 发布取图修复**：`_resolveCover` 原遇到飞书页面链接直接拒绝 → 改为提取 `/file/<token>` 走 lark-cli 下载。**发布不再依赖本地图片**（实测取到 784638 字节真图）
- **12-14 本地清理接线**：`data-retention` 加 ⑤工程目录图片（保留 publish.json，回读靠它）+ ⑥缓存目录 7 天 TTL；`pruneTmp` 清 `.tmp` 载荷（4949→3 个文件，22MB→912KB），挂在 health-check
- **12-14 日历反向同步**：`scan-calendar` 加「日历放弃 → 选题已放弃」（终止信号双向，「已完成」不反向，防 job 互覆盖）
- **12-14 发布节奏纠偏**：17 条积压全排同一天 → `scripts/reschedule-calendar.mjs` 按账号每天 3 条 + 20:00/20:15/20:30 错峰重排到 12-15~12-20

## 维护约定

**每次实质性改动（修 bug / 加功能 / 改规则）之后**：
1. `npm test` 过了再提交
2. 更新本文件的「当前状态快照」和新增的红线（如果有新坑）
3. commit message 写清「为什么」，不写「改了什么」（diff 自己会说话）
