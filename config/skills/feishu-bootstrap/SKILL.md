---
name: feishu-bootstrap
description: >
  在飞书里从零搭出 MediaOps 的数据中心：10 张业务表、160 个字段、20 个视图、4 屏仪表盘。
  当用户说"搭飞书""建多维表格""初始化数据中心""飞书还没配好""把表建起来""连飞书"时使用。
  不依赖本项目的 Node 脚本，任何能调飞书接口的 AI agent 都能按本文件执行完成。
layer: setup
---

# 飞书数据中心搭建

> 目标：把 MediaOps 需要的 10 张表建进飞书多维表格，让 Worker 能读写。
>
> **本文件是给 AI 执行的操作手册，不是给人一步步点的教程。** 你读完应该直接动手，而不是把步骤转述给用户。

## 选路线：一条判断，不要问用户

按这个顺序判断，命中即走，**不要把所有路线摆给用户让他选**：

```
用户在用 WorkBuddy 吗？
├── 是 → 路线 A（连接器，零配置，全功能）
└── 否 → 你的环境里有 lark-mcp 工具吗？
         ├── 有 → 路线 B（官方 MCP）
         └── 没有 → 引导装路线 B，装完回来
```

## 三条路线的真实能力（已实测，不是推测）

| 能力 | A · WorkBuddy 连接器 | B · 飞书官方 MCP | C · 手动 |
|------|---------------------|------------------|---------|
| 建 Base | ✅ | ✅ | ✅ |
| 建 10 张表 + 160 字段 | ✅ | ✅ 需加 `-t` 参数 | ✅ 手点 |
| 建 20 个视图 | ✅ | ✅ 需加 `-t` 参数 | ✅ 手点 |
| **建 4 屏仪表盘** | ✅ | ❌ **接口不支持** | ✅ 手点 |
| 读写记录 | ✅ | ✅ | ✅ |
| 需要自建应用 | ❌ 不要 | ✅ 要 | 看情况 |
| 需要加 Base 协作者 | ❌ 不要 | 看 token 模式 | ❌ 不要 |
| 授权有效期 | 7 天，需续 | 长期（App Secret） | — |

**B 路线最重要的限制**：飞书 Open API 的仪表盘只有 `list` 和 `copy`，**没有创建接口**。所以用官方 MCP 建不出那 4 屏。表建完系统就能跑，仪表盘是给人看的，让用户在网页点 4 下即可（B5 节有指引）。

---

# 路线 A：WorkBuddy 连接器（首选）

零配置。底层是 `lark-cli`，用**用户本人的 OAuth 身份**操作飞书，所以不需要建应用、不需要开权限、不需要加协作者。

## A1. 验证

```bash
lark-cli auth status
```

判读：

| 字段 | 期望 | 不对时 |
|------|------|--------|
| `ok` | `true` | `lark-cli auth login --recommend` |
| `identities.user.available` | `true` | 同上 |
| `refreshExpiresAt` | 未来时间 | 已过期必须重新登录 |

`command not found` → 连接器没启用。可执行文件在
`~/.workbuddy/binaries/node/cli-connector-packages/bin/lark-cli`。

## A2. 一条命令建完（有 Node 时最快）

```bash
cd <项目根目录>
node scripts/setup-feishu.mjs      # 建 Base + 10 表 + 160 字段 + 20 视图 + 4 屏仪表盘
node scripts/verify-feishu.mjs     # 逐字段校验
```

脚本幂等，可重复跑。**如果目标机器没有 Node，或你想自己控制每一步，跳到「通用建表流程」手建。**

---

# 路线 B：飞书官方 MCP（给非 WorkBuddy 的 agent）

`@larksuiteoapi/lark-mcp`（当前 0.5.1）。需要用户自己有一个飞书**企业自建应用**。前 3 步必须用户在网页点，第 4 步是你配。

## B1. 建应用，拿凭证

1. 打开 https://open.feishu.cn/app
2. 「创建企业自建应用」，名称填 `MediaOps Worker`
3. 进「凭证与基础信息」，复制：
   - **App ID** `cli_` 开头
   - **App Secret** 长字符串（只显示一次）

## B2. 开通权限

「权限管理」→ 搜索并开通：

| 权限 | 标识 | 必需性 |
|------|------|--------|
| 查看、评论、编辑和管理多维表格 | `bitable:app` | **必需** |
| 查看、评论、编辑和管理云空间 | `drive:drive` | 传图片要用 |
| 获取与发送单聊、群组消息 | `im:message` | 任务通知要用 |

## B3. 发布版本

「版本管理与发布」→「创建版本」→ 版本号 `1.0.0` → 可用范围选**仅企业内成员** → 保存 → 申请发布。

> 自用场景通常免审核直接生效。要管理员审批就去找管理员点同意。

## B4. 配 MCP

**先定 token 模式**，因为它决定要不要做那步最烦人的「加协作者」：

- `--oauth`（用户身份）→ **不需要加协作者**，用户自己能访问的 Base 就能操作
- `tenant_access_token`（应用身份）→ **必须把应用加为 Base 协作者，权限「可管理」**，漏了全部报 `FORBIDDEN`

推荐 `--oauth`，省一步。

Claude Code：

```bash
claude mcp add lark-mcp -- npx -y @larksuiteoapi/lark-mcp@latest mcp \
  -a cli_你的AppID -s 你的AppSecret --oauth -l zh \
  -t preset.default,bitable.v1.appTableField.create,bitable.v1.appTableView.create
```

其它客户端（Cursor / Claude Desktop / Kiro / Codex…）写进各自的 MCP 配置：

```json
{
  "mcpServers": {
    "lark-mcp": {
      "command": "npx",
      "args": [
        "-y", "@larksuiteoapi/lark-mcp@latest", "mcp",
        "-a", "cli_你的AppID",
        "-s", "你的AppSecret",
        "--oauth",
        "-l", "zh",
        "-t", "preset.default,bitable.v1.appTableField.create,bitable.v1.appTableView.create"
      ]
    }
  }
}
```

**`-t` 这段不能省，也不能写错。** 实测：默认 `preset.default` 只给 7 个 bitable 工具，**没有建字段、建视图**。

| 工具名 | 作用 | 是否默认开启 |
|--------|------|-------------|
| `preset.default` | 常用 API 集合 | ✅ |
| `bitable.v1.appTableField.create` | **建字段** | ❌ 必须显式加 |
| `bitable.v1.appTableView.create` | **建视图** | ❌ 必须显式加 |

写错工具名会导致 MCP 起不来（实测 `bitable.v1.appDashboard.create` 不存在，加了就崩）。

配好后应该看到这 10 个 bitable 工具：

```
bitable_v1_app_create             建 Base
bitable_v1_appTable_create        建表（可同时带 fields）
bitable_v1_appTable_list          列表
bitable_v1_appTableField_create   建字段
bitable_v1_appTableField_list     列字段
bitable_v1_appTableView_create    建视图
bitable_v1_appTableRecord_create  建记录
bitable_v1_appTableRecord_search  查记录
bitable_v1_appTableRecord_update  改记录
bitable_v1_appDashboard_list      列仪表盘（只能列，不能建）
```

**参数怎么填**：工具名与飞书 Open API 接口一一对应，参数就是那个接口的请求体。报参数错误就去 https://open.feishu.cn/document 查同名接口（如 `bitable_v1_appTable_create` 对应「新增数据表」）。

## B5. 仪表盘怎么办

官方 MCP 建不了。两个选择，先问用户：

1. **先不建**（推荐）—— 表和视图建完系统就能跑，仪表盘后面补
2. **手动建** —— 打开 Base → 左侧「仪表盘」→ 新建 4 个，命名照 `schema.json` 的 `dashboards[].name`（`第一屏 · 团队运营总览` / `第二屏 · 平台表现` / `第三屏 · 内容效果` / `第四屏 · 复盘分析`），每屏按 `dashboards[].blocks` 加图表卡片

---

# 通用建表流程（A / B 都要走）

## 1. 读表结构

唯一真相源：

```
config/skills/feishu-bootstrap/schema.json
```

（由 `scripts/export-schema.mjs` 从 `adapters/feishu/schema.mjs` 生成，**别手改 JSON**）

```jsonc
{
  "stats": { "tables": 10, "fields": 160, "required_fields": 73, "views": 20, "dashboards": 4 },
  "tables": [
    {
      "key": "accounts",              // ← 表名用这个，必须完全一致
      "name_cn": "账号管理",
      "primary_field": "account_id",
      "fields": [
        { "name": "account_id", "type": "text", "required": true,
          "lark_cli": "text", "open_api": 1 },
        { "name": "platform", "type": "select:single", "required": true,
          "lark_cli": "select", "open_api": 3,
          "options": ["xhs", "douyin", "bilibili", "channels", "wechat-mp",
                      "youtube", "x", "instagram", "threads", "zsz"] }
      ]
    }
  ],
  "views": [ { "table": "content_calendar", "views": [...] } ],
  "dashboards": [ { "name": "第一屏 · 团队运营总览", "blocks": [...] } ]
}
```

**两条铁律**：

1. **表名用 `key`**（英文），不要用 `name_cn`。程序按英文 key 找表。
2. **`fields` 数组第一项就是主字段**，飞书不允许改主字段类型。建表时保持原顺序，别排序。

**字段类型取哪套**：路线 A 用 `lark_cli`（字符串），路线 B 用 `open_api`（数字码）。

## 2. 建 Base

先确认：新建，还是建在用户已有的 Base 里？

- 新建 → 命名 `MediaOps 内容运营中心`
- 已有 → 让用户给 Base Token（地址栏 `/base/` 后面那段，`BP2...` 这种）

**路线 A**：

```bash
lark-cli base +base-create --name "MediaOps 内容运营中心" \
  --table-name init --fields '[{"name":"id","type":"text"}]' --as user --format json
```

`--table-name init` 是因为飞书建 Base 必须带一张表，建完删掉：

```bash
lark-cli base +table-delete --base-token <token> --table-id <init的ID> --yes --as user
```

**路线 B**：调 `bitable_v1_app_create`。

## 3. 逐表建

**一张表一次调用。** 每建完立刻记下 `table_id`。

**路线 A**：把该表的 `fields` 转成 lark-cli 格式，第一项是主字段

```bash
lark-cli base +table-create --base-token <token> --name accounts \
  --fields @fields-accounts.json --as user --format json
```

`fields-accounts.json` 的转换规则（就是把 `schema.json` 翻成 lark-cli 入参）：

```json
[
  { "name": "account_id", "type": "text" },
  { "name": "platform", "type": "select", "multiple": false,
    "options": [{"name":"xhs"},{"name":"douyin"}] },
  { "name": "account_url", "type": "text", "style": { "type": "url" } },
  { "name": "owner", "type": "user" }
]
```

| schema 里的 type | 转成 |
|------------------|------|
| `text` | `{"type":"text"}` |
| `text:url` | `{"type":"text","style":{"type":"url"}}` |
| `text:phone` / `text:email` | 同上，style 换 `phone` / `email` |
| `number` | `{"type":"number","style":{"type":"plain","precision":N}}` |
| `select:single` | `{"type":"select","multiple":false,"options":[{"name":"..."}]}` |
| `select:multi` | `{"type":"select","multiple":true,"options":[...]}` |
| `datetime` / `checkbox` / `user` / `attachment` | 原样 |

**路线 B**：调 `bitable_v1_appTable_create`，`fields` 里的 type 用 `open_api` 数字码。

### 幂等：表已存在

先 `table-list` 拿现有表名。已存在 → **不要重建**，改成补字段：

1. 列出现有字段名
2. 对比 schema，算出缺哪些
3. 只建缺的（路线 A 用 `+field-create`，路线 B 用 `bitable_v1_appTableField_create`）

这样重跑安全，用户手动改过的字段不会被覆盖。

## 4. 建视图（20 个）

定义在 `schema.json` 的 `views`，按表分组：

| 表 | 视图数 | 构成 |
|----|-------|------|
| `content_calendar` | 10 | 2 日历 + 6 表格 + 2 看板 |
| `topics` / `contents` / `publish_records` / `trends` | 各 2 | 看板 |
| `content_metrics` / `accounts` | 各 1 | 看板 |

**路线 A**：

```bash
lark-cli base +view-create --base-token <token> --table-id <tid> \
  --json '{"name":"按平台看板","type":"kanban"}' --as user --format json
```

**路线 B**：调 `bitable_v1_appTableView_create`。

**视图类型只有 5 种**：`grid` / `kanban` / `gallery` / `calendar` / `gantt`。

**筛选条件设不了**（API 限制）。建出来是空筛选的骨架，筛选要用户在网页加。**这一点必须主动告诉用户**，别让人以为建错了。

## 5. 写配置

目标是 `config/config.json` 的 `feishu` 段：

```json
{
  "feishu": {
    "app_id": "",
    "app_secret": "",
    "base_app_token": "BP2RbsIeEapzLFs6qT4c7xjvnnx",
    "tables": {
      "accounts": "tblXXX", "account_styles": "tblXXX",
      "sources": "tblXXX", "trends": "tblXXX", "topics": "tblXXX",
      "contents": "tblXXX", "content_calendar": "tblXXX",
      "publish_records": "tblXXX", "content_metrics": "tblXXX", "reviews": "tblXXX"
    }
  }
}
```

- 路线 A：`app_id` / `app_secret` **留空**
- 路线 B：填用户的 App ID / Secret
- 文件不存在就从 `config/config.example.json` 复制
- **原子写**：先写 `.tmp` 再 rename
- 这个文件在 `.gitignore` 里，不要提交

## 6. 校验（必须做，不许跳）

不能凭"命令返回成功"就说完成。读回来逐表比对：

| 检查项 | 判定 |
|--------|------|
| 表数量 | 10 张，表名与 schema 的 `key` 完全一致 |
| 表内字段数 | 与 schema 一致 |
| **必需字段**（`required: true`） | **一个都不能少** |
| 字段类型 | 与 schema 对应 |
| 单选选项数 | schema 列几个，表里就几个 |
| 视图数 | 20 |

有 Node 时：`node scripts/verify-feishu.mjs`（`--verbose` 展开明细）。
没 Node 就自己调 list 接口逐表比。**校验结果必须贴真实输出**，不许写"应该没问题"。

## 7. 交付报告

干完给这个，不要更长的废话：

```
飞书数据中心已就绪
Base：MediaOps 内容运营中心
https://xxx.feishu.cn/base/<token>

✓ 10 张表 / 160 字段（73 必需）
✓ 20 个视图
✗ 4 屏仪表盘：官方 MCP 无创建接口，需在网页手动建（约 3 分钟）
⚠️ 视图筛选条件需在网页手动加（API 不支持）

配置：config/config.json 已回填 base_token + 10 个 table_id
授权：7 天后需重新授权（连接器）/ 长期有效（官方 MCP）
```

路线 A 能建仪表盘就写 ✓；路线 B 就写 ✗ 并说明原因。**不要假装全都建成了。**

---

# 已知的坑（踩过的，别再踩）

## 通用

| 现象 | 真相 |
|------|------|
| `record-list` 返回 0 条 | 多半是分页参数，不是没写进去。用 `record-get --record-id` 精确查 |
| 写完立刻读不到 | 多维表格写入**异步生效**，等 1-2 秒再读 |
| 单选字段写入失败 | 值必须是**数组**：`{"platform": ["xhs"]}`，不是 `"xhs"` |
| 视图筛选设不了 | API 能力边界，不是 bug |
| 主字段改名失败 | 飞书不允许改主字段类型，建表时就把第一项定对 |

## 路线 A（lark-cli）

| 现象 | 解决 |
|------|------|
| `command not found` | 连接器没启用，或用绝对路径 |
| `unknown flag "--as"` | `auth` 类命令不支持全局参数 |
| `unknown subcommand "+base-delete"` | **没这个命令**。删 Base 走云空间：`lark-cli drive +delete --file-token <base_token> --type bitable --yes` |
| `unsafe file path` | `--json @` 只接受 **cwd 下相对路径**，绝对路径不行 |
| 退出码 10 | `risk: high-risk-write`，加 `--yes` |
| `table-list` 的 ID 字段 | 有的接口叫 `id`，有的叫 `table_id`，用 `f.id \|\| f.table_id` |
| 授权 7 天过期 | `lark-cli auth login --recommend`。scope 含 `offline_access`，过期前刷新不会掉 |

## 路线 B（官方 MCP）

| 错误码 / 现象 | 原因 |
|------|------|
| `10003` | App ID / Secret 错 |
| `99991663` | 权限没开（`bitable:app`），改完要**重新发布版本** |
| `1254036` / `FORBIDDEN` | 应用不是 Base 协作者（用 `tenant_access_token` 时必须加） |
| `1254040` / `NOTEXIST` | Base Token 或 Table ID 错 |
| MCP 进程起不来 | `-t` 里写了不存在的工具名，删掉重试 |
| 找不到建字段的工具 | `-t` 没加 `bitable.v1.appTableField.create` |

---

# 最后

- **不要问用户"要不要我建"**。用户说搭飞书就搭，动手。
- **不要把本文档转述给用户**。他要的是建好的表，不是教程。
- **不要跳过校验**。没读回来验证等于没建。
- **改结构就改 `adapters/feishu/schema.mjs` 再重新导出**（`node scripts/export-schema.mjs`），别手改 JSON。
