# 自媒体封面/配图项目 TOP20 调研（配图分层方案）

> 调研时间：2026-11-30。Star 数来自 GitHub 官方 API（已授权 connector）。
> 重点：小红书/抖音封面是「底图 + 文字」怎么分层做的，不是只有纯色模板。

## 核心发现：四条配图路线

调研 TOP20 后，业界的配图不是"9 种纯色模板"一条路，而是**四条路线并存**，按内容选择：

| 路线 | 做法 | 代表项目 | 适合 |
|---|---|---|---|
| **A. 纯文字卡** | HTML/CSS 排版 → 截图，无底图 | 归藏 8.3k、card-xiaohongshu | 干货、清单、数据、知识卡 |
| **B. AI 底图 + 后期叠字** | AI 出无字底图 → 代码叠中文 | 光刻、blcaptain 图桥、本项目当前 | 氛围感、概念图、故事感 |
| **C. AI 直接生成带字封面** | 多参考图 + 提示词，模型画字 | gbro 1028、atutun 445、xhs-cover-skill 230 | 真人出镜、人脸一致性 |
| **D. 真实素材 + 叠字** | 视频抽帧/截图/照片 → 排版叠字 | oil-cover 312、blcaptain 实证、BLCaptain | 工具教程、真实证据、测评 |

**关键共识**（BLCaptain 原话）："影像优先，能配图就让图当第一眼主角；AI 生图只兜底。真实照片/截图永远优先。"

## TOP20 榜单（按 star）

| # | 项目 | Star | 路线 | 核心做法 |
|---|---|---:|---|---|
| 1 | guillaumemeyer/watermarks-remover | 29,206 | 清理 | 元数据/隐字符剥离（本项目已用） |
| 2 | op7418/guizang-social-card-skill | 8,310 | A | 单文件 HTML→PNG，28 版式/10 主题，3 画板 |
| 3 | wiltodelta/remove-ai-watermarks | 6,588 | 清理 | 图片可见+隐形水印（需 GPU） |
| 4 | GargantuaX/gemini-watermark-remover | 5,815 | 清理 | 浏览器端去 Gemini 水印 |
| 5 | pyang5166/gbro-cover-design | 1,028 | **C** | 3:4 竖版、10 构图风格、三轮提问、**人脸一致性** |
| 6 | panggungunvibe/atutun-xhs-cover | 445 | **C** | 阿囤囤风格封面提示词生成 |
| 7 | oil-oil/oil-cover | 312 | **D** | 视频抽帧当底图 + 叠字，3:4/4:3/16:9 三画幅 |
| 8 | D-Ogi/WatermarkRemover-AI | 2,184 | 清理 | Florence-2 + LaMA 修复 |
| 9 | Vivixiao980/xhs-cover-skill | 230 | **C** | 18 风格模板，人物图+模板→封面 |
| 10 | xianyu110/ecommerce-image-skills | 207 | **C/B** | identity lock 产品身份锁定，确定性后处理 |
| 11 | dososo/blcaptain-style-skill | 190 | **A/B/D** | 1 引擎+3 视觉语言，影像配方，14+ 图库 |
| 12 | panggungunvibe/atutun-xhs-cover-v2 | 137 | **C** | v2 提示词生成 |
| 13 | joeseesun/qiaomu-codex-imagegen | 142 | B | 调用 Codex 内置生图，小红书/海报技巧 |
| 14 | JuneYaooo/self-media-compliance-review | 140 | 校验 | 发布前违规审核 |
| 15 | freestylefly/xiaohongshu-skills | 98 | B | Nano Banana Pro 生图封面 |
| 16 | cclank/xhs-cover-skill | 81 | C | 爆款封面+信息图提示词 |
| 17 | mythkiven/rednote-director-skill | 38 | **A/B** | 图文轮播规划、视觉导演、封面内页 |
| 18 | xuboboo/xiaohongshu-viral-note-agent-skill | 31 | 综合 | 选题→封面→发布→复盘全链路 |
| 19 | qizong007/shuai-cover-resize | 15 | B | 一张母版图重构多平台封面（不拉伸不硬裁） |
| 20 | CzzzzzzJ/mdldm-maitian（麦田） | 2,343 | 架构 | 飞书卡片+发布中控（非封面但同构） |

## 各路线详细做法

### 路线 C：AI 直接生成带字封面（gbro / atutun / xhs-cover-skill）
- **gbro 10 种构图**：深色渐变（人物居中大字压后）/纯色扁平/产品主视觉/对比卡片/极简留白/海报拼贴/人物侧置留白/背影/局部出镜/正面对视
- **人脸一致性**：图1 放本人正脸照，图2+ 放产品图/UI 截图，用支持多参考图的模型（即梦/Seedream 4.0/Nano Banana/GPT-Image）
- **三轮提问**：①构图风格+标题 ②人脸参考图+素材 ③表情/背景色调/字体/字色
- **中文准确性护栏**：固定 3:4 + 安全区定义，few-shot 示例提示词库
- **风险**：模型写中文仍可能错字，gbro 特别加了"Chinese text accuracy guardrail"

### 路线 D：真实素材 + 叠字（oil-cover / BLCaptain 实证）
- **oil-cover**：本地多线程扫视频抽帧评分 → 多模态模型按语义选帧 → 图生图生成封面（真实屏幕证据 + Apple-like 视觉 + 标题）
- **一次出三画幅**：3:4 + 4:3 + 16:9 并行
- **不靠本地贴字拼图**，整图生成
- **BLCaptain 实证**：VERIFIED 印章 + 真实截图标注 + 流程证据链，"让读者相信流程"

### 路线 B：AI 底图 + 后期叠字（本项目当前 / 光刻 / BLCaptain 图桥）
- **光刻**：87 次实测结论——"模型写中文字必翻车"，底图只出无字，标题用 Pillow 后期叠
- **BLCaptain 图桥**：电影感满铺强图 + 黑边，一张图出 3:4/1:1/16:9
- **独家影像配方**：暖墨/电蓝三调/电影色调 + 散焦，同一张图套统一质感
- **提示词净化**：禁 hex 色号、禁"标题"二字、比例和 size 一致

### 路线 A：纯文字卡（归藏 / BLCaptain 静纸）
- 归藏：28 版式 + 10 主题 + 校验脚本 9 条规则
- BLCaptain 静纸：暖纸 + 衬线大字 + 朱砂 + 大留白，7 封面母体 + 11 正文骨架

## 对本项目的借鉴判断

| 路线 | 判断 | 说明 |
|---|---|---|
| B（AI 底图+叠字） | ✅ 已实现 | 生图+裁切+洗元数据+上传飞书 |
| A（纯文字卡） | ✅ 部分实现 | card 命令 + card-design（但纯色底图单一） |
| C（AI 直接带字） | ⭐ 建议补 | 有生图模型，可加"真人出镜/产品图"构图模板 |
| D（真实素材叠字） | ⭐⭐ 强烈建议补 | 有发布截图/作品数据，真实证据比 AI 图更有说服力 |
| 影像配方 | ⭐ 建议补 | 统一调色让系列视觉一致（sips 可做一些） |

## ✅ ModelScope Qwen-Image-2.1 实测通过（2026-11-30）—— C/D 路线可用！

用户提供魔搭 Token 实测，**这是真正能做 C/D 路线的模型**。

### 实测证据
1. 文生图：POST + `X-ModelScope-Async-Mode: true` → task_id → GET + `X-ModelScope-Task-Type: image_generation` → 成功出图（约 5-10 秒）
2. **图生图**：传 `image_url:[data URL]` → 成功保留参考图主体（实测：蓝色粒子女性侧脸 + 改成星空背景，主体完全一致）
3. **中文文字渲染**：加「AI写自媒体」大字，清晰无乱码（Qwen-Image 系列中文优势）
4. 免费每天 500 次

### 关键调用格式（踩坑记录）
- POST 必须带 `X-ModelScope-Async-Mode: true`，否则 task 查不到
- GET 必须带 `X-ModelScope-Task-Type: image_generation`，否则报 `task not found`
- 参考图：`image_url: ["data:image/jpeg;base64,..."]`（本地图转 data URL）
- 模型也打「AI生成」角标 → 需生成大一圈（1056×1648）再**从顶部**裁回（1056×1408）

### 项目已接入
- `adapters/image/modelscope-edit.mjs`：异步任务适配器
- `scripts/edit.mjs`：C/D 路线 CLI（`npm run edit -- --ref <图> "提示词" --content <ID>`）
- 完整后处理：裁水印 → 洗元数据 → 上传飞书配图文件夹 → 写回内容表
- key 存 `config/models/modelscope-qwen.provider.json`（已 gitignore）

## NVIDIA FLUX.1-Kontext-dev 实测记录（2026-11-30，未通过）

用户提供 key 实测了 NIM 预览接口，结论：**当前无法用于 C/D 路线**。

### 实测过程与证据
1. `POST https://ai.api.nvidia.com/v1/genai/black-forest-labs/flux.1-kontext-dev`
   - 只传 prompt → HTTP 422：`missing image` —— 确认是**纯图生图模型**，不能文生图
2. 传自己的图（base64）→ HTTP 422：`Expected: example_id, got: base64`
3. 查官方文档确认硬限制：
   > Preview API NIM supports only a predefined set of images. The image should be in form of `data:image/png;example_id,{example_id}` with example_id in range **[0,2]**.
   —— **只能编辑 NVIDIA 预置的 3 张示例图，不能传自己的截图/产品图/人脸照**
4. 用预置图 `example_id=0` 实跑 → 250 秒后 HTTP 500 `{"error":"Deadline Exceeded"}`

### 结论
- 免费预览接口两个硬伤：①只能编辑预置图（C/D 的核心需求正是编辑自己的图）②实际调用超时失败
- key 已存 `config/models/nvidia-kontext.provider.json`（已被 gitignore，不进版本库），保留供后续验证
- C/D 路线仍需找支持**上传自定义参考图**的服务（即梦/Seedream 4.0/Nano Banana/GPT-Image）
- 国内网络访问 ai.api.nvidia.com 需代理（实测走本地代理 CONNECT 隧道）

## 结论

用户判断正确：单一"9 种纯色模板"不够。正确做法是**按内容类型选路线**：
- 纯知识/数据 → A 纯文字卡
- 氛围/概念 → B AI 底图+叠字（已有）
- 真人出镜/产品 → C AI 带字（需多参考图模型，当前 NIM 预览版不满足）
- 工具教程/真实证据 → D 真实截图+叠字（不依赖模型，优先级最高）
