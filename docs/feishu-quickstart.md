# 飞书搭建 · 快速上手

**你只需要确认一件事：飞书连接器是「已授权」状态。剩下的全部自动完成。**

不需要创建飞书自建应用，不需要开权限，不需要加协作者。

> 📌 **本文是「方式二：本机跑脚本」的说明（WorkBuddy + Node 环境）。**
>
> - 想交给 AI 帮你建 → 看 [`config/skills/feishu-bootstrap/SKILL.md`](../config/skills/feishu-bootstrap/SKILL.md)
> - 不是 WorkBuddy 的 agent（Claude Code / Cursor / Codex）→ 同上那份 SKILL.md，走官方 MCP 分支
> - 想手动建 → 照 [`config/skills/feishu-bootstrap/schema.json`](../config/skills/feishu-bootstrap/schema.json)
>
> 表结构三条路径一致。唯一差异：**官方 MCP 建不了 4 屏仪表盘**（飞书 Open API 只有 list/copy，没有 create 接口），走那条路的需要在网页手动建。

---

## 总览

| 谁做 | 做什么 | 耗时 |
|------|--------|------|
| 你 | 确认飞书连接器已授权（截图里那个「确认链接」） | 10 秒 |
| **脚本** | **建 Base + 10 业务表 + 1 使用说明表 + 166 字段 + 20 视图 + 4 屏仪表盘 + 回填配置** | **约 3 分钟** |

---

## 第一步：确认连接器授权

在 WorkBuddy 左下角「+」→ 连接器，找到**飞书**，确认状态是**已连接**。

或者直接在终端验证：

```bash
lark-cli auth status
```

看到 `identities.user.available: true` 就说明通了。输出大概长这样：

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

> **为什么用这个方式？** 飞书连接器背后是官方的 `lark-cli`，它用**你本人的身份**操作飞书。
> 也就是说：你在网页上能操作的多维表格，它都能操作。比申请一个企业自建应用再配一堆权限简单得多。
>
> 如果显示未授权：`lark-cli auth login --recommend`

---

## 第二步：一条命令建完

```bash
cd /Users/lzh/MediaOps
node scripts/setup-feishu.mjs
```

就这一条。它会：

1. 自动创建 Base「MediaOps 内容运营中心」（或者用你已有的，见下方 `--base`）
2. 建 10 张业务表，160 个字段，单选/多选选项全部按规范设置
3. 建 20 个视图（2 个日历视图 + 6 个表格视图 + 12 个看板视图）
4. 建 4 屏仪表盘，13 个图表卡片
5. 把 `base_token` 和 10 个 `table_id` 回填到 `config/config.json`

跑完会看到：

```
== MediaOps 飞书数据中心搭建 ==

[1/7] 检查 lark-cli 与授权
✓ lark-cli 就绪，用户身份：李子豪
  授权可刷新至 2026-12-03T11:47:57+08:00

[2/7] 确定目标 Base
  没有可用 Base，正在创建「MediaOps 内容运营中心」…
✓ Base 已创建：BP2RbsIeEapzLFs6qT4c7xjvnnx
  地址：https://my.feishu.cn/base/BP2RbsIeEapzLFs6qT4c7xjvnnx
  已清理占位表 init tblXXXXXX

[3/7] 创建数据表与字段
✓ 1/10 accounts（账号管理）11 个字段 tblMzcJEiU3ARaic
✓ 2/10 account_styles（账号风格库）19 个字段 tblsNZkssvk32LDL
...
✓ 10/10 reviews（复盘库）14 个字段 tblH8rvVpE5Ge4Ss

[4/7] 创建视图
✓ 视图：新建 20 个

[5/7] 创建仪表盘
✓ 仪表盘：新建 4 个，图表 13 个

[6/7] 回填 config.json
✓ 已写入 base_token + 10 个 table_id

[7/7] 完成
✓ 新建表 10 张
  配置已更新：config/config.json

✓ 飞书数据中心搭建完成
  下一步：node scripts/verify-feishu.mjs
```

---

## 第三步：校验

```bash
node scripts/verify-feishu.mjs
```

期望结果：

```
[1/5] 检查 lark-cli 授权
✓ lark-cli 就绪：李子豪
[2/5] 检查 Base
✓ Base 可访问：「MediaOps 内容运营中心」
[3/5] 读取数据表
✓ 共 10 张数据表
[4/5] 逐表校验（11 张表 / 166 字段）
✓ accounts（账号管理）：11 字段，结构完整
...
[5/5] 检查视图与仪表盘
✓ 视图 20/20 全部就绪
✓ 仪表盘 4/4 全部就绪

== 结果 ==
✓ 11 张表结构完整
✓ 飞书数据中心校验通过
  下一步：进入 P2 阶段（Worker 开发）
```

**到这里飞书就搭完了，可以直接打开 Base 看。**

---

## 命令参数

| 命令 | 作用 |
|------|------|
| `node scripts/setup-feishu.mjs` | 全新搭建（自动建 Base） |
| `node scripts/setup-feishu.mjs --base <token>` | 在指定的已有 Base 上补齐（不新建） |
| `node scripts/setup-feishu.mjs --dry-run` | 预览会建什么，不写入任何数据 |
| `node scripts/setup-feishu.mjs --skip-dashboard` | 只建表和视图，跳过仪表盘 |
| `node scripts/setup-feishu.mjs --schema` | 打印 11 张表 166 个字段的完整清单（不联网） |
| `node scripts/verify-feishu.mjs` | 五步校验，逐字段比对 |
| `node scripts/verify-feishu.mjs --table content_calendar` | 只校验某一张表 |
| `node scripts/verify-feishu.mjs --verbose` | 展开每个字段的比对明细 |

### 在已有 Base 上补齐

如果你已经有一个 Base（比如手动建了一半），不想新建：

```bash
node scripts/setup-feishu.mjs --base BP2RbsIeEapzLFs6qT4c7xjvnnx
```

Base Token 从地址栏拿：

```
https://my.feishu.cn/base/BP2RbsIeEapzLFs6qT4c7xjvnnx?table=tblXXXX
                            └────── 这一段 ──────┘
```

---

## 脚本的安全设计

**可以放心重跑**：跑几次都安全，已存在的全部跳过，只补缺失的。

| 情况 | 行为 |
|------|------|
| Base 已存在（config 里有 token） | 复用，不新建 |
| 表已存在（按表名匹配） | 复用，并自动补齐缺失字段 |
| 字段已存在 | 跳过，不覆盖你填的数据 |
| 视图已存在（按名称匹配） | 跳过 |
| 仪表盘已存在（按名称匹配） | 复用，只补缺的图表卡片 |
| 中途失败 | 已建的全部保留，重跑从断点继续 |
| 写配置文件 | 先写 `.tmp` 再原子 rename，不会写坏 |

---

## 常见报错

| 报错 | 原因 | 解决 |
|------|------|------|
| `command not found: lark-cli` | 连接器没启用 | 左下角「+」→ 连接器 → 启用飞书 |
| `unauthorized` / `token expired` | 授权过期 | `lark-cli auth login --recommend` |
| `lark-cli 返回非 JSON` | 命令参数错误 | 加 `DEBUG=1` 重跑看完整堆栈 |
| `Base 不可访问` | token 错或没权限 | 用 `--base <token>` 换一个，或去掉让它自动建 |
| `config.json 不是合法 JSON` | 文件里有注释或中文引号 | 删掉 `#` / `//`，检查引号 |
| 部分图表创建失败 | 飞书仪表盘 API 对字段有限制 | 看 warning 输出，可手动在网页补，不影响主流程 |
| `record-list` 返回 0 条 | 分页参数问题，不是没写进去 | 用 `+record-get --record-id` 精确查 |

---

## 以后字段要调整怎么办

改 `adapters/feishu/schema.mjs`（表结构的**唯一真相源**），然后：

```bash
node scripts/setup-feishu.mjs   # 补齐新增字段，已有字段不动
node scripts/verify-feishu.mjs  # 校验
```

不需要手动去飞书点任何东西。

---

## 附：lark-cli 常用命令速查

万一脚本没覆盖到、需要手动操作时用：

```bash
# 身份
lark-cli auth status
lark-cli auth login --recommend

# Base
lark-cli base +base-create --name "名称" --table-name init --fields '[{"name":"id","type":"text"}]'
lark-cli base +base-get --base-token <token>
lark-cli base +base-list

# 表
lark-cli base +table-list --base-token <token>
lark-cli base +table-create --base-token <token> --name contents --fields @fields.json
lark-cli base +table-delete --base-token <token> --table-id <tid> --yes

# 字段
lark-cli base +field-list --base-token <token> --table-id <tid>
lark-cli base +field-create --base-token <token> --table-id <tid> --json @fields.json

# 记录
lark-cli base +record-batch-create --base-token <token> --table-id <tid> --json '{"create_records":[...]}'
lark-cli base +record-list --base-token <token> --table-id <tid>
lark-cli base +record-get --base-token <token> --table-id <tid> --record-id <rid>

# 视图 / 仪表盘
lark-cli base +view-create --base-token <token> --table-id <tid> --json '{"name":"看板","type":"kanban"}'
lark-cli base +dashboard-create --base-token <token> --name "第一屏"
lark-cli base +dashboard-block-create --base-token <token> --dashboard-id <did> \
  --name "总播放量" --type statistics --data-config @cfg.json
```

**三个坑，先记住**：

1. **成功判据是 `ok === true`**，不是 `code === 0`。
2. **大 JSON 用 `--json @相对路径`**，只接受 cwd 下的相对路径，绝对路径报 `unsafe file path`。
3. **写操作可能要 `--yes`**，退出码 10 表示 `high-risk-write` 需要确认。

字段类型的完整规范见 `docs/feishu-schema.md`，或者跑 `node scripts/setup-feishu.mjs --schema`。
