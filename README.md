# MediaOps

自媒体内容运营系统（V1.0）

基于 Easel（ZJU-REAL/Easel, Apache-2.0）与麦田（CzzzzzzJ/mdldm-maitian, MIT）二次开发，以飞书为统一业务界面和数据中心，Mac 本地执行程序为自动化引擎。

## 项目目标

建设一套自己的自媒体内容运营系统，实现从信息采集到内容创作、多平台发布、数据分析和运营复盘的完整闭环。

## 运营平台

小红书、抖音、微信公众号

## 技术栈

- Node.js 22.5+
- Python 3.10+（按需）
- 飞书 Open API / 多维表格
- 外部 LLM API 与图像生成 API

## 许可证

本项目基于以下开源项目二次开发，请保留原始许可证文件：

- `vendor/easel/`：Apache License 2.0（见 `vendor/easel/LICENSE`）
- `vendor/maitian/`：MIT License（见 `vendor/maitian/LICENSE`）

本项目新增代码采用 MIT License（见根目录 `LICENSE`）。

## 目录结构

```
mediaops/
├── worker/          # 任务调度、队列、任务执行
├── adapters/        # 飞书、Easel、麦田、模型、图片、平台适配器
├── services/        # 趋势、选题、内容、图片、发布、指标服务
├── config/          # 模型、采集器、平台配置
├── local/           # 缓存、日志、队列数据库、Chrome Profile
├── scripts/         # 辅助脚本
└── vendor/          # 第三方上游代码副本（Easel、麦田）
```

## 免责声明

- 国内平台发布必须人工最终确认，禁止自动点击发布按钮
- API Key、平台登录态严禁上传到 Git 仓库
- 所有数据回采必须标注来源，不可伪造指标