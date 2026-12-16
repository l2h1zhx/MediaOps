# Contributing to MediaOps

感谢愿意改进 MediaOps！请先读 [AGENTS.md](AGENTS.md) 里的红线与架构约定。

## 开发环境

- macOS + Node.js ≥ 22.5 + Python ≥ 3.10 + Google Chrome
- 不需要 `npm install`（项目零 npm 依赖，使用 Node 内置模块）
- 本地调试可使用 `MEDIAOPS_AI_MOCK=1` 避免消耗模型额度

## 提交前检查

```bash
npm test              # 16 组离线测试必须全绿
npm run chain:check   # 链路自检（空库/正常库都应通过或有明确提示）
npm run feishu:verify # 改动飞书 schema 时必跑
```

改动涉及 `adapters/feishu/schema.mjs` 时，请同时运行 `npm run feishu:export` 更新 `docs/skills/feishu-bootstrap/schema.json`，并确保线上/示例结构一致。

## 代码约定

- 不新增 npm 依赖；优先 Node 内置模块与现有 `services/`、`adapters/` 结构。
- 不伪造平台数据：缺失指标留空，不补 0；不绕过平台人工确认发布。
- 规则类改动（选题闸门、文案审核、封面模板等）必须补/改测试，并用真实样例验证。
- 不在代码/文档中硬编码个人路径、真实账号名、飞书 Base/Table ID 或任何密钥。
- 密钥、Cookie、登录态只放本机 `config/` 或环境变量，绝不提交。

## 提交 PR

- 标题简明说明改了什么、为什么；附带验证命令与结果。
- 一次 PR 聚焦一件事；涉及数据结构/定时/调度的改动请说明迁移与回滚方式。
- 行为变更同步更新 `README.md` / `docs/` / 飞书「使用手册」（`scripts/guide-content.mjs` + `npm run guide-doc`）。
