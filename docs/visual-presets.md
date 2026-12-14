# 视觉预设系统（账号矩阵用）

> 2026-12-14。解决「账号矩阵跨领域，一套版式不够用」+「封面太素、像微商海报」。

## 三层选择

```
预设库（10 套）→ 账号绑定默认（飞书 visual_preset）→ 单次覆盖（--preset）
```

1. **预设库**：`services/card/presets.mjs`，10 套，按领域调性分组
2. **账号绑定**：飞书「账号风格库」表的 `visual_preset` 字段，每个号选一套
3. **单次覆盖**：`card-set <content_id> --preset swiss-ikb`

优先级：`--preset` > 账号 `visual_preset` > 默认 `ink`

## 10 套预设

| id | 系统 | 强调色 | 适合 |
|---|---|---|---|
| `ink` | Editorial 衬线 | 墨褐 #8A6A3B | **通用默认** |
| `indigo` | Editorial | 靛蓝 #1F4E8C | 科技、研究、行业深度 |
| `kraft` | Editorial | 牛皮褐 #8B5E34 | 人文、阅读、书评 |
| `dune` | Editorial | 沙褐 #9C6B3F | 艺术、设计、审美 |
| `forest` | Editorial | 森林绿 #3D5C43 | 自然、户外、可持续 |
| `midnight` | Editorial 暗色 | 金 #D4A04A | 游戏、夜间、影调 |
| `swiss-ikb` | Swiss 无衬线 | 克莱因蓝 #002FA7 | **AI 工具、技术（最百搭）** |
| `swiss-lemon` | Swiss | 芥末黄 #8A6A00 | 年轻、消费、潮流 |
| `swiss-orange` | Swiss | 安全橙 #D94F1E | 警示、避坑、干货清单 |
| `swiss-green` | Swiss | 柠檬绿 #3F7A1E | 健康、生态 |

## 两套视觉系统

- **Editorial**：衬线标题（Songti）+ 暖纸色 + 深墨字。杂志感、叙事感。
- **Swiss**：无衬线（PingFang）+ 白底 + 黑字 + **单一**高饱和强调色。工程感、克制。

## 三条硬规则（不随预设变）

1. **越大越细**：主封面大字字重 300，页标题 320，副标题 500，小标签 600。
   （大字用 700 就是「微商海报」的直接原因）
2. **只有一套强调色**：一套图里不许混搭多个高饱和色。
3. **对比度 ≥ 3:1**：`auditPresets()` 会查，不合格的强调色在浅底上看不见。

## 加新预设

改 `PRESETS` 加一条，字段：`family/font/bg/fg/accent/muted/tag/label`。
加完必须跑：

```bash
node -e "import('./services/card/presets.mjs').then(p=>console.table(p.auditPresets()))"
node scripts/dev/test-presets.mjs
```

## 版式（5 种）

| 版式 | 用途 | 结构 |
|---|---|---|
| `statement` | 兜底 | 大字 + 短线 + 钩子，压渐变底 |
| `list` | 清单/步骤 | 大数字锚点 + 条目 |
| `contrast` | 前后对比 | 上「以前」下「现在」+ 箭头 |
| `result` | 结果/数据 | 上方留给主体，文字条压中下 |
| **`block`** | **大字型内容** | **大色块占下半 46%，标题压色块用反差色** |

`block` 是 2026-12-14 新增，专治「纯文字卡太素」：纯文字只有字，
信息流里没有「让眼睛停住的位置」；一个大色块补上这个锚点。
由封面模板决策自动启用（`template.id === 'statement'` 时）。

## 已知短板（待做）

- 封面文案仍取正文首句（62 字上限），爆款规律要求 8~14 字独立文案（见 `content-rules-benchmark.md`）
- 版式仍是 4 个（contrast/list/result/statement），未按预设区分 editorial/swiss 语汇
- 禁用词表只有 2 个，缺极限词/诱导词（平台会限流）

---

## 两套视觉系统的语汇差异（2026-12-14 落地）

不只是换色，**装饰元素的结构也不同**：

| 元素 | Editorial | Swiss |
|---|---|---|
| 标签 pill | 圆角填充（`rx = size*0.42`） | **直角描边**（`fill=none` + 1.5px 边线） |
| 强调线 | 稍短稍粗（`w*0.0038`） | **发丝线**（`w*0.0016`，长度 ×1.7） |
| 纯色卡底色 | 暖纸色 | 冷白 / 纯色 |
| 字体 | 衬线 Songti | 无衬线 PingFang |

依据：guizang-social-card-skill 的 bad smell 明确写「no rounded cards, no shadows」——
瑞士国际主义不用圆角卡片。原来一律圆角填充，所以所有预设在纯色卡上看起来是同一套「粉彩卡片」。

### 修掉的一个隐蔽 bug（值得记）

纯色卡背景原来写死 `#12211B`（深绿）/ `#F4ECE8`，**完全没读预设的 bg**。
后果：10 套预设渲染出来的纯色卡底色全一样，`swiss-ikb` 的白底变成深绿，
「两套视觉系统」在纯色卡路径上完全失效——而代码不报错，只能靠看图发现。

修法：`coverThemeFromPreset()` 带出 `bg`，`bgParts()` 优先用 `theme.bg`。
测试锁在 `test-presets.mjs` 的 [E] 组（10 套底色互不相同 + coverTheme 必须带 bg）。
