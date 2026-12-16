# 飞书数据中心搭建手册（P1 阶段）

本文档是 MediaOps 飞书数据中心的**完整参考手册**。日常搭建只需要看 [feishu-quickstart.md](feishu-quickstart.md)（两步搞定），本文用于查阅表结构、视图与仪表盘设计。

完成后你会得到：

- 一个多维表格 Base「MediaOps 内容运营中心」
- 8 张业务表、136 个字段、3 个自定义视图、1 屏仪表盘「运营看板」11 组件
- 自动填好的 `config/config.json`

---

# 路线说明：为什么优先用连接器，而不是自建应用

P1 最初的设计是「创建企业自建应用 + 开通 API 权限 + 把应用加为 Base 协作者」，那套流程要走 4 步、耗时 10 分钟，而且常在第 4 步（加协作者）卡住。

现在**按环境分流**：

| 环境 | 走哪条 | 成本 |
|------|--------|------|
| WorkBuddy | 飞书连接器（底层 `lark-cli`） | 点一下授权 |
| Claude Code / Cursor / Codex 等 | 飞书官方 MCP（`@larksuiteoapi/lark-mcp`） | 建应用 + 开权限 + 发布版本 |

连接器用**你本人的 OAuth 身份**操作飞书，等价于你在网页上手动点，因此省掉三步：

| 对比项 | 自建应用 + Open API | lark-cli 连接器 |
|--------|---------------------|------------------|
| 建应用 | 要 | 不要 |
| 开权限 | 要（`bitable:app` 等 4 个） | 不要（连接器已含） |
| 加 Base 协作者 | 要，漏了就 FORBIDDEN | 不要 |
| 发布应用版本 | 要 | 不要 |
| 建表命令 | 自己写 HTTP 请求 | `lark-cli base +table-create` |
| 授权有效期 | 长期（App Secret） | 7 天 refresh，需定期刷新 |

代价只有一个：**授权会过期，需要定期刷新**（见文末「授权维护」）。

> **非 WorkBuddy 环境**的完整配置步骤（建应用 → 开权限 → 发布 → 配 MCP → `-t` 工具参数）写在
> [`docs/skills/feishu-bootstrap/SKILL.md`](../skills/feishu-bootstrap/SKILL.md) 的「路线 B」章节，
> 本文只讲连接器这条线。

---

# 第一步：确认连接器授权

两种方式，任选其一。

**方式 A：图形界面**

WorkBuddy 左下角「+」→ 连接器 → 找到**飞书** → 状态应为**已连接 / 确认链接**。

**方式 B：终端验证（推荐）**

```bash
lark-cli auth status
```

期望输出（关键字段）：

```json
{
  "ok": true,
  "identities": {
    "user": {
      "available": true,
      "userName": "李子豪",
      "status": "ready",
      "refreshExpiresAt": "2026-12-03T11:47:57+08:00"
    }
  }
}
```

判读：

| 字段 | 期望 | 不对怎么办 |
|------|------|-----------|
| `ok` | `true` | `lark-cli auth login --recommend` |
| `identities.user.available` | `true` | 同上，重新授权 |
| `status` | `ready` 或 `needs_refresh` | `needs_refresh` 不用管，首次调用会自动刷新 |
| `refreshExpiresAt` | 未来时间 | 已过期则必须重新登录 |

> `lark-cli` 在连接器目录里：`/Users/lzh/.workbuddy/binaries/node/cli-connector-packages/bin/lark-cli`
> 如果终端里 `command not found`，用绝对路径，或把所在目录加进 `PATH`。

---

# 第二步：一条命令建完

```bash
cd /Users/lzh/MediaOps
node scripts/setup-feishu.mjs
```

脚本走七步：

| 步骤 | 做什么 |
|------|--------|
| 1 | 检查 `lark-cli` 与授权状态 |
| 2 | 确定目标 Base（没有就新建，有就复用） |
| 3 | 建 8 张表 + 136 个字段（含单选/多选选项） |
| 4 | 建 3 个自定义视图（发布日历 / 作品表现人读 / 需要关注） |
| 5 | 建 1 屏仪表盘「运营看板」（11 组件） |
| 6 | 回填 `base_token` 和 9 个 `table_id` 到 `config/config.json` |
| 7 | 汇总结果 |

参数：

```bash
node scripts/setup-feishu.mjs --dry-run            # 预览，不写入
node scripts/setup-feishu.mjs --base <base_token>  # 指定已有 Base，不新建
node scripts/setup-feishu.mjs --schema             # 打印完整字段清单（不联网）
```

**幂等保证**：表按表名匹配、视图按名称匹配，已存在的全部跳过。表存在但字段不全时，会自动补建缺失字段（`fillMissingFields`）。所以跑多少次都安全。

---

# 表结构参考

> 字段明细见 [feishu-schema.md](feishu-schema.md)（唯一真相源 `adapters/feishu/schema.mjs`；机器可读版 `docs/skills/feishu-bootstrap/schema.json`）。
> 这里只列与搭建有关的要点，不再重复整张字段表（避免 5 处拷贝互相漂移）。

- 当前规模：**8 张业务表 / 136 字段 / 3 自定义视图 / 1 屏仪表盘 11 组件**；发布记录一帖一行含最新指标，运营日汇总（账号×平台×天一行，当日新增；>1 年按月合并归档本地）；发布记录一帖一行含最新值+D1/D3/D7/D30 节点+最新复盘结论
- 字段类型用 lark-cli 字符串类型：`text` / `number` / `select` / `datetime` / `checkbox` / `user` / `attachment`
- 改字段流程：只改 `adapters/feishu/schema.mjs` → `npm run feishu:export` → `node scripts/setup-feishu.mjs` 补齐 → `node scripts/verify-feishu.mjs`（缺字段/多字段都会报）

---

# 视图设计（3 个自定义视图，脚本自动建）

定义在 `adapters/feishu/schema.mjs` 的 `VIEWS`。脚本用 `lark-cli base +view-create` 创建并去重；每张表另带 1 个自动生成的默认「表格」视图（合计 10 个标签页）。

| 表 | 视图名 | 类型 | 说明 |
|----|--------|------|------|
| `content_calendar` | 发布日历 | 日历 | `timebar` 起止都用 `scheduled_at`（单点＝发布时刻），筛掉已完成/放弃/失败 |

> 2026-12-15 审核精简：原 13 个看板视图与旧手工视图已全部删除（看板在数据量小/分组值常量时没有信息量），各表默认表格视图只显示关键列（`view-set-visible-fields`）。verify 会把未声明的视图判为失败。

---

# 仪表盘设计（1 屏 / 11 组件，脚本自动建）

定义在 `adapters/feishu/schema.mjs` 的 `DASHBOARDS`（`data_config` 用**飞书真实表名与中文列名**）。设计原则：只放驱动下一步动作或一眼看结果的数字，不做累计凑数。

| 组件 | 类型 | 数据源 / 口径 | 布局(12列) |
|------|------|----------------|-----------|
| 状态条 | 文本 | metrics-check 每次更新：数据截至/今日待发/逾期/需关注/当日·近7日·近30日新增播放/粉丝总数 | x0 y0 12×1 |
| 当日新增播放 | 指标卡 | 运营日汇总 SUM 新增播放，筛选 当日=是 | x0 y1 2×2 |
| 近7日新增播放 | 指标卡 | 运营日汇总 SUM 新增播放，筛选 近7日=是 | x2 y1 2×2 |
| 近30日新增播放 | 指标卡 | 运营日汇总 SUM 新增播放，筛选 近30日=是 | x4 y1 2×2 |
| 近7日新增互动值 | 指标卡 | 运营日汇总 SUM 新增互动值，筛选 近7日=是 | x6 y1 2×2 |
| 近30日新增互动值 | 指标卡 | 运营日汇总 SUM 新增互动值，筛选 近30日=是 | x8 y1 2×2 |
| 粉丝总数 | 指标卡 | 账号管理 SUM 粉丝数 | x10 y1 2×2 |
| 每日新增播放趋势 | 折线 | 运营日汇总按 日期 分组 SUM 新增播放（升序） | x0 y3 6×4 |
| 每日粉丝净增 | 折线 | 运营日汇总按 日期 分组 SUM 当日净增 | x6 y3 6×4 |
| 账号×平台近7日新增播放 | 条形 | 运营日汇总筛选 近7日，按 账号+平台 分组 SUM 新增播放 | x0 y7 6×4 |
| 高表现作品 Top5 | 排行榜 | 发布记录 筛选 已发布，按 作品标题 分组 MAX 相对表现R，limit 5 | x6 y7 6×4 |

> 2026-12-16 终局：单一「运营看板」= 状态条 + 6 KPI（当日/近7日/近30日新增播放、近7/30日新增互动值、粉丝总数）+ 每日新增播放趋势 + 每日粉丝净增 + 账号×平台近7日新增播放 + 高表现作品 Top5。日/7日/30日由「运营日汇总」承载，看板不再堆按作品日快照。

---

# 配置文件说明

**不用手填。** 脚本第 6 步会自动回填 `base_app_token` 和 9 个 `table_id`。

`config/config.json` 里 `feishu` 段的结构：

```json
{
  "feishu": {
    "app_id": "",
    "app_secret": "",
    "base_app_token": "BP2RbsIeEapzLFs6qT4c7xjvnnx",
    "tables": {
      "accounts": "tblMzcJEiU3ARaic",
      "sources": "tblBCoO1T2wMB1ZB",
      "trends": "tbl04ypyXFNuLFe3",
      "topics": "tblz54076YF89eXf",
      "contents": "tblu8jAgejCkVksd",
      "content_calendar": "tbldXgGSsfOTmT5I",
      "publish_records": "tblhJODbW91E7rCU",
      "content_metrics": "tblB6K4Oj76HvYhJ",
      "reviews": "tblH8rvVpE5Ge4Ss"
    }
  }
}
```

> `app_id` / `app_secret` 现在**留空即可**，lark-cli 路线不需要它们。字段保留是为了兼容早期配置，未来可以删。
>
> `config/config.json` 已在 `.gitignore` 里，不会提交 Git。

**怎么手动拿 Table ID**：在 Base 里点开任意一张表，看地址栏

```
https://my.feishu.cn/base/BP2RbsIeEapzLFs6qT4c7xjvnnx?table=tblMzcJEiU3ARaic
                                                        └─ Table ID ─┘
```

或者直接跑 `lark-cli base +table-list --base-token <token> --as user --format json`。

---

# 校验

```bash
node scripts/verify-feishu.mjs
```

五步：

| 步骤 | 检查内容 |
|------|---------|
| 1 | `lark-cli auth status`，用户身份是否可用 |
| 2 | Base 是否可访问，打印名称和 URL |
| 3 | 列出 Base 里所有数据表 |
| 4 | **逐字段比对** 136 个字段：缺必需、缺可选、类型错、选项漏、多余字段（都算失败） |
| 5 | 视图：发布日历 1/1 就绪且无多余视图；仪表盘 1/1（7 组件）就绪且无多余屏/组件 |

参数：

```bash
node scripts/verify-feishu.mjs --schema                    # 不联网，打印字段清单
node scripts/verify-feishu.mjs --table content_calendar    # 只验一张表
node scripts/verify-feishu.mjs --verbose                   # 展开每个字段的明细
```

## 结果怎么读

| 输出 | 含义 | 要不要处理 |
|------|------|-----------|
| `✓ 结构完整` | 字段全对 | 不用 |
| `! 主体完整，缺 N 个可选字段` | 核心字段够用，辅助字段缺 | 可以先跑，功能受限 |
| `✗ 结构有偏差` | 缺必需字段 / 类型错 / 选项不全 | **必须修**，重跑 `setup-feishu.mjs` 补齐 |

校验通过时脚本会自动把 `table_id` 同步回 `config.json`，所以即使你手动改过 Base 也不会错位。

---

# 报错排查

## lark-cli 层

| 现象 | 原因 | 解决 |
|------|------|------|
| `command not found: lark-cli` | 连接器未启用 / PATH 未包含 | 启用飞书连接器，或用绝对路径 |
| `unauthorized` / `token expired` | 授权过期 | `lark-cli auth login --recommend` |
| `scope` / `permission` / `forbidden` | 授权范围不够 | 同上，`--recommend` 会补全 scope |
| `lark-cli 返回非 JSON` | 参数写错，输出了帮助文本 | `DEBUG=1` 重跑看完整堆栈 |
| `unsafe file path` | `--json @` 用了绝对路径 | 改成 cwd 下的相对路径 |
| 退出码 10 | `risk: "high-risk-write"` | 命令加 `--yes` |

## 数据层

| 现象 | 原因 | 解决 |
|------|------|------|
| `Base 不可访问` | token 错 / 不属于你 | 换 `--base <token>`，或去掉让它自动建 |
| 建表成功但字段少几个 | 某字段类型不被 API 支持 | 看 warning，手动在网页补 |
| `record-list` 返回 0 条 | **分页参数问题，不是没写进去** | 用 `+record-get --record-id` 精确查 |
| 写完立刻读不到最新值 | 多维表格写入是异步生效的 | 等 1-2 秒再读 |
| `config.json 不是合法 JSON` | 有注释 / 中文引号 / 多余逗号 | 删掉 `#`、`//`，换成英文引号 |

## 字段类型的坑

| 想建的类型 | 实际怎么建 |
|-----------|-----------|
| 超链接 / URL | `type: text` + `style: { type: 'url' }` |
| 电话 / 邮箱 | `type: text` + `style: { type: 'phone' \| 'email' }` |
| 数字带小数 | `type: number` + `style: { type: 'plain', precision: 0..4 }` |
| 单选 | `type: select` + `multiple: false` + `options` |
| 多选 | `type: select` + `multiple: true` + `options` |

---

# 授权维护（重要）

lark-cli 的用户授权是 **7 天 refresh**（`refreshExpiresAt`）。到期后所有命令会报 `unauthorized`。

**手动刷新**：

```bash
lark-cli auth login --recommend
```

**自动检查**（建议加进 Worker 启动流程，P2 阶段实现）：

```js
// 每次启动 Worker 前检查，快过期就提醒
const st = await lark(['auth', 'status'], { globalFlags: false });
const exp = new Date(st.identities.user.refreshExpiresAt);
const daysLeft = (exp - Date.now()) / 86400000;
if (daysLeft < 2) console.warn(`飞书授权 ${daysLeft.toFixed(1)} 天后过期，请执行 lark-cli auth login --recommend`);
```

授权里已包含 `offline_access` scope，所以**只要在过期前刷新一次就能续上**，不会掉登录。

---

# lark-cli 命令速查

脚本没覆盖到的场景，直接手敲：

```bash
# 全局约定：--as user --format json；成功判据 ok === true

# 身份
lark-cli auth status
lark-cli auth login --recommend

# Base
lark-cli base +base-list
lark-cli base +base-get --base-token <token>
lark-cli base +base-create --name "名称" --table-name init --fields '[{"name":"id","type":"text"}]'

# 表
lark-cli base +table-list --base-token <token>
lark-cli base +table-create --base-token <token> --name contents --fields @fields.json
lark-cli base +table-delete --base-token <token> --table-id <tid> --yes

# 字段
lark-cli base +field-list --base-token <token> --table-id <tid>
lark-cli base +field-create --base-token <token> --table-id <tid> --json @fields.json

# 记录
lark-cli base +record-batch-create --base-token <token> --table-id <tid> \
  --json '{"create_records":[{"platform":["xhs"],"account_name":"测试账号"}]}'
lark-cli base +record-list --base-token <token> --table-id <tid>
lark-cli base +record-get --base-token <token> --table-id <tid> --record-id <rid>

# 视图
lark-cli base +view-list --base-token <token> --table-id <tid>
lark-cli base +view-create --base-token <token> --table-id <tid> \
  --json '{"name":"按平台看板","type":"kanban"}'

```

**写记录时的坑**：单选字段的值必须是**数组**

```jsonc
// ✓ 对
{ "platform": ["xhs"], "status": ["启用"] }

// ✗ 错
{ "platform": "xhs" }
```

---

# 完整字段规范（SSOT）

如果上面表格和代码不一致，以代码为准：

- `adapters/feishu/schema.mjs` —— 表结构、视图的**唯一定义**
- `lark-base-field-schema.md`（连接器内置）—— lark-cli 字段类型的官方规范

---

# 完成检查清单

- [ ] `lark-cli auth status` 返回 `ok: true` 且 `user.available: true`
- [ ] 跑了 `node scripts/setup-feishu.mjs`，8 张表全部建成
- [ ] `config/config.json` 里 `base_app_token` 和 9 个 `table_id` 都是真实值（不是 `BAZxxx` / `tblXXXX`）
- [ ] 跑了 `node scripts/verify-feishu.mjs`，**8 张表结构完整、自定义视图 3/3、无多余视图、仪表盘 2/2（11 组件）**
- [ ] 打开 Base 顶部能看到「运营看板」两屏
- [ ] `content_calendar` 的 `status` 有 4 个选项且顺序正确（待发布 / 已完成 / 放弃 / 失败）
- [ ] 记下了 `refreshExpiresAt`，知道 7 天内要刷新一次授权

全部打勾后，P1 阶段完成，可以进入 P2（Worker 开发）。
