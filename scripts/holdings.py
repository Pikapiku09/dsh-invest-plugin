#!/usr/bin/env python3
"""持仓账本管理（本地唯一真相，跨会话共享）。

账本路径：<BASE_DIR>/.dsh-invest/持仓.json（BASE_DIR 默认脚本所在目录的上一级，
可用 --base-dir 或 DSH_INVEST_BASE_DIR 覆盖）。

边界（重要）：
- 本账本只记录**用户与 AI 对话/实盘决策产生**的持仓；
- **不读取、不混入** LihuQuantify 的模拟盘（paper_state.json）——那是量化系统的内容，与 invest_run 分账；
- 需要记录的持仓由 AI 在对话中确认后用 add/update 落账，或用户手工维护。

设计目标：invest_run 每次运行读取本文件并把持仓摘要注入到每个阶段提示词里，
因此"新开一个会话也能看到持仓"。本脚本负责维护它：

  python scripts/holdings.py sync        # 仅从波段池台账同步（AI 跟踪的纸面持仓，不含 LihuQuantify 模拟盘）
  python scripts/holdings.py list        # 查看账本
  python scripts/holdings.py add 600519.SH 100 1500 --pool 实盘 --stop 1380 --note "底仓"
  python scripts/holdings.py update 600519.SH --shares 200 --cost 1480
  python scripts/holdings.py remove 600519.SH
  python scripts/holdings.py set-account --cash 50000 --total-asset 300000 --note "实盘账户"

合并优先级：manual（手工/对话确认）> swing（波段池台账）。
"""
from __future__ import annotations

import argparse
import json
import math
import os
import re
import sys
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
try:
    from realtime_quote import fetch as _fetch_quotes
except Exception:  # 实时脚本缺失时降级（只是没有名称，不影响账本）
    _fetch_quotes = None

DEFAULT_BASE = Path(os.environ.get("DSH_INVEST_BASE_DIR") or Path(__file__).resolve().parent.parent)
LEDGER_NAME = "持仓.json"


def ledger_path(base: Path) -> Path:
    return base / ".dsh-invest" / LEDGER_NAME


def load(base: Path) -> dict:
    p = ledger_path(base)
    if p.exists():
        try:
            d = json.loads(p.read_text(encoding="utf-8"))
            d.setdefault("positions", [])
            d.setdefault("account", {})
            return d
        except Exception as e:
            print(f"[warn] 账本解析失败，重建：{e}", file=sys.stderr)
    return {"version": 1, "updated_at": None, "account": {}, "positions": []}


def save(base: Path, d: dict) -> None:
    d["updated_at"] = datetime.now().astimezone().isoformat(timespec="seconds")
    p = ledger_path(base)
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(d, ensure_ascii=False, indent=2) + chr(10), encoding="utf-8")
    print(f"[ok] {p}（{len(d['positions'])} 条持仓）")


def _num(x):
    try:
        return float(str(x).replace(",", "").strip())
    except Exception:
        return None


def _calc_num(x):
    """统一口径取数：空值/非有限数→None，否则 float。"""
    if x is None or x == "":
        return None
    try:
        n = float(str(x).replace(",", "").strip())
    except Exception:
        return None
    return n if math.isfinite(n) else None


def _round(v, d):
    """与前端 Math.round(v*10^d)/10^d 一致的四舍五入（避开 Python round 的银行家舍入）。"""
    m = 10 ** d
    return math.floor(v * m + 0.5) / m


def _market_value_of(p):
    sh = _calc_num(p.get("shares"))
    cp = _calc_num(p.get("current_price"))
    if sh is None or cp is None:
        return None
    return _round(sh * cp, 2)


def resolve_total_asset(d):
    """权重分母：account.total_asset 优先；缺失回退 cash + Σmarket_value；仍缺失→None。"""
    acc = d.get("account") or {}
    ta = _calc_num(acc.get("total_asset"))
    if ta is not None:
        return ta
    cash = _calc_num(acc.get("cash"))
    if cash is None:
        return None
    total = cash
    for p in d.get("positions", []):
        mv = _market_value_of(p)
        if mv is not None:
            total += mv
    return total


def recalc_position(p, total_asset):
    """按统一公式就地重算单条的 market_value / pnl / pnl_pct / weight_pct。"""
    shares = _calc_num(p.get("shares"))
    cp = _calc_num(p.get("current_price"))
    cost = _calc_num(p.get("cost"))
    market_value = _round(shares * cp, 2) if (shares is not None and cp is not None) else None
    p["market_value"] = market_value
    p["pnl"] = _round(shares * (cp - cost), 2) if (shares is not None and cp is not None and cost is not None) else None
    p["pnl_pct"] = _round((cp - cost) / cost * 100, 3) if (cp is not None and cost is not None and cost > 0) else None
    p["weight_pct"] = _round(market_value / total_asset * 100, 2) if (market_value is not None and total_asset is not None and total_asset > 0) else None


def settle_cash(d, sold_shares, price, source):
    """买卖都结算现金（2026-12-04）：卖出 price 优先 --sell-price，其次现价，最后成本；买入按成本。
    现金或价格缺失时只提示、不改账。返回 (现金变动, 说明) 或 (None, 说明)。"""
    acc = d.setdefault("account", {})
    cash = _calc_num(acc.get("cash"))
    if cash is None:
        return None, "[settle] 账户现金缺失，未结算现金；请用 set-account --cash 手工校准"
    if price is None or sold_shares in (None, 0):
        return None, "[settle] 缺价格或股数，未结算现金；请用 set-account --cash 手工校准"
    delta = _round(sold_shares * price, 2)
    acc["cash"] = _round(cash + delta, 2)
    return delta, f"[settle] 现金 {'+' if delta >= 0 else ''}{delta}（{sold_shares} 股 × {price}，价源={source}），现金 {cash} → {acc['cash']}"


def sync_total_asset(d):
    """结算后同步 account.total_asset = 现金 + Σ市值；任一持仓缺现价则不动（返回 None）。"""
    acc = d.get("account") or {}
    cash = _calc_num(acc.get("cash"))
    if cash is None:
        return None
    total = cash
    for p in d.get("positions", []):
        mv = _market_value_of(p)
        if mv is None:
            return None
        total += mv
    acc["total_asset"] = _round(total, 2)
    return acc["total_asset"]


def recalc_all(d):
    """结算改了现金/总资产后，所有持仓的权重都要跟着重算。"""
    ta = resolve_total_asset(d)
    for p in d.get("positions", []):
        recalc_position(p, ta)


def parse_swing(base: Path) -> list[dict]:
    """解析波段池台账主表：只保留 建仓中/持有/减仓中/清仓中 的纸面持仓。"""
    md = base / ".dsh-invest" / "波段池_持仓.md"
    if not md.exists():
        return []
    rows, started = [], False
    for line in md.read_text(encoding="utf-8").splitlines():
        t = line.strip()
        if not t.startswith("|"):
            if started:
                break
            continue
        cells = [c.strip() for c in t.strip("|").split("|")]
        if all(re.fullmatch(r":?-+:?", c) for c in cells):
            continue
        started = True
        rows.append(cells)
    if len(rows) < 2:
        return []
    head, body = rows[0], rows[1:]
    try:
        idx = {name: head.index(name) for name in ("代码", "名称", "成本", "仓位", "止损价", "状态")}
    except ValueError:
        return []
    out = []
    for r in body:
        if len(r) < len(head):
            continue
        code, name = r[idx["代码"]], r[idx["名称"]]
        status = r[idx["状态"]]
        if not re.search(r"建仓中|持有|减仓中|清仓", status):
            continue
        cost = _num(re.sub(r"[^0-9.]", "", r[idx["成本"]].split("（")[0]))
        mw = re.search(r"(\d+(?:\.\d+)?)\s*%", r[idx["仓位"]])
        weight = float(mw.group(1)) if mw else None
        shares = None
        if cost and weight:
            shares = int(round(weight / 100 * 100000 / cost / 100.0)) * 100  # 按 10 万纸面账户折算整手
        note = re.sub(r"[*_`]", "", status).split("现价")[0].strip()[:60]
        out.append({
            "code": code, "name": name, "pool": "波段池（纸面）", "source": "swing",
            "shares": shares, "weight_pct": weight, "cost": cost,
            "status": "持有" if "清仓" not in status else "清仓中",
            "stop": None, "target": None,
            "note": note,
        })
    return out





def merge(old: list[dict], incoming: list[dict]) -> list[dict]:
    """按 code 合并：manual 优先，其次 paper，再次 swing；其余保留。"""
    rank = {"manual": 3, "swing": 1}
    merged: dict[str, dict] = {}
    for p in old:
        merged[p["code"]] = p
    for p in incoming:
        cur = merged.get(p["code"])
        if cur is None or rank.get(p.get("source"), 0) >= rank.get(cur.get("source"), 0):
            # 保留手工备注/止损等手工字段（若手工条目降级覆盖时）
            if cur and cur.get("source") == "manual":
                continue
            merged[p["code"]] = p
    return sorted(merged.values(), key=lambda x: (x.get("pool", ""), x["code"]))


def fill_names(entries: list[dict]) -> int:
    """用腾讯行情补全缺失的名称（best-effort，失败静默）。"""
    if _fetch_quotes is None:
        return 0
    missing = [e["code"] for e in entries if not e.get("name")]
    if not missing:
        return 0
    try:
        quotes = _fetch_quotes(missing)
    except Exception:
        return 0
    by_digits = {q["code"]: q.get("name") for q in quotes if q.get("code")}
    n = 0
    for e in entries:
        if e.get("name"):
            continue
        nm = by_digits.get(re.sub(r"\D", "", e["code"]))
        if nm:
            e["name"] = nm
            n += 1
    return n


def cmd_sync(args) -> None:
    base = Path(args.base_dir)
    d = load(base)
    # 剔除历史误入的 LihuQuantify 模拟盘条目（source=paper）：账本只记对话/实盘持仓
    dropped = [p for p in d["positions"] if p.get("source") == "paper"]
    if dropped:
        d["positions"] = [p for p in d["positions"] if p.get("source") != "paper"]
        print(f"[sync] 移除 LihuQuantify 模拟盘条目 {len(dropped)} 条")
    # 剔除从模拟盘带进来的账户快照
    if isinstance(d.get("account"), dict) and "LihuQuantify" in str(d["account"].get("note", "")):
        d["account"] = {}
        print("[sync] 清除模拟盘账户快照（需要时用 set-account 录入真实账户）")
    swing = parse_swing(base)
    d["positions"] = merge(d["positions"], swing)
    filled = fill_names(d["positions"])
    if filled:
        print(f"[sync] 名称补全 {filled} 条（腾讯行情）")
    save(base, d)
    print(f"[sync] 波段池台账 {len(swing)} 条 → 合计 {len(d['positions'])} 条（不含 LihuQuantify 模拟盘）")


def cmd_list(args) -> None:
    base = Path(args.base_dir)
    d = load(base)
    acc = d.get("account") or {}
    print(f"账本更新：{d.get('updated_at')}｜总资产 {acc.get('total_asset')}｜现金 {acc.get('cash')}")
    for p in d["positions"]:
        print(f"  {p['code']:<11} {p.get('name','') or '-':<8} {p.get('pool',''):<14} "
              f"数量={p.get('shares')} 可用={p.get('available_shares')} 成本={p.get('cost')} "
              f"现价={p.get('current_price')} 市值={p.get('market_value')} 盈亏={p.get('pnl')}"
              f"({p.get('pnl_pct')}%) 权重={p.get('weight_pct')}% 状态={p.get('status')} 备注={p.get('note','')}")


def cmd_add(args) -> None:
    base = Path(args.base_dir)
    d = load(base)
    code = args.code.upper()
    for p in d["positions"]:
        if p["code"] == code:
            print(f"[warn] {code} 已存在，改用 update", file=sys.stderr)
            return cmd_update(args)
    d["positions"].append({
        "code": code, "name": args.name or "", "pool": args.pool, "source": "manual",
        "shares": args.shares, "available_shares": getattr(args, "available_shares", None),
        "cost": args.cost, "current_price": getattr(args, "current_price", None),
        "market_value": None, "pnl": None, "pnl_pct": None, "weight_pct": None,
        "status": "持有", "stop": args.stop, "target": args.target, "note": args.note or "",
    })
    # 建仓/加仓按成本扣现金（与清仓退现金对称），否则总资产会凭空多出一截
    price = args.cost if args.cost is not None else getattr(args, "current_price", None)
    if args.shares:
        _, msg = settle_cash(d, -args.shares, price, "cost")
        print(msg, file=sys.stderr)
    recalc_all(d)
    sync_total_asset(d)
    recalc_all(d)
    save(base, d)


def cmd_update(args) -> None:
    base = Path(args.base_dir)
    d = load(base)
    code = args.code.upper()
    hit = next((p for p in d["positions"] if p["code"] == code), None)
    if hit is None:
        print(f"[warn] {code} 不在账本，按 add 处理", file=sys.stderr)
        return cmd_add(args)
    hit["source"] = "manual"
    old_shares = _calc_num(hit.get("shares"))
    for k in ("shares", "cost", "stop", "target", "pool", "status", "note", "name"):
        v = getattr(args, k, None)
        if v not in (None, ""):
            hit[k] = v
    # 老账本条目可能没有新列：确保字段齐备；仅在显式传入时覆盖现价/可用数量
    for k in ("available_shares", "current_price", "market_value", "pnl", "pnl_pct", "weight_pct"):
        hit.setdefault(k, None)
    if getattr(args, "current_price", None) is not None:
        hit["current_price"] = args.current_price
    if getattr(args, "available_shares", None) is not None:
        hit["available_shares"] = args.available_shares
    new_shares = _calc_num(hit.get("shares"))
    if old_shares is not None and new_shares is not None and new_shares != old_shares:
        diff = new_shares - old_shares
        sell_price = getattr(args, "sell_price", None)
        if diff < 0:
            price, source = (sell_price, "sell-price") if sell_price is not None else (
                (_calc_num(hit.get("current_price")), "current") if _calc_num(hit.get("current_price")) is not None
                else (_calc_num(hit.get("cost")), "cost"))
            _, msg = settle_cash(d, -diff, price, source)
        else:
            price = _calc_num(hit.get("cost"))
            if price is None:
                price = _calc_num(hit.get("current_price"))
            _, msg = settle_cash(d, -diff, price, "cost")
        print(msg, file=sys.stderr)
    recalc_all(d)
    sync_total_asset(d)
    recalc_all(d)
    save(base, d)


def cmd_remove(args) -> None:
    base = Path(args.base_dir)
    d = load(base)
    code = args.code.upper()
    before = len(d["positions"])
    gone = next((p for p in d["positions"] if p["code"] == code), None)
    d["positions"] = [p for p in d["positions"] if p["code"] != code]
    if gone is not None:
        shares = _calc_num(gone.get("shares"))
        sell_price = getattr(args, "sell_price", None)
        if sell_price is not None:
            price, source = sell_price, "sell-price"
        elif _calc_num(gone.get("current_price")) is not None:
            price, source = _calc_num(gone.get("current_price")), "current"
        else:
            price, source = _calc_num(gone.get("cost")), "cost"
        _, msg = settle_cash(d, shares, price, source)
        print(msg, file=sys.stderr)
    recalc_all(d)
    sync_total_asset(d)
    recalc_all(d)
    save(base, d)
    print(f"[remove] {code}: {before} → {len(d['positions'])}")


def cmd_set_account(args) -> None:
    base = Path(args.base_dir)
    d = load(base)
    for k in ("cash", "total_asset", "market_value", "note"):
        v = getattr(args, k, None)
        if v is not None:
            d["account"][k] = v
    save(base, d)


def main() -> None:
    ap = argparse.ArgumentParser(description="持仓账本管理（.dsh-invest/持仓.json）")
    ap.add_argument("--base-dir", default=str(DEFAULT_BASE))
    sub = ap.add_subparsers(dest="cmd")

    sub.add_parser("sync")
    sub.add_parser("list")

    for name in ("add", "update"):
        p = sub.add_parser(name)
        p.add_argument("code")
        p.add_argument("shares", type=int, nargs="?")
        p.add_argument("cost", type=float, nargs="?")
        p.add_argument("--name", default="")
        p.add_argument("--pool", default="实盘")
        p.add_argument("--stop", type=float, default=None)
        p.add_argument("--target", default=None)
        p.add_argument("--status", default="持有")
        p.add_argument("--note", default="")
        p.add_argument("--current-price", type=float, dest="current_price", default=None)
        p.add_argument("--available-shares", type=int, dest="available_shares", default=None)
        # 减仓/清仓的实际成交价：留空则按现价（再退成本）结算现金
        p.add_argument("--sell-price", type=float, dest="sell_price", default=None)

    r = sub.add_parser("remove"); r.add_argument("code")
    r.add_argument("--sell-price", type=float, dest="sell_price", default=None)
    a = sub.add_parser("set-account")
    a.add_argument("--cash", type=float, default=None)
    a.add_argument("--total-asset", type=float, dest="total_asset", default=None)
    a.add_argument("--market-value", type=float, dest="market_value", default=None)
    a.add_argument("--note", default=None)

    args = ap.parse_args()
    handlers = {"sync": cmd_sync, "list": cmd_list, "add": cmd_add,
                "update": cmd_update, "remove": cmd_remove, "set-account": cmd_set_account}
    if args.cmd in handlers:
        handlers[args.cmd](args)
    else:
        cmd_sync(args)


if __name__ == "__main__":
    main()
