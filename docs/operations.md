# 日常运营操作手册（P4-P6）

本文覆盖热点采集、内容发布、数据回采复盘三条业务链路的命令行用法。
所有业务数据在飞书 Base，本地只做执行；命令均零 npm 依赖（Node 18+ / Python 3）。

## 飞书中文化约定

飞书表格**全中文**：8 张业务表名 + 1 个使用手册文档块、136 个字段名、所有字段值（平台=小红书、周期=第1天、
模型=NVIDIA NIM、提示词=第1版…）。

**代码里继续用英文 key**（`r.publish_id`、`list('publish_records')`）——两层映射自动转换，代码无需关心：

- `adapters/feishu/field-cn.mjs`：字段名/表名映射（表名 `发布记录` ↔ `publish_records`，
  字段 `发布编号` ↔ `publish_id`）。`records.mjs` 在读写边界自动转：
  读时中文→英文、写时英文→中文、filter/sort 的字段名也转（**值不转**）。
- `adapters/feishu/labels.mjs`：字段值映射（平台 `小红书` ↔ `xhs`、周期 `第1天` ↔ `D1`…）。
  服务层写入用 `xxxCN()`，读取用 `xxxKey()`（发布/采集依赖 key 找平台）。

**新增字段时**：在 `field-cn.mjs` 的 EXACT 里加映射，再改飞书表字段（保留旧字段或迁移数据）。
`schema.mjs` 仍是表结构唯一真相源，字段名用英文，中文名在映射层维护。

## 一、热点采集（P4）

```bash
npm run trend:list                          # 列出启用的采集源
node scripts/trend-collect.mjs --source demo   # 采单个源
npm run trend:collect                       # 采全部源（含内置 6 平台）
node scripts/trend-collect.mjs --summary    # 采集后补 AI 摘要
```

- 内置 6 平台（weibo/douyin/zhihu/bilibili/baidu/toutiao）复用 `adapters/trend_collector`，走公开接口；
  上游不可达时单源 10s 超时快速失败，不影响其它源。
- 本地调试若上游不可达：`MEDIAOPS_SKIP_BUILTIN=1 npm run trend:collect` 只采自定义源。
- 自定义源在 `config/trend-sources.json`（从 example 复制），统一走 v1 JSON 协议。
- 写入按 `dedup_key` 幂等，重复采集只更新不重复建记录。

## 二、选题与内容生产（P3）

选题由**人在飞书「选题库」填写并决策**（topic_id / topic_title / account_id / status），
这是刻意设计——不让 AI 自动批量定选题。

```bash
npm run content -- --list                       # 看选题库
MEDIAOPS_AI_MOCK=1 npm run content -- --all <topic_id> --mock   # mock 跑通（不花额度）
npm run content -- --all <topic_id> xhs,douyin   # 真生成：母版 + 指定平台版本
npm run content -- --master <topic_id>          # 只生成母版
npm run content -- --platform <master_id> xhs   # 母版 → 单平台版本
```

- 内容按 `topic_id` + `platform` 幂等，重复跑不会重复建记录。
- 无 KEY 时设 `MEDIAOPS_AI_MOCK=1`，跑链路验证；真实生成需先配好 AI KEY。

## 三、内容发布（P5）

> 国内平台**不自动点最终发布按钮**，必须人工确认。真实准备（起浏览器、填表单、停在提交前）依赖专用 Chrome（原生 CDP，无需任何扩展）。

**表驱动方式（默认）**：在飞书「发布日历」把任务状态改成 **`去发布`**，Worker 的 `dispatch`（每 15 分钟）看到后真实执行一条：
启动专用 Chrome → 打开平台创作页 → 填好标题/正文/配图/封面 → **停在「发布」按钮前**；
结果写 `publish_records`（`等待人工确认`），日历留在 `去发布`（防重，不会重复起浏览器）。
你在浏览器里核对后手动点「发布」，之后 `metrics-service` 回读链接成功会把日历推成 `已完成`。
执行失败会把日历推 `失败` 并在发布记录写原因；修好后把状态改回 `去发布` 会重试。

```bash
node scripts/publish.mjs --list                     # 列出待发布任务
node scripts/publish.mjs --dry-run <task_id>        # dry-run：只编排不碰 Chrome
node scripts/publish.mjs --due --dry-run            # 所有到期任务预演
node scripts/publish.mjs <task_id>                  # CLI 手动触发真实准备（同样停在提交前）
```

- 发布编排走 `services/publisher`（原生 CDP 底座；`publish.json` 由 publish-service 直接生成，校验规格同一份 `core/project.mjs`）。
- 不依赖任何浏览器扩展；工程目录在 `local/publish/<task_id>/`。
- worker 的 `dispatch` job（每 15 分钟，内含 `publish-check`）对到期的「待发布」只做 dry-run 准备（不碰 Chrome）；
  **只有**人在表格里把状态改成「去发布」才真实执行，且一次只处理一条（其余下一轮），失败推「失败」防止反复弹浏览器。
- 真实执行一律按「立即发布」填表（`publish.json` 不写定时），人点按钮就是现在发；不会因排期过期导致校验失败。
- 一次只处理一条「去发布」（多条排队下一轮），且受 worker 单任务超时（`lock_timeout_seconds`，默认 600 秒）约束：
  上传/转码超过 10 分钟会被超时打断，但 `publish_records` 会停在「准备中」，45 分钟宽限期内不会重复弹浏览器；
  Chrome 里已填好的页面不会被关，可直接接着点发布。

## 四、数据回采与复盘（P6）

```bash
npm run metrics -- --list                          # 列出已发布记录
npm run metrics -- --collect                       # 真实采集（依赖专用 Chrome）
npm run metrics:mock                               # mock 采集，无 Chrome 跑通链路
node scripts/metrics.mjs --collect --dry-run       # 只打印写入内容
node scripts/metrics.mjs --collect-id <publish_id>  # 采单条
node scripts/metrics.mjs --manual <publish_id> --views 1000 --likes 50   # 人工补录
node scripts/metrics.mjs --review <publish_id> D7   # 生成最新 D7 复盘（写回发布记录）
node scripts/metrics.mjs --ensure-reviews           # 给到期作品更新最新复盘结论
```

- 真实采集由 `services/publisher/metrics.mjs` 的原生采集器完成（无头 Chrome 只读创作者后台）：最新指标 + D1/D3/D7/D30 节点 + 最新复盘直接写 `publish_records`；当日增量按账号×平台汇总写 `content_metrics`（`metric_id = d_账号_平台_日期`，幂等累加）。
- 复盘走 AI Gateway（`review_analysis` 任务），可用 `MEDIAOPS_AI_MOCK=1` 不花额度验证。
- 所有数据标注 `data_source`（官方API/浏览器读取/人工补录）与 `data_quality`，不伪造指标。

## 五、Worker 常驻

```bash
npm start                                  # 常驻运行
node worker/runtime/main.mjs --once --force  # 单轮全 job（测试用）
npm run daemon:install                     # 装机自启（macOS launchd）
```

单实例锁在 `local/worker.lock`，队列在 `local/queue.db`；进程被强杀后先删锁再跑。

### 默认时间表

注册表在 `worker/jobs/index.mjs`，共 8 个 job（由最初 11 个合并而来，行为不变）：

| job | 默认 cron | 做什么 |
|---|---|---|
| `health-check` | `17 * * * *` | 授权/表连通/队列清理 |
| `dispatch` | `*/15 * * * *` | 扫日历、逾期提醒、放弃反推 + 准备到期发布工程 + 执行表格里标「去发布」的任务（起浏览器填好停在提交前）（原 `scan-calendar` + `publish-check`） |
| `collect-trends` | `0 10,20 * * *` | 热点采集 |
| `topics` | `0 * * * *` | 热点 AI 评估 → 8 道闸门自动分流（原 `topic-plan` + `topic-review`） |
| `autoproduce` | `*/10 * * * *` | 生产内容/配图/建日历任务 |
| `metrics-check` | `30 20 * * *` | 回采 + 节点 + 日汇总 + 最新复盘 |
| `daily-report` | `25 10 * * *` | 运营日报 |
| `maintenance` | `30 3 * * 0` | 热点归档 → 数据保留 + 日汇总按月压缩（原 `trend-archive` + `data-retention`） |

改时间不用改代码：`npm run schedule -- --set <job> "<分 时 日 月 周>"`，`--off <job>` 停用，`--reset` 恢复默认；写进 `config/schedules.json`，改完重启 Worker 生效。非法 cron 会被拒绝/回退默认并告警。

## 六、P8 增强命令

```bash
npm run topic -- --evaluate                # AI 七维打分选题（待人工决策）
npm run topic -- --matrix                  # 内容矩阵
npm run topic -- --competitors             # 竞品规律+内容缺口
npm run topic -- --check-dup               # 选题撞车检测（精确+语义）
npm run card -- <content_id> --theme warm  # SVG 图文卡片（1080x1440）
npm run daily-report                       # 生成运营日报（昨日成果+今日待办+选题建议）
```

（P8 增强清单已并入本文，原文档已删）

## 七、全链路 mock 自检（不花额度、不碰 Chrome）

```bash
export MEDIAOPS_AI_MOCK=1
export MEDIAOPS_SKIP_BUILTIN=1
npm run ai:ping                            # AI 链路
npm run trend:collect                      # 采集（demo 源）
node scripts/publish.mjs --dry-run <task>  # 发布编排
npm run metrics:mock                       # 数据回采
node scripts/metrics.mjs --review <id> D1  # 复盘
```
