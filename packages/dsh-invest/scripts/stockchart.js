#!/usr/bin/env node
// -*- coding: utf-8 -*-
/**
 * 一条命令完成「取数 → 算指标 → 出 SVG 图表 → 返回技术摘要」
 *
 * 背景：过去由模型手写 charts/*.json（145 天 × 7 个数组 ≈ 13KB 纯数字），
 * 单个标的深度分析因此多耗 80–160 秒，且模型手算 MA/MACD 存在精度风险。
 * 本脚本把全部数值计算交给确定性代码，模型只需调用一次并引用返回的 digest。
 *
 * 用法:
 *   node stockchart.js <ts_code> [types] [days]
 *     types  price | macd | candle | osc | flow | both | all （可逗号分隔；both=price+macd，all=candle+osc+flow+macd；默认 both）
 *     days   日线根数，默认 145（含 MA60 预热，实际多取 70 根）
 *
 * 例:
 *   node scripts/stockchart.js 600519.SH
 *   node scripts/stockchart.js 000001.SZ price 90
 *
 * 输出（stdout，单行 JSON）:
 *   { ok, code, name, charts:[{type,svg,json}], digest, warnings:[] }
 *   digest 为可直接粘贴进报告的「技术面摘要」，数字全部由本脚本计算，无需模型重算。
 *
 * 依赖: 本机 python + scripts/chart.py（SVG 渲染）、.dsh-invest/tushare.token
 */
'use strict'
const fs = require('fs')
const path = require('path')
const { spawnSync } = require('child_process')

const BASE = process.env.DSH_INVEST_BASE_DIR || path.resolve(__dirname, '..')
const TOKEN_FILE = path.join(BASE, '.dsh-invest', 'tushare.token')
const CHARTS_DIR = path.join(BASE, '.dsh-invest', 'charts')
const CACHE_DIR = path.join(BASE, '.dsh-invest', 'cache', 'pack')
const CHART_PY = path.join(BASE, 'scripts', 'chart.py')

const warnings = []
const die = (msg) => { console.log(JSON.stringify({ ok: false, error: String(msg).slice(0, 400), warnings })); process.exit(0) }

// ---------- 基础设施 ----------
const pad2 = (n) => String(n).padStart(2, '0')
const ymd = (d) => '' + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate())
const round = (v, n) => (v === null || v === undefined || !isFinite(v)) ? null : Math.round(v * Math.pow(10, n)) / Math.pow(10, n)

function readToken() {
  const env = process.env.TUSHARE_TOKEN
  if (env && env.trim()) return env.trim()
  if (!fs.existsSync(TOKEN_FILE)) die('缺少 token 文件: ' + TOKEN_FILE)
  const t = fs.readFileSync(TOKEN_FILE, 'utf8').trim()
  if (!t) die('token 文件为空: ' + TOKEN_FILE)
  return t
}

function guessSuffix(code) {
  const c = String(code).trim().toUpperCase()
  if (/\.(SH|SZ|BJ)$/.test(c)) return c
  const d = c.replace(/\D/g, '')
  if (d.length !== 6) return c
  if (/^[569]/.test(d)) return d + '.SH'
  if (/^(0|1|2|3)/.test(d)) return d + '.SZ'
  if (/^(4|8)/.test(d)) return d + '.BJ'
  return d + '.SZ'
}

async function tushare(token, api_name, params) {
  const body = JSON.stringify({ api_name, token, params: params || {} })
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const r = await fetch('https://api.tushare.pro', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
      })
      const j = JSON.parse(await r.text())
      // 0 = 成功；其余为业务错误（权限不足 / 参数错 / 频率超限）
      if (j.code === 0) return { fields: (j.data && j.data.fields) || [], items: (j.data && j.data.items) || [] }
      const msg = String(j.msg || '')
      if (/权限|没有访问|积分/i.test(msg)) { warnings.push(api_name + ' 无权限，已跳过'); return { fields: [], items: [] } }
      if (attempt === 2) { warnings.push(api_name + ' 失败: ' + msg.slice(0, 120)); return { fields: [], items: [] } }
      await new Promise((r2) => setTimeout(r2, 800))
    } catch (e) {
      if (attempt === 2) { warnings.push(api_name + ' 网络错误: ' + String(e).slice(0, 120)); return { fields: [], items: [] } }
      await new Promise((r2) => setTimeout(r2, 800))
    }
  }
  return { fields: [], items: [] }
}

const toRows = (res) => {
  const f = res.fields || []
  return (res.items || []).map((it) => {
    const o = {}
    f.forEach((k, i) => { o[k] = it[i] })
    return o
  })
}

// ---------- 指标计算（确定性） ----------
function ma(arr, n) {
  const out = []
  let sum = 0
  for (let i = 0; i < arr.length; i++) {
    sum += arr[i]
    if (i >= n) sum -= arr[i - n]
    out.push(i >= n - 1 ? sum / n : null)
  }
  return out
}

function ema(arr, n) {
  const k = 2 / (n + 1)
  const out = []
  let prev = null
  for (const v of arr) {
    if (v === null || v === undefined || !isFinite(v)) { out.push(prev); continue }
    prev = (prev === null) ? v : v * k + prev * (1 - k)
    out.push(prev)
  }
  return out
}

function macdOf(close) {
  const e12 = ema(close, 12)
  const e26 = ema(close, 26)
  const dif = close.map((_, i) => (e12[i] === null || e26[i] === null) ? null : e12[i] - e26[i])
  const dea = ema(dif, 9)
  const hist = dif.map((d, i) => (d === null || dea[i] === null) ? null : (d - dea[i]) * 2)
  return { dif, dea, hist }
}

// 九转序列（TD Sequential）：close[i] 与 close[i-4] 比较，连续计数
function nineTurn(close) {
  const entries = []
  let up = 0
  let down = 0
  let lastDone = null
  for (let i = 4; i < close.length; i++) {
    if (close[i] > close[i - 4]) { up++; down = 0 } else if (close[i] < close[i - 4]) { down++; up = 0 } else { up = 0; down = 0 }
    const dir = up > 0 ? 'sell' : (down > 0 ? 'buy' : null)
    const count = up > 0 ? up : down
    if (dir && count >= 5 && count <= 13) entries.push({ index: i, dir, count })
    if (dir && count === 9) lastDone = { dir, index: i, count }
  }
  return { entries, up, down, lastDone }
}

// 摆动点（window 内极值）
function swings(arr, w, kind) {
  const out = []
  for (let i = w; i < arr.length - w; i++) {
    let is = true
    for (let j = i - w; j <= i + w; j++) {
      if (j === i) continue
      if (kind === 'high' ? arr[j] > arr[i] : arr[j] < arr[i]) { is = false; break }
    }
    if (is) out.push(i)
  }
  return out
}

// 背离：价格创新高而 DIF 未创新高（顶）；反之底
function divergences(close, dif, lookback) {
  const out = []
  const start = Math.max(5, close.length - lookback)
  const hs = swings(close.slice(start), 5, 'high').map((i) => i + start).filter((i) => i > 0 && i < close.length - 1)
  const ls = swings(close.slice(start), 5, 'low').map((i) => i + start).filter((i) => i > 0 && i < close.length - 1)
  const push = (a, b, dir, label) => {
    if (a === undefined || b === undefined) return
    if (dir === 'top' && close[b] > close[a] && dif[b] !== null && dif[a] !== null && dif[b] < dif[a]) {
      out.push({ index: b, dir: 'top', label: label || '顶背离' })
    }
    if (dir === 'bot' && close[b] < close[a] && dif[b] !== null && dif[a] !== null && dif[b] > dif[a]) {
      out.push({ index: b, dir: 'bot', label: label || '底背离' })
    }
  }
  for (let k = 1; k < hs.length; k++) push(hs[k - 1], hs[k], 'top')
  for (let k = 1; k < ls.length; k++) push(ls[k - 1], ls[k], 'bot')
  // 只保留最近 3 处，按时间排序
  return out.sort((a, b) => a.index - b.index).slice(-3)
}

// 关键价位：区间高低 + 均线 + 整数关口
function buildLevels(rows, cur, maVals) {
  const n = rows.length
  const seg = (k) => rows.slice(Math.max(0, n - k))
  const hi = (k) => Math.max.apply(null, seg(k).map((r) => r.high).filter((v) => isFinite(v)))
  const lo = (k) => Math.min.apply(null, seg(k).map((r) => r.low).filter((v) => isFinite(v)))
  const raw = []
  const h60 = hi(60); const l60 = lo(60); const h20 = hi(20); const l20 = lo(20)
  if (isFinite(h60)) raw.push({ value: round(h60, 2), label: '60日高' })
  if (isFinite(h20)) raw.push({ value: round(h20, 2), label: '20日高' })
  for (const [k, label] of [['ma20', 'MA20'], ['ma60', 'MA60']]) {
    const v = maVals[k]
    if (v !== null && isFinite(v)) raw.push({ value: round(v, 2), label })
  }
  if (isFinite(l20)) raw.push({ value: round(l20, 2), label: '20日低' })
  if (isFinite(l60)) raw.push({ value: round(l60, 2), label: '60日低' })
  // 整数关口（贴近现价才加）
  if (isFinite(cur) && cur > 0) {
    const step = cur < 5 ? 0.5 : cur < 20 ? 1 : cur < 100 ? 5 : cur < 500 ? 10 : 50
    const rn = Math.round(cur / step) * step
    if (rn > 0 && Math.abs(rn - cur) / cur < 0.03) raw.push({ value: round(rn, 2), label: '整数关口' })
  }
  // 去重（0.4% 内视为同一价位），保留先出现的（区间高低与均线优先）
  const out = []
  for (const l of raw) {
    if (l.value === null || !isFinite(l.value)) continue
    if (out.some((x) => Math.abs(x.value - l.value) / Math.max(1e-9, l.value) < 0.004)) continue
    out.push(l)
  }
  return out.slice(0, 6)
}

// ---------- 西方技术指标（确定性，参数固定） ----------
function rsi(close, n = 14) {
  const out = new Array(close.length).fill(null)
  if (close.length <= n) return out
  let gain = 0, loss = 0
  for (let i = 1; i <= n; i++) { const d = close[i] - close[i - 1]; if (d > 0) gain += d; else loss -= d }
  let avgGain = gain / n, avgLoss = loss / n
  const calc = () => (avgLoss === 0 ? (avgGain === 0 ? 50 : 100) : 100 - 100 / (1 + avgGain / avgLoss))
  out[n] = calc()
  for (let i = n + 1; i < close.length; i++) {
    const d = close[i] - close[i - 1]
    avgGain = (avgGain * (n - 1) + (d > 0 ? d : 0)) / n
    avgLoss = (avgLoss * (n - 1) + (d < 0 ? -d : 0)) / n
    out[i] = calc()
  }
  return out
}

function kdj(high, low, close, n = 9, m1 = 3, m2 = 3) {
  const k = [], d = [], j = []
  let pk = 50, pd = 50
  for (let i = 0; i < close.length; i++) {
    if (i < n - 1) { k.push(null); d.push(null); j.push(null); continue }
    let hh = -Infinity, ll = Infinity
    for (let x = i - n + 1; x <= i; x++) { if (high[x] > hh) hh = high[x]; if (low[x] < ll) ll = low[x] }
    const rsv = hh === ll ? 50 : (close[i] - ll) / (hh - ll) * 100
    pk = (m1 - 1) / m1 * pk + 1 / m1 * rsv
    pd = (m2 - 1) / m2 * pd + 1 / m2 * pk
    k.push(pk); d.push(pd); j.push(3 * pk - 2 * pd)
  }
  return { k, d, j }
}

function boll(close, n = 20, k = 2) {
  const mid = ma(close, n)
  const upper = [], lower = []
  for (let i = 0; i < close.length; i++) {
    if (mid[i] === null) { upper.push(null); lower.push(null); continue }
    let s = 0
    for (let x = i - n + 1; x <= i; x++) s += (close[x] - mid[i]) ** 2
    const sd = Math.sqrt(s / n)
    upper.push(mid[i] + k * sd); lower.push(mid[i] - k * sd)
  }
  return { mid, upper, lower }
}

function atr(high, low, close, n = 14) {
  const out = new Array(close.length).fill(null)
  if (close.length <= n) return out
  const tr = [null]
  for (let i = 1; i < close.length; i++) {
    tr.push(Math.max(high[i] - low[i], Math.abs(high[i] - close[i - 1]), Math.abs(low[i] - close[i - 1])))
  }
  let sum = 0
  for (let i = 1; i <= n; i++) sum += tr[i]
  let prev = sum / n
  out[n] = prev
  for (let i = n + 1; i < close.length; i++) { prev = (prev * (n - 1) + tr[i]) / n; out[i] = prev }
  return out
}

function adx(high, low, close, n = 14) {
  const len = close.length
  const adxArr = new Array(len).fill(null), plus = new Array(len).fill(null), minus = new Array(len).fill(null)
  if (len <= 2 * n) return { adx: adxArr, plusDi: plus, minusDi: minus }
  const tr = [0], pdm = [0], mdm = [0]
  for (let i = 1; i < len; i++) {
    const up = high[i] - high[i - 1], dn = low[i - 1] - low[i]
    tr.push(Math.max(high[i] - low[i], Math.abs(high[i] - close[i - 1]), Math.abs(low[i] - close[i - 1])))
    pdm.push(up > dn && up > 0 ? up : 0)
    mdm.push(dn > up && dn > 0 ? dn : 0)
  }
  let sTr = 0, sP = 0, sM = 0
  for (let i = 1; i <= n; i++) { sTr += tr[i]; sP += pdm[i]; sM += mdm[i] }
  const dx = new Array(len).fill(null)
  for (let i = n; i < len; i++) {
    if (i > n) { sTr = sTr - sTr / n + tr[i]; sP = sP - sP / n + pdm[i]; sM = sM - sM / n + mdm[i] }
    const p = sTr === 0 ? 0 : 100 * sP / sTr
    const m = sTr === 0 ? 0 : 100 * sM / sTr
    plus[i] = p; minus[i] = m
    dx[i] = (p + m) === 0 ? 0 : 100 * Math.abs(p - m) / (p + m)
  }
  let sum = 0
  for (let i = n; i < 2 * n; i++) sum += dx[i]
  let prev = sum / n
  adxArr[2 * n - 1] = prev
  for (let i = 2 * n; i < len; i++) { prev = (prev * (n - 1) + dx[i]) / n; adxArr[i] = prev }
  return { adx: adxArr, plusDi: plus, minusDi: minus }
}

function obv(close, vol) {
  const out = [0]
  for (let i = 1; i < close.length; i++) {
    const v = Number(vol[i]) || 0
    out.push(out[i - 1] + (close[i] > close[i - 1] ? v : close[i] < close[i - 1] ? -v : 0))
  }
  return out
}

// 量度（AB=CD 等幅）：取最近一组异向摆动点，A=前一个、B=后一个
function measureMove(rows, w = 5) {
  const hi = rows.map((r) => Number(r.high)), lo = rows.map((r) => Number(r.low))
  // swings() 用严格比较：窗口内全等时每个索引都会同时成为摆动高与摆动低（伪结构），先剔除
  const flat = (arr, i) => {
    for (let j = i - w; j <= i + w; j++) if (j !== i && arr[j] !== arr[i]) return false
    return true
  }
  const pts = [
    ...swings(hi, w, 'high').filter((i) => !flat(hi, i)).map((i) => ({ i, kind: 'high', v: hi[i] })),
    ...swings(lo, w, 'low').filter((i) => !flat(lo, i)).map((i) => ({ i, kind: 'low', v: lo[i] })),
  ].sort((a, b) => a.i - b.i)
  for (let k = pts.length - 1; k > 0; k--) {
    const b = pts[k], a = pts[k - 1]
    if (a.kind === b.kind || a.i === b.i) continue
    const measure = Math.abs(a.v - b.v)
    if (!(measure > 0)) continue
    const dir = b.kind === 'low' ? 'up' : 'down'
    return {
      ok: true, dir,
      a: { index: a.i, date: String(rows[a.i].trade_date), value: round(a.v, 2), kind: a.kind },
      b: { index: b.i, date: String(rows[b.i].trade_date), value: round(b.v, 2), kind: b.kind },
      measure: round(measure, 2),
      target: round(dir === 'up' ? b.v + measure : b.v - measure, 2),
      formula: dir === 'up' ? '目标 = B + AB（AB=|A−B|，下跌段等幅反弹）' : '目标 = B − AB（AB=|A−B|，上涨段等幅回撤）',
    }
  }
  return { ok: false }
}

// ---------- 摘要 ----------
function buildDigest(ctx) {
  const { code, name, rows, close, maVals, macd, nine, levels, divs, days, ind, mm } = ctx
  const n = close.length
  const last = close[n - 1]
  const prev = n > 1 ? close[n - 2] : null
  const chg = (prev && isFinite(prev) && prev !== 0) ? (last / prev - 1) * 100 : null
  const pct = (k) => {
    if (n <= k) return null
    const base = close[n - 1 - k]
    return (base && isFinite(base)) ? (last / base - 1) * 100 : null
  }
  const f2 = (v) => (v === null || !isFinite(v)) ? '—' : Number(v).toFixed(2)
  const fp = (v) => (v === null || !isFinite(v)) ? '—' : (v >= 0 ? '+' : '') + v.toFixed(2) + '%'
  const dif = macd.dif[n - 1]
  const dea = macd.dea[n - 1]
  const hist = macd.hist[n - 1]
  const histPrev = n > 1 ? macd.hist[n - 2] : null
  // 均线排列
  const vals = [last, maVals.ma5, maVals.ma10, maVals.ma20, maVals.ma60].filter((v) => v !== null && isFinite(v))
  let arrange = '数据不足'
  if (vals.length === 5) {
    const desc = vals.every((v, i) => i === 0 || vals[i - 1] >= v)
    const asc = vals.every((v, i) => i === 0 || vals[i - 1] <= v)
    arrange = desc ? '多头排列（收盘>MA5>MA10>MA20>MA60）' : asc ? '空头排列（收盘<MA5<MA10<MA20<MA60）' : '均线交织'
  }
  // 九转当前状态
  let nineTxt = '无进行中的序列'
  if (nine.up > 0) nineTxt = '卖出序列进行中 ' + nine.up + (nine.up >= 9 ? '（已达/超过 9，衰竭风险）' : '（未到 9）')
  else if (nine.down > 0) nineTxt = '买入序列进行中 ' + nine.down + (nine.down >= 9 ? '（已达/超过 9，反弹窗口）' : '（未到 9）')
  const doneTxt = nine.lastDone ? ('；最近完成 ' + (nine.lastDone.dir === 'sell' ? '卖出9' : '买入9') + ' @' + rows[nine.lastDone.index].trade_date) : ''
  const divTxt = divs.length ? divs.map((d) => (d.dir === 'top' ? '顶背离' : '底背离') + ' @' + rows[d.index].trade_date).join(' / ') : '未检出'
  const lvTxt = levels.map((l) => l.label + ' ' + f2(l.value)).join(' / ')
  const macdState = (dif !== null && dea !== null) ? (dif > dea ? 'DIF>DEA（多头）' : 'DIF<DEA（空头）') : '—'
  const histTrend = (hist !== null && histPrev !== null) ? (Math.abs(hist) > Math.abs(histPrev) ? '动能放大' : '动能收敛') : ''

  const lines = []
  lines.push('【技术面摘要（脚本计算，直接引用，勿重算）】')
  lines.push(code + ' ' + (name || '') + ' ｜ 区间 ' + rows[0].trade_date + '–' + rows[n - 1].trade_date + '（' + n + ' 根日线，展示 ' + days + ' 根）')
  lines.push('收盘 ' + f2(last) + '（' + fp(chg) + '）｜ 近5日 ' + fp(pct(5)) + ' ｜ 近20日 ' + fp(pct(20)) + ' ｜ 近60日 ' + fp(pct(60)))
  lines.push('MA5 ' + f2(maVals.ma5) + ' ｜ MA10 ' + f2(maVals.ma10) + ' ｜ MA20 ' + f2(maVals.ma20) + ' ｜ MA60 ' + f2(maVals.ma60) + ' ｜ 排列：' + arrange)
  lines.push('MACD：DIF ' + f2(dif) + ' / DEA ' + f2(dea) + ' / 柱 ' + f2(hist) + '（' + macdState + (histTrend ? '，' + histTrend : '') + '）')
  lines.push('九转：' + nineTxt + doneTxt)
  lines.push('关键价位：' + (lvTxt || '—'))
  lines.push('背离：' + divTxt)
  const v5 = rows.slice(-5).reduce((a, r) => a + (Number(r.vol) || 0), 0) / Math.max(1, Math.min(5, rows.length))
  const v20 = rows.slice(-20).reduce((a, r) => a + (Number(r.vol) || 0), 0) / Math.max(1, Math.min(20, rows.length))
  if (v20 > 0) lines.push('量能：5日均量 / 20日均量 = ' + (v5 / v20).toFixed(2) + '（>1.2 放量、<0.8 缩量）')
  // 技术指标表
  const lastOf = (arr) => (Array.isArray(arr) && arr.length ? arr[arr.length - 1] : null)
  const r = lastOf(ind.rsi), K = lastOf(ind.kdj.k), D = lastOf(ind.kdj.d), J = lastOf(ind.kdj.j)
  const bu = lastOf(ind.boll.upper), bm = lastOf(ind.boll.mid), bl = lastOf(ind.boll.lower)
  const at = lastOf(ind.atr), ax = lastOf(ind.adx.adx), pdi = lastOf(ind.adx.plusDi), mdi = lastOf(ind.adx.minusDi)
  const obvNow = lastOf(ind.obv), obvPrev = ind.obv.length > 20 ? ind.obv[ind.obv.length - 21] : null
  const obvDelta = (obvNow !== null && obvPrev !== null) ? obvNow - obvPrev : null
  const priceUp20 = pct(20) !== null && pct(20) > 0
  const f2v = (v) => (v === null || v === undefined || !isFinite(v)) ? '—' : Number(v).toFixed(2)
  const rsiState = r === null ? '—' : r >= 70 ? '超买' : r <= 30 ? '超卖' : r >= 50 ? '中性偏强' : '中性偏弱'
  const kdjState = J === null ? '—' : J >= 100 ? '超买' : J <= 0 ? '超卖' : K > D ? '多头区' : '空头区'
  const bollPos = (bu !== null && bl !== null && bu !== bl) ? (last - bl) / (bu - bl) : null
  const bollState = !Number.isFinite(bollPos) ? '—' : bollPos >= 1 ? '突破上轨' : bollPos >= 0.8 ? '贴近上轨' : bollPos <= 0 ? '跌破下轨' : bollPos <= 0.2 ? '贴近下轨' : '轨道内'
  const atrPct = (at !== null && last) ? at / last * 100 : null
  const atrState = atrPct === null ? '—' : atrPct >= 5 ? '波动大' : atrPct >= 2.5 ? '波动中等' : '波动小'
  const adxState = ax === null ? '—' : ax >= 25 ? (pdi > mdi ? '上升趋势' : '下降趋势') : ax >= 20 ? '趋势转弱' : '震荡'
  const obvState = obvDelta === null ? '—' : obvDelta > 0 ? '资金进场' : obvDelta < 0 ? '资金离场' : '持平'
  const obvNote = obvDelta === null ? '—' : ((obvDelta > 0) !== priceUp20 && obvDelta !== 0) ? '与价格方向背离，需警惕' : '与价格同向'
  lines.push('')
  lines.push('【技术指标表（脚本计算，直接引用，勿重算）】')
  lines.push('| 指标 | 当前值 | 阈值/区间 | 状态 | 含义 |')
  lines.push('|---|---|---|---|---|')
  lines.push('| RSI14 | ' + f2v(r) + ' | 30/70 | ' + rsiState + ' | >70 超买、<30 超卖 |')
  lines.push('| KDJ(9,3,3) | K ' + f2v(K) + ' / D ' + f2v(D) + ' / J ' + f2v(J) + ' | J>100 / J<0 | ' + kdjState + ' | J>100 超买、J<0 超卖 |')
  lines.push('| BOLL(20,2) | 上 ' + f2v(bu) + ' / 中 ' + f2v(bm) + ' / 下 ' + f2v(bl) + ' | 上下轨之间 | ' + bollState + ' | 突破上轨=强势、跌破下轨=弱势 |')
  lines.push('| ATR14 | ' + f2v(at) + '（占现价 ' + (atrPct === null ? '—' : atrPct.toFixed(1) + '%') + '） | — | ' + atrState + ' | 止损参考幅度 |')
  lines.push('| ADX14 | ' + f2v(ax) + '（+DI ' + f2v(pdi) + ' / -DI ' + f2v(mdi) + '） | 25 | ' + adxState + ' | >25 有趋势、<20 震荡 |')
  lines.push('| OBV | 20日变化 ' + (obvDelta === null ? '—' : Math.round(obvDelta)) + ' 手 | 方向 | ' + obvState + ' | ' + obvNote + ' |')
  // 量度
  lines.push('')
  lines.push('【量度（measure move，脚本计算）】')
  if (mm && mm.ok) {
    lines.push('方向：' + (mm.dir === 'up' ? '反弹' : '回撤') + '｜A=' + mm.a.date + (mm.a.kind === 'high' ? ' 高 ' : ' 低 ') + f2v(mm.a.value)
      + '｜B=' + mm.b.date + (mm.b.kind === 'high' ? ' 高 ' : ' 低 ') + f2v(mm.b.value)
      + '｜AB=' + f2v(mm.measure) + '｜目标=' + f2v(mm.target) + '｜公式：' + mm.formula)
  } else {
    lines.push('无有效量度结构')
  }
  // 支撑/阻力表（区间高低/均线/整数关口 + 斐波那契 38.2/50/61.8）
  const strength = (label) => /日高|日低/.test(label) ? '强' : /MA|斐波那契/.test(label) ? '中' : '弱'
  const rowsLv = levels.map((l) => ({ value: l.value, source: l.label }))
  if (mm && mm.ok) {
    // 回撤/反弹的锚点恒为 B：dir='up' 自 B 向上量，dir='down' 自 B 向下量（否则上涨段标签与价位反向）
    const base = mm.b.value
    const sign = mm.dir === 'up' ? 1 : -1
    for (const ratio of [0.382, 0.5, 0.618]) rowsLv.push({ value: round(base + sign * mm.measure * ratio, 2), source: '斐波那契 ' + (ratio * 100).toFixed(1) + '%' })
  }
  rowsLv.sort((a, b) => b.value - a.value)
  lines.push('')
  lines.push('【支撑/阻力表（脚本计算）】')
  lines.push('| 价位 | 来源 | 强度 |')
  lines.push('|---|---|---|')
  for (const l of rowsLv) lines.push('| ' + f2v(l.value) + ' | ' + l.source + ' | ' + strength(l.source) + ' |')
  return lines.join('\n')
}

// 主力资金（东财口径，单位万元）：优先读 fetch_pack 落的 pack 缓存，其次单独取并缓存
async function loadMoneyflow(token, code, startYmd, endYmd) {
  const key = code.replace(/\./g, '_')
  const prefix = 'pack_' + key + '_'
  const pick = (f) => {
    const j = JSON.parse(fs.readFileSync(path.join(CACHE_DIR, f), 'utf8'))
    if (!Array.isArray(j.moneyflow_dc) || !j.moneyflow_dc.length) return null
    const date = f.slice(prefix.length, -'.json'.length)
    if (date !== endYmd) warnings.push('moneyflow 使用 ' + date + ' 的旧 pack 缓存')
    return j.moneyflow_dc.slice().sort((a, b) => String(a.trade_date).localeCompare(String(b.trade_date)))
  }
  try {
    const exact = prefix + endYmd + '.json'
    if (fs.existsSync(path.join(CACHE_DIR, exact))) { const r = pick(exact); if (r) return r }
    const files = fs.readdirSync(CACHE_DIR).filter((f) => f.startsWith(prefix) && f.endsWith('.json') && f !== exact).sort().reverse()
    for (const f of files) { const r = pick(f); if (r) return r }
  } catch (e) { /* 缓存不可用则继续取数 */ }
  const cacheFile = path.join(CACHE_DIR, 'moneyflow_' + key + '_' + endYmd + '.json')
  if (fs.existsSync(cacheFile)) {
    try { const c = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); if (Array.isArray(c.rows) && c.rows.length) return c.rows } catch (e) { /* 缓存损坏则重取 */ }
  }
  const rows = toRows(await tushare(token, 'moneyflow_dc', { ts_code: code, start_date: startYmd, end_date: endYmd }))
  if (!rows.length) return []
  rows.sort((a, b) => String(a.trade_date).localeCompare(String(b.trade_date)))
  try { fs.writeFileSync(cacheFile, JSON.stringify({ code, endYmd, rows })) } catch (e) { /* 缓存失败不影响 */ }
  return rows
}

// ---------- 主流程 ----------
async function main() {
  const args = process.argv.slice(2)
  if (!args.length) die('用法: node stockchart.js <ts_code> [price|macd|candle|osc|flow|both|all] [days]')
  const code = guessSuffix(args[0])
  if (!/^\d{6}\.(SH|SZ|BJ)$/.test(code)) die('代码格式不对: ' + args[0] + '（应形如 600519.SH 或 600519）')
  const ALL_TYPES = ['price', 'macd', 'candle', 'osc', 'flow']
  let types = String(args[1] || 'both').toLowerCase()
  if (types === 'both') types = 'price,macd'
  if (types === 'all') types = 'candle,osc,flow,macd'
  const want = types.split(',').map((s) => s.trim()).filter(Boolean)
  if (!want.length || want.some((t) => !ALL_TYPES.includes(t))) die('types 只能是 price / macd / candle / osc / flow / both / all（可逗号分隔）')
  const days = Math.max(30, Math.min(400, Number(args[2]) || 145))
  const token = readToken()

  const end = new Date()
  const start = new Date(end.getTime() - 400 * 24 * 3600 * 1000)
  const startYmd = ymd(start)
  const endYmd = ymd(end)

  fs.mkdirSync(CACHE_DIR, { recursive: true })
  // 缓存 key 统一下划线格式（daily_600519_SH_<endYmd>.json），与 fetch_pack / 回测共用同一份
  const cacheFile = path.join(CACHE_DIR, 'daily_' + code.replace(/\./g, '_') + '_' + endYmd + '.json')
  let dailyRows
  if (fs.existsSync(cacheFile)) {
    try {
      const c = JSON.parse(fs.readFileSync(cacheFile, 'utf8'))
      if (Array.isArray(c.rows) && c.rows.length) { dailyRows = c.rows; warnings.push('日线命中本日缓存') }
    } catch (e) { /* 缓存损坏则重新取 */ }
  }
  if (!dailyRows) {
    const res = await tushare(token, 'daily', { ts_code: code, start_date: startYmd, end_date: endYmd })
    dailyRows = toRows(res)
    if (!dailyRows.length) die('未取到 ' + code + ' 的日线数据（区间 ' + startYmd + '–' + endYmd + '），请确认代码或数据权限')
    dailyRows.sort((a, b) => String(a.trade_date).localeCompare(String(b.trade_date)))
    try { fs.writeFileSync(cacheFile, JSON.stringify({ code, endYmd, rows: dailyRows })) } catch (e) { /* 缓存失败不影响 */ }
  }

  // 名称
  let name = ''
  const basicFile = path.join(CACHE_DIR, 'basic_' + code + '.json')
  if (fs.existsSync(basicFile)) {
    try { name = JSON.parse(fs.readFileSync(basicFile, 'utf8')).name || '' } catch (e) { /* ignore */ }
  }
  if (!name) {
    const b = toRows(await tushare(token, 'stock_basic', { ts_code: code, fields: 'ts_code,name,industry,market' }))[0]
    if (b && b.name) {
      name = b.name
      try { fs.writeFileSync(basicFile, JSON.stringify({ name: b.name, industry: b.industry || '', market: b.market || '' })) } catch (e) { /* ignore */ }
    }
  }

  // 取最后 days 根
  const rows = dailyRows.slice(-days)
  if (rows.length < 30) die('日线样本不足（' + rows.length + ' 根），无法计算指标')
  const close = rows.map((r) => Number(r.close))
  const dates = rows.map((r) => String(r.trade_date))

  const ma5 = ma(close, 5)
  const ma10 = ma(close, 10)
  const ma20 = ma(close, 20)
  const ma60 = ma(close, 60)
  const macd = macdOf(close)
  const nine = nineTurn(close)
  const divs = divergences(close, macd.dif, 80)
  const maVals = {
    ma5: ma5[ma5.length - 1], ma10: ma10[ma10.length - 1],
    ma20: ma20[ma20.length - 1], ma60: ma60[ma60.length - 1],
  }
  const levels = buildLevels(rows, close[close.length - 1], maVals)
  const high = rows.map((r) => Number(r.high)), low = rows.map((r) => Number(r.low)), vol = rows.map((r) => Number(r.vol) || 0)
  const ind = {
    rsi: rsi(close, 14), kdj: kdj(high, low, close, 9, 3, 3), boll: boll(close, 20, 2),
    atr: atr(high, low, close, 14), adx: adx(high, low, close, 14), obv: obv(close, vol),
  }
  const mm = measureMove(rows, 5)

  fs.mkdirSync(CHARTS_DIR, { recursive: true })
  const stamp = dates[0] + '-' + dates[dates.length - 1]
  const charts = []
  const r2 = (arr) => arr.map((v) => round(v, 3))

  for (const type of want) {
    const jPath = path.join(CHARTS_DIR, code.replace(/\./g, '_') + '_' + type + '.json')
    const sPath = path.join(CHARTS_DIR, code.replace(/\./g, '_') + '_' + type + '.svg')
    let payload
    if (type === 'price') {
      payload = {
        type: 'price',
        title: (name || code) + ' ' + code + ' 走势 ' + stamp,
        code, name,
        dates, close: r2(close),
        ma5: r2(ma5), ma10: r2(ma10), ma20: r2(ma20), ma60: r2(ma60),
        levels, nine: nine.entries,
        width: 1000, height: 520,
      }
    } else if (type === 'macd') {
      payload = {
        type: 'macd',
        title: (name || code) + ' ' + code + ' MACD ' + stamp,
        code, name,
        dates, dif: r2(macd.dif), dea: r2(macd.dea), hist: r2(macd.hist),
        divergences: divs,
        width: 1000, height: 560,
      }
    } else if (type === 'candle') {
      payload = {
        type: 'candle', title: (name || code) + ' ' + code + ' 蜡烛图 ' + stamp, code, name,
        dates, open: r2(rows.map((r) => Number(r.open))), high: r2(high), low: r2(low), close: r2(close), vol: r2(vol),
        ma5: r2(ma5), ma10: r2(ma10), ma20: r2(ma20), ma60: r2(ma60),
        boll: { upper: r2(ind.boll.upper), mid: r2(ind.boll.mid), lower: r2(ind.boll.lower) },
        levels, nine: nine.entries, width: 1000, height: 620,
      }
    } else if (type === 'osc') {
      payload = {
        type: 'osc', title: (name || code) + ' ' + code + ' 振荡指标 ' + stamp, code, name, dates,
        rsi: r2(ind.rsi), k: r2(ind.kdj.k), d: r2(ind.kdj.d), j: r2(ind.kdj.j),
        adx: r2(ind.adx.adx), plusDi: r2(ind.adx.plusDi), minusDi: r2(ind.adx.minusDi),
        width: 1000, height: 720,
      }
    } else if (type === 'flow') {
      const mf = (await loadMoneyflow(token, code, startYmd, endYmd)).slice(-20)
      if (!mf.length) { warnings.push('flow 图跳过：未取到 moneyflow_dc 数据'); continue }
      const net = mf.map((r) => Number(r.net_amount) || 0)
      const cum = []; let acc = 0
      for (const v of net) { acc += v; cum.push(acc) }
      payload = {
        type: 'flow', title: (name || code) + ' ' + code + ' 主力资金（近20日，万元） ' + mf[0].trade_date + '-' + mf[mf.length - 1].trade_date,
        code, name, dates: mf.map((r) => String(r.trade_date)), net: r2(net), cum: r2(cum), unit: '万元',
        width: 1000, height: 520,
      }
    }
    fs.writeFileSync(jPath, JSON.stringify(payload))
    const py = spawnSync('python', [CHART_PY, jPath, sPath], { encoding: 'utf8', timeout: 60000 })
    let okPy = false
    let pyMsg = ''
    if (py.error) pyMsg = String(py.error.message || py.error)
    else {
      const out = String(py.stdout || '').trim()
      try {
        const j = JSON.parse(out.split('\n').filter(Boolean).pop() || '{}')
        okPy = j.ok === true
        pyMsg = okPy ? '' : String(j.error || '')
      } catch (e) { pyMsg = 'chart.py 输出无法解析: ' + out.slice(0, 120) }
    }
    if (okPy) charts.push({ type, svg: sPath.replace(/\\/g, '/'), json: jPath.replace(/\\/g, '/') })
    else warnings.push(type + ' 图渲染失败: ' + pyMsg.slice(0, 160))
    // SVG 体积兜底：蜡烛图 145 根可能超 40 万字符 → 截到末 90 根重写 JSON 并重渲染一次
    if (okPy && type === 'candle' && fs.existsSync(sPath) && fs.statSync(sPath).size > 380000) {
      const N = 90
      const cut = (a) => (Array.isArray(a) ? a.slice(-N) : a)
      const off = Math.max(0, (payload.dates || []).length - N)
      payload = {
        ...payload,
        dates: cut(payload.dates), open: cut(payload.open), high: cut(payload.high), low: cut(payload.low),
        close: cut(payload.close), vol: cut(payload.vol),
        ma5: cut(payload.ma5), ma10: cut(payload.ma10), ma20: cut(payload.ma20), ma60: cut(payload.ma60),
        boll: { upper: cut(payload.boll.upper), mid: cut(payload.boll.mid), lower: cut(payload.boll.lower) },
        nine: (payload.nine || []).filter((e) => e.index >= off).map((e) => ({ ...e, index: e.index - off })),
      }
      fs.writeFileSync(jPath, JSON.stringify(payload))
      const py2 = spawnSync('python', [CHART_PY, jPath, sPath], { encoding: 'utf8', timeout: 60000 })
      let ok2 = false
      try {
        const out2 = String((py2 && py2.stdout) || '').trim()
        ok2 = JSON.parse(out2.split('\n').filter(Boolean).pop() || '{}').ok === true
      } catch (e) { ok2 = false }
      if (!ok2) {
        // 不交付截断/损坏的 SVG
        warnings.push('candle 图降采样重渲染失败')
        const at = charts.findIndex((c) => c.type === 'candle')
        if (at >= 0) charts.splice(at, 1)
      } else if (fs.statSync(sPath).size > 380000) warnings.push('candle 图超体积上限，已降采样至 90 根')
    }
  }

  const digest = buildDigest({ code, name, rows, close, maVals, macd, nine, levels, divs, days, ind, mm })
  const chartTxt = charts.length
    ? charts.map((c) => c.type + ' → ' + c.svg).join(' ｜ ')
    : '（无，见 warnings）'

  console.log(JSON.stringify({
    ok: charts.length > 0,
    code, name,
    charts,
    digest: digest + '\n图表：' + chartTxt,
    warnings,
  }, null, 0))
}

// 供单元测试引用的纯函数（不触发 CLI 主流程）
module.exports = { ma, ema, macdOf, nineTurn, swings, divergences, buildLevels, guessSuffix, rsi, kdj, boll, atr, adx, obv, measureMove, buildDigest }

if (require.main === module) {
  main().catch((e) => die(e && e.stack ? e.stack.slice(0, 400) : e))
}
