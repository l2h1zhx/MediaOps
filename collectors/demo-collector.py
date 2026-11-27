"""演示采集脚本：返回静态演示热点（不访问真实网络）。

用于验证「JS → Python worker → 写飞书 trends」全链路。
把 config/trend-sources.json 的某个源 script 指到这里即可。
"""
from __future__ import annotations

import json
import sys
import time


def collect() -> dict:
    now = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    items = [
        {
            "id": "demo-001",
            "title": "演示热点：AI 赋能自媒体内容生产",
            "url": "https://example.com/demo-001",
            "heat": {"value": 100, "text": "100", "unit": ""},
            "published_at": now,
        },
        {
            "id": "demo-002",
            "title": "演示热点：多平台分发实战技巧",
            "url": "https://example.com/demo-002",
            "heat": {"value": 80, "text": "80", "unit": ""},
            "published_at": now,
        },
        {
            "id": "demo-003",
            "title": "演示热点：飞书多维表格做内容中台",
            "url": "https://example.com/demo-003",
            "heat": {"value": 60, "text": "60", "unit": ""},
            "published_at": now,
        },
    ]
    return {"version": 1, "fetched_at": now, "items": items}


if __name__ == "__main__":
    sys.stdout.write(json.dumps(collect(), ensure_ascii=False))
    sys.stdout.flush()