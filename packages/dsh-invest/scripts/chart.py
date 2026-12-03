#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""SVG 图表生成器：读 JSON 数据输出 SVG（无需第三方库）。
用法: python chart.py <data.json> <out.svg>
数据格式见 .dsh-invest/charts/_样例.json 或下方 docstring。

type=price: {type,title,code,name,dates[],close[],ma5[],ma10[],ma20[],ma60[],
             levels:[{value,label,color?}], nine:[{index,dir,count}]}
type=macd : {type,title,code,name,dates[],dif[],dea[],hist[],
             divergences:[{index,dir,label}]}
"""
import json, sys, os, math

C = {"bg":"#0f1419","panel":"#161d26","grid":"#243040","text":"#d8e0ea",
     "sub":"#8593a6","close":"#4aa3ff","ma5":"#f5a623","ma10":"#22d3a7",
     "ma20":"#c084fc","ma60":"#ef4444","up":"#ef4444","down":"#22c55e",
     "level":"#eab308","zero":"#4b5563"}

def esc(s):
    return str(s).replace("&","&amp;").replace("<","&lt;").replace(">","&gt;").replace('"',"&quot;")

def num(v):
    try:
        f = float(v)
        return f if math.isfinite(f) else None
    except Exception:
        return None

def scaled(series, lo, hi, y0, y1):
    if hi <= lo:
        hi = lo + 1
    out = []
    for v in series:
        f = num(v)
        if f is None:
            out.append(None)
        else:
            out.append(y1 - (f - lo) / (hi - lo) * (y1 - y0))
    return out

def path_of(xs, ys):
    segs, started = [], False
    for x, y in zip(xs, ys):
        if y is None:
            started = False
            continue
        segs.append(("M" if not started else "L") + f"{x:.1f},{y:.1f}")
        started = True
    return " ".join(segs)

def nice_ticks(lo, hi, n=5):
    if hi <= lo:
        hi = lo + 1
    span = hi - lo
    step = 10 ** math.floor(math.log10(span / n))
    for m in (1, 2, 2.5, 5, 10):
        if span / (step * m) <= n:
            step *= m
            break
    start = math.ceil(lo / step) * step
    ticks, v = [], start
    while v <= hi + 1e-9:
        ticks.append(v)
        v += step
    return ticks

def build_price(d, W, H):
    dates = d.get("dates") or []
    n = len(dates)
    if n == 0:
        raise SystemExit("data.dates 不能为空")
    L, R, T, B = 72, 24, 74, 44
    px0, px1 = L, W - R
    py0, py1 = T, H - B
    series = {k: [num(x) for x in (d.get(k) or [])] for k in ("close","ma5","ma10","ma20","ma60")}
    vals = [v for arr in series.values() for v in arr if v is not None]
    lv = [num(l.get("value")) for l in (d.get("levels") or []) if num(l.get("value")) is not None]
    lo = min(vals + lv) if (vals or lv) else 0
    hi = max(vals + lv) if (vals or lv) else 1
    pad = (hi - lo) * 0.06 or 1
    lo, hi = lo - pad, hi + pad
    xs = [px0 + (px1 - px0) * i / max(1, n - 1) for i in range(n)]
    ys = {k: scaled(v, lo, hi, py0, py1) for k, v in series.items()}
    parts = []
    parts.append(f'<rect x="0" y="0" width="{W}" height="{H}" fill="{C["bg"]}"/>')
    parts.append(f'<rect x="{px0}" y="{py0}" width="{px1-px0}" height="{py1-py0}" fill="{C["panel"]}" stroke="{C["grid"]}"/>')
    parts.append(f'<text x="{L}" y="28" fill="{C["text"]}" font-size="18" font-weight="700">{esc(d.get("title","图表"))}</text>')
    legend = [("close","收盘",C["close"]),("ma5","MA5",C["ma5"]),("ma10","MA10",C["ma10"]),("ma20","MA20",C["ma20"]),("ma60","MA60",C["ma60"])]
    lx = L
    for key, label, col in legend:
        if any(v is not None for v in series[key]):
            parts.append(f'<rect x="{lx}" y="42" width="14" height="3" fill="{col}"/>')
            parts.append(f'<text x="{lx+19}" y="48" fill="{C["sub"]}" font-size="12">{label}</text>')
            lx += 19 + len(label) * 8 + 20
    for t in nice_ticks(lo, hi, 6):
        y = py1 - (t - lo) / (hi - lo) * (py1 - py0)
        parts.append(f'<line x1="{px0}" y1="{y:.1f}" x2="{px1}" y2="{y:.1f}" stroke="{C["grid"]}" stroke-dasharray="2 4"/>')
        parts.append(f'<text x="{px0-8}" y="{y+4:.1f}" fill="{C["sub"]}" font-size="11" text-anchor="end">{t:.2f}</text>')
    for i in range(0, n, max(1, n // 6)):
        x = xs[i]
        parts.append(f'<line x1="{x:.1f}" y1="{py1}" x2="{x:.1f}" y2="{py1+5}" stroke="{C["sub"]}"/>')
        parts.append(f'<text x="{x:.1f}" y="{py1+20}" fill="{C["sub"]}" font-size="10" text-anchor="middle">{esc(dates[i][4:]) if len(dates[i])>=8 else esc(dates[i])}</text>')
    for key, col, wd in (("ma60",C["ma60"],1.2),("ma20",C["ma20"],1.2),("ma10",C["ma10"],1.2),("ma5",C["ma5"],1.2),("close",C["close"],2.0)):
        p = path_of(xs, ys[key])
        if p:
            parts.append(f'<path d="{p}" fill="none" stroke="{col}" stroke-width="{wd}"/>')
    for l in (d.get("levels") or []):
        v = num(l.get("value"))
        if v is None: continue
        y = py1 - (v - lo) / (hi - lo) * (py1 - py0)
        col = l.get("color") or C["level"]
        parts.append(f'<line x1="{px0}" y1="{y:.1f}" x2="{px1}" y2="{y:.1f}" stroke="{col}" stroke-width="1.2" stroke-dasharray="6 4"/>')
        parts.append(f'<text x="{px1-4}" y="{y-5:.1f}" fill="{col}" font-size="11" text-anchor="end">{esc(l.get("label",""))} {v:g}</text>')
    close_ys = ys["close"]
    for it in (d.get("nine") or []):
        i = it.get("index")
        if not isinstance(i, int) or i < 0 or i >= len(xs): continue
        yy = close_ys[i]
        if yy is None: continue
        up = (it.get("dir") == "sell")
        ty = yy - 8 if up else yy + 14
        col = C["up"] if up else C["down"]
        parts.append(f'<text x="{xs[i]:.1f}" y="{ty:.1f}" fill="{col}" font-size="10" text-anchor="middle">{esc(it.get("count",""))}</text>')
    parts.append(f'<text x="{px0}" y="{py1+36}" fill="{C["sub"]}" font-size="10">{esc(d.get("code",""))}</text>')
    return "".join(parts)

def build_macd(d, W, H):
    dates = d.get("dates") or []
    n = len(dates)
    if n == 0:
        raise SystemExit("data.dates 不能为空")
    L, R, T, B = 72, 24, 74, 44
    px0, px1 = L, W - R
    py0, py1 = T, H - B
    dif = [num(x) for x in (d.get("dif") or [])]
    dea = [num(x) for x in (d.get("dea") or [])]
    hist = [num(x) for x in (d.get("hist") or [])]
    vals = [v for v in (dif + dea + hist) if v is not None] or [0]
    lo, hi = min(vals + [0]), max(vals + [0])
    pad = (hi - lo) * 0.12 or 1
    lo, hi = lo - pad, hi + pad
    xs = [px0 + (px1 - px0) * i / max(1, n - 1) for i in range(n)]
    y_of = lambda v: py1 - (v - lo) / (hi - lo) * (py1 - py0)
    parts = []
    parts.append(f'<rect x="0" y="0" width="{W}" height="{H}" fill="{C["bg"]}"/>')
    parts.append(f'<rect x="{px0}" y="{py0}" width="{px1-px0}" height="{py1-py0}" fill="{C["panel"]}" stroke="{C["grid"]}"/>')
    parts.append(f'<text x="{L}" y="28" fill="{C["text"]}" font-size="18" font-weight="700">{esc(d.get("title","MACD"))}</text>')
    for label, col, x0 in (("DIF",C["close"],L),("DEA",C["ma5"],L+70),("MACD柱",C["sub"],L+140)):
        parts.append(f'<rect x="{x0}" y="42" width="14" height="3" fill="{col}"/>')
        parts.append(f'<text x="{x0+19}" y="48" fill="{C["sub"]}" font-size="12">{label}</text>')
    for t in nice_ticks(lo, hi, 6):
        y = y_of(t)
        parts.append(f'<line x1="{px0}" y1="{y:.1f}" x2="{px1}" y2="{y:.1f}" stroke="{C["grid"]}" stroke-dasharray="2 4"/>')
        parts.append(f'<text x="{px0-8}" y="{y+4:.1f}" fill="{C["sub"]}" font-size="11" text-anchor="end">{t:.3f}</text>')
    zy = y_of(0)
    parts.append(f'<line x1="{px0}" y1="{zy:.1f}" x2="{px1}" y2="{zy:.1f}" stroke="{C["zero"]}"/>')
    bw = max(1.0, (px1 - px0) / max(1, n) * 0.55)
    for i, v in enumerate(hist):
        if v is None: continue
        y = y_of(v)
        col = C["up"] if v >= 0 else C["down"]
        parts.append(f'<rect x="{xs[i]-bw/2:.1f}" y="{min(y,zy):.1f}" width="{bw:.1f}" height="{abs(y-zy):.1f}" fill="{col}" opacity="0.75"/>')
    for arr, col, wd in ((dif,C["close"],1.8),(dea,C["ma5"],1.8)):
        p = path_of(xs, [y_of(v) if v is not None else None for v in arr])
        if p:
            parts.append(f'<path d="{p}" fill="none" stroke="{col}" stroke-width="{wd}"/>')
    for dv in (d.get("divergences") or []):
        i = dv.get("index")
        if not isinstance(i, int) or i < 0 or i >= len(xs): continue
        vy = dif[i]
        if vy is None: continue
        y = y_of(vy)
        col = C["up"] if dv.get("dir") == "top" else C["down"]
        parts.append(f'<circle cx="{xs[i]:.1f}" cy="{y:.1f}" r="4" fill="none" stroke="{col}" stroke-width="2"/>')
        ty = y - 12 if dv.get("dir") == "top" else y + 20
        parts.append(f'<text x="{xs[i]:.1f}" y="{ty:.1f}" fill="{col}" font-size="11" text-anchor="middle">{esc(dv.get("label",""))}</text>')
    for i in range(0, n, max(1, n // 6)):
        x = xs[i]
        parts.append(f'<text x="{x:.1f}" y="{py1+20}" fill="{C["sub"]}" font-size="10" text-anchor="middle">{esc(dates[i][4:]) if len(dates[i])>=8 else esc(dates[i])}</text>')
    parts.append(f'<text x="{px0}" y="{py1+36}" fill="{C["sub"]}" font-size="10">{esc(d.get("code",""))}</text>')
    return "".join(parts)

def main():
    if len(sys.argv) < 3:
        print(json.dumps({"ok":False,"error":"用法: python chart.py <data.json> <out.svg>"}, ensure_ascii=False))
        return 1
    src, out = sys.argv[1], sys.argv[2]
    try:
        with open(src, "r", encoding="utf-8") as f:
            d = json.load(f)
        W = int(d.get("width", 1000))
        H = int(d.get("height", 560 if d.get("type") == "macd" else 520))
        kind = d.get("type", "price")
        body = build_macd(d, W, H) if kind == "macd" else build_price(d, W, H)
        svg = f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}" font-family="-apple-system,Segoe UI,Microsoft YaHei,sans-serif">{body}</svg>'
        os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
        with open(out, "w", encoding="utf-8") as f:
            f.write(svg)
        print(json.dumps({"ok":True,"path":os.path.abspath(out),"bytes":len(svg.encode("utf-8")),"type":kind}, ensure_ascii=False))
        return 0
    except Exception as e:
        print(json.dumps({"ok":False,"error":str(e)[:300]}, ensure_ascii=False))
        return 1

if __name__ == "__main__":
    sys.exit(main())
