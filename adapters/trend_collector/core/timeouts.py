"""MediaOps 统一超时常量（秒）。

所有采集相关超时的单一真相源，一处修改全局生效。
"""

# 热点采集预算；用户可在来源配置中覆盖单次采集预算。
TIMEOUT_TREND_COLLECT = 20
TIMEOUT_TREND_MAX = 120
# 单个上游地址的预算。内置采集器每平台配 2 个上游「串行」互备，
# 所以单平台最坏耗时 = 2 倍本值，必须小于 Node 侧给子进程的宽限
# （trend-service: timeout_seconds * 1000 + 5000，默认源 10 秒 = 15 秒）。
# 取 5 时最坏 10 秒，小于 15 秒，留 5 秒余量；取 8 则最坏 16 秒，超过 15 秒，
# 会先被 Node SIGKILL 掉，表现为 stdout 空，被误报成 bad_json。
TIMEOUT_TREND_UPSTREAM = 5
TIMEOUT_TREND_STARTUP = 2
TIMEOUT_TREND_SCRIPT_CHECK = 5
TIMEOUT_TREND_CPU = 30
TIMEOUT_TREND_CONFIG_LOCK = 1
TIMEOUT_TREND_BUSY_WAIT = 0.1
TIMEOUT_TREND_BUSY_RETRY = 1
TIMEOUT_TREND_FAILURE_RETRY = 30
TREND_POLL_INTERVAL = 0.02

# 内容生产层
TIMEOUT_PRODUCE = 7200
TIMEOUT_DIRECT = 300
TIMEOUT_RUN_STORE = 5
