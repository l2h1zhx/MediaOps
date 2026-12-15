# 平台能力矩阵

> **口径统一（2026-12-15）**：**发布只做 5 个国内平台（原生 CDP 底座，无插件通道）；指标采集器覆盖小红书/抖音/B站/视频号（快手暂无采集器）。**
> 「支持 N 个平台」要分清是发布还是指标采集，别混。热点采集源是另一回事，见 `config/trend-sources.json`。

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
>   `3x4:…,4x3:…,16x9:…`，发布时按平台自动取对应那张，**不需要再做任何裁切/补边**。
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

### 原生底座的位置与分工

只有一种驱动方式：主仓库自己的 CDP 底座直接驱动专用 Chrome，不需要装浏览器扩展（旧的 driver 分派与插件通道已整体删除）。

```
services/publisher/
  core/cdp.mjs       纯 CDP 驱动（WebSocket + /json/*），替代 chrome.debugger / chrome.tabs
  core/project.mjs   publish.json 校验（按 kind 分支，修掉原版「强制要 video」）
  metrics.mjs        流量采集器（bilibili/xhs/douyin/channels，无头 Chrome 读创作者后台）
  core/engine.mjs    编排器：预检登录 → 逐平台填表 → 等上传 → 补封面 → 停在待你发布
  platforms/common.mjs   共用小工具（pickTopics / checkTitle / stripTagLines / byText）
  platforms/xhs.mjs      小红书 video / image / article / audio 四条通道
  platforms/douyin.mjs   抖音 video / image
  platforms/bilibili.mjs B站 video
  platforms/channels.mjs 视频号 video（表单在 wujie Shadow DOM 里）
  platforms/kuaishou.mjs 快手 video
```

原生底座覆盖：**小红书、抖音、B站、视频号、快手**。

实测耗时（干净 profile、零扩展）：小红书图文 19s / 视频 36s / 长文 8s、
抖音图文 16s / 视频 24s、B站 30s（含 4:3 封面）、视频号 21s（含封面）、
快手 21s（含封面），全部 `stage=awaiting_user`。四平台登录预检并行 10 秒跑完。

海外平台（YouTube / X / Instagram / Threads）已整体移出发布范围（2026-12-14/15 清理）：
没有适配器的平台在准备/发布前就会被明确拒绝，**不会静默假装跑过**。

这意味着：
1. **发布填写能力**：原生底座覆盖 5 个国内平台全通道（图文 / 视频 / 小红书长文与播客）
2. **数据采集能力**：不依赖扩展；小红书/抖音/B站/视频号有采集器（快手暂无）
3. 要加平台，按同一份契约往 `platforms/` 里加适配器 + 在 `PLATFORM_SECTION` 加条目即可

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

编辑 `config/config.json` 的 `publish.disabled`（或直接跑 `npm run config` 菜单 3）：

```json
{ "publish": { "disabled": ["kuaishou"] } }
```

停用的平台：不做发布准备、不采集数据。

## 账号登录管理

所有平台登录态保存在**专用 Chrome Profile**（默认 `~/publish-hub/chrome-profile`，可用 `PUBLISH_CHROME_PROFILE` 覆盖），不在飞书表格、不在 Git 仓库。

首次使用需在专用 Chrome 中手动登录各平台账号。
