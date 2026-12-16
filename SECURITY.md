# Security Policy

## 报告漏洞

请**不要**通过公开 Issue 报告安全问题。请通过仓库维护者公开的联系方式私下反馈，并附上复现步骤与影响范围。

## 凭证与隐私

- 飞书 OAuth / `lark-cli` 登录态保存在本机；`config/config.json`、`config/models/*.provider.json`（含 API Key）、`config/account-matrix.json` 与 `local/` 已被 `.gitignore` 忽略，**不要提交**。
- 平台账号登录态只保存在本机专用 Chrome Profile（默认 `~/publish-hub/chrome-profile`），不写入飞书、不进入 Git。
- 本项目只读取**你自己已登录账号**的创作者后台数据，不抓取他人私密数据、不存储平台密码；请遵守各平台服务条款。
- 如误提交了密钥，请立即在对应平台吊销/轮换，并清理 Git 历史。

## 支持范围

仅支持当前主分支的最新版本（macOS）。使用第三方修改版或过期分支的风险由使用者自行承担。
