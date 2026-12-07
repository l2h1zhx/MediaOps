# 平台能力矩阵

MediaOps 支持 9 个平台的发布与数据采集。**必须理解各平台能力的真实差异，不可假设所有平台完全等同。**

## 平台清单

| ID | 平台 | 中文名 | 类型 |
|----|------|--------|------|
| `xhs` | 小红书 | 小红书 | 图文 / 视频 |
| `douyin` | 抖音 | 抖音 | 视频 / 图文 |
| `bilibili` | Bilibili | B站 | 视频 / 专栏 |
| `channels` | WeChat Channels | 视频号 | 视频 |
| `youtube` | YouTube | YouTube | 视频 / Shorts |
| `x` | X (Twitter) | X | 图文 / 视频 |
| `instagram` | Instagram | Instagram | 图文 / Reels |
| `threads` | Threads | Threads | 图文 |
| `zsz` | 自有站点 | 知识站 | 长文 |
| `wechat-mp` | WeChat MP | 微信公众号 | 图文长文 |

## 能力支持矩阵

| 能力 | xhs | douyin | bilibili | channels | wechat-mp | youtube | x | instagram | threads | zsz |
|------|-----|--------|----------|----------|-----------|---------|---|-----------|---------|-----|
| **发布准备** | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| **人工确认要求** | 必须 | 必须 | 必须 | 必须 | 必须 | 自动 | 自动 | 自动 | 自动 | 自动 |
| **指标采集** | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| **粉丝采集** | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| **账号作品列表** | ✅ | ✅ | ✅ | — | — | — | — | — | — | — |
| **多账号支持** | — | — | ✅ 副号 | — | — | — | — | — | — | — |
| **防重复检查** | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |

## 发布行为差异（关键）

### 国内平台：填好就停，人工确认

- **小红书**：自动填写标题、正文、标签、封面（视频走这条）→ **停止** → 等待人工点击「发布」
- **抖音**：自动填写标题、正文、标签、封面 → **停止** → 等待人工点击「发布」
- **B站**：自动填写标题、简介、标签、分区 → **停止** → 等待人工点击「投稿」
- **视频号**：自动填写描述、封面 → **停止** → 等待人工点击「发表」

- **微信公众号**：优先走官方 API 创建草稿；API 不可用时专用 Chrome 填写后台 → **停止** → 等待人工点击「群发」

> **视频 vs 图文的通道差异（2026-12-07 已解决）**
> - **视频**：只有 **1 张封面**。麦田按 `封面/cover-3x4.png`（小红书/抖音竖/视频号卡片）、
>   `cover-4x3.png`（B站/抖音横/视频号分享卡）、`cover-16x9.jpg`（YouTube/Instagram）三个固定文件名扫描，
>   **名字写错等于没有封面，而且不报错**。
>   三张由 `npm run card:set -- <id> --covers` 一次出齐准尺寸；`cover_file_token` 支持写成
>   `3x4:…,4x3:…,16x9:…`，发布时按平台自动取对应那张，**不需要平台或插件再做任何裁切/补边**。
> - **图文**：多张图轮播，走**独立通道**，不是把图塞进视频管道。
>   `publish.json` 写 `"kind": "image"` + `"images": [...]`，引擎自动开图文页。
>   小红书 `target=image`（≤18 张，首图即封面、**没有封面编辑**）；抖音 `?default-tab=3`（≤35 张）。
>   拿图塞视频管道会得到「检测到视频文件无视频流信息」→「找不到编辑封面」，别再走那条。
> - **长文 / 播客**：小红书独有，`"kind": "article"` / `"kind": "audio"`。
>   长文先点「新的创作」进富文本编辑器（标题是 `textarea`，上限 64 字）；
>   播客是拖拽区，音频要 10 分钟 ~ 2 小时、≤1GB。

**V1.0 绝对不允许自动点击国内平台的最终发布按钮。**

**注意**：微信公众号与视频号是两个不同平台，适配逻辑完全独立。

### 海外平台：回读校验后自动提交

- **YouTube**：上传完成后回读文案与定时 → 一致则自动提交
- **X**：视频处理完成后核对文案与定时 → 点击一次 Schedule
- **Instagram**：回读校验 → 自动提交
- **Threads**：回读校验 → 自动提交
- **知识站**：站点后台自动提交

## 防重复机制

各平台幂等检查方式不同：

| 平台 | 检查位置 |
|------|----------|
| X | 定时列表 `/compose/post/unsent/scheduled` + 个人主页 |
| YouTube | Studio 内容列表同名检查 |
| Instagram | 主页已有同名内容检查 |
| 知识站 | 站点后台同名检查 |
| 小红书/抖音/B站/视频号 | 专用 Chrome 后台列表检查 |

## 平台适配器实现位置

**重要架构说明（2026-12-07 更新）**：发布填写已经**搬进主仓库**，不再依赖浏览器扩展。

### 三种驱动模式（`adapters/publisher/config.json` 的 `driver`）

| 模式 | 含义 | 需要装插件吗 |
|------|------|--------------|
| `native`（**默认**） | 主仓库自己的 CDP 底座直接驱动专用 Chrome | **不需要** |
| `direct` | 在本进程里加载插件代码，借插件的 cdp.js | 需要 |
| `plugin` | 通过插件面板的开发桥（最老的方案） | 需要，且面板要开着 |

### native 底座的位置与分工

```
services/publisher/
  core/cdp.mjs       纯 CDP 驱动（WebSocket + /json/*），替代 chrome.debugger / chrome.tabs
  core/project.mjs   publish.json 校验（按 kind 分支，修掉原版「强制要 video」）
  core/engine.mjs    编排器：预检登录 → 逐平台填表 → 等上传 → 补封面 → 停在待你发布
  platforms/common.mjs   共用小工具（pickTopics / checkTitle / stripTagLines / byText）
  platforms/xhs.mjs      小红书 video / image / article / audio 四条通道
  platforms/douyin.mjs   抖音 video / image
  platforms/bilibili.mjs B站 video
  platforms/channels.mjs 视频号 video（表单在 wujie Shadow DOM 里）
  platforms/kuaishou.mjs 快手 video
```

native 已经覆盖的：**小红书、抖音、B站、视频号、快手** —— **五个国内平台全部脱离插件**。

实测耗时（干净 profile、零扩展）：小红书图文 19s / 视频 36s / 长文 8s、
抖音图文 16s / 视频 24s、B站 30s（含 4:3 封面）、视频号 21s（含封面）、
快手 21s（含封面），全部 `stage=awaiting_user`。四平台登录预检并行 10 秒跑完。

其余平台（YouTube / X / Instagram / Threads）按用户指令暂不做原生适配器，
`runBatch` **按平台粒度回落**：机器上装了发布助手就用插件代码跑，
插件也没有才明确报「还没做」并跳过 —— **不会静默假装跑过**。
按平台粒度而不是整批回落的理由：一批里可能既有小红书（native）又有 YouTube（只有插件），
整批退回插件等于把已经去插件化的部分又绑回去了。

要做到「全平台都脱离插件」，剩下的平台按同一份契约往 `platforms/` 里加适配器即可。

这意味着：
1. **数据采集能力**完全不依赖扩展，9 个平台齐全
2. **发布填写能力**：native 覆盖国内四大平台全通道；海外平台要么继续用插件（`driver: direct`），要么按契约补适配器
3. 扩展未支持某平台时，系统会跳过并提示原因

## 账号配置

### B站多账号

```json
{
  "bilibiliAccounts": [
    { "id": "default", "name": "主号", "uid": "123456" },
    { "id": "second", "name": "副号", "uid": "789012" }
  ]
}
```

副号需要独立的 Chrome 调试端口和登录目录，不参与发布，仅采集数据。

### 平台停用

```json
{
  "disabled": ["instagram", "threads"]
}
```

停用的平台：不做发布准备、不打开登录页、不采集数据。

## 账号登录管理

所有平台登录态保存在**专用 Chrome Profile**（`local/chrome-profile/`），不在飞书表格、不在 Git 仓库。

首次使用需在专用 Chrome 中手动登录各平台账号。
