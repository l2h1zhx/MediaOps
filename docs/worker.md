# MediaOps Worker（P2）

常驻进程，负责所有自动化执行。业务数据在飞书，本地只存队列和日志。

## 它做什么

一个循环，三件事：

```
每 5 秒 tick 一次
├── 调度器：到点的 job → 投进队列表
├── 消费器：从队列抢 1 个任务 → 执行（并发 1）
└── 回收：租约过期的僵死任务重新排队
```

**为什么先入队再执行，而不是直接调 job**：这样重试、锁、幂等、失败记录全部复用一套机制，不用在调度器里再写一遍。

## 命令

| 命令 | 作用 |
|------|------|
| `npm start` | 常驻运行 |
| `npm run once` | 立刻把所有 job 跑一遍然后退出（改完代码先跑这个验证） |
| `npm run dev` | 带 `--watch`，改代码自动重启 |
| `npm run status` | 看锁状态、队列分布、正在执行、最近运行 |
| `npm run health` | 手动自检：授权 / 配置 / 8 表连通性 / 队列 |
| `npm run dead` | 列出 dead 任务 |
| `npm run retry <id>` | 把 dead 任务重新排队 |
| `npm run daemon:install` | 装成 macOS LaunchAgent（开机自启 + 崩溃重启） |
| `npm run daemon:uninstall` | 卸载 |
| `npm run daemon:status` | 看 LaunchAgent 状态 |

控制台还有几个没进 npm scripts 的子命令：

```bash
node scripts/worker-ctl.mjs runs 30        # 最近 30 次运行
node scripts/worker-ctl.mjs jobs           # 已注册的 job 和下次触发时间
node scripts/worker-ctl.mjs enqueue health-check   # 手动投一个任务
node scripts/worker-ctl.mjs drop 12        # 删掉一条队列记录
```

## 自定义定时

用户不改代码即可覆盖任意 job 的 cron：编辑 `config/schedules.json`（模板 `config/schedules.example.json`，已 gitignore）。

```bash
npm run schedule                                      # 查看当前 cron 与下次触发
npm run schedule -- --set metrics-check "30 21 * * *" # 改单个
npm run schedule -- --off topics                      # 停用
npm run schedule -- --reset [job]                     # 恢复默认
```

实现：`worker/scheduler/schedule-config.mjs` 在启动时把覆盖应用到 `jobMap()`；非法 cron 自动回退默认并告警；改完需重启 Worker 生效。

## 队列机制

这些机制都在 `worker/queue/queue.mjs`，改之前先读懂。

### 幂等：task_key 唯一

```js
enqueue({ job: 'dispatch', key: 'dispatch:2026-11-26T04:45:00.000Z' })
```

`task_key` 是 UNIQUE 索引，插重复的会 `ON CONFLICT DO NOTHING`。所以：
- 调度器重复 tick 不会重复入队
- 进程重启不会重跑已跑过的任务
- 时间片用「计划触发时间」而不是「当前时间」，这才幂等

### 抢锁：带条件的 UPDATE

```sql
UPDATE tasks SET status='running', locked_by=?, locked_at=?
WHERE id=? AND status='pending'
```

用 `changes()` 判断有没有抢到，不靠「先 SELECT 再 UPDATE」（那中间有竞态）。

### 失败退避

```
第 1 次失败 → 等 60 秒
第 2 次失败 → 等 120 秒
第 3 次失败 → 到 max_attempts，落 dead
```

退避是 `retry_delay_seconds × 2^(attempts-1)`，上限 1 小时。dead 的任务不会自动重试，要 `npm run retry <id>` 或排查后 `drop`。

### 租约回收

任务执行前写 `locked_at`。如果进程崩溃，任务会一直卡在 `running`。每次 tick 会把 `locked_at` 超过 `lock_timeout_seconds`（默认 600 秒）的任务打回 `pending`。

这是兜底，不是常规路径——正常退出会走 `complete` / `fail`。

## 加一个新 job

1. 在 `worker/jobs/` 下建文件，默认导出：

```js
export default {
  name: 'collect-trends',        // 唯一，也是队列里的 job 字段
  cron: '*/30 * * * *',          // 或者 everySeconds: 1800
  priority: 0,                   // 大的先跑
  maxAttempts: 3,
  async run(ctx) {
    // ctx.payload  入队时带的参数
    // ctx.task     队列行（id / attempts / task_key）
    // ctx.log      child logger，前缀自动带 job 名
    // ctx.feishu   adapters/feishu/records.mjs 的全部方法
    // ctx.queue    队列本身（可以派生子任务）
    // ctx.config   config.json
    return { /* 结果会写进 tasks.result */ };
  },
};
```

2. 加进 `worker/jobs/index.mjs` 的 `JOBS` 数组。

3. `npm run once` 验证，`npm run status` 看结果。

**约定**：
- `run()` 抛错 = 失败，会按退避重试。不想重试就设 `maxAttempts: 1`
- 返回值会被 `JSON.stringify` 写进 `tasks.result`，别放巨大的对象
- 不要在里面 `process.exit()`，会绕过锁清理
- 执行有超时（`lock_timeout_seconds`），长任务要自己分段

## 现有 job

| job | 触发 | 做什么 |
|-----|------|--------|
| `health-check` | 每小时第 17 分 | 授权、8 表可读性、队列堆积、dead 任务 |
| `dispatch` | 每 15 分钟 | 扫发布日历（逾期/今日待办/放弃反推选题）+ 准备到期发布工程 + 执行「去发布」任务（起浏览器填表停在提交前） |
| `collect-trends` | 每天 10:00、20:00 | 热点采集 |
| `topics` | 每小时 | AI 评估新热点 → 8 道闸门自动分流 |
| `autoproduce` | 每 10 分钟 | 生产内容/配图/建发布日历任务 |
| `metrics-check` | 每天 20:30 | 无头回采 + 节点 + 日汇总 + 最新复盘 |
| `daily-report` | 每天 10:25 | 运营日报 |
| `maintenance` | 每周日 03:30 | 热点归档 → 数据保留 + 日汇总按月压缩 |

注册表在 `worker/jobs/index.mjs`。原来的 `scan-calendar`+`publish-check`、`topic-plan`+`topic-review`、`trend-archive`+`data-retention` 合并为 `dispatch` / `topics` / `maintenance` 三个聚合 job，子 job 文件保留为可独立 import 的模块。

## 飞书读写

Worker 不直连 HTTP，全部经 `adapters/feishu/`：

```
adapters/feishu/
├── client.mjs     lark-cli 封装（调用、授权检查、错误诊断、临时文件）
├── records.mjs    业务语义层（list/create/update/upsertByKey + CellValue 编码）
├── schema.mjs     表结构唯一真相源
└── check.mjs      字段级校验（被 verify 脚本用）
```

常用：

```js
import { list, create, update, upsertByKey, F, where } from '../../adapters/feishu/records.mjs';

// 查：按条件
const rows = await list('content_calendar', {
  filter: where(F.eq('status', '待审核')),
  limit: 50,
});

// 查：全量（表小的时候更省事，本地过滤）
const all = await list('topics', { all: true });

// 写：按业务主键 upsert（不会重复插）
await upsertByKey('accounts', 'account_id', {
  account_id: 'acc_xhs_001',
  platform: ['xhs'],
  status: ['启用'],
});
```

**记录返回的是「列式矩阵」不是对象数组**，`records.mjs` 已经转好了。原始形状长这样：

```json
{
  "data": [["acc_xhs_001", ["xhs"], ["启用"]]],
  "fields": ["account_id", "platform", "status"],
  "record_id_list": ["recXXX"]
}
```

## 排查

| 现象 | 查哪里 |
|------|--------|
| 任务一直不跑 | `npm run status` 看是否「未运行」；`npm run daemon:status` 看 launchd |
| 任务卡在 running | `npm run status` 会标「租约已过期」，等下一个 tick 自动回收 |
| 反复失败 | `npm run dead` 看 last_error；修好后 `npm run retry <id>` |
| 飞书报 unauthorized | `lark-cli auth login --recommend`，然后 `npm run health` |
| 日志时间对不上 | 已统一用本地时间；如果看到 UTC 说明代码被改回 `toISOString()` 了 |
| 启动报「已有 Worker 在运行」 | 确认没在跑后删 `local/worker.lock` |

日志位置：

- `local/logs/worker-YYYY-MM-DD.log` —— Worker 结构化日志（按天切）
- `local/logs/launchd.out.log` / `.err.log` —— LaunchAgent 的 stdout/stderr

## LaunchAgent 说明

`npm run daemon:install` 会在 `~/Library/LaunchAgents/com.mediaops.worker.plist` 写一份配置：

- `RunAtLoad` —— 登录即启动
- `KeepAlive.SuccessfulExit=false` —— 非正常退出才重启（正常退出不重启，避免死循环）
- `ThrottleInterval=30` —— 重启节流 30 秒
- `PATH` 里拼了 `lark-cli` 所在目录，保证后台也能找到

node 路径用的是**当前运行脚本的这个 node**（`process.execPath`）。如果换了 node 版本，重新 install 一次。

不想用它，直接 `npm start` 放 tmux 里也能跑。
