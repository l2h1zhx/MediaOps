# 生图水印问题与解决方案

## 现象

智谱 cogview-3-flash（免费）生成的图片右下角有「AI生成」角标，如下图位置。这是智谱按中国《人工智能生成合成内容标识办法》加的**显式标识**。

## 结论先行

**API 关不掉，但有三个层次的解决办法，按推荐度排序：**

| 方案 | 做法 | 合规 | 成本 | 推荐度 |
|---|---|---|---|---|
| ① 换无水印模型 | 改用火山方舟 Seedream / 阿里百炼 Qwen-Image | ✅ 干净 | 按量付费 | ⭐⭐⭐⭐⭐ |
| ② 放大后中心裁剪 | 生成更大尺寸，裁掉角落水印 | ⚠️ 灰区 | 免费 | ⭐⭐⭐ |
| ③ 用去水印工具 | GitHub 开源工具局部修复 | ⚠️ 条款风险 | 免费 | ⭐⭐ |

## 方案①：换无水印生图服务（推荐）

项目已内置两个无水印 provider 模板：

- `config/models/doubao-seedream.provider.json` — 火山方舟 Seedream，无可见水印，支持任意宽高比
- `config/models/qwen-image.provider.json` — 阿里百炼 Qwen-Image，无可见水印

启用步骤（全程中文向导，不用改代码）：

1. 去火山方舟或阿里百炼控制台开通生图服务，拿到 API KEY
2. `npm run config-wizard` → 菜单 2「生图 KEY」→ 选对应 provider 填 KEY
3. 菜单 8「切换生图服务商」→ 选它
4. 立即生效，无需重启

两个服务都兼容项目的 OpenAI 风格接口（`{model, prompt, n, size}` → `{data:[{url}]}`），无需改代码。

## 方案②：放大后中心裁剪（免费，但属灰区）

社区实测：把生成尺寸设大，再从中心裁剪，角标自然被裁掉。

- 智谱支持 512–2880px、16 的倍数、像素数 ≤ 2^21
- 例：需要 1024×1360（3:4），可先生成 1152×1536，再中心裁到 1024×1360

本项目暂未内置裁剪（需要图像库，会引入 npm 依赖，违背零依赖原则）。如需可做纯 Node 的 PNG 裁剪，但注意这属于规避标识的灰区。

## 方案③：GitHub 开源去水印工具

调研到的热门项目（2026-11 核实）：

### wiltodelta/remove-ai-watermarks（Apache 2.0）
- 能力：去可见水印 + 隐形水印 + 元数据（C2PA/EXIF/XMP）
- 可见水印流程：检测 → 掩膜 → 局部修复（OpenCV / MI-GAN / LaMa），不是全图重绘
- 明确支持中国模型：豆包、即梦、Qwen、可灵、元宝、百度、LiblibAI 等
- 有**通用无品牌「AI生成」角落水印 fallback**——智谱的角标可能命中，但项目未明确列出 CogView，不保证
- 手动擦除：`remove-ai-watermarks erase image.png --region x,y,w,h -o clean.png`
- 安装：`uv tool install "remove-ai-watermarks[visible]"`（可见水印处理**不需要 GPU**）
- ⚠️ 项目 README 明确警告：中国等司法辖区可能限制移除 AI 标识；仅限自己生成的内容

### guillaumemeyer/watermarks-remover（MIT，16.4k Star）
- 主要针对文本/文件的 AI 溯源印记（Unicode 隐字符、统计水印、C2PA 元数据）
- 对图片可见角标不适用

## 合规提醒

1. 智谱 CogView 的服务条款把「AI生成」标识作为免费额度的组成部分，`watermark_enabled: false` 参数实测无效。
2. 中国《人工智能生成合成内容标识办法》要求 AI 生成内容显式/隐式标识。
3. 最稳妥的做法是**方案①**：换一家在条款里明确允许无水印输出的服务商，而不是在客户端抹掉标识。

## 附：平台封面尺寸

| 平台 | 推荐比例 | 智谱可用尺寸 | Seedream/Qwen |
|---|---|---|---|
| 小红书 | 3:4 | 1024×1360 | 1024×1360 |
| 抖音 | 9:16 | 1088×1920 | 1080×1920 |
| 通用方图 | 1:1 | 1024×1024 | 1024×1024 |

用 `npm run image -- --cover <内容ID> --auto --platform xhs|douyin` 自动按平台选尺寸。
