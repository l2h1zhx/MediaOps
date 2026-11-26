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

## 先搞清一件事：为什么不让你跑脚本

项目里有 `scripts/setup-feishu.mjs`，一条命令能建完。但它要求目标机器有 Node 环境，且只认 `lark-cli` 这一种接入方式。

**如果你的环境有别的路（官方 MCP、别的连接器），就用别的路，别强求跑脚本。** 表结构是数据，怎么建进去不重要。

所以顺序是：

1. 先探测当前环境有什么能力（下一节）
2. 有脚本环境且有 lark-cli → 直接跑脚本，最快
3. 有 MCP 工具 → 按本文件的字段清单逐表建
4. 什么都没有 → 引导用户接一个，再回来

## 第一步：探测接入方式

按顺序试，命中即停。

### 路线 A：lark-cli（WorkBuddy 飞书连接器，零配置）

```bash
lark-cli auth status
```

看到 `ok: true` 且 `identities.user.available: true` → **可用**。

- 身份：`--as user`（代表用户本人），**不需要 App ID / App Secret**
- 全局参数：`--format json`；`auth` 类命令不加全局参数
- 成功判据：返回体 `ok === true`（**不是** `code === 0`）

此时可以直接：

```bash
node scripts/setup-feishu.mjs      # 一步到位，推荐
node scripts/verify-feishu.mjs     # 校验
```

**如果脚本跑不了（没 Node / 只想建表不想建视图），继续按下面的通用流程手建。**

### 路线 B：飞书官方 MCP（任意 AI 客户端）

包名 `@larksuiteoapi/lark-mcp`（当前 0.5.1）。配置示例：

```json
{
  "mcpServers": {
    "lark-mcp": {
      "command": "npx",
      "args": ["-y", "@larksuiteoapi/lark-mcp", "mcp",
               "-a", "cli_你的AppID", "-s", "你的AppSecret"]
    }
  }
}
```

**注意：这条路线需要用户自己有一个飞书自建应用**，且必须：

1. 开通 `bitable:app`（多维表格读写）——必需
2. 开通 `drive:drive`（传图片用）——建议
3. 发布应用版本
4. **把应用加为 Base 协作者，权限「可管理」** ← 最容易漏，漏了所有调用报 `FORBIDDEN`

这些是 Open API 的硬要求，绕不过。如果用户嫌麻烦，引导他走路线 A（WorkBuddy 连接器不用建应用）。

⚠️ 官方 MCP 的字段类型是**数字码**（1 文本 / 2 数字 / 3 单选 / 4 多选 / 5 日期 / 7 复选框 / 11 人员 / 13 电话 / 15 超链接 / 17 附件），和 lark-cli 的字符串类型不同。取 `schema.json` 里每个字段的 `open_api` 值。

### 路线 C：别的 MCP / 别的连接器 / 手动

只要它能建多维表格，就能用。取 `schema.json` 里的 `type` 语义类型，自己映射到那个工具的字段类型。

### 都没有

告诉用户三选一，不要自己瞎猜：

| 选择 | 前置成本 | 适合 |
|------|---------|------|
| WorkBuddy 飞书连接器 | 点一下授权 | 用 WorkBuddy 的人 |
| 官方 MCP + 自建应用 | 建应用 + 开权限 + 加协作者，约 10 分钟 | 用 Claude Code / Cursor 等的人 |
| 本机跑脚本 | 装 Node + lark-cli | 开发者 |

## 第二步：读表结构

唯一真相源：

```
config/skills/feishu-bootstrap/schema.json
```

（由 `scripts/export-schema.mjs` 从 `adapters/feishu/schema.mjs` 生成，别手改 JSON）

结构：

```jsonc
{
  "stats": { "tables": 10, "fields": 160, "required_fields": 73, "views": 20, "dashboards": 4 },
  "type_hints": { "lark_cli": {...}, "open_api": { "codes": { "1": "多行文本", ... } } },
  "tables": [
    {
      "key": "accounts",              // 表名，建表时用这个，必须完全一致
      "name_cn": "账号管理",
      "primary_field": "account_id",  // 主字段名
      "fields": [
        { "name": "account_id", "type": "text", "required": true,
          "lark_cli": "text", "open_api": 1 },
        { "name": "platform", "type": "select:single", "required": true,
          "lark_cli": "select", "open_api": 3,
          "options": ["xhs", "douyin", ...] }
      ]
    }
  ],
  "views": [ { "table": "content_calendar", "views": [...] } ],
  "dashboards": [ { "name": "第一屏 · 团队运营总览", "blocks": [...] } ]
}
```

**两条铁律**：

1. **表名用 `key`，不要用 `name_cn`**。程序按英文 key 找表。
2. **`fields` 数组的第一项就是主字段**，飞书不允许改主字段类型。所以必须先确认 `fields[0].name === primary_field`，建表时保持原顺序。

## 第三步：建 Base

先问用户：**是新建一个 Base，还是建在已有的里面？**

- 新建：命名 `MediaOps 内容运营中心`
- 已有：让用户给 Base Token（地址栏 `/base/` 后面那段，`BP2...` 这种，注意不是 `BAZ`）

路线 A：

```bash
lark-cli base +base-create --name "MediaOps 内容运营中心" \
  --table-name init --fields '[{"name":"id","type":"text"}]' --as user --format json
```

`--table-name init` 是因为飞书建 Base 必须带一张表，建完记得删掉：

```bash
lark-cli base +table-delete --base-token <token> --table-id <init的ID> --yes --as user
```

## 第四步：逐表建

**一张表一次调用，不要 10 张表塞一个请求。** 每张表建完立刻记下 `table_id`。

路线 A（lark-cli）：把该表的 `fields` 转成 lark-cli 格式，第一项是主字段

```bash
lark-cli base +table-create --base-token <token> --name accounts \
  --fields @fields-accounts.json --as user --format json
```

`fields-accounts.json` 长这样（注意 select 要带 `options:[{name}]`，URL 是 `text` + `style`）：

```json
[
  { "name": "account_id", "type": "text" },
  { "name": "platform", "type": "select", "multiple": false,
    "options": [{"name":"xhs"},{"name":"douyin"}] },
  { "name": "account_url", "type": "text", "style": { "type": "url" } }
]
```

路线 B（官方 MCP）：调 bitable 建表工具，字段用 `open_api` 数字码。

### 幂等：表已存在怎么办

先 `table-list` 拿现有表名。表名已存在 → **不要重建**，改成补字段：

1. `field-list` 拿现有字段名
2. 对比 schema，算出缺失的字段
3. 只建缺的那些（`field-create` 支持批量传数组）

这样重跑安全。用户手动改过的字段不会被覆盖。

## 第五步：建视图（20 个）

定义在 `schema.json` 的 `views`。按表分组：

| 表 | 视图数 | 类型 |
|----|-------|------|
| `content_calendar` | 10 | 2 日历 + 6 表格 + 2 看板 |
| `topics` / `contents` / `publish_records` / `trends` | 各 2 | 看板 |
| `content_metrics` / `accounts` | 各 1 | 看板 |

路线 A：

```bash
lark-cli base +view-create --base-token <token> --table-id <tid> \
  --json '{"name":"按平台看板","type":"kanban"}' --as user --format json
```

**视图类型只有 5 种**：`grid` / `kanban` / `gallery` / `calendar` / `gantt`。表单视图走单独命令。

**筛选条件设不了**（API 限制）。建出来是空筛选的骨架，筛选要用户在网页端加。这一点要主动告诉用户，别让人以为建错了。

## 第六步：建仪表盘（4 屏 / 13 图表）

定义在 `schema.json` 的 `dashboards`。先建屏，再往屏里加图表卡片。

```bash
# 建屏
lark-cli base +dashboard-create --base-token <token> --name "第一屏 · 团队运营总览" --as user --format json

# 加图表
lark-cli base +dashboard-block-create --base-token <token> --dashboard-id <did> \
  --name "总播放量" --type statistics --data-config @block.json --as user --format json
```

可用图表类型 15 种：`column` / `bar` / `line` / `pie` / `ring` / `area` / `combo` / `scatter` / `funnel` / `wordCloud` / `radar` / `ranking` / `statistics` / `nps` / `text`。

图表建失败不算阻塞——**表建完系统就能跑**，图表是给人看的，可以在网页端补。失败时如实报告哪几个没建成，不要静默跳过。

## 第七步：写配置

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

- 走路线 A（连接器）时 `app_id` / `app_secret` **留空**
- 走路线 B（官方 MCP）时填用户的 App ID / Secret
- 文件不存在就从 `config/config.example.json` 复制
- **原子写**：先写 `.tmp` 再 rename，别写坏
- 这个文件在 `.gitignore` 里，不要提交

## 第八步：校验（必须做，不许跳）

建完必须读回来验证，不能凭"命令返回成功"就说完成。逐表比对：

| 检查项 | 判定 |
|--------|------|
| 表数量 | 10 张，表名与 schema 的 `key` 完全一致 |
| 表内字段数 | 与 schema 一致 |
| 必需字段（`required: true`）| **一个都不能少** |
| 字段类型 | 与 schema 的 `type` 对应 |
| 单选选项 | schema 里列了几个，表里就有几个 |
| 视图数 | 20 |
| 仪表盘数 | 4 |

有 Node 环境时直接：

```bash
node scripts/verify-feishu.mjs            # 五步校验，逐字段比对
node scripts/verify-feishu.mjs --verbose  # 展开明细
```

没 Node 就自己调 `table-list` + `field-list` 逐表比。**校验结果必须贴真实输出**，不许写"应该没问题"。

## 交付报告格式

干完给用户这个，不要更长的废话：

```
飞书数据中心已就绪
Base：MediaOps 内容运营中心
https://xxx.feishu.cn/base/<token>

✓ 10 张表 / 160 字段（73 必需）
✓ 20 个视图
✓ 4 屏仪表盘 / 13 个图表
⚠️ 视图筛选条件需在网页端手动加（API 不支持）

配置文件：config/config.json 已回填 base_token + 10 个 table_id
授权有效期至：2026-12-03（7 天后需重新授权）
```

## 已知的坑（踩过的，别再踩）

### 通用

| 现象 | 真相 |
|------|------|
| `record-list` 返回 0 条 | 多半是分页参数，不是没写进去。用 `record-get --record-id` 精确查 |
| 写完立刻读不到 | 多维表格写入是**异步生效**，等 1-2 秒 |
| 单选字段写入失败 | 值必须是**数组**：`{"platform": ["xhs"]}`，不是 `"xhs"` |
| 图表创建失败 | 仪表盘 API 对聚合方式有限制，手动补即可 |
| 视图筛选设不了 | API 能力边界，不是 bug |

### lark-cli 专属

| 现象 | 解决 |
|------|------|
| `command not found` | 连接器没启用，或加绝对路径 |
| `unknown flag "--as"` | `auth` 类命令不支持全局参数 |
| `unknown subcommand "+base-delete"` | **没有这个命令**。删整个 Base 要走云空间：`lark-cli drive +delete --file-token <base_token> --type bitable --yes` |
| `unsafe file path` | `--json @` 只接受 **cwd 下相对路径**，绝对路径不行 |
| 退出码 10 | `risk: high-risk-write`，加 `--yes` |
| `table-list` 的 ID 字段 | 有的接口叫 `id`，有的叫 `table_id`，用 `f.id \|\| f.table_id` |
| 授权 7 天过期 | `lark-cli auth login --recommend` 续期，scope 含 `offline_access`，过期前刷新不会掉 |

### Open API / 官方 MCP 专属

| 错误码 | 原因 |
|--------|------|
| `10003` | App ID / Secret 错 |
| `99991663` | 权限没开（`bitable:app`），改完要重新发布版本 |
| `1254036` / `FORBIDDEN` | 应用不是 Base 协作者 |
| `1254040` / `NOTEXIST` | Base Token 或 Table ID 错 |

## 最后

- **不要问用户"要不要我建"**。用户说搭飞书就搭，动手。
- **不要把本文档转述给用户**。他要的是建好的表，不是教程。
- **不要跳过校验**。没读回来验证等于没建。
- **字段结构有疑问就改 `schema.mjs` 再重新导出**，别手改 JSON。
