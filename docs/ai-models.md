# AI 模型配置手册（文本 / 图片生成）

MediaOps 的 AI 调用层**保留统一接口**：文本走 `/v1/chat/completions`，图片走 `/v1/images/generations`，
都用 OpenAI 兼容协议。**官方 API 和中转站（中站）走的协议完全一样**，区别只在 `base_url` 和 `api_key`。

所以你要做的只有一件事：**挑一个 provider（官方或中转站），填上你的 KEY**。切换在配置里改一个字段就行，代码零改动。

---

## 一、接口抽象结构

```
config/models/            ← 你在这里配（保留接口）
├── index.mjs             ← 加载器：扫描 provider 文件、解析 KEY、选生效 provider
├── openai-official.provider.json   ← 样例：OpenAI 官方
└── relay.provider.json             ← 样例：中转站

adapters/llm/client.mjs   ← 文本统一接口（LlmClient.complete / prompt）
adapters/image/client.mjs ← 图片统一接口（ImageClient.generate）
services/ai-gateway.mjs   ← 顶层统一入口（按任务路由 text/image）
scripts/ai-check.mjs      ← 自检：看生效配置 + 连通性
```

下游业务（内容生产、选题策划等）只依赖 `services/ai-gateway.mjs`，不关心你用的是官方还是中转站。

---

## 二、快速开始（三步）

### 1. 复制一个样例成自己的配置文件

```bash
# 用官方直连：
cp config/models/openai-official.provider.json config/models/my.provider.json

# 或用中转站：
cp config/models/relay.provider.json config/models/my.provider.json
```

### 2. 编辑 `config/models/my.provider.json`

```jsonc
{
  "label": "我的配置",
  "base_url": "https://api.openai.com/v1",   // ← 官方填 api.openai.com，中转站填你的中转地址
  "api_key": "sk-xxxx",                        // ← 直接填 KEY（二选一，推荐用环境变量）
  "api_key_env": "MEDIAOPS_MY_KEY",            // ← 或填环境变量名，KEY 放环境变量里（更安全）
  "text": { "model": "gpt-4o", "temperature": 0.7 },
  "image": { "model": "gpt-image-1", "size": "1024x1024" }
}
```

> `api_key` 和 `api_key_env` 二选一即可：
> - 填了 `api_key` → 直接用它
> - 只填 `api_key_env` → 从环境变量读，如 `export MEDIAOPS_MY_KEY=sk-xxxx`
> 文本和图片可各自在 `text.image` / `image` 里覆盖 `api_key` / `api_key_env`（默认沿用外层同一个 KEY）。

### 3. 自检

```bash
npm run ai:check     # 看生效的 provider、base_url、model、KEY 配没配
npm run ai:ping      # 额外做一次真实调用验证连通性（会花一点 API 额度）
```

---

## 三、官方 vs 中转站切换

系统能同时放多个 provider 文件，**生效的那个**按以下规则确定：

1. `config/config.json` 里 `models.provider` 指名了 → 用指名的那个
2. 没指名 → 用 `config/models/` 下**最后修改**的那个 provider 文件

所以切换就两步：

```bash
# 在 config/config.json 里改这一行
"models": { "provider": "relay" }      # 或 "my" / "openai-official"
```

或：直接让想用的那个 provider 文件是最后保存的（不指名）。

| 场景 | 做法 |
|---|---|
| 用 OpenAI 官方 | `provider: "openai-official"`，KEY 填 `OPENAI_API_KEY` |
| 用中转站 | `provider: "relay"`，`base_url` 改成你的中转地址，KEY 填中转站给的 |
| 自己的混合配置 | 复制样例为 `my.provider.json`，`provider: "my"` |

---

## 四、密钥安全

- **KEY 永不打进代码**，也不进 `config/config.json`（它已被 `.gitignore` 忽略）
- `config/models/my.provider.json` 已在 `.gitignore` 中，不会提交 Git
- `*.provider.json` 样例文件（`openai-official` / `relay`）可以提交，因为它们里面 KEY 是空的
- 推荐：真实 KEY 用环境变量，配置里只写 `api_key_env`

```bash
export MEDIAOPS_MY_KEY=sk-xxxx   # 写入 ~/.zshrc 或启动脚本
```

---

## 五、任务 → 模型路由

`config/config.json` 里 `task_models` 决定每个业务任务走文本还是图片：

```json
"task_models": {
  "trend_summary": "text",   // 热点摘要 → 文本
  "topic_analysis": "text",  // 选题分析 → 文本
  "content_generate": "text",// 内容生产 → 文本
  "platform_rewrite": "text",// 平台改写 → 文本
  "review_analysis": "text", // 复盘分析 → 文本
  "cover_image": "image",    // 封面 → 图片
  "inline_image": "image"    // 插图 → 图片
}
```

新增一个 AI 任务时，在 `services/ai-gateway.mjs` 里按 `ai.text(taskKey, sys, user)` 或 `ai.image(taskKey, {prompt})` 调用即可。

---

## 六、诊断

| 命令 | 作用 |
|---|---|
| `node scripts/ai-check.mjs` | 看生效配置（脱敏） |
| `node scripts/ai-check.mjs --ping` | 真实连通性自检 |
| `npm run ai:check` / `npm run ai:ping` | 同上，脚本别名 |

### Mock 模式（不花额度跑通全链路）

开发/验证阶段不想填真实 KEY 或不想花 API 额度时：

```bash
export MEDIAOPS_AI_MOCK=1
npm run ai:ping        # 文本/图片都返回模拟结果，不联网
```

- mock 模式下 `loadModels` 不强制要求 KEY，`LlmClient`/`ImageClient` 返回模拟输出
- 适合：把「采集 → 选题 → 生产 → 排期 → 发布」全链路跑通，验证逻辑正确后再填真实 KEY
- 生产环境不要开（会得到假内容）

常见报错：

| 报错 | 原因 / 修法 |
|---|---|
| `文本模型未配置 API KEY` | 生效 provider 的 KEY 没填。见第二节 |
| `指名「xxx」，但没有该 provider 文件` | `config.json` 的 `provider` 写错，或文件名不匹配（name 取文件名） |
| `LLM HTTP 401` | KEY 无效，或中转站不接受该 KEY |
| `LLM HTTP 404` | base_url 或 model 名不对，检查中转站文档 |

---

## 七、给「内容服务」开发者的约定

- **只依赖 `services/ai-gateway.mjs`**，不要直接 new LlmClient/ImageClient
- 文本：`await ai.text('content_generate', systemPrompt, userPrompt, {temperature: 0.8})`
- 图片：`const img = await ai.image('cover_image', { prompt: '...', size: '1024x1024' })`
  - `img.url`：图片 URL；`img.b64`：若中转站返回 base64 则有值
- 模型参数覆盖：`{model, temperature, max_tokens, size}` 都可在调用时临时覆盖
- 密钥、provider 切换是配置层的事，业务代码永远不用感知官方/中转的差异