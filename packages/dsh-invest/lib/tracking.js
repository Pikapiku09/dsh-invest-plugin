// 跟踪复盘（v1.0.0）：把「选股结论 → 后续走势 → 止损/止盈推演 → 实盘操作 → 下次参考」串起来
//
// 纯逻辑、不读文件、不写盘、不下单。所有输入由调用方显式传入，结果可复算。
// 口径：
//   · 基准 = 结论日之后第一个交易日的收盘（结论当天算不出「之后」）；
//   · 观察类结论只有真实触及买区（当日最低 ≤ 买区上沿）才假设按买区上沿成交，否则记「未触发」；
//   · 止损/止盈同一天都碰到 → 「同日双触」，不猜先后；
//   · 假止损（被洗出）= 触发止损后、观察窗内收盘又站回买入价或摸到目标价；
//   · 卖早 = 先到目标后，观察窗内最高价还比目标高出的幅度；
//   · 单桶样本 < 30 条只标「仅作记录」，前端据此提示，不在后端下结论。
const R2 = (v, d = 2) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v * 10 ** d) / 10 ** d : null)
const num = (v) => {
  if (v === null || v === undefined || v === "") return null
  const n = typeof v === "number" ? v : Number(v)
  return Number.isFinite(n) ? n : null
}
const ymd = (v) => {
  const s = String(v == null ? "" : v).replace(/[^0-9]/g, "")
  return s.length >= 8 ? s.slice(0, 8) : ""
}
const isoDate = (ts) => {
  const s = String(ts || "")
  const m = s.match(/(\d{4})-?(\d{2})-?(\d{2})/)
  return m ? m[1] + "-" + m[2] + "-" + m[3] : ""
}
const pad2 = (n) => String(n).padStart(2, "0")
const ymdToDate = (s) => {
  const v = ymd(s)
  return v ? v.slice(0, 4) + "-" + v.slice(4, 6) + "-" + v.slice(6, 8) : ""
}
const mean = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null)
const pct = (v) => (v === null ? null : R2(v * 100, 2))
const wilson = (k, n) => {
  if (!n) return null
  const z = 1.96
  const p = k / n
  const den = 1 + (z * z) / n
  const mid = p + (z * z) / (2 * n)
  const margin = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))
  return { low: R2(Math.max(0, (mid - margin) / den) * 100, 1), high: R2(Math.min(1, (mid + margin) / den) * 100, 1) }
}

/** 跟踪日线缓存是否需要外呼补拉：强制刷新一律拉；盘中刚补拉过的自有缓存 5 分钟内复用；否则缓存没到最新交易日就补拉。 */
export function trackingBarsFetchDue({ fresh = false, ownMtime = 0, cachedLastYmd = "", latestYmd = "", nowMs = Date.now(), ttlMs = 5 * 60 * 1000 } = {}) {
  if (fresh) return true
  if (ownMtime && nowMs - ownMtime < ttlMs) return false
  if (cachedLastYmd && latestYmd && cachedLastYmd >= latestYmd) return false
  return true
}

const BULLISH = ["看多", "持有", "加仓", "买入"]
const BEARISH = ["拒绝", "回避", "减仓", "离场"]
const WATCHISH = ["观察", "观望"]
const LONG_ENTRY = BULLISH.concat(WATCHISH)

const MA = (rows, n) => {
  const out = new Array(rows.length).fill(null)
  let sum = 0
  for (let i = 0; i < rows.length; i++) {
    sum += Number(rows[i].close)
    if (i >= n) sum -= Number(rows[i - n].close)
    if (i >= n - 1) out[i] = sum / n
  }
  return out
}

/** 市场状态：上证收盘 vs MA20、20 日涨跌；与判断质量页既有口径一致，只把「取到哪天」改成 ≤ 结论日 */
export function regimeAt(indexRows, dateYmd) {
  const rows = Array.isArray(indexRows) ? indexRows : []
  const d = ymd(dateYmd)
  if (!rows.length || !d) return null
  let j = -1
  for (let i = 0; i < rows.length; i++) { if (ymd(rows[i].trade_date) <= d) j = i; else break }
  if (j < 20) return null
  const close = Number(rows[j].close)
  const ma20 = rows.slice(j - 19, j + 1).reduce((a, x) => a + Number(x.close), 0) / 20
  const ret20 = close / Number(rows[j - 20].close) - 1
  if (!Number.isFinite(ret20)) return null
  if (close > ma20 && ret20 > 0) return "上行"
  if (close < ma20 && ret20 < 0) return "下行"
  return "震荡"
}

function marketNow(indexRows) {
  const rows = Array.isArray(indexRows) ? indexRows.slice().sort((a, b) => ymd(a.trade_date).localeCompare(ymd(b.trade_date))) : []
  if (!rows.length) return { label: "上证指数", date: "", close: null, ma20: null, ma60: null, ret20Pct: null, ret60Pct: null, regime: "未知", enough: false }
  const last = rows[rows.length - 1]
  const close = Number(last.close)
  const tail = rows.slice(-60).map((x) => Number(x.close))
  const ma20 = tail.length >= 20 ? mean(tail.slice(-20)) : null
  const ma60 = tail.length >= 60 ? mean(tail.slice(-60)) : null
  const ret20 = rows.length >= 21 ? close / Number(rows[rows.length - 21].close) - 1 : null
  const ret60 = rows.length >= 61 ? close / Number(rows[rows.length - 61].close) - 1 : null
  return {
    label: "上证指数", date: ymdToDate(last.trade_date), close: R2(close), ma20: R2(ma20), ma60: R2(ma60),
    ret20Pct: pct(ret20), ret60Pct: pct(ret60), regime: regimeAt(rows, ymd(last.trade_date)) || "未知", enough: tail.length >= 20,
  }
}

/** 按买区挂单：结论日之后第一个交易日起，当日最低 ≤ 买区上沿即成交（跳空低开按开盘价） */
function findBuyFill(rows, fromIdx, buyHigh, buyLow, window = 20) {
  const end = Math.min(rows.length - 1, fromIdx + window)
  for (let k = fromIdx; k <= end; k++) {
    const low = Number(rows[k].low)
    if (!Number.isFinite(low) || low > buyHigh) continue
    const open = Number(rows[k].open)
    const fill = Number.isFinite(open) && open > 0 && open < buyHigh ? open : buyHigh
    return { idx: k, price: fill }
  }
  return null
}

/** 给一条结论算「基准日 → 之后」的走势与路径指标；没有行情时返回状态说明，不编数 */
export function evaluateSignal(c, rows, indexRows) {
  const stance = String(c.stance || "")
  if (!Array.isArray(rows) || rows.length < 2) return { status: "noData" }
  const d = ymd(c.ts)
  if (!d) return { status: "noData" }
  let baseIdx = -1
  for (let i = 0; i < rows.length; i++) { if (ymd(rows[i].trade_date) > d) { baseIdx = i; break } }
  if (baseIdx < 0) return { status: "pendingBase" }
  const baseClose = Number(rows[baseIdx].close)
  if (!Number.isFinite(baseClose) || baseClose <= 0) return { status: "noData" }
  const stop = num(c.stop) > 0 ? num(c.stop) : null
  const target = num(c.target) > 0 ? num(c.target) : null
  let entryIdx = baseIdx
  let entryPrice = baseClose
  let entryKind = "afterClose"
  let touchedBuyZone = null
  const watch = WATCHISH.includes(stance)
  if (watch) {
    const high = num(c.buy_high)
    if (high !== null && high > 0) {
      const fill = findBuyFill(rows, baseIdx, high, num(c.buy_low))
      if (fill) { entryIdx = fill.idx; entryPrice = fill.price; entryKind = "buyZone"; touchedBuyZone = true }
      else { entryIdx = -1; touchedBuyZone = false }
    } else {
      entryIdx = -1
      touchedBuyZone = null
    }
  }
  if (entryIdx < 0) {
    return {
      status: "notTriggered", stance, baseDate: ymdToDate(rows[baseIdx].trade_date), baseClose: R2(baseClose),
      stop, target, touchedBuyZone: false, entryKind: watch ? "buyZone" : "afterClose",
    }
  }
  const entryDate = ymdToDate(rows[entryIdx].trade_date)
  const lastIdx = rows.length - 1
  const end = Math.min(lastIdx, entryIdx + 20)
  const available = end - entryIdx
  const closeAt = (n) => (entryIdx + n < rows.length ? Number(rows[entryIdx + n].close) : null)
  const retAt = (n) => { const p = closeAt(n); return p === null || !Number.isFinite(p) ? null : pct(p / entryPrice - 1) }
  let mfe = -Infinity
  let mae = Infinity
  for (let k = entryIdx; k <= end; k++) {
    const h = Number(rows[k].high)
    const l = Number(rows[k].low)
    if (Number.isFinite(h)) mfe = Math.max(mfe, h / entryPrice - 1)
    if (Number.isFinite(l)) mae = Math.min(mae, l / entryPrice - 1)
  }
  // 止损/止盈：从买入日的下一交易日起逐日检查（买入当日不判离场）
  let stopIdx = -1
  let targetIdx = -1
  for (let k = entryIdx + 1; k <= end; k++) {
    const h = Number(rows[k].high)
    const l = Number(rows[k].low)
    if (stopIdx < 0 && stop !== null && stop < entryPrice && Number.isFinite(l) && l <= stop) stopIdx = k
    if (targetIdx < 0 && target !== null && target > entryPrice && Number.isFinite(h) && h >= target) targetIdx = k
  }
  const levels = stop !== null && target !== null && stop < entryPrice && target > entryPrice
  let firstHit = null
  let daysToFirst = null
  let whipsaw = null
  let sellEarlyPct = null
  if (levels) {
    if (stopIdx >= 0 && targetIdx >= 0 && stopIdx === targetIdx) firstHit = "sameDay"
    else if (stopIdx >= 0 && (targetIdx < 0 || stopIdx < targetIdx)) firstHit = "stop"
    else if (targetIdx >= 0 && (stopIdx < 0 || targetIdx < stopIdx)) firstHit = "target"
    else firstHit = "neither"
    if (stopIdx >= 0) daysToFirst = stopIdx - entryIdx
    if (targetIdx >= 0 && (stopIdx < 0 || targetIdx < stopIdx)) daysToFirst = targetIdx - entryIdx
    if (firstHit === "stop") {
      let back = false
      for (let k = stopIdx + 1; k <= end; k++) {
        if (Number(rows[k].close) > entryPrice || (Number.isFinite(Number(rows[k].high)) && Number(rows[k].high) >= target)) { back = true; break }
      }
      whipsaw = back
    }
    if (firstHit === "target") {
      let hi = target
      for (let k = targetIdx + 1; k <= end; k++) {
        const h = Number(rows[k].high)
        if (Number.isFinite(h)) hi = Math.max(hi, h)
      }
      sellEarlyPct = pct(hi / target - 1)
    }
  }
  return {
    status: "ok", stance, entryKind, buyZoneTouched: watch ? touchedBuyZone : null,
    baseDate: ymdToDate(rows[baseIdx].trade_date), baseClose: R2(baseClose), baseIdx,
    entryDate, entryPrice: R2(entryPrice, 3), entryIdx,
    stop, target, levels,
    ret5Pct: retAt(5), ret10Pct: retAt(10), ret20Pct: retAt(20),
    mfePct: pct(mfe === -Infinity ? null : mfe), maePct: pct(mae === Infinity ? null : mae),
    daysAvailable: available, mature: available >= 20,
    firstHit, daysToFirst, whipsaw, sellEarlyPct,
    stopIdx, targetIdx, endIdx: end,
  }
}

/** 同一批入场点，按不同退出规则走一遍；只统计买后满 20 个交易日（mature）的信号，避免半截路径误判 */
function simulateRules(rows, entryIdx, entryPrice, target, ma10, ma20) {
  const H = 20
  if (entryIdx + H >= rows.length) return null
  const out = {}
  const afterExit = (exitIdx, exitPrice, ruleKind, extra) => {
    let hi = exitPrice
    let rebound = false
    for (let k = exitIdx + 1; k <= entryIdx + H; k++) {
      const h = Number(rows[k].high)
      const c = Number(rows[k].close)
      if (Number.isFinite(h)) hi = Math.max(hi, h)
      if (Number.isFinite(c) && c > entryPrice) rebound = true
    }
    const further = hi / exitPrice - 1
    const whip = (ruleKind === "stop" || ruleKind === "ma") ? rebound : null
    return Object.assign({ retPct: pct(exitPrice / entryPrice - 1), exitIdx, days: exitIdx - entryIdx, whip, furtherUpsidePct: ruleKind === "target" ? pct(further) : null, kind: ruleKind }, extra || {})
  }
  const fixed = (p) => {
    const level = entryPrice * (1 - p)
    for (let k = entryIdx + 1; k <= entryIdx + H; k++) {
      const open = Number(rows[k].open)
      const low = Number(rows[k].low)
      if (Number.isFinite(open) && open <= level) return afterExit(k, open, "stop")
      if (Number.isFinite(low) && low <= level) return afterExit(k, level, "stop")
    }
    return afterExit(entryIdx + H, Number(rows[entryIdx + H].close), "time")
  }
  out.fixed5 = fixed(0.05)
  out.fixed8 = fixed(0.08)
  out.fixed10 = fixed(0.10)
  const maRule = (series) => {
    for (let k = entryIdx + 1; k <= entryIdx + H; k++) {
      const c = Number(rows[k].close)
      const m = series[k]
      if (m !== null && Number.isFinite(m) && c < m) return afterExit(k, c, "ma")
    }
    return afterExit(entryIdx + H, Number(rows[entryIdx + H].close), "time")
  }
  out.ma10 = maRule(ma10)
  out.ma20 = maRule(ma20)
  out.time5 = afterExit(entryIdx + 5, Number(rows[entryIdx + 5].close), "time")
  out.time10 = afterExit(entryIdx + 10, Number(rows[entryIdx + 10].close), "time")
  out.time20 = afterExit(entryIdx + H, Number(rows[entryIdx + H].close), "time")
  if (target !== null && target > entryPrice) {
    let exit = null
    for (let k = entryIdx + 1; k <= entryIdx + H; k++) {
      const open = Number(rows[k].open)
      const high = Number(rows[k].high)
      if (Number.isFinite(open) && open >= target) { exit = afterExit(k, open, "target"); break }
      if (Number.isFinite(high) && high >= target) { exit = afterExit(k, target, "target"); break }
    }
    out.target = exit || afterExit(entryIdx + H, Number(rows[entryIdx + H].close), "time")
  }
  return out
}

const RULE_LABELS = [
  ["fixed5", "固定止损 -5%"],
  ["fixed8", "固定止损 -8%"],
  ["fixed10", "固定止损 -10%"],
  ["ma10", "收盘跌破 10 日线离场"],
  ["ma20", "收盘跌破 20 日线离场"],
  ["target", "到目标价止盈，否则 20 日到期"],
  ["time5", "持有 5 个交易日"],
  ["time10", "持有 10 个交易日"],
  ["time20", "持有 20 个交易日"],
]

function aggregateRules(rowsList) {
  const agg = (list, key) => {
    const items = list.map((x) => x.rules && x.rules[key]).filter(Boolean)
    if (!items.length) return { n: 0, avgReturn: null, winRate: null, stopRate: null, whipRate: null, winRateCI: null, furtherUpsideAvg: null, earlyN: 0, whipCount: 0 }
    const rets = items.map((x) => x.retPct).filter((v) => typeof v === "number")
    const wins = rets.filter((v) => v > 0).length
    const stops = items.filter((x) => x.kind === "stop" || x.kind === "ma").length
    const whips = items.filter((x) => x.whip === true).length
    const withWhip = items.filter((x) => x.whip !== null && x.whip !== undefined).length
    const further = items.map((x) => x.furtherUpsidePct).filter((v) => typeof v === "number")
    return {
      n: items.length, avgReturn: R2(mean(rets)), winRate: rets.length ? R2((wins / rets.length) * 100, 1) : null,
      winRateCI: rets.length ? wilson(wins, rets.length) : null,
      stopRate: R2((stops / items.length) * 100, 1), whipRate: withWhip ? R2((whips / withWhip) * 100, 1) : null,
      earlyN: withWhip, whipCount: whips,
      furtherUpsideAvg: further.length ? R2(mean(further)) : null, wins, rets: rets.length,
    }
  }
  return RULE_LABELS.map(([key, label]) => ({
    key, label, overall: agg(rowsList, key),
    byRegime: ["上行", "震荡", "下行"].map((rg) => Object.assign({ regime: rg }, agg(rowsList.filter((x) => x.regime === rg), key))),
  })).filter((r) => r.overall.n > 0)
}

/**
 * @param {object} input
 * @param {Array} input.conclusions 结论库（行对象）
 * @param {object} input.holdingsDoc 持仓.json
 * @param {object} input.watchlist 标的档案（items）
 * @param {Array} input.auditRows holdings_audit.jsonl 行
 * @param {object} input.names code → 名称
 * @param {object} input.dailyByCode code → 日线行数组
 * @param {Array} input.indexDaily 上证日线
 * @param {string|Date} input.now 当前时间
 */
export function buildTrackingReview(input) {
  const o = input || {}
  const conclusions = (Array.isArray(o.conclusions) ? o.conclusions : []).filter((c) => c && c.code && c.ts)
    .map((c) => Object.assign({}, c, { code: String(c.code).toUpperCase(), ts: String(c.ts) }))
    .sort((a, b) => a.ts.localeCompare(b.ts))
  const holdingsDoc = o.holdingsDoc || {}
  const ledgerPositions = Array.isArray(holdingsDoc.positions) ? holdingsDoc.positions : []
  const watchItems = Array.isArray((o.watchlist || {}).items) ? o.watchlist.items : []
  const watchByCode = new Map(watchItems.map((it) => [String(it.code || "").toUpperCase(), it]))
  const names = o.names || {}
  const dailyByCode = o.dailyByCode || {}
  // 实时行情（route 用腾讯快照取出）：有它时「现价」优先用它，取不到再退回日线收盘，不编数
  const rawQuotes = o.quotes && typeof o.quotes === "object" ? o.quotes : {}
  const quoteOf = (code) => {
    const q = rawQuotes[String(code || "").toUpperCase()]
    if (!q || typeof q !== "object") return null
    const price = num(q.price)
    if (price === null || price <= 0) return null
    const date = ymd(q.date)
    return { price, date: date ? ymdToDate(date) : "", time: String(q.time || "").slice(0, 5) }
  }
  const indexDaily = Array.isArray(o.indexDaily) ? o.indexDaily.slice().sort((a, b) => ymd(a.trade_date).localeCompare(ymd(b.trade_date))) : []
  const auditRows = (Array.isArray(o.auditRows) ? o.auditRows : []).filter((r) => r && r.ts).slice().sort((a, b) => String(a.ts).localeCompare(String(b.ts)))
  const nowMs = o.now instanceof Date ? o.now.getTime() : (o.now ? new Date(o.now).getTime() : Date.now())
  const nowSafe = Number.isFinite(nowMs) ? nowMs : Date.now()

  const heldByCode = new Map(ledgerPositions.map((p) => [String(p.code || "").toUpperCase(), p]))
  const boughtEver = new Set()
  for (const code of heldByCode.keys()) boughtEver.add(code)
  const auditSells = []
  const removals = []
  let prevPositions = new Map()
  for (const row of auditRows) {
    const rowPositions = new Map((Array.isArray(row.positions) ? row.positions : []).map((p) => [String(p.code || "").toUpperCase(), p]))
    for (const code of heldByCode.keys()) boughtEver.add(code)
    for (const code of ((row.diff && row.diff.added) || [])) boughtEver.add(String(code).toUpperCase())
    const settlements = Array.isArray(row.settlements) ? row.settlements : []
    for (const s of settlements) {
      const scode = String(s.code || "").toUpperCase()
      if (s.side === "sell") boughtEver.add(scode)
      if (s.side === "buy") boughtEver.add(scode)
    }
    const settleByCode = new Map(settlements.filter((s) => s.side === "sell").map((s) => [String(s.code || "").toUpperCase(), s]))
    for (const codeRaw of ((row.diff && row.diff.removed) || [])) {
      const code = String(codeRaw).toUpperCase()
      const before = prevPositions.get(code) || null
      const s = settleByCode.get(code) || null
      const price = s ? num(s.price) : null
      const shares = s ? num(s.shares) : (before ? num(before.shares) : null)
      const cost = before ? num(before.cost) : null
      const realized = price !== null && cost !== null && shares !== null ? R2((price - cost) * shares) : null
      const realizedPct = price !== null && cost !== null && cost > 0 ? pct(price / cost - 1) : null
      const rows = Array.isArray(dailyByCode[code]) ? dailyByCode[code] : []
      const q = quoteOf(code)
      const d = ymd(row.ts)
      let afterAvailable = false
      let afterPct = null
      let afterDate = null
      let refPrice = price
      if (!refPrice) {
        const at = rows.find((r) => ymd(r.trade_date) >= d)
        if (at) refPrice = num(at.close)
        afterDate = at ? ymdToDate(at.trade_date) : null
      }
      const barLast = rows.length ? rows[rows.length - 1] : null
      const barYmd = barLast ? ymd(barLast.trade_date) : ""
      const lastClose = q ? q.price : (barLast ? Number(barLast.close) : null)
      const lastDay = q && q.date && ymd(q.date) >= barYmd ? ymd(q.date) : barYmd
      if (lastClose !== null && refPrice !== null && refPrice > 0 && lastDay > d) { afterAvailable = true; afterPct = pct(lastClose / refPrice - 1); afterDate = ymdToDate(lastDay) }
      const rec = {
        ts: row.ts, date: isoDate(row.ts), code, name: names[code] || (watchByCode.get(code) || {}).name || code,
        action: row.action || "", watchAction: row.watchAction || "",
        hasSettlement: !!s, price: price === null ? null : R2(price, 3), estimated: s ? s.price_source !== "user" : false,
        shares, cost: cost === null ? null : R2(cost, 3), realized, realizedPct, amount: s ? num(s.amount) : null,
        afterAvailable, afterPct, afterDate,
      }
      removals.push(rec)
      if (s) {
        auditSells.push(Object.assign({}, rec, { priceSource: s.price_source || "current" }))
      }
    }
    prevPositions = rowPositions
  }
  // 档案里标注「已清仓」且曾有仓位的，也算买入过（不一定走账本结算）
  for (const it of watchItems) {
    if (it && it.position && Number(it.position.shares) > 0 && ["持有", "已清仓"].includes(it.state)) boughtEver.add(String(it.code || "").toUpperCase())
  }
  const auditSellCodes = new Set(auditSells.map((s) => s.code))

  const codes = new Set(conclusions.map((c) => c.code))
  for (const p of ledgerPositions) codes.add(String(p.code || "").toUpperCase())
  for (const it of watchItems) if (it && it.position && Number(it.position.shares) > 0) codes.add(String(it.code || "").toUpperCase())
  // 账本审计里买过又卖掉的（已不在当前持仓、也可能不在档案里）同样要进跟踪池
  for (const code of boughtEver) codes.add(code)

  const evalBySignal = new Map()
  const exitSignals = []
  const skipped = { noData: 0, pendingBase: 0, notTriggered: 0, shortWindow: 0, notLong: 0, noDaily: 0 }
  for (const c of conclusions) {
    const rows = Array.isArray(dailyByCode[c.code]) ? dailyByCode[c.code] : []
    if (!rows.length) { skipped.noDaily++; evalBySignal.set(c, null); continue }
    const ev = evaluateSignal(c, rows, indexDaily)
    evalBySignal.set(c, ev)
    if (ev.status !== "ok") {
      if (ev.status === "pendingBase") skipped.pendingBase++
      else if (ev.status === "notTriggered") skipped.notTriggered++
      else skipped.noData++
      continue
    }
    const stance = String(c.stance || "")
    if (!LONG_ENTRY.includes(stance)) { skipped.notLong++; continue }
    if (!ev.mature) { skipped.shortWindow++; continue }
    const ma10 = MA(rows, 10)
    const ma20 = MA(rows, 20)
    const rules = simulateRules(rows, ev.entryIdx, ev.entryPrice, ev.levels ? ev.target : (ev.target > ev.entryPrice ? ev.target : null), ma10, ma20)
    if (!rules) { skipped.shortWindow++; continue }
    const rg = regimeAt(indexDaily, ymd(rows[ev.baseIdx] && rows[ev.baseIdx].trade_date)) || null
    exitSignals.push({ code: c.code, ts: c.ts, date: isoDate(c.ts), stage: c.stage || "", stance, entryKind: ev.entryKind, entryDate: ev.entryDate, entryPrice: ev.entryPrice, stop: ev.stop, target: ev.target, regime: rg || "未知", ev, rules })
  }
  // 出场复盘：只算「带有效止损+止盈」的多头信号，看先到哪个
  const levelSignals = exitSignals.filter((s) => s.ev.levels)
  const outcomeOf = (list) => {
    const n = list.length
    const count = (k) => list.filter((x) => x.ev.firstHit === k).length
    const firstStop = count("stop"), firstTarget = count("target"), sameDay = count("sameDay"), neither = count("neither")
    const whips = list.filter((x) => x.ev.firstHit === "stop" && x.ev.whipsaw === true).length
    const sells = list.filter((x) => x.ev.sellEarlyPct !== null && x.ev.sellEarlyPct !== undefined)
    const mfe = list.map((x) => x.ev.mfePct).filter((v) => typeof v === "number")
    const mae = list.map((x) => x.ev.maePct).filter((v) => typeof v === "number")
    const r20 = list.map((x) => x.ev.ret20Pct).filter((v) => typeof v === "number")
    return {
      n, firstStop, firstTarget, sameDay, neither,
      whipsaw: whips, whipsawRate: firstStop ? R2((whips / firstStop) * 100, 1) : null,
      sellEarlyAvg: sells.length ? R2(mean(sells.map((x) => x.ev.sellEarlyPct))) : null,
      sellEarlyN: sells.length, sellEarlyMax: sells.length ? Math.max(...sells.map((x) => x.ev.sellEarlyPct)) : null,
      avgMfe: mfe.length ? R2(mean(mfe)) : null, avgMae: mae.length ? R2(mean(mae)) : null,
      avgRet20: r20.length ? R2(mean(r20)) : null,
      targetRate: n ? R2((firstTarget / n) * 100, 1) : null, stopRate: n ? R2((firstStop / n) * 100, 1) : null,
      thin: n < 30,
    }
  }
  const overallOutcome = outcomeOf(levelSignals)
  const byRegime = ["上行", "震荡", "下行"].map((rg) => Object.assign({ regime: rg }, outcomeOf(levelSignals.filter((x) => x.regime === rg))))
  const widthBucket = (stop, entry) => {
    if (stop === null || entry === null || entry <= 0 || stop >= entry) return null
    const w = (1 - stop / entry) * 100
    if (w < 5) return "止损距买价 <5%（偏窄）"
    if (w < 8) return "5%–8%"
    if (w < 12) return "8%–12%"
    return ">12%（偏宽）"
  }
  const widthMap = new Map()
  for (const s of levelSignals) {
    const b = widthBucket(s.stop, s.entryPrice)
    if (!b) continue
    if (!widthMap.has(b)) widthMap.set(b, [])
    widthMap.get(b).push(s)
  }
  const byStopWidth = Array.from(widthMap.entries()).map(([label, list]) => {
    const o2 = outcomeOf(list)
    return { label, n: o2.n, firstStop: o2.firstStop, firstTarget: o2.firstTarget, whipsawRate: o2.whipsawRate, avgRet20: o2.avgRet20, avgMfe: o2.avgMfe, avgMae: o2.avgMae }
  }).sort((a, b) => b.n - a.n)

  const rules = aggregateRules(exitSignals)

  // 证据句：只说数据里看到的事实，不下绝对结论
  const evidence = []
  if (exitSignals.length < 30) evidence.push(`已到期可评估的做多信号只有 ${exitSignals.length} 条，全部结论仅作记录（单桶 <30 条不算结论）。`)
  for (const rg of byRegime) {
    if (!rg.n) continue
    evidence.push(`${rg.regime}市 ${rg.n} 条带止损止盈的信号（${rg.thin ? "不足 30 条，仅作记录" : "≥30 条"}）：先触止损 ${rg.firstStop} 次、先到止盈 ${rg.firstTarget} 次、同日双触 ${rg.sameDay} 次、20 日内都没到 ${rg.neither} 次${rg.firstStop ? `；触发止损的 ${rg.firstStop} 次里有 ${rg.whipsaw} 次之后又收回买入价` : ""}${rg.sellEarlyAvg === null ? "" : `，到止盈后平均还能多涨 ${rg.sellEarlyAvg}%`}。`)
  }
  const ruleBy = (k) => rules.find((r) => r.key === k)
  const whipText = (r) => (r.overall.earlyN ? `被洗出 ${r.overall.whipCount}/${r.overall.earlyN} 次（${r.overall.whipRate}%）` : "20 日内没有触发该离场条件")
  const f8 = ruleBy("fixed8"), m20 = ruleBy("ma20")
  if (f8 && m20 && f8.overall.n >= 10) {
    evidence.push(`同样这 ${exitSignals.length} 条信号按规则推演：固定 -8% 止损平均 ${f8.overall.avgReturn}%，${whipText(f8)}；收盘破 20 日线离场平均 ${m20.overall.avgReturn}%，${whipText(m20)}。`)
  }
  const f5 = ruleBy("fixed5"), f10 = ruleBy("fixed10")
  if (f5 && f10 && f5.overall.n >= 10) evidence.push(`固定止损 -5% 平均 ${f5.overall.avgReturn}%，${whipText(f5)}；固定止损 -10% 平均 ${f10.overall.avgReturn}%，${whipText(f10)}。`)
  const targetRule = ruleBy("target")
  if (targetRule && targetRule.overall.n >= 10) evidence.push(`按结论给的目标价止盈：${targetRule.overall.n} 条里 ${targetRule.overall.wins} 条赚钱（${targetRule.overall.winRate}%），到目标后平均还能多涨 ${targetRule.overall.furtherUpsideAvg}%。`)

  // ===== 跟踪池 =====
  const codesArr = Array.from(codes)
  const poolItems = codesArr.map((code) => {
    const list = conclusions.filter((c) => c.code === code)
    if (!list.length) {
      // 只在持仓/档案出现、没有结论的标的：显示「AI 未覆盖」
      const h = heldByCode.get(code) || null
      const wi = watchByCode.get(code) || null
      const rows = Array.isArray(dailyByCode[code]) ? dailyByCode[code] : []
      const last = rows.length ? rows[rows.length - 1] : null
      const q = quoteOf(code)
      return {
        code, name: names[code] || (wi && wi.name) || code, bought: boughtEver.has(code), held: !!h, sold: false,
        firstDate: "", latestDate: "", firstTs: null, latestTs: null, signalCount: 0, status: h ? "持有中" : "观察中",
        latest: null,
        price: q ? { lastDate: q.date || (last ? ymdToDate(last.trade_date) : ""), last: R2(q.price), lastTime: q.time, priceSource: "实时行情" }
          : last ? { lastDate: ymdToDate(last.trade_date), last: R2(Number(last.close)), lastTime: "", priceSource: "日线收盘" } : null,
        path: null, holding: null, timeline: [], coverage: "uncovered",
      }
    }
    const latest = list[list.length - 1]
    const rows = Array.isArray(dailyByCode[code]) ? dailyByCode[code] : []
    const held = heldByCode.has(code)
    const sold = !held && (boughtEver.has(code) && (auditSellCodes.has(code) || watchByCode.has(code) || auditRows.some((r) => ((r.diff && r.diff.removed) || []).map(String).includes(code))))
    const ageDays = (nowSafe - new Date(latest.ts).getTime()) / 86400000
    let status = held ? "持有中" : sold ? "已卖出" : (ageDays > 30 ? "已过期" : "观察中")
    if (!rows.length) status = "缺行情"
    const last = rows.length ? rows[rows.length - 1] : null
    const q = quoteOf(code)
    let price = null
    if (last || q) {
      // 现价优先实时行情；区间高低与同期上证仍用日线（补拉后含当日），两者日期都写进口径
      const lastYmd = q && q.date ? ymd(q.date) : ymd(last.trade_date)
      const first = last ? (rows.find((r) => ymd(r.trade_date) >= ymd(list[0].ts)) || rows[0]) : null
      const lastPrice = q ? q.price : Number(last.close)
      let maxHigh = -Infinity, minLow = Infinity
      if (first) {
        for (const r of rows) {
          const rd = ymd(r.trade_date)
          if (rd < ymd(first.trade_date) || rd > lastYmd) continue
          const h = Number(r.high), l = Number(r.low)
          if (Number.isFinite(h)) maxHigh = Math.max(maxHigh, h)
          if (Number.isFinite(l)) minLow = Math.min(minLow, l)
        }
      }
      const firstClose = first ? Number(first.close) : NaN
      let indexRetPct = null
      if (first && indexDaily.length) {
        const i0 = indexDaily.find((r) => ymd(r.trade_date) >= ymd(first.trade_date))
        const i1 = indexDaily.slice().reverse().find((r) => ymd(r.trade_date) <= lastYmd)
        if (i0 && i1 && Number(i0.close) > 0) indexRetPct = pct(Number(i1.close) / Number(i0.close) - 1)
      }
      price = {
        lastDate: ymdToDate(lastYmd), last: R2(lastPrice), lastTime: q ? q.time : "", priceSource: q ? "实时行情" : "日线收盘",
        sinceFirstDate: first ? ymdToDate(first.trade_date) : "",
        retSinceFirstPct: firstClose > 0 ? pct(lastPrice / firstClose - 1) : null,
        maxHighPct: firstClose > 0 && maxHigh !== -Infinity ? pct(maxHigh / firstClose - 1) : null,
        minLowPct: firstClose > 0 && minLow !== Infinity ? pct(minLow / firstClose - 1) : null,
        indexRetPct,
      }
    }
    const latestEv = evalBySignal.get(latest) || null
    const pathOf = (ev) => {
      if (!ev) return null
      if (ev.status === "pendingBase") return { pending: true, note: "等结论日之后的第一个交易日收盘作基准" }
      if (ev.status === "notTriggered") return { notTriggered: true, note: "观察类结论：之后 20 个交易日内没有触及买区", baseDate: ev.baseDate, baseClose: ev.baseClose, stop: ev.stop, target: ev.target }
      if (ev.status !== "ok") return null
      const { baseIdx: _b, entryIdx: _e, ...rest } = ev
      return rest
    }
    const timeline = list.slice(-12).map((c) => {
      const ev = evalBySignal.get(c) || null
      return {
        ts: c.ts, date: isoDate(c.ts), stage: c.stage || "", stance: c.stance || "",
        actionNote: String(c.action_note || "").slice(0, 100), thesis: String(c.thesis || "").slice(0, 140),
        stop: num(c.stop), target: num(c.target), buyLow: num(c.buy_low), buyHigh: num(c.buy_high),
        confidence: num(c.confidence), report: c.report || "",
        ret5Pct: ev && ev.status === "ok" ? ev.ret5Pct : null, ret20Pct: ev && ev.status === "ok" ? ev.ret20Pct : null,
        status: ev ? ev.status : "noData", firstHit: ev && ev.status === "ok" ? ev.firstHit : null,
        daysToFirst: ev && ev.status === "ok" ? ev.daysToFirst : null,
        entryKind: ev && ev.status === "ok" ? ev.entryKind : null,
      }
    })
    let holding = null
    const h = heldByCode.get(code)
    if (h) {
      const wi = watchByCode.get(code) || {}
      const wp = wi.position || {}
      holding = {
        shares: num(h.shares), cost: num(h.cost), pnlPct: num(h.pnl_pct), weightPct: num(h.weight_pct), marketValue: num(h.market_value),
        stop: num(wp.stop) ?? num(h.stop), target: num(wp.target) ?? num(h.target), costSource: h.source || "",
      }
    }
    return {
      code, name: names[code] || (watchByCode.get(code) || {}).name || (h && h.name) || code,
      bought: boughtEver.has(code), held, sold, status, coverage: "covered",
      firstTs: list[0].ts, lastTs: latest.ts, firstDate: isoDate(list[0].ts), latestDate: isoDate(latest.ts), signalCount: list.length,
      latest: {
        ts: latest.ts, date: isoDate(latest.ts), stage: latest.stage || "", stance: latest.stance || "",
        actionNote: String(latest.action_note || "").slice(0, 120), thesis: String(latest.thesis || "").slice(0, 160),
        stop: num(latest.stop), target: num(latest.target), buyLow: num(latest.buy_low), buyHigh: num(latest.buy_high),
        confidence: num(latest.confidence), invalidateIf: String(latest.invalidate_if || "").slice(0, 160),
        watchUntil: latest.watch_until || null, report: latest.report || "",
      },
      price, path: pathOf(latestEv), holding, timeline,
    }
  })
  const order = { "持有中": 0, "观察中": 1, "已卖出": 2, "已过期": 3, "缺行情": 4 }
  poolItems.sort((a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9) || String(b.latestTs || "").localeCompare(String(a.latestTs || "")))

  // ===== 实盘：当前持仓 vs AI / 档案止损止盈 =====
  const latestByCode = new Map()
  for (const c of conclusions) latestByCode.set(c.code, c)
  const positionsRaw = ledgerPositions.map((p) => {
    const code = String(p.code || "").toUpperCase()
    const wi = watchByCode.get(code) || {}
    const wp = wi.position || {}
    const rows = Array.isArray(dailyByCode[code]) ? dailyByCode[code] : []
    const lastBar = rows.length ? rows[rows.length - 1] : null
    const q = quoteOf(code)
    const price = q ? q.price : (num(p.current_price) ?? (lastBar ? num(lastBar.close) : null))
    const cost = num(p.cost)
    const shares = num(p.shares)
    const stopW = num(wp.stop), targetW = num(wp.target)
    const stopL = num(p.stop), targetL = num(p.target)
    const stop = stopW ?? stopL
    const target = targetW ?? targetL
    const latest = latestByCode.get(code) || null
    const aiStop = latest ? num(latest.stop) : null, aiTarget = latest ? num(latest.target) : null
    // 实时价优先：收益率按实时价对账本成本重算；没有实时价时保留账本口径
    const pnlPct = q && cost && price !== null ? pct(price / cost - 1) : (num(p.pnl_pct) ?? (price !== null && cost ? pct(price / cost - 1) : null))
    const weightPct = num(p.weight_pct)
    const flags = []
    if (stop === null) flags.push({ tone: "warn", text: "未设止损位" })
    if (target === null) flags.push({ tone: "warn", text: "未设止盈位" })
    if (price !== null && stop !== null) {
      if (price < stop) flags.push({ tone: "bad", text: `现价 ${price} 已跌破止损线 ${stop}（低 ${R2((1 - price / stop) * 100, 1)}%）` })
      else flags.push({ tone: "info", text: `距止损线 ${stop} 还有 ${R2((price / stop - 1) * 100, 1)}%` })
    }
    if (price !== null && target !== null && target > price) flags.push({ tone: "info", text: `距止盈线 ${target} 还有 ${R2((target / price - 1) * 100, 1)}%` })
    if (price !== null && target !== null && price >= target) flags.push({ tone: "ok", text: `现价 ${price} 已到止盈线 ${target}` })
    if (latest) {
      const st = String(latest.stance || "")
      if (BEARISH.includes(st)) flags.push({ tone: "warn", text: `AI 最新（${isoDate(latest.ts)} ${latest.stage || ""}）：${st}${latest.action_note ? " — " + String(latest.action_note).slice(0, 60) : ""}` })
      else if (BULLISH.includes(st)) flags.push({ tone: "info", text: `AI 最新（${isoDate(latest.ts)} ${latest.stage || ""}）：${st}${latest.action_note ? " — " + String(latest.action_note).slice(0, 60) : ""}` })
      else flags.push({ tone: "info", text: `AI 最新（${isoDate(latest.ts)} ${latest.stage || ""}）：${st}${latest.action_note ? " — " + String(latest.action_note).slice(0, 60) : ""}` })
    } else flags.push({ tone: "warn", text: "AI 从未覆盖这只标的，没有对应结论" })
    return {
      code, name: p.name || names[code] || wi.name || code, shares, cost, price,
      priceSource: q ? "实时行情 " + (q.time || q.date) : (num(p.current_price) !== null ? "账本现价" : (lastBar ? "日线收盘 " + ymdToDate(lastBar.trade_date) : "无")),
      pnlPct, marketValue: num(p.market_value), weightPct,
      stop, target, stopSource: stopW !== null ? "标的档案" : (stopL !== null ? "账本" : ""), targetSource: targetW !== null ? "标的档案" : (targetL !== null ? "账本" : ""),
      aiStop, aiTarget, aiStance: latest ? latest.stance || "" : null, aiStage: latest ? latest.stage || "" : null, aiDate: latest ? isoDate(latest.ts) : null,
      aiAction: latest ? String(latest.action_note || latest.thesis || "").slice(0, 100) : null,
      stopDistancePct: price !== null && stop !== null && stop > 0 ? R2((price / stop - 1) * 100, 1) : null,
      targetDistancePct: price !== null && target !== null && target > 0 ? R2((target / price - 1) * 100, 1) : null,
      flags,
    }
  }).sort((a, b) => (b.marketValue || 0) - (a.marketValue || 0))
  // 20/30 口径：普通 ≤20%；极乐观单只可 ≤30%，全账户同时最多一只 >20%
  const over20Count = positionsRaw.filter((x) => num(x.weightPct) !== null && x.weightPct > 20 + 1e-9).length
  for (const x of positionsRaw) {
    const w = num(x.weightPct)
    if (w === null) continue
    if (w > 30 + 1e-9) x.flags.push({ tone: "warn", text: `单票权重 ${w}% 超过 30% 上限（极乐观单只上限）` })
    else if (w > 20 + 1e-9 && over20Count > 1) x.flags.push({ tone: "warn", text: `单票权重 ${w}% 超过 20% 上限（全账户同时仅允许一只超过 20%）` })
  }
  const positions = positionsRaw

  const sells = auditSells.map((s) => {
    const rows = Array.isArray(dailyByCode[s.code]) ? dailyByCode[s.code] : []
    const last = rows.length ? rows[rows.length - 1] : null
    const q = quoteOf(s.code)
    const barYmd = last ? ymd(last.trade_date) : ""
    const lastClose = q ? q.price : (last ? Number(last.close) : null)
    const lastDay = q && q.date && ymd(q.date) >= barYmd ? ymd(q.date) : barYmd
    const sellYmd = ymd(s.ts)
    let afterAvailable = false, afterPct = null, afterDate = null
    if (lastClose !== null && s.price !== null && s.price > 0 && lastDay > sellYmd) {
      afterAvailable = true; afterPct = pct(lastClose / s.price - 1); afterDate = ymdToDate(lastDay)
    }
    const prior = conclusions.filter((c) => c.code === s.code && c.ts <= s.ts)
    const ai = prior.length ? prior[prior.length - 1] : null
    return Object.assign({}, s, {
      priceSource: s.price_source || "current", estimated: s.price_source !== "user",
      amount: s.amount, afterAvailable, afterPct, afterDate,
      aiDate: ai ? isoDate(ai.ts) : null, aiStage: ai ? ai.stage || "" : null, aiStance: ai ? ai.stance || "" : null,
      aiAction: ai ? String(ai.action_note || ai.thesis || "").slice(0, 90) : null,
    })
  })
  // 同一轮审计里可能重复出现同一卖出，按 (时间,代码,股数,价格) 去重
  const uniqSells = []
  const seenSell = new Set()
  for (const s of sells) {
    const k = [s.ts, s.code, s.shares, s.price].join("|")
    if (seenSell.has(k)) continue
    seenSell.add(k); uniqSells.push(s)
  }
  const realizedKnown = uniqSells.filter((s) => typeof s.realized === "number")
  const totals = {
    sellCount: uniqSells.length, userPriceCount: uniqSells.filter((s) => s.price_source === "user").length,
    estimatedCount: uniqSells.filter((s) => s.price_source !== "user").length,
    realizedEstimated: realizedKnown.length ? R2(realizedKnown.reduce((a, s) => a + s.realized, 0)) : null,
    realizedKnownCount: realizedKnown.length, removalCount: removals.length,
  }

  // ===== 下次参考计划：仍在跟踪的票，用当前市况下的历史样本作依据 =====
  const curRegime = regimeAt(indexDaily, marketNow(indexDaily).date ? ymd(marketNow(indexDaily).date) : "") || "未知"
  const plans = []
  for (const it of poolItems) {
    if (!it.latest) continue
    if (!["持有中", "观察中"].includes(it.status)) continue
    const l = it.latest
    if (it.status !== "持有中" && !["看多", "持有", "买入", "加仓", "观察", "观望"].includes(l.stance)) continue
    if (l.stop === null && l.target === null && l.buyLow === null) continue
    const compareRegime = curRegime === "未知" ? null : curRegime
    const rgOutcome = (compareRegime && byRegime.find((x) => x.regime === compareRegime && x.n > 0)) || overallOutcome
    const usedRegime = rgOutcome && rgOutcome.regime ? rgOutcome.regime : "全部市况"
    const targetR = rules.find((x) => x.key === "target")
    const targetReg = targetR ? ((compareRegime && targetR.byRegime.find((x) => x.regime === compareRegime && x.n > 0)) || targetR.overall) : null
    const f8R = rules.find((x) => x.key === "fixed8")
    const f8Reg = f8R ? ((compareRegime && f8R.byRegime.find((x) => x.regime === compareRegime && x.n > 0)) || f8R.overall) : null
    const sampleN = rgOutcome ? rgOutcome.n : 0
    const thin = sampleN < 30
    const parts = []
    if (compareRegime && usedRegime === "全部市况" && curRegime !== "未知") {
      const dom = byRegime.filter((x) => x.n > 0).sort((a, b) => b.n - a.n)[0]
      parts.push(`当前「${curRegime}」市况暂无到期样本，改用全部市况${dom ? `（以${dom.regime}市 ${dom.n} 条为主）` : ""}`)
    }
    if (rgOutcome && sampleN) parts.push(`${usedRegime} ${sampleN} 条历史样本：先触止损 ${rgOutcome.firstStop} 次、先到止盈 ${rgOutcome.firstTarget} 次（样本${thin ? "不足 30 条，仅作参考" : "≥30 条"}）`)
    if (f8Reg && f8Reg.n) parts.push(`固定 -8% 止损平均 ${f8Reg.avgReturn}%${f8Reg.earlyN ? `、被洗出 ${f8Reg.whipCount}/${f8Reg.earlyN} 次` : ""}`)
    if (targetReg && targetReg.n) parts.push(`到目标止盈平均 ${targetReg.avgReturn}%、到目标后平均还能多涨 ${targetReg.furtherUpsideAvg}%`)
    plans.push({
      code: it.code, name: it.name, status: it.status, regime: compareRegime || "未知", evidenceRegime: usedRegime,
      latestDate: l.date, latestStage: l.stage, stance: l.stance, actionNote: l.actionNote, thesis: l.thesis,
      stop: l.stop, target: l.target, buyLow: l.buyLow, buyHigh: l.buyHigh,
      horizonDays: 20, sampleN, thin,
      targetHitRate: targetReg && targetReg.n ? targetReg.winRate : null,
      stopWhipRate: f8Reg && f8Reg.n ? f8Reg.whipRate : null,
      basis: parts.join("；") || "历史样本不足，仅沿用最新结论的止损止盈位",
      invalidateIf: l.invalidateIf,
    })
  }

  const market = marketNow(indexDaily)
  const caveats = [
    "现价优先取实时行情快照（腾讯，盘中可能有几秒延迟，并标行情时间）；取不到实时行情时退回收盘价并标日期。右上角「刷新数据」与页内「刷新跟踪」会强制重拉实时行情，并把落后于最新交易日的日线补到最新。",
    "口径：以结论日之后第一个交易日的收盘为基准；观察类结论只有之后 20 个交易日内最低价触及买区上沿才假设成交。",
    "止损/止盈同日都碰到记「同日双触」，不猜先后；盘中触及与收盘跌破是两套口径（固定止损按盘中，均线离场按收盘）。",
    "规则对比是同一批信号的事后纸面推演，不含手续费与滑点，不代表未来收益；单桶少于 30 条只作记录。",
    "实盘持仓成本来自账本快照；账本卖出只有「按现价估算」的记录，不是券商成交价；完整实际成交需重新导出交割单。",
  ]
  // 给「存入悟道」用的复盘笔记草稿（纯文本，用户确认后由前端提交）
  const usefulEvidence = evidence.filter((x) => !/仅作记录/.test(x)).slice(0, 4)
  const noteDraft = {
    title: `跟踪复盘 ${market.date || isoDate(new Date(nowSafe).toISOString())}（${market.regime}）`,
    kind: "复盘",
    tags: [],
    body: [
      `市场：上证 ${market.date || "—"} 收盘 ${market.close ?? "—"}，20 日线 ${market.ma20 ?? "—"}，60 日线 ${market.ma60 ?? "—"}，20 日涨跌 ${market.ret20Pct ?? "—"}%，状态「${market.regime}」。`,
      `跟踪池：${poolItems.length} 只（买入过 ${poolItems.filter((x) => x.bought).length}，持有中 ${poolItems.filter((x) => x.held).length}）；已到期做多信号 ${exitSignals.length} 条，其中带止损止盈 ${levelSignals.length} 条。`,
      ...usefulEvidence,
      "以上为历史复盘记录，样本有限、仅作参考，不构成收益保证。",
    ].join("\n"),
  }

  return {
    ok: true, generatedAt: new Date(nowSafe).toISOString(), market,
    pool: {
      total: poolItems.length,
      boughtCount: poolItems.filter((x) => x.bought).length,
      holdingCount: poolItems.filter((x) => x.held).length,
      watchingCount: poolItems.filter((x) => x.status === "观察中").length,
      soldCount: poolItems.filter((x) => x.status === "已卖出").length,
      staleCount: poolItems.filter((x) => x.status === "已过期").length,
      noDataCount: poolItems.filter((x) => x.status === "缺行情").length,
      items: poolItems,
    },
    exitReview: {
      evaluated: exitSignals.length, levelEvaluated: levelSignals.length,
      skipped, outcome: overallOutcome, byRegime, byStopWidth, rules, evidence,
      regimeLabels: ["上行", "震荡", "下行"],
    },
    real: { positions, sells: uniqSells, removals, totals, caveats: caveats.slice(3) },
    plans, noteDraft, caveats,
    latestConclusionAt: conclusions.length ? conclusions[conclusions.length - 1].ts : null,
  }
}
