#!/usr/bin/env python3
"""腾讯财经实时行情（TuShare 只有昨日数据时的盘中兜底）。

用法：
  python scripts/realtime_quote.py 600519 000768.SZ 300750
  python scripts/realtime_quote.py 600519 --human

输出：JSON（默认）或人类可读表格（--human）。
说明：腾讯行情为盘中快照，仅作实时参考；技术指标必须用 TuShare 日线收盘计算，禁止混用。
"""
from __future__ import annotations

import json
import sys
import urllib.request
from datetime import datetime


def norm(code: str) -> str:
    c = code.strip().lower()
    for suf in (".sh", ".sz", ".bj"):
        if c.endswith(suf):
            c = c[: -len(suf)]
            break
    if c.startswith(("sh", "sz", "bj")):
        return c
    if c.startswith(("60", "68", "90", "50", "51", "58")):
        return "sh" + c
    if c.startswith(("00", "30", "20", "15", "16", "18")):
        return "sz" + c
    if c.startswith(("43", "83", "87", "88", "92")):
        return "bj" + c
    return "sh" + c


def fetch(codes: list[str]) -> list[dict]:
    q = ",".join(norm(c) for c in codes)
    url = "https://qt.gtimg.cn/q=" + q
    req = urllib.request.Request(
        url, headers={"User-Agent": "Mozilla/5.0", "Referer": "https://gu.qq.com/"}
    )
    raw = urllib.request.urlopen(req, timeout=8).read().decode("gbk", "ignore")
    out = []
    for seg in raw.split(";"):
        seg = seg.strip()
        if "=" not in seg:
            continue
        body = seg.split("=", 1)[1].strip().strip('"')
        f = body.split("~")
        if len(f) < 40:
            continue

        def num(i):
            try:
                return float(f[i])
            except Exception:
                return None

        out.append({
            "code": f[2],
            "name": f[1],
            "price": num(3),
            "prev_close": num(4),
            "open": num(5),
            "volume_hand": num(6),
            "high": num(33),
            "low": num(34),
            "change": num(31),
            "change_pct": num(32),
            "amount_wan": num(37),
            "turnover_pct": num(38),
            "pe_ttm": num(39),
            "time": f[30],
        })
    return out


def main() -> None:
    args = [a for a in sys.argv[1:] if not a.startswith("-")]
    human = "--human" in sys.argv
    if not args:
        print("用法: python scripts/realtime_quote.py 600519 000768.SZ [--human]", file=sys.stderr)
        raise SystemExit(2)
    try:
        quotes = fetch(args)
    except Exception as e:
        print(json.dumps({"ok": False, "error": f"{type(e).__name__}: {e}",
                          "source": "tencent", "fetched_at": datetime.now().astimezone().isoformat(timespec="seconds")},
                         ensure_ascii=False))
        raise SystemExit(1)
    if human:
        for q in quotes:
            print(f"{q['code']} {q['name']} 现价 {q['price']} "
                  f"({q['change_pct']:+.2f}%) 昨收 {q['prev_close']} 高 {q['high']} 低 {q['low']} "
                  f"量 {q['volume_hand']} 手 时间 {q['time']}")
        return
    print(json.dumps({
        "ok": True,
        "source": "tencent",
        "fetched_at": datetime.now().astimezone().isoformat(timespec="seconds"),
        "note": "盘中快照，仅作实时参考；技术指标须用 TuShare 日线收盘，禁止混用",
        "quotes": quotes,
    }, ensure_ascii=False))


if __name__ == "__main__":
    main()
