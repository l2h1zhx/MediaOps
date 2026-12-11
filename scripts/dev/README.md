# scripts/dev —— 原生发布底座的实测脚本

这些脚本用来验证 `services/publisher/` 的原生适配器（不经浏览器插件）。
它们会**真的开浏览器、真的填表**，最后停在「待你发布」，不会点发布按钮。

跑之前确认：
1. 专用 Chrome 已启动（脚本里的 `ensure()` / `publishProject` 会自动拉起）
2. 目标平台在专用 Chrome 里**已登录**（掉登录会得到「没有登录」并跳过该平台）
3. 测试工程的素材文件真实存在（缺文件会在开浏览器前就被 `validate()` 拦住）

## 脚本

| 脚本 | 用途 |
|---|---|
| `test-all-login.mjs` | 五个平台的登录预检，10 秒并行跑完。最快的健康检查 |
| `test-xhs.mjs` | 小红书图文/视频回归 |
| `test-bilibili.mjs` | B站回归（视频 + 4:3 封面 + 标签 + 分区 + 定时） |
| `test-channels.mjs` | 视频号回归（Shadow DOM 表单 + 短标题 + 话题 + 封面 + 定时） |
| `test-kuaishou.mjs` | 快手回归（作品描述 + 真话题标签 + 封面弹层 + 定时） |
| `test-service-native.mjs` | 业务层 `publish-service` 端到端（含小红书图文通道走 native） |
| `test-links.mjs` | 链接回读：按标题在作品管理页找作品 |
| `test-links-empty.mjs` | 链接回读：0 作品的账号必须返 `null`，不能误报「页面没加载出来」 |
| `test-dy-links-live.mjs` | 抖音链接回读真实样例（账号里有「征婚」这条） |
| `test-links-write.mjs` | 链接回读 → 写回飞书，断言 `post_url` + `platform_post_id` 真写进去，跑完自清 |
| `test-syncresult-keeps-link.mjs` | 断言 `syncResult`（不含链接信息）不会把已有的 `post_url` 清掉 |
| `test-crop-top.mjs` | 断言裁切是**从顶部裁**（顶部内容完整、底部水印区裁净），防退回 sips 居中裁 |
| `test-overlay.mjs` | 断言叠字工序 + 封面四结构：内嵌底图 + 有遮罩 + **标题逐字不少** + 断行在标点后 + 结构判定 + 安全区 + 长标题不截断 |
| `test-scene.mjs` | 断言画面描述推断（全链路第 0 环）：清洗四道 + 主体必需 + 暗调风格切换 + AI 失败兜底 |
| `test-topic-score.mjs` | 选题评分规格回归：5 档锚点 + 双评合并 + 热度分位（按源分池）+ 新鲜度分位 + priority 映射 + 题材黑名单（中英双语，0 误伤）+ 三标注地区筛选 + 混排排序破并列（259 断言） |
| `test-topic-dup.mjs` | 选题撞车检测 + 批量初筛回归 |
| `test-worker-lock.mjs` | 单实例锁回归（26 断言）：僵尸锁接管 + **长任务/老锁两个方向不许误判** —— 12-11 停摆 16 小时事故的防回归 |
| `test-topic-gate.mjs` | 选题自动审核回归（49 断言）：8 道确定性闸门 + 配额 + 三档分流。每题对应一条 12-11 实测漏网真题（黄仁勋年薪 8.9 / 英伟达财报 8.45 / 派早报 8.41 / 学术造假提问体 7.86…） |
| `rescore-topics.mjs` | 改写算法后重算库里老选题的 `trend_score`（默认 dry-run，`--write` 才落库并自动备份） |

```bash
node scripts/dev/test-all-login.mjs     # 先跑这个
node scripts/dev/test-bilibili.mjs
node scripts/dev/test-channels.mjs
node scripts/dev/test-kuaishou.mjs
node scripts/dev/test-xhs.mjs
node scripts/dev/test-links-write.mjs   # 链接回读 + 写回飞书
```

测试工程在 `local/publish/t_*_native_20261207/`（已被 gitignore）。
**定时时间会过期** —— `validate()` 要求 schedule 晚于现在 2 小时以上，
过期了会返回 `stage=invalid` 并提示，改一下 publish.json 的 `schedule` 即可。

## 判定「成功」的唯一标准

不要看日志里的 `[log] 封面：4:3` 就算通过。**必须回读页面**：

- `stage=awaiting_user`（状态是「待你发布」或「已填写」）
- 页面上的标题/正文/标签/定时/封面与 publish.json 一致

日志是程序自己写的，页面才是事实。本项目已经踩过六次「假成功」：
文件缺失静默忽略、`input.files` 错判据、封面判据匹配到系统推荐图、
`input.value` 判复选框恒 false、话题写成纯文本不是标签、「点过确认」不等于设上了。

## 飞书 URL 字段：写入传字符串，读回是 markdown

写「帖子链接」时**只能传纯字符串**。传 `{link, text}` 会报：

```
code 800010701  Cell value does not match any supported shape.
hint: Use one supported cell value shape: string, number, boolean, null, ...
```

但**读回**时 lark-cli 会把该字段渲染成 `[url](url)`。这是展示层的行为，不是写坏了 ——
断言「写进去了」要看字符串里含 `http`，别拿 `startsWith('http')` 判，会永远判失败。

## 排查顺序（踩过坑，按这个来）

1. **先关光该平台的标签页重开一个干净页**。在同一个页面上反复手动注入会把
   页面弄脏，之后 `setFiles` 静默失效（files 有值、change 触发、页面毫无反应），
   但同样的文件在全新标签页上完全正常。
2. 报「找不到 X」时，先 dump 真实 DOM 结构再改逻辑 —— 多半是判据选错元素，
   不是功能真的失效（B站按文字找弹窗标题、视频号假设两个封面槽，都是这类）。
3. 平台表单在 Shadow DOM 里时（视频号），`document.body.innerText` 只有几个字，
   查不到任何东西是正常的，要从 `wujie-app` 的 shadowRoot 出发。
