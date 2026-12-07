// 观察类机会成本（P2 / 规格 10.1、15.7）
//
// 分工：结论（stance/trigger/watch_until/stop）由研究层给出并经 pure.js normalizeConclusion
// 归一；这里只做确定性纸面推演——不读环境、不写盘、不下单，输入显式、结果可复算。
//
// 口径命门（写错就会得出「规则太保守」的假结论）：
//   1. 只有结论之后、有效期之内，日线真实触及 trigger 区间，才假设成交；trigger 是唯一买区来源。
//   2. 买入成交（triggered/filled）与卖出受阻（exitBlocked）分开：买不进才算 unfillable，
//      卖不出按收盘净清算估值保留最差样本，returnBasis 明示非实际成交。
//   3. 一字涨停买不进时在有效期内继续找首个可成交日，triggerDate 与 entryDate 分开。
//   4. 指数日历缺失时不得用个股 K 线自证覆盖，需覆盖证明一律判 index_calendar_missing。
//   5. MAE（盘中最低价对实际 entry）与 peakDrawdown（收盘对区间前高）分开，不混称回撤。
import { PILOT_PCT, LOT_SIZE } from './decision.js'

export { PILOT_PCT, LOT_SIZE }
export const SLIPPAGE_PCT = 0.001         // 单边滑点
export const COMMISSION_PCT = 0.00025     // 单边佣金（万 2.5）
export const STAMP_DUTY_PCT = 0.0005      // 卖出印花税
export const EXIT_WINDOWS = [5, 20]       // 交易日窗口：5 日、20 日

const ABANDONED_STANCES = ['拒绝', '放弃']   // 归一后拒绝即「放弃」；保留放弃兼容 agent-1 的迁移期输入
const STATUS = {
  UNEVALUABLE: '不可评估', NOT_TRIGGERED: '未触发', NOT_DUE: '未到期',
  PENDING: '已成交待收益', UNFILLABLE: '不可成交', EVALUATED: '已评估',
}
const BASIS = {
  ACTUAL: 'actual_exit',
  EXIT_BLOCKED: 'mark_to_market_exit_blocked',
  SUSPENDED: 'mark_to_market_suspended',
  EXCESS_SSE: 'excess_vs_sse_net_of_costs',
}

const num = (v) => {
  if (v === null || v === undefined || v === '') return null
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? n : null
}
const round = (n, p) => (n === null || !Number.isFinite(n) ? null : Math.round(n * 10 ** (p || 6)) / 10 ** (p || 6))
const ymd = (v) => {
  const s = String(v == null ? '' : v).trim()
  if (/^\d{8}$/.test(s)) return s.slice(0, 4) + '-' + s.slice(4, 6) + '-' + s.slice(6, 8)
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : ''
}

function conclusionDateOf(c) {
  return ymd(c.created_at) || ymd(c.date) || ymd(c.report_date)
}

// trigger 是唯一买区来源（旧字段已由 pure.js normalizeConclusion 迁移）；缺边/倒挂视为无效
function triggerZoneOf(c) {
  const t = c.trigger
  if (!t || typeof t !== 'object' || Array.isArray(t)) return { error: 'trigger_missing' }
  const lo = num(t.low)
  const hi = num(t.high)
  if (lo === null || hi === null) return { error: 'trigger_missing' }
  if (!(lo > 0) || !(hi > 0) || lo >= hi) return { error: 'trigger_invalid' }
  return { low: lo, high: hi }
}

// 板块涨跌停幅度：创业板/科创板 20%、北交所 30% 优先；ST 5% 只用于主板
function boardLimitPct(code, name) {
  const digits = String(code || '').replace(/\D/g, '')
  if (/^(300|301|688|689)/.test(digits)) return 0.2
  if (/^(4|8|92)/.test(digits)) return 0.3
  if (/ST|退/.test(String(name || ''))) return 0.05
  return 0.1
}

const barsOf = (dailyByCode, code) => {
  const rows = dailyByCode && dailyByCode[code]
  if (!Array.isArray(rows)) return []
  return rows
    .filter((r) => r && ymd(r.trade_date))
    .map((r) => ({
      date: ymd(r.trade_date),
      open: num(r.open), high: num(r.high), low: num(r.low), close: num(r.close),
    }))
    .sort((a, b) => a.date.localeCompare(b.date))
}

const indexCloseMap = (indexDaily) => {
  const map = new Map()
  for (const r of Array.isArray(indexDaily) ? indexDaily : []) {
    const d = ymd(r && r.trade_date)
    const c = num(r && r.close)
    if (d && c !== null) map.set(d, c)
  }
  return map
}
const indexCalendar = (indexDaily) => {
  const set = new Set()
  for (const r of Array.isArray(indexDaily) ? indexDaily : []) {
    const d = ymd(r && r.trade_date)
    if (d) set.add(d)
  }
  return Array.from(set).sort()
}

const lastOnOrBefore = (dates, day) => {
  let out = null
  for (const d of dates) { if (d <= day) out = d; else break }
  return out
}
const isWeekend = (day) => {
  const wd = new Date(day + 'T00:00:00Z').getUTCDay()
  return wd === 0 || wd === 6
}
const dayGap = (a, b) => Math.round((Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / 86400000)

// 指数日历必须覆盖到 watch_until；只有「watch_until 落在日历末尾之后的周末」可解释为正常缺口，
// 其余一律按陈旧处理（节假日宁判未知，也不让陈旧日历自证「未触发」）
const calendarCovers = (cal, watchUntil) => {
  const lastCal = cal[cal.length - 1]
  if (lastCal >= watchUntil) return true
  return isWeekend(watchUntil) && dayGap(watchUntil, lastCal) <= 3
}

const emptySample = (c) => ({
  code: String(c.code || '').toUpperCase(),
  name: String(c.name || ''),
  stance: c.stance == null ? null : String(c.stance),
  status: STATUS.UNEVALUABLE,
  date: conclusionDateOf(c) || null,
  triggerDate: null,
  entryDate: null,
  triggered: false,
  entryBlocked: false,
  capitalBlocked: false,
  holdingBlocked: false,
  exitBlocked: false,
  returnBasis: null,
  returnBasis20: null,
  entry: null,
  qty: null,
  planAmount: null,
  ret5: null,
  ret20: null,
  excess5: null,
  excess20: null,
  mae: null,
  peakDrawdown: null,
  stopped: false,
  reason: '',
})

const mean = (list) => {
  const vals = list.filter((v) => v !== null && v !== undefined && Number.isFinite(v))
  if (!vals.length) return null
  return round(vals.reduce((s, v) => s + v, 0) / vals.length)
}

function evaluate(c, ctx) {
  const s = emptySample(c)
  const done = (status, reason) => { s.status = status; s.reason = reason || ''; return s }

  if (!s.date) return done(STATUS.UNEVALUABLE, 'date_missing')
  if (s.stance === null) return done(STATUS.UNEVALUABLE, 'stance_missing')
  const zone = triggerZoneOf(c)
  if (zone.error) return done(STATUS.UNEVALUABLE, zone.error)
  const watchUntil = ymd(c.watch_until)
  if (!watchUntil) return done(STATUS.UNEVALUABLE, 'watch_until_missing')
  if (!ctx.now) return done(STATUS.UNEVALUABLE, 'now_missing')
  const bars = barsOf(ctx.dailyByCode, s.code)
  if (!bars.length) return done(STATUS.UNEVALUABLE, 'no_bars')
  if (ctx.totalAsset === null) return done(STATUS.UNEVALUABLE, 'total_asset_missing')

  const cal = ctx.calendar
  const byDate = new Map(bars.map((b) => [b.date, b]))
  const barAt = (d) => (d ? byDate.get(d) || null : null)
  const prevCloseOf = (d) => {
    for (let k = bars.length - 1; k >= 0; k -= 1) if (bars[k].date < d && bars[k].close !== null) return bars[k].close
    return null
  }
  const touchZone = (b) => b.low !== null && b.high !== null && b.low <= zone.high && b.high >= zone.low
  const limitPct = boardLimitPct(s.code, s.name)
  const entryBlockReason = (b) => {
    if (b.high === null || b.low === null) return 'no_trade_range'
    if (b.high !== b.low) return null
    const prev = prevCloseOf(b.date)
    const upLimit = prev === null ? null : prev * (1 + limitPct)
    const isUp = upLimit !== null && b.close !== null && b.close >= upLimit - prev * 0.002
    return isUp ? 'limit_up_one_word' : 'no_trade_range'
  }

  // 只认结论日之后的交易日，且必须在有效期内触及 trigger 区间
  const window = bars.filter((b) => b.date > s.date && b.date <= watchUntil)
  const firstTouch = window.find(touchZone)
  if (!firstTouch) {
    if (ctx.now <= watchUntil) return done(STATUS.NOT_DUE, '仍在有效期内，尚未触及确认区')
    // 覆盖证明只能来自指数交易日历：个股 K 线不能自证
    if (!cal.length) return done(STATUS.UNEVALUABLE, 'index_calendar_missing')
    if (!calendarCovers(cal, watchUntil)) return done(STATUS.UNEVALUABLE, 'index_calendar_stale')
    const expected = lastOnOrBefore(cal, watchUntil)
    if (!expected) return done(STATUS.UNEVALUABLE, 'index_calendar_missing')
    if (!bars.some((b) => b.date >= expected)) return done(STATUS.UNEVALUABLE, 'bars_incomplete')
    return done(STATUS.NOT_TRIGGERED, '有效期内未触及确认区，记为无成交')
  }
  s.triggerDate = firstTouch.date

  // 首触日可能一字涨停/无成交区间：在有效期内继续找首个可成交日，触发日与成交日分开
  let fillBar = null
  let blockReason = null
  for (const b of window) {
    if (b.date < firstTouch.date || !touchZone(b)) continue
    const br = entryBlockReason(b)
    if (!br) { fillBar = b; break }
    if (!blockReason) blockReason = br
  }
  if (!fillBar) { s.entryBlocked = true; return done(STATUS.UNFILLABLE, blockReason || 'no_trade_range') }

  // 成交价：当日开盘价与确认区夹取（最坏按上沿，最好按下沿），再加买入滑点
  const base = fillBar.open !== null ? fillBar.open : (fillBar.close !== null ? fillBar.close : zone.high)
  if (!(base > 0)) return done(STATUS.UNEVALUABLE, 'price_invalid')
  const execBase = Math.min(Math.max(base, zone.low), zone.high)
  const entry = round(execBase * (1 + SLIPPAGE_PCT))
  const budget = round(ctx.totalAsset * ctx.pilotPct, 2)
  const qty = Math.floor(budget / entry / LOT_SIZE) * LOT_SIZE
  if (qty < LOT_SIZE) {
    s.entryBlocked = true
    s.capitalBlocked = true
    return done(STATUS.UNFILLABLE, 'budget_below_lot')
  }

  s.triggered = true
  s.entryDate = fillBar.date
  s.entry = entry
  s.qty = qty
  s.planAmount = round(qty * entry, 2)

  const i = bars.indexOf(fillBar)
  const calIdx = cal.indexOf(fillBar.date)
  const tradingDateAfter = (k) => {
    if (calIdx >= 0 && calIdx + k < cal.length) return cal[calIdx + k]
    return bars[i + k] ? bars[i + k].date : null
  }
  const exit5Date = tradingDateAfter(EXIT_WINDOWS[0])
  const exit20Date = tradingDateAfter(EXIT_WINDOWS[1])
  const bar5 = exit5Date ? barAt(exit5Date) : null
  const lastBarDate = bars[bars.length - 1].date

  const sellNet = (px) => px * (1 - SLIPPAGE_PCT - COMMISSION_PCT - STAMP_DUTY_PCT)
  const netReturn = (px) => sellNet(px) / (entry * (1 + COMMISSION_PCT)) - 1
  const downBlocked = (b) => {
    if (!b || b.close === null || b.high === null || b.low === null || b.high !== b.low) return false
    const prev = prevCloseOf(b.date)
    const dl = prev === null ? null : prev * (1 - limitPct)
    return dl !== null && b.close <= dl + prev * 0.002
  }
  // 退出日可卖性：一字跌停/无成交区间卖不出；一字涨停反而能卖出
  const exitBlockOf = (b) => {
    if (!b || b.high === null || b.low === null || b.high !== b.low || b.close === null) return null
    const prev = prevCloseOf(b.date)
    if (prev === null) return null
    if (downBlocked(b)) return 'exit_limit_down_one_word'
    const upLimit = prev * (1 + limitPct)
    return b.close >= upLimit - prev * 0.002 ? null : 'exit_no_trade_range'
  }
  const exitOf = (d) => {
    const b = barAt(d)
    if (b && b.close !== null) {
      const block = exitBlockOf(b)
      if (block) { s.exitBlocked = true; return { close: b.close, basis: BASIS.EXIT_BLOCKED, note: block } }
      return { close: b.close, basis: BASIS.ACTUAL }
    }
    // 日历证明当日开市、个股行情也覆盖到之后 → 停牌：按最近收盘估值，不丢样本
    if (cal.includes(d) && lastBarDate >= d) {
      const px = prevCloseOf(d)
      if (px === null) return { error: 'bars_incomplete' }
      s.holdingBlocked = true
      s.exitBlocked = true
      return { close: px, basis: BASIS.SUSPENDED, note: '退出日停牌' }
    }
    return { error: 'bars_incomplete' }
  }

  const finish = (status, reasonList) => {
    // 持有区间按日历日期划界（20 日停牌也要覆盖到 20 日），不因某日缺 bar 就退回到 5 日
    const horizon = exit20Date && exit20Date <= ctx.now ? exit20Date : (exit5Date && exit5Date <= ctx.now ? exit5Date : null)
    let endIdx = i
    for (let k = bars.length - 1; k >= i; k -= 1) {
      const d = bars[k].date
      if (d <= ctx.now && (horizon === null || d <= horizon)) { endIdx = k; break }
    }
    const span = bars.slice(i, endIdx + 1)
    const lows = span.map((b) => b.low).filter((v) => v !== null)
    if (lows.length) s.mae = round(Math.min(...lows) / entry - 1)
    const closes = span.map((b) => b.close).filter((v) => v !== null)
    if (closes.length) {
      let peak = closes[0]
      let worst = 0
      for (const px of closes) {
        if (px > peak) peak = px
        const dd = px / peak - 1
        if (dd < worst) worst = dd
      }
      s.peakDrawdown = round(worst)
    }
    const stopPx = num(c.stop)
    if (stopPx !== null && stopPx > 0) s.stopped = span.some((b) => b.low !== null && b.low <= stopPx)
    return done(status, (reasonList || []).join('；'))
  }

  // 5 日窗口未到 / 日历与行情都没覆盖：分「待收益」与「行情不足」，不冒充无成交
  if (!exit5Date) {
    const lastCal = cal.length ? cal[cal.length - 1] : lastBarDate
    if (ctx.now > (lastCal || watchUntil)) return done(STATUS.UNEVALUABLE, 'bars_incomplete')
    return finish(STATUS.PENDING, ['已成交，5 日窗口未到期'])
  }
  if (exit5Date > ctx.now) return finish(STATUS.PENDING, ['已成交，5 日窗口未到期'])
  const e5 = exitOf(exit5Date)
  if (e5.error) return done(STATUS.UNEVALUABLE, e5.error)
  s.ret5 = netReturn(e5.close)
  s.returnBasis = e5.basis

  const reasons = []
  if (e5.basis === BASIS.EXIT_BLOCKED) reasons.push(e5.note + '无法卖出，按收盘净清算估值（非实际成交）')
  if (e5.basis === BASIS.SUSPENDED) reasons.push('5 日退出日停牌，按最近收盘净清算估值（非实际成交）')

  if (!exit20Date || exit20Date > ctx.now) reasons.push('20 日未到期，仅统计 5 日收益')
  else {
    const e20 = exitOf(exit20Date)
    if (e20.error) reasons.push('20 日行情不足，仅统计 5 日收益')
    else {
      s.ret20 = netReturn(e20.close)
      s.returnBasis20 = e20.basis
      if (e20.basis === BASIS.EXIT_BLOCKED) reasons.push('20 日' + e20.note + '，按估值（非实际成交）')
      if (e20.basis === BASIS.SUSPENDED) reasons.push('20 日退出日停牌，按估值（非实际成交）')
    }
  }

  const idx = ctx.indexClose
  const idx0 = idx.has(fillBar.date) ? idx.get(fillBar.date) : null
  const excess = (ret, d) => {
    const base1 = idx.has(d) ? idx.get(d) : null
    if (idx0 === null || base1 === null || idx0 <= 0) return null
    return ret - (base1 / idx0 - 1)
  }
  s.excess5 = excess(s.ret5, exit5Date)
  if (s.ret20 !== null) s.excess20 = excess(s.ret20, exit20Date)
  if (s.excess5 === null) reasons.push('缺同期上证基准，超额收益为空')

  return finish(STATUS.EVALUATED, reasons)
}

export function computeOpportunityCost(input) {
  const src = input && typeof input === 'object' ? input : {}
  // 坏条目不是样本，直接丢弃；合法条目一律保留，不按后续结果筛选
  const conclusions = (Array.isArray(src.conclusions) ? src.conclusions : []).filter((c) => c && typeof c === 'object')
  const ctx = {
    dailyByCode: src.dailyByCode || {},
    indexClose: indexCloseMap(src.indexDaily),
    calendar: indexCalendar(src.indexDaily),
    now: ymd(src.now),
    totalAsset: num(src.totalAsset),
    pilotPct: num(src.pilotPct) === null ? PILOT_PCT : num(src.pilotPct),
  }
  const samples = conclusions.map((c) => evaluate(c, ctx))

  const byStatus = {}
  const byStance = {}
  for (const s of samples) {
    byStatus[s.status] = (byStatus[s.status] || 0) + 1
    if (s.stance !== null) byStance[s.stance] = (byStance[s.stance] || 0) + 1
  }
  const evaluated = samples.filter((s) => s.status === STATUS.EVALUATED)
  const triggered = samples.filter((s) => s.triggered)
  const unevaluable = samples.filter((s) => s.status === STATUS.UNEVALUABLE)
  const notDue = samples.filter((s) => s.status === STATUS.NOT_DUE)
  const abandoned = samples.filter((s) => ABANDONED_STANCES.includes(s.stance))
  const abandonedMeasured = abandoned.filter((s) => s.excess5 !== null && Number.isFinite(s.excess5))
  const sum = (list, key) => round(list.reduce((acc, s) => acc + s[key], 0))
  const missedGain5 = abandonedMeasured.length ? sum(abandonedMeasured.filter((s) => s.excess5 > 0), 'excess5') : null
  const avoidedLoss5 = abandonedMeasured.length ? sum(abandonedMeasured.filter((s) => s.excess5 < 0).map((s) => ({ excess5: -s.excess5 })), 'excess5') : null

  // 执行率分母 = 可评估且已到期（排除未到期与不可评估），买不进才计入 unfillable
  const capitalBlocked = samples.filter((s) => s.capitalBlocked).length
  const rateDenom = samples.length - unevaluable.length - notDue.length - capitalBlocked
  const summary = {
    total: samples.length,
    evaluable: samples.length - unevaluable.length,
    filled: triggered.length,
    executionRate: rateDenom > 0 ? round(triggered.length / rateDenom) : null,
    executionRateAll: samples.length ? round(triggered.length / samples.length) : null,
    notTriggered: samples.filter((s) => s.status === STATUS.NOT_TRIGGERED).length,
    notDue: notDue.length,
    pendingReturn: samples.filter((s) => s.status === STATUS.PENDING).length,
    unfillable: samples.filter((s) => s.status === STATUS.UNFILLABLE && !s.capitalBlocked).length,
    capitalBlocked,
    holdingBlocked: samples.filter((s) => s.holdingBlocked).length,
    exitBlocked: samples.filter((s) => s.exitBlocked && !s.holdingBlocked).length,
    unevaluable: unevaluable.length,
    stoppedCount: samples.filter((s) => s.stopped).length,
    avgRet5: mean(evaluated.map((s) => s.ret5)),
    avgRet20: mean(evaluated.map((s) => s.ret20)),
    avgExcess5: mean(evaluated.map((s) => s.excess5)),
    avgExcess20: mean(evaluated.map((s) => s.excess20)),
    winRate5: (() => {
      const vals = evaluated.map((s) => s.ret5).filter((v) => v !== null && Number.isFinite(v))
      return vals.length ? round(vals.filter((v) => v > 0).length / vals.length) : null
    })(),
    opportunityCostBasis: BASIS.EXCESS_SSE,
    byStatus,
    byStance,
    abandoned: {
      count: abandoned.length,
      measured: abandonedMeasured.length,
      basis: BASIS.EXCESS_SSE,
      avgExcess5: mean(abandonedMeasured.map((s) => s.excess5)),
      avgExcess20: mean(abandonedMeasured.map((s) => s.excess20)),
      avgRet5: mean(abandonedMeasured.map((s) => s.ret5)),
      // 口径：均扣除费用与滑点，excess5 = 个股净收益 − 同期上证收益
      missedGain5,                     // Σ max(0, excess5)：放弃后错过的净收益
      avoidedLoss5,                    // Σ max(0, −excess5)：放弃后避开的亏损
      netOpportunityCost5: missedGain5 === null ? null : round(missedGain5 - avoidedLoss5), // 正=净错过，负=净避险
      avoidedLossCount: abandonedMeasured.filter((s) => s.ret5 !== null && s.ret5 < 0).length,
    },
  }
  return { samples, summary }
}