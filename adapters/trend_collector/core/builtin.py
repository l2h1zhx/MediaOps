"""Bundled Python collector. It obeys exactly the same v1 stdout contract as user scripts."""
from __future__ import annotations

import json
import re
import sys
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urlsplit

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from .protocol import MAX_BYTES, utc_now, validate_payload
from .timeouts import TIMEOUT_TREND_UPSTREAM

SOURCES: dict[str, tuple[str, str]] = {
    "weibo": ("https://v2.xxapi.cn/api/weibohot", "https://60s.viki.moe/v2/weibo"),
    "douyin": ("https://v2.xxapi.cn/api/douyinhot", "https://60s.viki.moe/v2/douyin"),
    "zhihu": ("https://api.zhihu.com/topstory/hot-list?limit=50", "https://60s.viki.moe/v2/zhihu"),
    # B站：xxapi 只返回标题数组（{"code":200,"data":["罗翔谈…", …]}），
    # 拿不到 URL、拿不到播放量 → 整源 heat_score 全 null，评分只能给中性位。
    # 官方 ranking 接口同时给 bvid（拼 URL）、stat.view（真实播放量）、pubdate，
    # 且本身就按热度排序，是这个源的唯一正解。
    "bilibili": ("https://api.bilibili.com/x/web-interface/ranking/v2?rid=0&type=all",
                 "https://v2.xxapi.cn/api/bilibilihot"),
    "baidu": ("https://v2.xxapi.cn/api/baiduhot", "https://60s.viki.moe/v2/baidu/hot"),
    "toutiao": ("https://www.toutiao.com/hot-event/hot-board/?origin=toutiao_pc", "https://60s.viki.moe/v2/toutiao"),
}


def _heat_number(text: str) -> int | None:
    """把「118万」「2528 万热度」「1.2亿」这类中文热度换算成整数。

    上游给的热度有两种形态：纯数字（抖音 12102245）和带单位（微博 118万）。
    heat_score 是数值字段，只认同一种，所以带单位的必须在这里换算；
    换不出来就返回 None（宁可为空，也不写个假数字骗评分）。
    """
    if not text:
        return None
    s = str(text).strip()
    # 掐掉「热度」「热度值」「万热度」之类的尾巴，只留数字+单位
    s = re.sub(r"(热度|指数|值|人|次|观看|播放|讨论)$", "", s).strip()
    m = re.match(r"^([0-9]+(?:\.[0-9]+)?)\s*([万亿wWkK]?)$", s)
    if not m:
        return None
    try:
        base = float(m.group(1))
    except ValueError:
        return None
    unit = m.group(2)
    mult = {"万": 10_000, "w": 10_000, "W": 10_000,
            "亿": 100_000_000,
            "k": 1_000, "K": 1_000, "": 1}.get(unit)
    if mult is None:
        return None
    return int(base * mult)


# 已知的埋点/追踪参数：删掉它们不影响「这条链接指向哪」，但能让 id 稳定。
TRACKING_PARAMS = frozenset({
    "log_pb", "style_id", "event_type", "category_name", "entrance_hotspot",
    "topic_id", "rank", "cluster_id", "hot_board_cluster_id", "hot_board_impr_id",
    "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content",
    "spm", "from", "share_token", "ref",
})


def _strip_tracking(url: str) -> str:
    """去掉 URL 里的追踪参数，只留能定位内容的稳定部分。

    头条热榜的 url 有 766 字符，带 log_pb / entrance_hotspot / style_id /
    event_type / category_name / topic_id 一整套埋点 cookie。同一话题每轮
    上报时这些值都可能变，而协议层是拿 url 的哈希当 id 的 —— 于是同一个
    热点每轮都拿到新 id，去重键失效，库里无限新增同一条（实测头条每轮
    都「新增 14」，就是因为这个）。

    只删白名单里的埋点参数，其余 query 原样保留；顺序用 urlsort 固定，
    避免参数顺序抖动又算出不同哈希。
    """
    if not url or "?" not in url:
        return url
    parsed = urlsplit(url)
    if not parsed.query:
        return url
    pairs = parse_qsl(parsed.query, keep_blank_values=True)
    kept = [(k, v) for k, v in pairs if k not in TRACKING_PARAMS]
    if len(kept) == len(pairs):
        # 没命中任何埋点参数，原样返回，不做无谓改写
        return url
    kept.sort()
    return parsed._replace(query=urlencode(kept)).geturl()


def _encode_url(url: str) -> str:
    """把 URL 里明确非法的字符做百分号编码，其余一字不动。

    只处理空白字符和控制字符 —— 这两类在任何合法 URL 里都不该出现，
    是上游「拿中文词直接拼搜索链接」留下的。已编码的 %XX、中文、
    保留字符（? = & # : /）全部原样保留：本函数不做规范化，
    也不替协议层判断 URL 是否合法，只把它不该有的字符挪走。
    """
    if not url:
        return url
    out = []
    for ch in url:
        if ch.isspace() or ord(ch) < 32 or ord(ch) == 127:
            out.append("%%%02X" % ord(ch))
        else:
            out.append(ch)
    return "".join(out)


def _pick(data: object, keys: tuple[str, ...]) -> str:
    if isinstance(data, dict):
        for key in keys:
            value = data.get(key)
            if type(value) in (int, float):
                return str(value)
            if isinstance(value, str) and value.strip():
                return value.strip()
    return ""


def parse_upstream(obj: object) -> list[dict]:
    data = obj.get("data") if isinstance(obj, dict) else None
    if isinstance(data, dict):
        data = data.get("data") or data.get("list") or []
    if not isinstance(data, list):
        return []
    out = []
    for item in data:
        if isinstance(item, str):
            item = {"title": item}
        if not isinstance(item, dict):
            continue
        target = item.get("target") if isinstance(item.get("target"), dict) else {}
        title = _pick(item, ("title", "Title", "word", "name", "keyword")) or _pick(target, ("title",))
        if not title:
            continue
        hot = _pick(item, ("hot", "hot_value", "HotValue", "hotValue", "num", "detail_text")) or _pick(target.get("metrics_area"), ("text",))
        url = _pick(item, ("url", "Url", "link", "mobil_url")) or _pick(target, ("url",))
        # B站官方 ranking/popular 接口不返回 url，只给 bvid；播放量在 stat.view 里。
        # 少了这两步，B站整源 heat_score 全是 null（实测 20/20 无热度），
        # 选题评分只能给中性位 —— 等于白采。
        bvid = _pick(item, ("bvid",))
        if not url and bvid:
            url = f"https://www.bilibili.com/video/{bvid}"
        if not hot:
            stat = item.get("stat")
            view = stat.get("view") if isinstance(stat, dict) else None
            if type(view) in (int, float) and view > 0:
                hot = str(int(view))
        # 官方接口的 pubdate 是 Unix 秒，转成 ISO 供 protocol.timestamp 校验。
        # ⚠️ 必须存进局部变量、并在最后 out.append 里带上 —— 早先只写了
        # item["published_at"]，而输出是重新构造的字典，这个字段直接被丢掉。
        published = item.get("published_at")
        if published is None:
            pub = item.get("pubdate")
            if type(pub) in (int, float) and pub > 0:
                try:
                    published = datetime.fromtimestamp(pub, tz=timezone.utc).isoformat()
                except (ValueError, OSError, OverflowError):
                    published = None
        match = re.fullmatch(r"https?://api\.zhihu\.com/questions/(\d+)", url)
        if match:
            url = f"https://www.zhihu.com/question/{match.group(1)}"
        # 头条的 url 带 766 字符埋点参数，同一话题每轮值不同 → 哈希 id 每轮变
        # → 去重键失效 → 库里无限重复。先剥埋点，再做下面的最小编码。
        url = _strip_tracking(url)
        # 上游常把搜索词原样拼进 URL（微博热搜就是 s.weibo.com/weibo?q=星光大赏 阵容），
        # 带空格的中文词会让 protocol.web_url 判成非法 URL，进而让「整包」校验失败，
        # 50 条热搜因为一条带空格全部丢掉。这里只做最小限度的百分号编码，
        # 有疑问的字符一律保留（交给协议层去拒绝），不擅自改写上游给的地址。
        url = _encode_url(url)
        out.append({"title": title, "url": url, "hot": hot,
                    "published_at": published,
                    "heat": {"value": _heat_number(hot), "text": hot}})
    return out


def fetch_json(url: str) -> object:
    headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0 Safari/537.36",
        "Accept": "application/json, text/plain, */*",
    }
    # B站接口要求同站 Referer，否则 412（风控）。按域名给，不要给所有源都带。
    if "bilibili.com" in url:
        headers["Referer"] = "https://www.bilibili.com"
    request = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(request, timeout=TIMEOUT_TREND_UPSTREAM) as response:
        raw = response.read(MAX_BYTES + 1)
        if len(raw) > MAX_BYTES:
            raise ValueError("upstream output too large")
        return json.loads(raw.decode("utf-8"))


def _fetch_one(url: str) -> tuple[str, list[dict] | None, str]:
    """抓一个上游，把结果和失败原因都带回来（不抛异常，方便赛跑汇总）。"""
    host = url.split("/")[2] if "//" in url else url
    try:
        items = parse_upstream(fetch_json(url))
    except Exception as exc:
        return host, None, f"{type(exc).__name__}: {str(exc)[:120]}"
    if not items:
        return host, None, "empty_items"
    return host, items, ""


def collect_platform(platform: str) -> dict:
    urls = SOURCES[platform]
    # 多个上游「并发赛跑」，谁先拿到合规数据就用谁；全失败才报错。
    #
    # 早先是串行 for 循环：主源 xxapi 通常 0.1-0.5 秒就回，但备源 60s.viki
    # 实测要 4-13 秒、经常超时。主源偶发一次失败，就会串行去等备源，
    # 单平台直接拖到 10 秒以上，撞穿 Node 侧 timeout+5000ms 的预算被 SIGKILL，
    # stdout 为空 → Node 误报成 bad_json（而不是「上游慢」）。
    #
    # 改成并发后：最坏耗时 = 最慢那个上游，而不是所有上游相加，
    # 且被 TIMEOUT_TREND_UPSTREAM 封顶（当前 5 秒）。注意 Python 杀不掉
    # 正在阻塞网络读的线程，所以退出 with 时仍会等最慢的那个到超时为止，
    # 这是上限而非「立刻返回」—— 5 秒 < Node 的 15 秒预算，安全。
    failures: list[str] = []
    # 「谁先回用谁」在热度上是错的（2026-12-10 实测）：
    # 备源 60s.viki 经常 0.1 秒就回，但 B站备源只给标题数组、没有播放量；
    # 官方 ranking 稍慢 0.3 秒，却带 bvid + stat.view。
    # 先到先得 → 永远拿到没热度的那份 → 整源 heat 全空。
    #
    # 改成分级：先收到「带热度」的就直接返回；只有「无热度」的先收着当兜底，
    # 等带热度的那个。全部到齐仍没有带热度的，才退回无热度的（有数据强于没数据）。
    fallback = None
    with ThreadPoolExecutor(max_workers=len(urls)) as pool:
        futures = [pool.submit(_fetch_one, u) for u in urls]
        for fut in as_completed(futures):
            try:
                host, items, why = fut.result()
            except Exception as exc:  # 理论上不会到，兜一层避免整轮丢
                failures.append(f"{type(exc).__name__}: {str(exc)[:120]}")
                continue
            if items:
                payload = {"version": 1, "fetched_at": utc_now(), "items": items}
                # 校验必须留在 try 范围内：validate_payload 不通过会抛
                # CollectorError(invalid_response)，那是「这个源的数据不合规」，
                # 应当继续试下一个源，而不是让整个平台直接失败。
                # 必须把校验结果【用起来】：validate_payload 返回的是归一化后的新
                # 字典（补 id、URL 编码、heat 规范化），原来只调不用、直接把原始
                # payload 往外打 —— 结果输出里没有 id 字段，Node 侧读到
                # it.id === undefined，整平台所有热点撞成同一个去重键。
                try:
                    normalized = validate_payload(payload)
                except Exception as exc:
                    failures.append(f"{host}: validate {type(exc).__name__}: {str(exc)[:120]}")
                    continue
                has_heat = any((i.get("heat") or {}).get("value") for i in normalized["items"])
                if has_heat:
                    # 拿到带热度的合规数据，立刻返回，不等慢的
                    pool.shutdown(wait=False, cancel_futures=True)
                    return normalized
                if fallback is None:
                    fallback = normalized
                    failures.append(f"{host}: 无热度，留作兜底")
                continue
            failures.append(f"{host}: {why}")
        if fallback is not None:
            # 所有上游都没有热度：有标题总比整源失败强，但要在 failures 里留痕
            pool.shutdown(wait=False, cancel_futures=True)
            return fallback
    # An upstream outage must never look like a successful empty collection.
    raise RuntimeError("all upstream sources unavailable | " + " ; ".join(failures))


def main() -> int:
    if len(sys.argv) != 2 or sys.argv[1] not in SOURCES:
        print("usage: builtin.py <weibo|douyin|zhihu|bilibili|baidu|toutiao>", file=sys.stderr)
        return 2
    try:
        print(json.dumps(collect_platform(sys.argv[1]), ensure_ascii=False))
        return 0
    except Exception as exc:
        # 把真实原因写进 stderr。Node 侧会截取前 300 字附在错误里，
        # 只有「all upstream sources unavailable」这一句时，等于什么都没说。
        print(f"all upstream sources unavailable: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
