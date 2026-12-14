# GitHub 自媒体封面/配图项目 TOP10 调研

> 调研时间：2026-11-30。Star 数来自 GitHub 官方 API（已授权 connector），为当时准确值。
> 主题：小红书/抖音等封面、图片生成、使用、裁切、去水印。

## TOP10 榜单（按 star 排序）

| # | 项目 | Star | 许可证 | 路线 | 核心做法 |
|---|---|---:|---|---|---|
| 1 | [guillaumemeyer/watermarks-remover](https://github.com/guillaumemeyer/watermarks-remover) | **29,206** | MIT | 元数据清理 | 文本隐字符 + C2PA/EXIF/XMP 元数据剥离，纯 Python 标准库 |
| 2 | [op7418/guizang-social-card-skill](https://github.com/op7418/guizang-social-card-skill) | **8,309** | AGPL-3.0 | HTML+CSS | 单文件 HTML → PNG，28 版式/10 主题，3 尺寸画板，Playwright 渲染 |
| 3 | [wiltodelta/remove-ai-watermarks](https://github.com/wiltodelta/remove-ai-watermarks) | **6,588** | Apache-2.0 | 像素修复 | 可见+隐形水印，元数据；隐形需 CUDA GPU |
| 4 | [GargantuaX/gemini-watermark-remover](https://github.com/GargantuaX/gemini-watermark-remover) | **5,815** | — | 客户端 | 100% 浏览器端去 Gemini 水印，不上传图片 |
| 5 | [D-Ogi/WatermarkRemover-AI](https://github.com/D-Ogi/WatermarkRemover-AI) | **2,184** | — | AI 修复 | Florence-2 检测 + LaMA inpaint 局部修复 |
| 6 | [CzzzzzzJ/mdldm-maitian（麦田）](https://github.com/CzzzzzzJ/mdldm-maitian) | **2,343** | MIT | 发布流水线 | 纯 JS + node:sqlite + 飞书卡片；封面门禁+3:4/4:3 双母版 |
| 7 | [oil-oil/oil-cover](https://github.com/oil-oil/oil-cover) | **311** | — | 视频封面 | 视频封面/缩略图 skill，抽帧+排版 |
| 8 | [hongfamonvAI/oh-my-cover-design](https://github.com/hongfamonvAI/oh-my-cover-design) | **293** | — | Agent 生成 | 自动小红书爆款封面 |
| 9 | [Vivixiao980/xhs-cover-skill](https://github.com/Vivixiao980/xhs-cover-skill) | **230** | MIT | 风格模板 | 18 预设风格，人物图+模板→封面，3:4/1:1/9:16/4:3 |
| 10 | [EwingYangs/social-media-cover](https://github.com/EwingYangs/social-media-cover) | 5 | — | HTML+CSS | 小红书/抖音/B站/公众号，写 HTML 再截图，中文零乱码 |

> 补充：光刻 dsh-guangke（npm 周下载 65，MIT）不在 GitHub star 榜，但做法很有参考价值（见下）。

## 三条技术路线

### 路线 A：AI 画图 + 后期裁切（本项目当前路线）
- 代表：dsh-guangke 光刻、Vivixiao980/xhs-cover-skill
- 做法：AI 出底图 → 裁掉水印 → 中文标题后期叠
- 光刻原话：「智谱通道有水印，裁剪后可用」；「模型写中文字 100% 崩，插件只保证底图干净」
- 优点：有真实画面感；缺点：依赖 API、有水印问题

### 路线 B：HTML+CSS + 截图（零 AI 画图）
- 代表：guizang-social-card-skill（8.3k star）、EwingYangs/social-media-cover
- 做法：写 HTML → Playwright 截图成 PNG（1080×1440）
- 归藏的三画板：`.poster.xhs` 1080×1440 / `.poster.wide` 2100×900 / `.poster.square` 1080×1080
- 优点：**文字 100% 精准、完全无水印、零 API 费用、改一行秒出图**；缺点：没有 AI 生成的自由画面

### 路线 C：去水印工具（事后清理）
- 元数据类：`watermarks-remover`（29k star）— **本项目已采用**
- 像素类：`remove-ai-watermarks`（6.6k star）、`gemini-watermark-remover`（5.8k）— 需 GPU 或只针对特定模型

## 尺寸规范汇总（多来源交叉验证）

| 平台/用途 | 推荐尺寸 | 比例 |
|---|---|---|
| 小红书图文封面 | 1080×1440 | 3:4 |
| 公众号头图 | 2100×900 | 21:9 |
| 公众号分享卡 | 1080×1080 | 1:1 |
| 抖音竖屏 | 1080×1920 | 9:16 |
| 抖音/视频号横卡 | 1440×1080 | 4:3 |
| B站首页 | 1280×960 | 4:3 |

## 值得借鉴的具体做法

### 1. 麦田的「封面门禁」（最值得抄）⭐⭐⭐⭐⭐
- 写完文案先给 2–3 套封面文案让用户选，**确认前不出图**（避免批量翻车）
- 只维护竖 3:4 + 横 4:3 两种母版；16:9 用 ffmpeg 从 4:3 补模糊背景派生
- `validate.mjs` 校验封面比例，不合格不让进发布流程
- **完全契合我们项目**：纯 JS + node:sqlite + 飞书卡片，几乎同构

### 2. 归藏的「校验脚本 + 文字避让」⭐⭐⭐⭐
- `validate-social-deck.mjs` 用 Playwright 真实 DOM 测量，9 条规则（溢出/字号下限/底部碰撞等）
- 满铺图先做 quiet-zone 与主体映射，文字避开人脸/产品
- 图源工作流：用户图优先 → Unsplash/Pexels → 搜索，落本地 + 写 SOURCES.md

### 3. 光刻的「提示词净化」⭐⭐⭐⭐
- 中文提示词里**禁止 hex 色号**（实测 `#FF2E88` 会被画进画面）
- 禁止「标题」二字（qwen-image 见到就画乱码字）
- 留白写「偏暗、低细节的背景区域」，写「干净留白」会刷纯白硬边
- 提示词写 2.35:1 但 size 发 1664x928 → 图被切两段有硬接缝；**比例必须和 size 一致**

### 4. 大一圈裁切（已实现）⭐⭐⭐
- 智谱角标烧在像素里 → 先生成 1056×1648 → `crop_top.py` **从顶部**裁成 1056×1408
- 社区共识做法，本项目已内置 `--crop`（注意：`sips --cropToHeightWidth` 是居中裁，会切坏顶部内容）

## 对本项目（零 npm + Node22 + 飞书）的借鉴判断

| 做法 | 判断 | 理由 |
|---|---|---|
| watermarks-remover 洗元数据 | ✅ **已采用** | 纯 Python 标准库，实测有效 |
| 大一圈裁切去可见水印 | ✅ **已采用** | sips 系统自带，零依赖 |
| 麦田封面门禁 + 双母版 | ⭐ 建议下一步 | 纯 JS 可实现；ffmpeg/sips 都在系统里 |
| 光刻提示词净化规则 | ⭐ 建议下一步 | 改 prompt 模板即可，零成本 |
| 归藏 HTML+CSS 出图 | 🔶 可选方向 | 需 Playwright（破坏零依赖），但彻底无水印/文字精准 |
| remove-ai-watermarks 像素修复 | ❌ 不适用 | 需 CUDA GPU + Rust 编译环境，太重 |
| gemini-watermark-remover | ❌ 不适用 | 只针对 Gemini 特定水印 |

## 结论

社区事实上的最佳组合是：
1. **底图**：无水印模型（Seedream/Qwen）优先；用智谱就「大一圈裁切」
2. **清理**：`watermarks-remover` 洗掉 C2PA/EXIF 隐藏元数据（本项目已做）
3. **文字**：一律后期叠，不让 AI 写中文
4. **校验**：麦田式门禁 + 归藏式尺寸校验，不合格不进发布
5. **终极方案**：纯文字卡走 HTML+CSS 截图，完全绕开 AI 画图（可选方向）

本项目 1、2 已实现，3 部分实现，4、5 是后续可选项。
