#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""SVG 图表生成器：读 JSON 数据输出 SVG（无需第三方库）。
用法: python chart.py <data.json> <out.svg>
数据格式见 .dsh-invest/charts/_样例.json 或下方 docstring。

type=price: {type,title,code,name,dates[],close[],ma5[],ma10[],ma20[],ma60[],
             levels:[{value,label,color?}], nine:[{index,dir,count}]}
type=macd : {type,title,code,name,dates[],dif[],dea[],hist[],
             divergences:[{index,dir,label}]}
type=candle: {type,title,code,name,dates[],open[],high[],low[],close[],vol[],ma5[],ma10[],ma20[],ma60[],
             boll:{upper[],mid[],lower[]},levels:[{value,label}],nine:[{index,dir,count}],width,height}
type=osc  : {type,title,code,name,dates[],rsi[],k[],d[],j[],adx[],plusDi[],minusDi[],width,height}
type=flow : {type,title,code,name,dates[],net[],cum[],unit,width,height}
type=pct  : {type,title,code,name,industry,sample,items:[{label,value,pct|null,note?}],width,height}
type=radar: {type,title,code,name,industry,sample,axes:[{label,pct}],width,height}
type=bar  : {type,title,asof,groups:[{label,unit,values:[{name,value|null}]}],width,height}
type=pie  : {type,title,unit,note,slices:[{label,value}],width,height}
"""
import json, sys, os, math

C = {"bg":"#0f1419","panel":"#161d26","grid":"#243040","text":"#d8e0ea",
     "sub":"#8593a6","close":"#4aa3ff","ma5":"#f5a623","ma10":"#22d3a7",
     "ma20":"#c084fc","ma60":"#ef4444","up":"#ef4444","down":"#22c55e",
     "level":"#eab308","zero":"#4b5563"}

PALETTE = [C["close"],C["ma5"],C["ma10"],C["ma20"],C["ma60"],C["level"],C["down"],C["sub"]]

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

def text_w(s):
    """标签像素宽度：ASCII 8px、CJK 13px（现有 len()*8 会让长中文标签互相挤压）"""
    return sum(13 if ord(ch) > 0x2E7F else 8 for ch in str(s))

def head_line(d, base, W, x=24, margin=24):
    """副标题：headNote 非空时追加为「base ｜ note」；整行超宽按可用宽度截断并加 …（无 headNote 时原样返回）"""
    note = d.get("headNote")
    if not isinstance(note, str) or not note:
        return base
    line = f"{base} ｜ {note}"
    avail = W - x - margin
    if text_w(line) <= avail:
        return line
    out = ""
    for ch in line:
        if text_w(out + ch + "…") > avail:
            break
        out += ch
    return out + "…"

def need(v, field):
    if not v:
        raise ValueError(f"data.{field} 不能为空")
    return v

def nums(d, key):
    return [num(x) for x in (d.get(key) or [])]

def at(arr, i):
    return arr[i] if i < len(arr) else None

def legend_row(parts, items, x, y, size=12):
    for label, col in items:
        parts.append(f'<rect x="{x:.1f}" y="{y-6:.1f}" width="14" height="3" fill="{col}"/>')
        parts.append(f'<text x="{x+19:.1f}" y="{y:.1f}" fill="{C["sub"]}" font-size="{size}">{esc(label)}</text>')
        x += 19 + text_w(label) + 20

def date_ticks(parts, dates, xs, y):
    for i in range(0, len(dates), max(1, len(dates) // 6)):
        x = xs[i]
        parts.append(f'<line x1="{x:.1f}" y1="{y:.1f}" x2="{x:.1f}" y2="{y+5:.1f}" stroke="{C["sub"]}"/>')
        parts.append(f'<text x="{x:.1f}" y="{y+20:.1f}" fill="{C["sub"]}" font-size="10" text-anchor="middle">{esc(dates[i][4:]) if len(dates[i])>=8 else esc(dates[i])}</text>')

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
            lx += 19 + text_w(label) + 20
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

def build_candle(d, W, H):
    dates = need(d.get("dates"), "dates")
    n = len(dates)
    L, R, T, B = 72, 24, 74, 44
    px0, px1 = L, W - R
    avail = H - T - B
    py0, py1 = T, T + avail * 0.72
    vy0, vy1 = py1 + avail * 0.06, H - B
    boll = d.get("boll") or {}
    s = {k: nums(d, k) for k in ("open","high","low","close","vol","ma5","ma10","ma20","ma60")}
    for k in ("upper","mid","lower"):
        s["boll_" + k] = [num(x) for x in (boll.get(k) or [])]
    price_keys = ("open","high","low","close","ma5","ma10","ma20","ma60","boll_upper","boll_mid","boll_lower")
    vals = [v for k in price_keys for v in s[k] if v is not None]
    lv = [num(l.get("value")) for l in (d.get("levels") or []) if num(l.get("value")) is not None]
    lo = min(vals + lv) if (vals or lv) else 0
    hi = max(vals + lv) if (vals or lv) else 1
    pad = (hi - lo) * 0.06 or 1
    lo, hi = lo - pad, hi + pad
    y_of = lambda v: py1 - (v - lo) / (hi - lo) * (py1 - py0)
    bw = (px1 - px0) / n * 0.62
    xs = [px0 + (px1 - px0) * (i + 0.5) / n for i in range(n)]
    parts = []
    parts.append(f'<rect x="0" y="0" width="{W}" height="{H}" fill="{C["bg"]}"/>')
    parts.append(f'<rect x="{px0}" y="{py0:.1f}" width="{px1-px0}" height="{py1-py0:.1f}" fill="{C["panel"]}" stroke="{C["grid"]}"/>')
    parts.append(f'<rect x="{px0}" y="{vy0:.1f}" width="{px1-px0}" height="{vy1-vy0:.1f}" fill="{C["panel"]}" stroke="{C["grid"]}"/>')
    parts.append(f'<text x="{L}" y="28" fill="{C["text"]}" font-size="18" font-weight="700">{esc(d.get("title","蜡烛图"))}</text>')
    legend = [(lab, C[k]) for k, lab in (("ma5","MA5"),("ma10","MA10"),("ma20","MA20"),("ma60","MA60")) if any(v is not None for v in s[k])]
    if any(v is not None for v in s["boll_upper"] + s["boll_lower"]):
        legend.append(("BOLL(20,2)", C["sub"]))
    legend_row(parts, legend, L, 48)
    for t in nice_ticks(lo, hi, 6):
        y = y_of(t)
        parts.append(f'<line x1="{px0}" y1="{y:.1f}" x2="{px1}" y2="{y:.1f}" stroke="{C["grid"]}" stroke-dasharray="2 4"/>')
        parts.append(f'<text x="{px0-8}" y="{y+4:.1f}" fill="{C["sub"]}" font-size="11" text-anchor="end">{t:.2f}</text>')
    for l in (d.get("levels") or []):
        v = num(l.get("value"))
        if v is None: continue
        y = y_of(v)
        col = l.get("color") or C["level"]
        parts.append(f'<line x1="{px0}" y1="{y:.1f}" x2="{px1}" y2="{y:.1f}" stroke="{col}" stroke-width="1.2" stroke-dasharray="6 4"/>')
        parts.append(f'<text x="{px1-4}" y="{y-5:.1f}" fill="{col}" font-size="11" text-anchor="end">{esc(l.get("label",""))} {v:g}</text>')
    cols = []
    for i in range(n):
        o, c, hv, lv_ = at(s["open"], i), at(s["close"], i), at(s["high"], i), at(s["low"], i)
        col = C["up"] if (o is not None and c is not None and c >= o) else C["down"]
        cols.append(col)
        if o is None or c is None or hv is None or lv_ is None: continue
        x = xs[i]
        parts.append(f'<line x1="{x:.1f}" y1="{y_of(hv):.1f}" x2="{x:.1f}" y2="{y_of(lv_):.1f}" stroke="{col}" stroke-width="1"/>')
        parts.append(f'<rect x="{x-bw/2:.1f}" y="{min(y_of(o), y_of(c)):.1f}" width="{bw:.1f}" height="{max(1.0, abs(y_of(c)-y_of(o))):.1f}" fill="{col}"/>')
    for key, dash in (("boll_lower",' stroke-dasharray="4 3"'),("boll_upper",' stroke-dasharray="4 3"'),("boll_mid","")):
        p = path_of(xs, [y_of(v) if v is not None else None for v in s[key]])
        if p:
            parts.append(f'<path d="{p}" fill="none" stroke="{C["sub"]}" stroke-width="1"{dash}/>')
    for key in ("ma60","ma20","ma10","ma5"):
        p = path_of(xs, [y_of(v) if v is not None else None for v in s[key]])
        if p:
            parts.append(f'<path d="{p}" fill="none" stroke="{C[key]}" stroke-width="1.2"/>')
    close_ys = [y_of(v) if v is not None else None for v in s["close"]]
    for it in (d.get("nine") or []):
        i = it.get("index")
        if not isinstance(i, int) or i < 0 or i >= n: continue
        yy = at(close_ys, i)
        if yy is None: continue
        up = (it.get("dir") == "sell")
        parts.append(f'<text x="{xs[i]:.1f}" y="{yy-8 if up else yy+14:.1f}" fill="{C["up"] if up else C["down"]}" font-size="10" text-anchor="middle">{esc(it.get("count",""))}</text>')
    vmax = max([v for v in s["vol"] if v is not None] or [1]) or 1
    parts.append(f'<text x="{px0+6}" y="{vy0+15:.1f}" fill="{C["sub"]}" font-size="11">成交量</text>')
    for i in range(n):
        v = at(s["vol"], i)
        if v is None: continue
        h = max(1.0, (vy1 - vy0 - 20) * v / vmax)
        parts.append(f'<rect x="{xs[i]-bw/2:.1f}" y="{vy1-h:.1f}" width="{bw:.1f}" height="{h:.1f}" fill="{cols[i]}" opacity="0.75"/>')
    date_ticks(parts, dates, xs, vy1)
    parts.append(f'<text x="{px0}" y="{vy1+36:.1f}" fill="{C["sub"]}" font-size="10">{esc(d.get("code",""))}</text>')
    return "".join(parts)

def build_osc(d, W, H):
    dates = need(d.get("dates"), "dates")
    n = len(dates)
    L, R, T, B = 72, 24, 74, 44
    px0, px1 = L, W - R
    avail = H - T - B
    gap = 14
    ph = (avail - gap * 2) / 3
    xs = [px0 + (px1 - px0) * i / max(1, n - 1) for i in range(n)]
    parts = []
    parts.append(f'<rect x="0" y="0" width="{W}" height="{H}" fill="{C["bg"]}"/>')
    parts.append(f'<text x="{L}" y="28" fill="{C["text"]}" font-size="18" font-weight="700">{esc(d.get("title","振荡指标"))}</text>')
    panels = (
        ("RSI(14)", 0, 100, (30, 70), (("rsi","RSI",C["close"]),)),
        ("KDJ(9,3,3)", -20, 120, (20, 80), (("k","K",C["ma5"]),("d","D",C["ma10"]),("j","J",C["ma20"]))),
        ("ADX(14) · DI", 0, 100, (25,), (("adx","ADX",C["ma60"]),("plusDi","+DI",C["ma10"]),("minusDi","-DI",C["down"]))),
    )
    last_y1 = T
    for pi, (ptitle, plo, phi, thr, lines) in enumerate(panels):
        y0 = T + pi * (ph + gap)
        y1 = y0 + ph
        last_y1 = y1
        y_of = lambda v, y0=y0, y1=y1, plo=plo, phi=phi: y1 - (v - plo) / (phi - plo) * (y1 - y0)
        parts.append(f'<rect x="{px0}" y="{y0:.1f}" width="{px1-px0}" height="{ph:.1f}" fill="{C["panel"]}" stroke="{C["grid"]}"/>')
        parts.append(f'<text x="{px0+6}" y="{y0+16:.1f}" fill="{C["text"]}" font-size="12" font-weight="700">{esc(ptitle)}</text>')
        legend_row(parts, [(lab, col) for _, lab, col in lines], px0 + 6 + text_w(ptitle) + 18, y0 + 16, 11)
        for t in thr:
            y = y_of(t)
            parts.append(f'<line x1="{px0}" y1="{y:.1f}" x2="{px1}" y2="{y:.1f}" stroke="{C["level"]}" stroke-width="1" stroke-dasharray="4 3"/>')
            parts.append(f'<text x="{px1-4}" y="{y-4:.1f}" fill="{C["level"]}" font-size="11" text-anchor="end">{t}</text>')
        for key, _, col in lines:
            p = path_of(xs, [y_of(v) if v is not None else None for v in nums(d, key)])
            if p:
                parts.append(f'<path d="{p}" fill="none" stroke="{col}" stroke-width="1.5"/>')
    date_ticks(parts, dates, xs, last_y1)
    parts.append(f'<text x="{px0}" y="{H-8}" fill="{C["sub"]}" font-size="10">{esc(d.get("code",""))}</text>')
    return "".join(parts)

def build_flow(d, W, H):
    dates = need(d.get("dates"), "dates")
    n = len(dates)
    L, R, T, B = 72, 24, 74, 40
    px0, px1 = L, W - R
    avail = H - T - B
    gap = 24
    ph = (avail - gap) / 2
    uy0, uy1 = T, T + ph
    ly0, ly1 = uy1 + gap, H - B
    net, cum = nums(d, "net"), nums(d, "cum")
    xs = [px0 + (px1 - px0) * (i + 0.5) / n for i in range(n)]
    parts = []
    parts.append(f'<rect x="0" y="0" width="{W}" height="{H}" fill="{C["bg"]}"/>')
    parts.append(f'<text x="{L}" y="28" fill="{C["text"]}" font-size="18" font-weight="700">{esc(d.get("title","主力资金"))}</text>')
    parts.append(f'<text x="{L}" y="48" fill="{C["sub"]}" font-size="12">每日净流入 / 累计净流入 · 单位 {esc(d.get("unit",""))}</text>')
    parts.append(f'<rect x="{px0}" y="{uy0:.1f}" width="{px1-px0}" height="{ph:.1f}" fill="{C["panel"]}" stroke="{C["grid"]}"/>')
    parts.append(f'<text x="{px0+6}" y="{uy0+16:.1f}" fill="{C["text"]}" font-size="12" font-weight="700">每日净流入</text>')
    nv = [v for v in net if v is not None]
    nlo, nhi = (min(nv + [0]), max(nv + [0])) if nv else (0, 1)
    npad = (nhi - nlo) * 0.12 or 1
    nlo, nhi = nlo - npad, nhi + npad
    ny = lambda v: uy1 - (v - nlo) / (nhi - nlo) * (uy1 - uy0)
    for t in nice_ticks(nlo, nhi, 4):
        y = ny(t)
        parts.append(f'<line x1="{px0}" y1="{y:.1f}" x2="{px1}" y2="{y:.1f}" stroke="{C["grid"]}" stroke-dasharray="2 4"/>')
        parts.append(f'<text x="{px0-8}" y="{y+4:.1f}" fill="{C["sub"]}" font-size="11" text-anchor="end">{t:g}</text>')
    zy = ny(0)
    parts.append(f'<line x1="{px0}" y1="{zy:.1f}" x2="{px1}" y2="{zy:.1f}" stroke="{C["zero"]}"/>')
    bw = (px1 - px0) / n * 0.62
    for i in range(n):
        v = at(net, i)
        if v is None: continue
        y = ny(v)
        parts.append(f'<rect x="{xs[i]-bw/2:.1f}" y="{min(y,zy):.1f}" width="{bw:.1f}" height="{max(1.0, abs(y-zy)):.1f}" fill="{C["up"] if v >= 0 else C["down"]}" opacity="0.75"/>')
    parts.append(f'<rect x="{px0}" y="{ly0:.1f}" width="{px1-px0}" height="{ly1-ly0:.1f}" fill="{C["panel"]}" stroke="{C["grid"]}"/>')
    parts.append(f'<text x="{px0+6}" y="{ly0+16:.1f}" fill="{C["text"]}" font-size="12" font-weight="700">累计净流入</text>')
    cv = [v for v in cum if v is not None]
    clo, chi = (min(cv), max(cv)) if cv else (0, 1)
    cpad = (chi - clo) * 0.12 or 1
    clo, chi = clo - cpad, chi + cpad
    cy_of = lambda v: ly1 - (v - clo) / (chi - clo) * (ly1 - ly0)
    for t in nice_ticks(clo, chi, 4):
        y = cy_of(t)
        parts.append(f'<line x1="{px0}" y1="{y:.1f}" x2="{px1}" y2="{y:.1f}" stroke="{C["grid"]}" stroke-dasharray="2 4"/>')
        parts.append(f'<text x="{px0-8}" y="{y+4:.1f}" fill="{C["sub"]}" font-size="11" text-anchor="end">{t:g}</text>')
    p = path_of(xs, [cy_of(v) if v is not None else None for v in cum])
    if p:
        parts.append(f'<path d="{p}" fill="none" stroke="{C["close"]}" stroke-width="1.8"/>')
    date_ticks(parts, dates, xs, ly1)
    parts.append(f'<text x="{px0}" y="{ly1+36:.1f}" fill="{C["sub"]}" font-size="10">{esc(d.get("code",""))}</text>')
    return "".join(parts)

def build_pct(d, W, H):
    items = need(d.get("items"), "items")
    n = len(items)
    tails = []
    for it in items:
        p = num(it.get("pct"))
        tail = f'{it.get("value","")} ｜ 未校验' if p is None else f'{it.get("value","")} ｜ 分位 {max(0.0, min(100.0, p)):.1f}'
        if it.get("note"):
            tail += f' · {it["note"]}'
        tails.append(tail)
    lw = max(text_w(it.get("label", "")) for it in items)
    L, R, T, B = 24 + lw + 16, max(text_w(t) for t in tails) + 26, 96, 46
    px0, px1 = L, W - R
    rows_h = H - T - B
    rh = rows_h / n
    th = min(18.0, rh * 0.5)
    parts = []
    parts.append(f'<rect x="0" y="0" width="{W}" height="{H}" fill="{C["bg"]}"/>')
    parts.append(f'<text x="24" y="28" fill="{C["text"]}" font-size="18" font-weight="700">{esc(d.get("title","行业分位"))}</text>')
    sub = f'行业 {d.get("industry","")} ｜ 样本 {d.get("sample","")} 只'
    parts.append(f'<text x="24" y="50" fill="{C["sub"]}" font-size="12">{esc(head_line(d, sub, W))}</text>')
    for i, it in enumerate(items):
        cy = T + rh * (i + 0.5)
        parts.append(f'<text x="{px0-12}" y="{cy+4:.1f}" fill="{C["text"]}" font-size="12" text-anchor="end">{esc(it.get("label",""))}</text>')
        parts.append(f'<rect x="{px0}" y="{cy-th/2:.1f}" width="{px1-px0}" height="{th:.1f}" fill="{C["panel"]}" stroke="{C["grid"]}"/>')
        p = num(it.get("pct"))
        if p is None:
            parts.append(f'<text x="{(px0+px1)/2:.1f}" y="{cy+4:.1f}" fill="{C["sub"]}" font-size="11" text-anchor="middle">未校验</text>')
        else:
            p = max(0.0, min(100.0, p))
            parts.append(f'<rect x="{px0}" y="{cy-th/2:.1f}" width="{(px1-px0)*p/100:.1f}" height="{th:.1f}" fill="{C["close"]}"/>')
        parts.append(f'<text x="{px1+10}" y="{cy+4:.1f}" fill="{C["sub"]}" font-size="11">{esc(tails[i])}</text>')
    for t in (25, 50, 75):
        x = px0 + (px1 - px0) * t / 100
        parts.append(f'<line x1="{x:.1f}" y1="{T:.1f}" x2="{x:.1f}" y2="{T+rows_h:.1f}" stroke="{C["sub"]}" stroke-width="1" stroke-dasharray="3 3"/>')
        parts.append(f'<text x="{x:.1f}" y="{T+rows_h+16:.1f}" fill="{C["sub"]}" font-size="11" text-anchor="middle">{t}</text>')
    parts.append(f'<text x="{px1+10}" y="{T+rows_h+16:.1f}" fill="{C["sub"]}" font-size="11">分位 %</text>')
    parts.append(f'<text x="24" y="{H-8}" fill="{C["sub"]}" font-size="10">{esc(d.get("code",""))}</text>')
    return "".join(parts)

def build_radar(d, W, H):
    axes = need(d.get("axes"), "axes")
    n = len(axes)
    cx, cy = W / 2, H / 2 + 10
    R = min(W, H) * 0.32
    def pt(i, r):
        a = math.radians(-90 + i * 360 / n)
        return cx + r * math.cos(a), cy + r * math.sin(a)
    parts = []
    parts.append(f'<rect x="0" y="0" width="{W}" height="{H}" fill="{C["bg"]}"/>')
    parts.append(f'<text x="24" y="28" fill="{C["text"]}" font-size="18" font-weight="700">{esc(d.get("title","五维分位"))}</text>')
    sub = f'行业 {d.get("industry","")} ｜ 样本 {d.get("sample","")} 只'
    parts.append(f'<text x="24" y="50" fill="{C["sub"]}" font-size="12">{esc(head_line(d, sub, W))}</text>')
    for ring in (25, 50, 75, 100):
        pts = " ".join("%.1f,%.1f" % pt(i, R * ring / 100) for i in range(n))
        parts.append(f'<polygon points="{pts}" fill="none" stroke="{C["grid"]}" stroke-width="1"/>')
        x, y = pt(0, R * ring / 100)
        parts.append(f'<text x="{x+4:.1f}" y="{y+4:.1f}" fill="{C["sub"]}" font-size="10">{ring}</text>')
    for i in range(n):
        x, y = pt(i, R)
        parts.append(f'<line x1="{cx:.1f}" y1="{cy:.1f}" x2="{x:.1f}" y2="{y:.1f}" stroke="{C["grid"]}" stroke-width="1"/>')
    pts, pcts = [], []
    for i, ax in enumerate(axes):
        p = num(ax.get("pct"))
        p = 0.0 if p is None else max(0.0, min(100.0, p))
        pcts.append(p)
        pts.append("%.1f,%.1f" % pt(i, R * p / 100))
    parts.append(f'<polygon points="{" ".join(pts)}" fill="{C["close"]}" fill-opacity="0.25" stroke="{C["close"]}" stroke-width="2"/>')
    for i, ax in enumerate(axes):
        x, y = pt(i, R + 18)
        ca = math.cos(math.radians(-90 + i * 360 / n))
        anchor = "start" if ca > 0.25 else ("end" if ca < -0.25 else "middle")
        parts.append(f'<text x="{x:.1f}" y="{y+4:.1f}" fill="{C["text"]}" font-size="12" text-anchor="{anchor}">{esc(ax.get("label",""))} {pcts[i]:.1f}</text>')
    return "".join(parts)

def build_bar(d, W, H):
    groups = need(d.get("groups"), "groups")
    cells = [v for g in groups for v in (g.get("values") or [])]
    name_w = max([text_w(v.get("name", "")) for v in cells] or [0])
    val_w = max([text_w(f"{num(v.get('value')):g}") for v in cells if num(v.get("value")) is not None] or [0])
    L, R, T, B = max(110, name_w + 24), max(90, val_w + 24), 74, 40
    px0, px1 = L, W - R
    zx = px0 + (px1 - px0) * 0.4
    rows = sum(1 + len(g.get("values") or []) for g in groups)
    rh = min(44.0, (H - T - B) / max(1, rows))
    bh = min(18.0, rh * 0.55)
    parts = []
    parts.append(f'<rect x="0" y="0" width="{W}" height="{H}" fill="{C["bg"]}"/>')
    parts.append(f'<text x="{L}" y="28" fill="{C["text"]}" font-size="18" font-weight="700">{esc(d.get("title","对比"))}</text>')
    if d.get("asof"):
        parts.append(f'<text x="{L}" y="50" fill="{C["sub"]}" font-size="12">数据截至 {esc(d.get("asof"))}</text>')
    y = T
    for g in groups:
        vals = g.get("values") or []
        parts.append(f'<text x="{px0}" y="{y+rh*0.6:.1f}" fill="{C["text"]}" font-size="13" font-weight="700">{esc(g.get("label",""))}（{esc(g.get("unit",""))}）</text>')
        y += rh
        scale = max([abs(num(v.get("value"))) for v in vals if num(v.get("value")) is not None] or [1]) or 1
        if vals:
            parts.append(f'<line x1="{zx:.1f}" y1="{y:.1f}" x2="{zx:.1f}" y2="{y+rh*len(vals):.1f}" stroke="{C["zero"]}"/>')
        for i, v in enumerate(vals):
            val = num(v.get("value"))
            cy = y + rh * (i + 0.5)
            col = PALETTE[i % len(PALETTE)]
            parts.append(f'<text x="{px0-10}" y="{cy+4:.1f}" fill="{C["sub"]}" font-size="12" text-anchor="end">{esc(v.get("name",""))}</text>')
            if val is None:
                parts.append(f'<text x="{px1+10}" y="{cy+4:.1f}" fill="{C["sub"]}" font-size="12">—</text>')
                continue
            w = ((px1 - zx) if val >= 0 else (zx - px0)) * abs(val) / scale
            x0 = zx if val >= 0 else zx - w
            parts.append(f'<rect x="{x0:.1f}" y="{cy-bh/2:.1f}" width="{max(1.0,w):.1f}" height="{bh:.1f}" fill="{col}"/>')
            parts.append(f'<text x="{px1+10}" y="{cy+4:.1f}" fill="{C["text"]}" font-size="12">{val:g}</text>')
        y += rh * len(vals)
    return "".join(parts)

def build_pie(d, W, H):
    slices = need(d.get("slices"), "slices")
    vals = [num(s.get("value")) or 0.0 for s in slices]
    total = sum(v for v in vals if v > 0)
    if total <= 0:
        raise ValueError("data.slices 合计必须大于 0")
    legend = [(s.get("label", ""), (v / total * 100) if v > 0 else 0.0, PALETTE[i % len(PALETTE)])
              for i, (s, v) in enumerate(zip(slices, vals))]
    label_w = max(text_w(l) for l, _, _ in legend)
    pct_w = max(text_w(f"{p:.1f}%") for _, p, _ in legend)
    lx = W - 20 - (18 + label_w + 16 + pct_w)
    ring_w = lx - 16 - 24
    R = max(40.0, min(ring_w / 2, (H - 130) * 0.5))
    r = R * 0.58
    cx, cy = 24 + ring_w / 2, H * 0.52
    def pol(rad, a):
        ar = math.radians(a - 90)
        return cx + rad * math.cos(ar), cy + rad * math.sin(ar)
    parts = []
    parts.append(f'<rect x="0" y="0" width="{W}" height="{H}" fill="{C["bg"]}"/>')
    parts.append(f'<text x="24" y="28" fill="{C["text"]}" font-size="18" font-weight="700">{esc(d.get("title","占比"))}</text>')
    a = 0.0
    for i, v in enumerate(vals):
        if v <= 0: continue
        span = 360.0 * v / total
        a1 = a + min(span, 359.9)
        large = 1 if (a1 - a) > 180 else 0
        col = legend[i][2]
        x0, y0 = pol(R, a)
        x1, y1 = pol(R, a1)
        x2, y2 = pol(r, a1)
        x3, y3 = pol(r, a)
        parts.append(f'<path d="M{x0:.2f},{y0:.2f} A{R:.2f},{R:.2f} 0 {large} 1 {x1:.2f},{y1:.2f} L{x2:.2f},{y2:.2f} A{r:.2f},{r:.2f} 0 {large} 0 {x3:.2f},{y3:.2f} Z" fill="{col}" stroke="{C["bg"]}" stroke-width="1"/>')
        a += span
    ly = max(74.0, cy - 13 * len(legend))
    for label, pct, col in legend:
        parts.append(f'<rect x="{lx:.1f}" y="{ly-10:.1f}" width="12" height="12" fill="{col}"/>')
        parts.append(f'<text x="{lx+18:.1f}" y="{ly:.1f}" fill="{C["text"]}" font-size="12">{esc(label)}</text>')
        parts.append(f'<text x="{W-20:.1f}" y="{ly:.1f}" fill="{C["sub"]}" font-size="12" text-anchor="end">{pct:.1f}%</text>')
        ly += 26
    parts.append(f'<text x="{cx:.1f}" y="{cy-4:.1f}" fill="{C["sub"]}" font-size="12" text-anchor="middle">合计</text>')
    parts.append(f'<text x="{cx:.1f}" y="{cy+16:.1f}" fill="{C["text"]}" font-size="16" font-weight="700" text-anchor="middle">{total:g}{esc(d.get("unit",""))}</text>')
    if d.get("note"):
        parts.append(f'<text x="24" y="{H-14}" fill="{C["sub"]}" font-size="11">{esc(d.get("note"))}</text>')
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
        builders = {
            "price": build_price, "macd": build_macd, "candle": build_candle, "osc": build_osc,
            "flow": build_flow, "pct": build_pct, "radar": build_radar, "bar": build_bar, "pie": build_pie,
        }
        body = builders[kind](d, W, H) if kind in builders else build_price(d, W, H)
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
