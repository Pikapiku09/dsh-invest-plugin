// 行动判定纯函数（P1 / 规格 6.2）
//
// 分工：模型只产出研究结论（stance/价位/触发/有效期），本模块只做确定性推导。
// 因此这里不读环境、不写盘、不下单；输入全部显式传入，输出可复算。
//
// 输入契约（多数字段可为 null，缺什么就进 blockers，不猜）：
//   item       { code, name }                                  观察/持仓条目
//   conclusion { stance, target, stop, buy_low, buy_high, watch_until, trigger }
//   account    { total_asset, cash|available_cash, holdings:[{code, market_value}] }
//   now        ISO 时间字符串
//   quote      { price, at }      可信价快照；缺省时退到 triggered.price/at
//   triggered  { matched, signature, price?, at? }
//   manualChecks { 检查项: boolean } 或 [未确认项...]
//   regime     '防御 | 中性 | 进攻'（同义英文与“下行”按防御处理）
//   userDecision 可选，白名单外一律退回“未决”
//
// 顺序固定：硬门槛 → 过期/离开原计划 → 等待触发 → 待人工确认 → 可试仓。
// 触发判定不区分 zone / pullback_confirm：两者都用 trigger.low/high 作为确认区，
// 现价低于下沿仍算未触发，高于上沿算计划失效——不追跌也不追涨。
// 无候选由上层决定不交易，本模块仅在结论缺失时兜底返回“不交易”。

export const PILOT_PCT = 0.05            // 首次试仓默认 5% 总资产（待用户批准的产品默认值）
export const SINGLE_STOCK_CAP_PCT = 20   // 单票权重上限，与现有纪律一致
export const LOT_SIZE = 100              // A 股整手
export const SNAPSHOT_MAX_AGE_MS = 15 * 60 * 1000   // 价格快照超过 15 分钟即不可执行
export const SNAPSHOT_MAX_FUTURE_MS = 60 * 1000     // 快照时间超前 60 秒即视为时钟/数据异常

const USER_DECISIONS = ['未决', '接受', '放弃', '延后复核']
const TRIGGER_KINDS = new Set(['zone', 'pullback_confirm'])
const DEFENSIVE = new Set(['防御', '下行', 'defensive', 'down', 'bear', 'unknown'])
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/

function num(v) {
  if (v === null || v === undefined || v === '') return null
  const n = typeof v === 'number' ? v : Number(v)
  return Number.isFinite(n) ? n : null
}

const round2 = (n) => Math.round(n * 100) / 100
const reviewTimeOf = (watchUntil) => watchUntil + 'T23:59:59+08:00'

// 真实日历日校验：正则挡不住 2026-99-99 / 2026-02-30，回读 ISO 日期才算数。
function calendarMs(date) {
  if (!DATE_ONLY.test(date)) return NaN
  const ms = Date.parse(date + 'T12:00:00+08:00')
  if (!Number.isFinite(ms)) return NaN
  return new Date(ms).toISOString().slice(0, 10) === date ? ms : NaN
}

function resolveQuote(input) {
  const q = input.quote
  if (q && num(q.price) !== null) return { price: num(q.price), at: q.at }
  const t = input.triggered
  if (t && typeof t === 'object' && num(t.price) !== null) return { price: num(t.price), at: t.at }
  return { price: null, at: null }
}

function normalizeManualChecks(mc) {
  if (Array.isArray(mc)) return mc.map((s) => String(s)).filter(Boolean)
  if (mc && typeof mc === 'object') return Object.keys(mc).filter((k) => !mc[k])
  return []
}

function totalAssetOf(account) {
  const total = num(account && account.total_asset)
  if (total !== null) return total
  const cash = num(account && (account.cash ?? account.available_cash))
  if (cash === null) return null
  const holdings = Array.isArray(account.holdings) ? account.holdings : []
  return cash + holdings.reduce((s, h) => s + (num(h && h.market_value) || 0), 0)
}

function heldValueOf(account, code) {
  const holdings = Array.isArray(account && account.holdings) ? account.holdings : []
  const hit = holdings.find((h) => h && String(h.code || '').toUpperCase() === code)
  return num(hit && hit.market_value) || 0
}

const empty = (action) => ({
  action, userDecision: '未决', blockers: [], reasons: [],
  planQty: null, planAmount: null, reviewAt: null,
})

export function evaluateAction(input) {
  const out = empty('不交易')
  const src = input && typeof input === 'object' ? input : {}
  const conclusion = src.conclusion
  if (!conclusion || typeof conclusion !== 'object') {
    out.blockers.push('conclusion_missing')
    out.reasons.push('没有研究结论，无可执行候选')
    return out
  }

  out.userDecision = USER_DECISIONS.includes(src.userDecision) ? src.userDecision : '未决'

  const quote = resolveQuote(src)
  const price = quote.price
  const priceOk = price !== null && price > 0
  const nowMs = Date.parse(src.now)
  const account = src.account || null
  const total = totalAssetOf(account)
  const cash = num(account && (account.cash ?? account.available_cash))

  const buyLow = num(conclusion.buy_low)
  const buyHigh = num(conclusion.buy_high)
  const stop = num(conclusion.stop)
  const trigger = conclusion.trigger && typeof conclusion.trigger === 'object' ? conclusion.trigger : null
  const watchUntil = typeof conclusion.watch_until === 'string' ? conclusion.watch_until.trim() : ''

  // ── 1. 硬门槛：数据不可信或不可计算，一律禁止执行 ──
  if (!priceOk) {
    out.blockers.push('price_untrusted')
    out.reasons.push('没有可信现价（缺失、非正数或非法值），无法判断触发与数量')
  } else {
    const atMs = Date.parse(quote.at)
    if (!Number.isFinite(atMs) || !Number.isFinite(nowMs)) {
      out.blockers.push('price_snapshot_stale')
      out.reasons.push('价格快照时间不可解析，无法确认是否新鲜')
    } else {
      if (nowMs - atMs > SNAPSHOT_MAX_AGE_MS) {
        out.blockers.push('price_snapshot_stale')
        out.reasons.push('价格快照超过 15 分钟，需刷新后再决策')
      }
      if (atMs - nowMs > SNAPSHOT_MAX_FUTURE_MS) {
        out.blockers.push('price_snapshot_future')
        out.reasons.push('价格快照时间超前 60 秒以上，疑似数据或时钟异常')
      }
    }
  }
  if (cash === null) {
    out.blockers.push('cash_missing')
    out.reasons.push('缺少可用现金，无法计算可买数量')
  } else if (cash < 0) {
    out.blockers.push('cash_invalid')
    out.reasons.push('可用现金为负数，账本不可信')
  }
  if (total === null) {
    out.blockers.push('total_asset_missing')
    out.reasons.push('缺少账户总资产，无法计算 5% 试仓')
  } else if (!(total > 0)) {
    out.blockers.push('total_asset_invalid')
    out.reasons.push('账户总资产非正数，无法按比例试仓')
  }
  if (buyLow === null || buyHigh === null) {
    out.blockers.push('buy_zone_missing')
    out.reasons.push('缺少买入区间，无法判定是否在计划内')
  } else if (!(buyLow > 0) || !(buyHigh > 0)) {
    out.blockers.push('buy_zone_invalid')
    out.reasons.push('买入区间含非正数，价格不可信')
  } else if (buyLow > buyHigh) {
    out.blockers.push('buy_zone_inverted')
    out.reasons.push('买入区间下沿高于上沿（倒挂）')
  }
  if (stop === null) {
    out.blockers.push('stop_missing')
    out.reasons.push('缺少止损位，不允许开仓')
  } else if (!(stop > 0)) {
    out.blockers.push('stop_invalid')
    out.reasons.push('止损位非正数，不允许开仓')
  } else if (priceOk && stop >= price) {
    out.blockers.push('stop_inverted')
    out.reasons.push('止损位不低于现价（倒挂）')
  }
  if (!trigger) {
    out.blockers.push('trigger_missing')
    out.reasons.push('缺少触发条件，无法判定何时执行')
  } else if (!TRIGGER_KINDS.has(trigger.kind)) {
    out.blockers.push('trigger_invalid')
    out.reasons.push('触发类型不在 zone / pullback_confirm 白名单')
  } else {
    const tl = num(trigger.low)
    const th = num(trigger.high)
    if (tl === null || th === null || !(tl > 0) || !(th > 0)) {
      out.blockers.push('trigger_invalid')
      out.reasons.push('触发区间缺上下沿或含非正数，不可判定触发')
    } else if (tl > th) {
      out.blockers.push('trigger_invalid')
      out.reasons.push('触发区间倒挂')
    }
  }
  const watchMs = calendarMs(watchUntil)
  if (!Number.isFinite(watchMs)) {
    out.blockers.push(watchUntil ? 'watch_until_invalid' : 'watch_until_missing')
    out.reasons.push('缺少合法的计划有效期（须为真实日历日），结论不得无限期生效')
  }

  if (out.blockers.length) {
    out.action = '禁止执行'
    return out
  }

  // ── 2. 过期或价格已离开原计划 ──
  const trigLow = num(trigger.low)
  const trigHigh = num(trigger.high)
  const zoneLow = trigLow
  const zoneHigh = trigHigh
  const expiredAt = Date.parse(watchUntil + 'T23:59:59.999+08:00')
  if (Number.isFinite(nowMs) && Number.isFinite(expiredAt) && nowMs > expiredAt) {
    out.action = '计划失效'
    out.reasons.push('计划已过期（有效期至 ' + watchUntil + '），需重新研究')
    return out
  }
  if (price > zoneHigh) {
    out.action = '计划失效'
    out.reasons.push('现价 ' + price + ' 已高于买区上沿 ' + zoneHigh + '，原计划失效，不得改追买')
    return out
  }

  // ── 3. 触发尚未发生（含价格已在确认区下方的情况：不追跌） ──
  const trig = src.triggered
  const matched = !!(trig && typeof trig === 'object' && trig.matched === true)
  if (price < zoneLow) {
    out.action = '等待触发'
    out.reviewAt = reviewTimeOf(watchUntil)
    out.reasons.push('现价 ' + price + ' 低于确认区下沿 ' + zoneLow + '，等待回到买区，不追跌')
    return out
  }
  if (!matched) {
    out.action = '等待触发'
    out.reviewAt = reviewTimeOf(watchUntil)
    out.reasons.push('计划仍在有效期内，等待进入买区或回踩确认')
    if (trig && trig.signature) out.reasons.push('当前触发签名：' + String(trig.signature))
    return out
  }

  // ── 4. 客观门槛通过但人工检查未确认 ──
  const pending = normalizeManualChecks(src.manualChecks)
  if (pending.length) {
    out.action = '待人工确认'
    out.reviewAt = reviewTimeOf(watchUntil)
    out.reasons.push('触发已发生，但人工检查未确认：' + pending.join('、'))
    return out
  }

  // ── 5. 市场状态：防御/下行只禁止新增试仓，不放宽其它纪律 ──
  const regime = src.regime && typeof src.regime === 'object' ? src.regime.state : src.regime
  if (regime && DEFENSIVE.has(String(regime))) {
    out.action = '禁止执行'
    out.blockers.push('regime_defensive')
    out.reasons.push('市场状态为' + String(regime) + '：禁止新增试仓，既有止损与仓位纪律不变')
    return out
  }

  // ── 6. 数量：5% 目标资金 → 现金 → 单票暴露 → 100 股向下取整 ──
  const target = round2(total * PILOT_PCT)
  const capAmount = round2(total * SINGLE_STOCK_CAP_PCT / 100)
  const code = String((src.item && src.item.code) || '').toUpperCase()
  const existing = code ? heldValueOf(account, code) : 0
  const room = round2(capAmount - existing)
  if (!(room > 0)) {
    out.action = '禁止执行'
    out.blockers.push('exposure_exhausted')
    out.reasons.push('单票暴露已达 ' + SINGLE_STOCK_CAP_PCT + '% 上限，不可再加试仓')
    return out
  }

  const budget = Math.min(target, cash, room)
  const qty = Math.floor(budget / price / LOT_SIZE) * LOT_SIZE
  if (!Number.isFinite(qty) || qty < LOT_SIZE) {
    out.action = '禁止执行'
    out.blockers.push('qty_below_lot')
    out.reasons.push('可用资金不足 1 手（' + LOT_SIZE + ' 股），不可试仓')
    return out
  }

  out.action = '可试仓'
  out.planQty = qty
  out.planAmount = round2(qty * price)
  out.reviewAt = reviewTimeOf(watchUntil)
  out.reasons.push('现价 ' + price + ' 在买区内，触发已发生，人工检查已确认')
  out.reasons.push('试仓目标 ' + target + '（总资产 ' + (PILOT_PCT * 100) + '%）')
  if (budget === cash && cash < target) out.reasons.push('受可用现金约束，按现金计算数量')
  else if (budget === room && room < target) out.reasons.push('受单票 ' + SINGLE_STOCK_CAP_PCT + '% 暴露上限约束')
  return out
}
