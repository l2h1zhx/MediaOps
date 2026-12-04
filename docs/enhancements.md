# P8 增强：吸收 Easel / CreatorHub / 麦田

本项目从三个优秀开源项目吸收了设计，本文记录**吸收了什么、怎么接入、怎么用**。
原则不变：能直接拿的拿，不能拿的轻量二次开发，不搬整项目骨架。

## 一、来自 Easel（https://github.com/ZJU-REAL/Easel）

### AI 选题策划（七维打分）
- **吸收点**：`skill-topic-evaluator` 七维评分（流量/匹配/差异化/时效/变现/成本/合规）
- **实现**：`services/topic-service/index.mjs` + `scripts/topic.mjs` + `worker/jobs/topic-plan.mjs`
- **用法**：
  ```bash
  npm run topic -- --evaluate --dry-run    # 预览打分，不写
  npm run topic -- --evaluate --limit 20   # 真实写飞书选题库
  npm run topic -- --matrix                # 内容支柱×格式矩阵
  ```
- **设计**：AI 产出 `decision=待决策`，**不自动进入内容生产**——人工确认是硬闸门。
- **健壮性**：NIM 偶发返回空/改字段名 → 3 次重试 + 精简提示词降级 + 同义字段映射 + 本地统计兜底。

### 竞品规律 + 内容缺口
- **吸收点**：`skill-competitor-analysis` / `skill-content-gap-analysis`
- **用法**：`npm run topic -- --competitors`
- **数据**：基于真实热点 + 自有内容，产出爆款规律/内容缺口/差异化机会/建议选题。
- **诚实性**：AI 无返回时用本地统计兜底，并标注"数据来源：本地统计兜底"，不伪造 AI 结论。

### 模板排版 + 固定画幅
- **吸收点**：`template-library` + `card-xiaohongshu` 1080×1440
- **实现**：`services/template-service.mjs` + `scripts/card.mjs`
- **用法**：
  ```bash
  npm run card -- c_xxx --size xhs --theme warm      # 小红书 3:4
  npm run card -- c_xxx --size bilibili --dry-run    # B站 16:9
  ```
- **不需图像 API**：纯 SVG 排版（标题/正文/话题自动折行），浏览器/飞书可直接预览；
  发布需 PNG 时用 `--png`（系统 Chrome headless 转）。
- 画幅：xhs 1080×1440 / bilibili 1920×1080 / square 1080×1080；主题：fresh/warm/clean。

### 断点续跑
- **吸收点**：`.easel.json` 的 steps[] 薄索引
- **实现**：`services/run-manifest.mjs`，job 步骤写 `local/runs/<job>-<时间>.json`，
  `RunManifest.latestIncomplete(job)` 可找中断的 manifest 续跑（跳过已完成步骤）。

## 二、来自 CreatorHub（https://github.com/3441293738/creatorhub）

### 数据大屏信息架构
- **吸收点**：指挥概览（KPI 卡 + 异常快筛 + 平台健康 + 趋势）
- **实现**：`services/dashboard-service.mjs` + `scripts/dashboard.mjs`
- **用法**：`npm run dashboard` → 生成自包含 `local/dashboard.html`（零依赖，浏览器直接打开）
- 数据源：飞书 content_metrics / publish_records / contents / 复盘库。

### 写操作幂等门禁
- **吸收点**：`write_uncertain:` 提交前防重 + 结果待确认
- **实现**：publish-service 发布前双保险（库状态 + 平台结果判读），详见下节。

### 账号矩阵
- **吸收点**：分组管理 + 角色标注 + 错峰群发
- **实现**：`config/account-matrix.json`（本机配置，已 gitignore；模板见 `account-matrix.example.json`）
- **要防的不是「同一篇内容发多平台」**——那个没关系；要防的是
  **同一时刻同时对多个账号做发布动作**（平台侧看就是一个 IP 一分钟内登两个号、点两次发布）。
- **槽位分配算法**（`services/publish-service/stagger.mjs`）：
  同一天所有任务按「基准时间 → 账号编号 → 任务编号」排序后依次分槽，
  第 N 个任务落到 `基准时间 + N × stagger_minutes`。排序键固定，
  所以 dry-run 和真实发布算出的时间永远一致，不会来回跳。
- **老实现是错的，已修**：原来 `staggerMinutes()` 直接返回组内间隔，
  同组两个账号都被加同一个值（20:00 双双变 20:15），**依然撞在一起**，
  错峰等于没做。且 `account-matrix.json` 当时根本不存在，间隔恒为 0。
- 没有分组配置的账号默认按 **15 分钟**错峰（安全默认，不是 0）；
  组内显式写 `stagger_minutes: 0` 表示这组不参与错峰。
- 错峰结果会**回写日历的定时时间**（只在真的变了才写），
  否则界面上看到的时间与实际发布时刻对不上号。

## 三、来自麦田（https://github.com/CzzzzzzJ/mdldm-maitian）

### 发布状态机 + 不虚构
- **吸收点**：`published_at` 时间回读、不虚构已发布
- **实现**：`publishTask` 判读 hub 输出——国内平台停在"待你点发布"时标 `awaiting_user`
  → 写"等待人工确认"，**不写 published_at**。修复了此前假"已发布"的 bug。
- 前置检查：视频平台无 `成片.mp4` 时返回 `blocked`，**不自动造黑屏假视频**。

### 防重双保险
1. 库状态：publish_records 已有"已发布/等待人工确认"→ 跳过
2. 平台侧：hub run 输出判读 awaiting_user / published / failed

### 采集容错
- **吸收点**：失败保留上次成功值、只统计启用平台
- **实现**：metrics-service collectAll 失败时保留旧快照并标 `kept_previous`；
  `config.json platforms.enabled` 可过滤平台。

### 大屏"不虚构"规则
- 单快照不声称增长（明确提示）
- 采样点 <4 提示"趋势仅供参考"
- 估算数据标注来源

### 公众号草稿钩子
- **吸收点**：`examples/wechat` 只用本地钩子不改主干
- **实现**：`adapters/wechat-draft.mjs`（只建草稿、绝不群发）
- 当前 0.5.1 扩展不支持公众号，适配器明确提示"等插件更新"——与麦田行为一致。

## 四、图片 provider 独立配置

NIM 没有 `/images/generations` 接口。解法：
1. 复制 `config/models/image-openai.provider.json` 填图像 KEY
2. `config/config.json` 设 `models.image_provider: "image-openai"`
3. 文本仍走 `models.provider`（如 my/NIM），图片独立走图像 provider

图片未配置不阻塞文本链路（`image.available=false`，调用时给明确错误）。
