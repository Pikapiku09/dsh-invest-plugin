#!/usr/bin/env python3
"""Tushare 取数小工具（子代理专用，避免手写 HTTP 与 token 拼接翻车）。

用法：
  python scripts/tushare_query.py daily ts_code=600519.SH start_date=20261001 end_date=20261104
  python scripts/tushare_query.py daily_basic ts_code=000768.SZ fields=close,pe_ttm,pb
  python scripts/tushare_query.py index_daily ts_code=000001.SH end_date=20261231 --raw

要点：
- 自动读取 .dsh-invest/tushare.token 并 strip（尾随换行会导致 Tushare 返回 40101 token 不对）
- 默认输出 JSON：{ok, code, msg, fields, rows:[{...}]}，便于直接阅读
- --raw 输出接口原始响应（排查问题用）
"""
from __future__ import annotations

import json
import os
import sys
import urllib.request
from pathlib import Path

BASE = Path(os.environ.get("DSH_INVEST_BASE_DIR") or Path(__file__).resolve().parent.parent)
TOKEN_FILE = BASE / ".dsh-invest" / "tushare.token"
API = "https://api.tushare.pro"


def read_token() -> str:
    if not TOKEN_FILE.exists():
        raise SystemExit(f"token 文件不存在：{TOKEN_FILE}")
    return TOKEN_FILE.read_text(encoding="utf-8-sig").strip()


def main() -> None:
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    raw_mode = "--raw" in sys.argv
    if not args:
        raise SystemExit(__doc__)
    api_name, rest = args[0], args[1:]
    fields = ""
    params: dict[str, str] = {}
    for item in rest:
        if "=" not in item:
            continue
        k, v = item.split("=", 1)
        if k == "fields":
            fields = v
        else:
            params[k] = v
    token = read_token()
    if not token:
        raise SystemExit("token 为空")
    payload = json.dumps({"api_name": api_name, "token": token,
                          "params": params, "fields": fields}).encode("utf-8")
    req = urllib.request.Request(API, data=payload, headers={"Content-Type": "application/json"})
    try:
        text = urllib.request.urlopen(req, timeout=20).read().decode("utf-8")
    except Exception as e:
        print(json.dumps({"ok": False, "error": f"{type(e).__name__}: {e}"}, ensure_ascii=False))
        raise SystemExit(1)
    if raw_mode:
        print(text)
        return
    try:
        d = json.loads(text)
    except Exception:
        print(text)
        return
    items = ((d.get("data") or {}).get("items") or [])
    fl = ((d.get("data") or {}).get("fields") or [])
    rows = [dict(zip(fl, it)) for it in items] if fl else items
    print(json.dumps({"ok": d.get("code") == 0, "code": d.get("code"), "msg": d.get("msg"),
                      "api": api_name, "params": params, "fields": fl,
                      "count": len(rows), "rows": rows}, ensure_ascii=False))


if __name__ == "__main__":
    main()
