# 平台能力矩阵

> **口径统一（2026-12-15）**：**发布只做 5 个国内平台（原生 CDP 底座，无插件通道）；指标采集器覆盖小红书/抖音/B站/视频号（快手暂无采集器）。**
> 「支持 N 个平台」要分清是发布还是指标采集，别混。热点采集源是另一回事，见飞书「采集配置」表 / `config/trend-sources.json`。

## 平台清单（发布 + 采集）

| ID | 平台 | 发布通道（原生适配器） | 指标采集器 |
|----|------|------------------------|------------|
| `xhs` | 小红书 | video / image / article / audio | ✅ |
| `douyin` | 抖音 | video / image | ✅ |
| `bilibili` | B站 | video | ✅ |
| `channels` | 视频号 | video | ✅ |
| `kuaishou` | 快手 | video | —（无采集器，自动跳过不报错） |

海外平台（YouTube / X / Instagram / Threads）与知识站、微信公众号**已整体移出发布范围**（2026-12-14/15 清理）：
没有适配器的平台在准备/发布前会被明确拒绝，不会静默假装跑过。

## 发布行为（全部一样）

**填好就停，人工确认** —— 程序绝不自动点最终「发布」按钮：

- **小红书**：标题 / 正文 / 话题 / 封面（视频走封面编辑器）；图文走独立 image 通道（≤18 张，首图即封面）
- **抖音**：标题 / 正文 / 话题 / 封面；图文走独立 image 通道（≤35 张，首图即封面）
- **B站**：标题 / 简介 / 标签 / 分区
- **视频号**：短标题 / 描述 / 话题 / 封面（表单在 wujie Shadow DOM 里）
- **快手**：标题 / 作品描述 / 话题 / 封面

封面文件名是发布底座约定，**名字写错等于没有封面且不报错**：
`封面/cover-3x4.png`（小红书/视频号/抖音竖）、`cover-4x3.png`（B站/抖音横/视频号分享卡）、`cover-16x9.jpg`（16:9）、`cover-9x16.png`（抖音图文首图）。
`npm run card:set -- <id> --covers` 一次出齐三比例；`cover_file_token` 可写 `3x4:…,4x3:…,16x9:…`。

**图文** 与 **视频** 是两条通道：`publish.json` 写 `"kind": "image"` + `"images": [...]`，引擎自动开图文页；
小红书长文 `"kind": "article"`、播客 `"kind": "audio"`。

## 防重复

各平台按「作品管理页 / 内容列表」查同名或同 ID 作品；发布记录按 `publish_id` 唯一，日历任务用 `idempotency_key` 防重。

## 适配器实现位置

只有一种驱动方式：主仓库自己的 CDP 底座直接驱动专用 Chrome，不装任何浏览器扩展。

```
services/publisher/
  core/cdp.mjs       纯 CDP 驱动（WebSocket + /json/*）
  core/project.mjs   publish.json 校验（按 kind 分支）
  core/engine.mjs    编排器：预检登录 → 逐平台填表 → 等上传 → 补封面 → 停在待你发布
  metrics.mjs        流量采集器（bilibili/xhs/douyin/channels，无头 Chrome 读创作者后台）
  platforms/xhs.mjs / douyin.mjs / bilibili.mjs / channels.mjs / kuaishou.mjs
  platforms/common.mjs   共用小工具（pickTopics / checkTitle / stripTagLines / byText）
```

实测耗时（干净 profile、零扩展）：小红书图文 19s / 视频 36s / 长文 8s、
抖音图文 16s / 视频 24s、B站 30s（含 4:3 封面）、视频号 21s、快手 21s，全部 `stage=awaiting_user`。

要加平台：在 `platforms/` 加适配器 + `platforms/index.mjs` 注册一行 + `publish-service` 的 `PLATFORM_SECTION` 加条目（+ 可选 `metrics.mjs` 采集器；飞书 `accounts.platform` 选项）。

## 账号与配置

- 账号主数据在飞书「**账号管理**」表（`accounts`）：基础信息 + 写作风格 + `visual_preset`（原账号风格库已并入）。
- 错峰分组在 `config/account-matrix.json`（username 分组 → 15 分钟时间槽）。
- 平台停用：编辑 `config/config.json` 的 `publish.disabled`（或 `npm run config-wizard` 菜单 3），停用平台不准备发布、不采集。
- 所有平台登录态保存在**专用 Chrome Profile**（默认 `~/publish-hub/chrome-profile`，可用 `PUBLISH_CHROME_PROFILE` 覆盖），不在飞书、不在 Git。
