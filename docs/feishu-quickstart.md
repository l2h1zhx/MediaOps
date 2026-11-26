# 飞书搭建 · 快速上手（推荐）

**你只需要在网页上点 4 步，剩下的全部自动完成。**

---

## 总览

| 谁做 | 做什么 | 耗时 |
|------|--------|------|
| 你 | 建一个空 Base | 1 分钟 |
| 你 | 建一个飞书应用，拿 2 个凭证 | 3 分钟 |
| 你 | 开通 1 个权限，发布版本 | 2 分钟 |
| 你 | 把应用加为 Base 协作者 | 1 分钟 |
| **脚本** | **自动建 10 张表 + 160 个字段 + 回填配置** | **约 3 分钟** |

总共 10 分钟左右，不用手建任何字段。

---

## 第一步：建一个空 Base

1. 飞书左侧「云文档」→「新建」→「多维表格」
2. 命名：**MediaOps 内容运营中心**
3. 建好后**不要管里面的内容**，直接从地址栏复制 App Token

```
https://xxx.feishu.cn/base/BAZxxxxxxxxxxxxxx?table=tblYYYYY
                            └──── 复制这一段 ────┘
```

📝 **记下来**：`Base App Token = BAZxxxxxxxxxxxxxx`

> Base 里那个默认的空白表不用删，脚本不会碰它。

---

## 第二步：建应用，拿凭证

1. 打开 https://open.feishu.cn/app
2. 右上角「创建企业自建应用」
3. 名称填 `MediaOps Worker`，描述随便写，点创建
4. 左侧「凭证与基础信息」，复制两项：

📝 **记下来**：
- `App ID = cli_xxxxxxxxxx`
- `App Secret = xxxxxxxxxxxxxxxx`（**只显示一次，立刻复制**）

> Secret 丢了不要紧，这个页面有「重置」按钮可以生成新的。

---

## 第三步：开通权限并发布

1. 左侧「权限管理」
2. 搜索框输入 `bitable`，找到 **「查看、评论、编辑和管理多维表格」**（标识 `bitable:app`），点「开通权限」
3. 搜索 `drive`，开通 **`drive:drive`**（后面传图片要用）
4. 页面顶部「版本管理与发布」→「创建版本」
   - 版本号：`1.0.0`
   - 可用范围：**仅企业内成员可用**
   - 点「保存」→「申请线上发布」

> 只开这两个就够建表了。`im:message`（发通知）和 `docx:document`（存长文）可以以后再开。

---

## 第四步：把应用加为协作者（最容易漏）

**开了权限也必须加协作者，否则 API 一律报 FORBIDDEN。**

1. 打开你的 **MediaOps 内容运营中心** Base
2. 右上角「协作者」（人像图标）或「···」→「添加协作者」
3. 搜索 `MediaOps Worker`，选中
4. 权限选 **「可管理」**
5. 添加

---

## 第五步：填 3 个值，跑一条命令

```bash
cd /Users/lzh/MediaOps

# 1. 复制配置模板
cp config/config.example.json config/config.json

# 2. 打开 config/config.json，只改这三行（其余不用动）
```

```json
"feishu": {
  "app_id": "cli_你复制的",
  "app_secret": "你复制的",
  "base_app_token": "BAZ你复制的",
  ...
}
```

> 那 10 个 `tblXXXX` 占位符**不用管**，脚本会自动填成真实 ID。

```bash
# 3. 先预览一下要建什么（可选）
node scripts/setup-feishu.mjs --dry-run

# 4. 正式建表（约 3 分钟）
node scripts/setup-feishu.mjs
```

你会看到：

```
[3/5] 创建数据表与字段
✓ 1/10 accounts（账号管理）建表成功 tblXXXXXX
    新建 10 个字段
✓ 2/10 account_styles（账号风格库）建表成功 tblXXXXXX
    新建 18 个字段
...
[4/5] 回填 config.json
✓ 已写入 10 个 table_id 到 config/config.json

[5/5] 完成
✓ 新建 10 张表
✓ 新建 160 个字段，跳过 0 个已存在字段
✓ 全部完成。下一步运行校验：
  node scripts/verify-feishu.mjs
```

---

## 第六步：校验

```bash
node scripts/verify-feishu.mjs
```

期望结果：

```
== 结果 ==
✓ 10 张表结构完整：accounts、account_styles、...、reviews
✓ 飞书数据中心校验通过，可以进入 P2 阶段（Worker 开发）
```

**到这里飞书就搭完了。**

---

## 脚本自动做了什么

- 建 10 张表，表名严格按程序要求（`accounts`、`content_calendar` 等）
- 建 160 个字段，每个字段的类型、单选/多选选项全部按规范设置
- 每个表的主字段自动改名成主键名（`account_id`、`task_id` 等）
- 把 10 个真实 `table_id` 写回 `config/config.json`
- 建表时每步间隔 0.2 秒，避免触发飞书限流

## 脚本的安全设计

| 情况 | 行为 |
|------|------|
| 表已存在 | 复用，不重建 |
| 字段已存在 | 跳过，不覆盖你填的数据 |
| 中途失败 | 已建的表保留，重跑会跳过继续 |
| 限流 | 自动退避重试 3 次 |
| 写配置 | 先写临时文件再原子替换，不会写坏 |

**可以放心重跑**：`node scripts/setup-feishu.mjs` 跑几次都安全，已存在的全部跳过，只补缺失的。

---

## 常见报错

| 报错 | 原因 | 解决 |
|------|------|------|
| `[10003] invalid param` | 凭证错 | 重新复制 App ID / Secret |
| `[99991663]` | 权限没开 | 回第三步开 `bitable:app`，改完要重新发布版本 |
| `[1254036]` / `FORBIDDEN` | 没加协作者 | 回第四步 |
| `[1254040]` / `NOTEXIST` | Base Token 错 | 重新复制地址栏 `/base/` 后面那段 |
| `[1254290]` 限流 | 请求太快 | 等 1 分钟重跑，脚本会跳过已建的 |
| 部分字段失败 | 人员字段受限 | 看输出里「失败字段」列表，可手动补或忽略（不影响主流程） |

---

## 以后字段要调整怎么办

改 `adapters/feishu/schema.mjs`（表结构的唯一真相源），然后：

```bash
node scripts/setup-feishu.mjs   # 补齐新增字段，已有字段不动
node scripts/verify-feishu.mjs  # 校验
```

---

## 附：脚本没覆盖的部分（需要手动点）

这些是**视图和仪表盘**，飞书 Open API 对它们支持有限，需要手动建：

- **10 个视图**：打开 `content_calendar` 表 → 左侧「+」新建视图
  - 日历视图 ×2（月度/本周，日期字段选 `scheduled_at`）
  - 表格视图 ×6（今日待办、我的任务、待审核、等待人工发布、已发布、延期）
  - 看板视图 ×2（按 `platform`、按 `account_id` 分组）

- **四屏仪表盘**：Base 左侧「仪表盘」→ 新建 → 加统计卡片

具体配置见 `docs/feishu-setup-guide.md` 第六、七步。

> 这部分不急。**表建好、数据能读写，系统就能跑起来了**，视图和仪表盘是给人看的，可以后面慢慢加。
