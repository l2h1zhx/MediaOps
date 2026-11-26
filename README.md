# MediaOps

自媒体内容运营系统（V1.0）

以飞书为统一业务界面和数据中心，Mac 本地执行程序为自动化引擎，实现从信息采集到内容创作、多平台发布、数据分析和运营复盘的完整闭环。

## 项目目标

建设一套自己的自媒体内容运营系统，覆盖热点发现 → 选题策划 → 内容生产 → 图片生成 → 人工审核 → 发布排期 → 人工确认发布 → 数据回采 → 运营复盘 → 下一轮选题的完整业务闭环。

## 运营平台

小红书、抖音、微信公众号

## 技术栈

- Node.js 22.5+
- Python 3.10+（按需）
- 飞书 Open API / 多维表格
- 外部 LLM API 与图像生成 API
- Chrome 浏览器自动化（CDP）

## 核心原则

1. 所有成员使用同一个飞书团队工作空间
2. 不建设独立的用户登录系统
3. V1.0 不建设个人私人工作区，默认团队共享
4. 正式业务数据统一保存在飞书
5. Mac 仅负责采集、AI 调用、浏览器操作、发布和数据同步
6. 不运行本地大模型
7. 国内平台发布必须人工最终确认
8. 采用轻量单体 Worker，不引入微服务集群

## 目录结构

```
MediaOps/
├── worker/                # 任务调度、队列、任务执行
│   ├── scheduler/         # 定时调度
│   ├── queue/             # 任务队列（SQLite）
│   ├── jobs/              # 任务定义
│   └── runtime/           # 运行时
├── adapters/              # 外部能力适配层
│   ├── feishu/            # 飞书 Open API
│   ├── trend-collector/   # 热点采集适配
│   ├── publisher/         # 发布引擎适配
│   ├── llm/               # 文本模型
│   ├── image/             # 图像模型
│   └── platforms/         # 平台适配器
│       ├── xhs/           # 小红书
│       ├── douyin/        # 抖音
│       └── wechat-mp/     # 微信公众号
├── services/              # 业务服务层
│   ├── trend-service/     # 热点服务
│   ├── topic-service/     # 选题服务
│   ├── content-service/   # 内容服务
│   ├── image-service/     # 图片服务
│   ├── publish-service/   # 发布服务
│   └── metrics-service/   # 数据指标服务
├── config/                # 配置
│   ├── models/            # 模型配置
│   ├── collectors/        # 采集器配置
│   └── platforms/         # 平台配置
├── local/                 # 本地运行时（不入库）
│   ├── cache/             # 缓存
│   ├── logs/              # 日志
│   ├── queue.db           # 队列数据库
│   └── chrome-profile/    # Chrome 登录态
├── scripts/               # 辅助脚本
└── vendor/                # 上游代码参考副本
```

## 快速开始

飞书数据中心只需手动点 4 步，10 张表和 160 个字段由脚本自动创建。

详见 **[docs/feishu-quickstart.md](docs/feishu-quickstart.md)**，核心流程：

```bash
cp config/config.example.json config/config.json
# 编辑 config.json，只填 app_id / app_secret / base_app_token 三个值

node scripts/setup-feishu.mjs     # 自动建表并回填 table_id（可重复跑）
node scripts/verify-feishu.mjs    # 逐字段校验
```

| 命令 | 作用 |
|------|------|
| `node scripts/setup-feishu.mjs --dry-run` | 只看会建什么，不实际动手 |
| `node scripts/setup-feishu.mjs` | 建 10 张表 + 160 字段，回填配置 |
| `node scripts/verify-feishu.mjs` | 五步校验，逐字段比对 |
| `node scripts/verify-feishu.mjs --schema` | 打印表结构清单（不联网） |

文档：

| 文档 | 内容 |
|------|------|
| [feishu-quickstart.md](docs/feishu-quickstart.md) | 快速上手（推荐） |
| [feishu-setup-guide.md](docs/feishu-setup-guide.md) | 完整手册（含视图、仪表盘手动配置） |
| [feishu-schema.md](docs/feishu-schema.md) | 表结构与字段设计 |
| [architecture.md](docs/architecture.md) | 系统架构 |
| [platform-capabilities.md](docs/platform-capabilities.md) | 10 平台能力矩阵 |

## 开发阶段

| 阶段 | 内容 |
|------|------|
| P0 | 源码审计和项目初始化 |
| P1 | 飞书数据中心（Base + 10 张表 + 仪表盘） |
| P2 | MediaOps Worker（调度、队列、飞书适配） |
| P3 | AI Gateway 和内容生产 |
| P4 | 热点采集 |
| P5 | 发布系统 |
| P6 | 数据回采和复盘 |
| P7 | 整体测试和稳定运行 |

## 安全规则

- 平台账号密码不进飞书表格
- 平台登录状态只保存在 Mac 专用 Chrome Profile
- API Key 保存在 Mac 本地安全存储，严禁提交到 Git
- 国内平台不自动点击最终发布按钮，必须人工确认
- 不自动点赞、评论、私信、关注
- 所有数据回采标注来源，不可伪造指标

## 致谢

本项目在设计与实现上参考了两个优秀的开源项目，特此感谢原作者及开源社区：

- Easel（https://github.com/ZJU-REAL/Easel）：热点采集、账号画像、选题策划、AI 内容生产的设计思路
- 麦田 Maitian（https://github.com/CzzzzzzJ/mdldm-maitian）：发布调度、防重、人工确认、发布状态、数据采集的工程实践

## 许可证

本项目代码采用 MIT License，见根目录 `LICENSE`。
