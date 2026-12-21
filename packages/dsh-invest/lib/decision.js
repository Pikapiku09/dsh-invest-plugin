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
export const SINGLE_STOCK_CAP_PCT = 20   // 普通单票权重上限，与现有纪律一致
export const VERY_OPTIMISTIC_CAP_PCT = 30 // 极乐观单票上限；全账户同时只能有一只超过 20%
export const LOT_SIZE = 100              // A 股整手
export const SNAPSHOT_MAX_AGE_MS = 15 * 60 * 1000   // 价格快照超过 15 分钟即不可执行
export const SNAPSHOT_MAX_FUTURE_MS = 60 * 1000     // 快照时间超前 60 秒即视为时钟/数据异常
// 研究价与执行价的相对偏差容忍度：与盘中盯盘 buildLiveSnapshot 的止损对照口径相同，
// 超过这个比例才提示「研究价与执行价差太多」，避免把正常波动渲染成冲突。
export const STOP_CONFLICT_PCT = 0.05

// ── 行动卡语义：区分「还没有买入计划」与「计划被真阻断」 ──
// 这四项只是研究信息缺口（可以补），所以允许把 action 改写成中性的「未形成买入计划」；
// 只要混入任何价格/资金/市场/仓位类阻断码，就仍是真阻断，不得洗白成「没计划」。
export const PLAN_GAP_BLOCKERS = new Set([
  'buy_zone_missing', 'trigger_missing', 'watch_until_missing', 'stop_missing',
])

// 阻断码 → 中文短句。前端红框只渲染这段文字，机器码只放 title 供排查。
export const BLOCKER_LABELS = {
  conclusion_missing: '没有研究结论，无可执行候选',
  price_untrusted: '没有可信现价',
  price_snapshot_stale: '价格快照已过期或时间不可解析',
  price_snapshot_future: '价格快照时间超前，疑似时钟异常',
  cash_missing: '缺少可用现金',
  cash_invalid: '可用现金为负数，账本不可信',
  total_asset_missing: '缺少账户总资产',
  total_asset_invalid: '账户总资产非正数',
  buy_zone_missing: '缺少买入区间',
  buy_zone_invalid: '买入区间含非正数',
  buy_zone_inverted: '买入区间上下沿倒挂',
  stop_missing: '缺少止损位',
  stop_invalid: '止损位非正数',
  stop_inverted: '止损位不低于现价（倒挂）',
  trigger_missing: '缺少触发条件',
  trigger_invalid: '触发条件无效（类型或区间）',
  watch_until_missing: '缺少计划有效期',
  watch_until_invalid: '计划有效期不是合法日历日',
  regime_defensive: '市场状态偏防御，禁止新增试仓',
  exposure_exhausted: '单票暴露已达 20% 上限',
  qty_below_lot: '可用资金不足 1 手',
}

// 看空立场：只用于「研究观点可见」，绝不据此生成卖出股数或当日卖单
export const BEARISH_STANCES = new Set(['减仓', '离场', '拒绝'])

// 计划缺口的展示名与固定顺序（与规格里的「买入区间/触发条件/有效期/止损位」一致）
const PLAN_GAP_NAMES = {
  buy_zone_missing: '买入区间',
  trigger_missing: '触发条件',
  watch_until_missing: '有效期',
  stop_missing: '止损位',
}
const PLAN_GAP_ORDER = ['buy_zone_missing', 'trigger_missing', 'watch_until_missing', 'stop_missing']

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

// 把阻断码分成「计划缺口」与「真阻断」两组；onlyPlanGap 只有在缺口非空且没有任何风险项时为真
export function classifyBlockers(blockers) {
  const plan = []
  const risk = []
  for (const b of Array.isArray(blockers) ? blockers : []) {
    if (PLAN_GAP_BLOCKERS.has(b)) plan.push(b)
    else risk.push(b)
  }
  return { plan, risk, onlyPlanGap: plan.length > 0 && risk.length === 0 }
}

// 每个阻断码一条中文短句；未知码保留 code 并退回通用文案，绝不把代号直接给用户看
export function blockerDetails(blockers) {
  const list = Array.isArray(blockers) ? blockers : []
  return list.map((code) => ({
    code,
    text: Object.prototype.hasOwnProperty.call(BLOCKER_LABELS, code)
      ? BLOCKER_LABELS[code]
      : '未识别的阻断项，请检查数据或规则',
    kind: PLAN_GAP_BLOCKERS.has(code) ? 'plan' : 'risk',
  }))
}

// 仅当阻断项全是买入计划缺口时返回 planGap；否则 null（真阻断绝不能伪装成「没计划」）。
// kind=incomplete：研究本来就想买（看多/观察，或结论已带买区/触发），只差字段；
// kind=none：研究立场不是新增仓位（持有/减仓/离场/拒绝/未明），压根没有买入计划。
export function planGapOf(blockers, conclusion) {
  const cls = classifyBlockers(blockers)
  if (!cls.onlyPlanGap) return null
  const c = conclusion && typeof conclusion === 'object' ? conclusion : {}
  const missing = PLAN_GAP_ORDER
    .filter((code) => cls.plan.includes(code))
    .map((code) => PLAN_GAP_NAMES[code])
  const stance = typeof c.stance === 'string' && c.stance.trim() ? c.stance.trim() : null
  const hasPlanField = [c.buy_low, c.buy_high, c.trigger]
    .some((v) => v !== null && v !== undefined && v !== '')
  if (stance === '看多' || stance === '观察' || hasPlanField) {
    // missing 为空只可能是未来新增了缺口码却忘了配展示名：保留可读文案而不是「缺少」两个字
    const missingText = missing.length ? missing.join('、') : '买入计划字段'
    return { kind: 'incomplete', missing, text: '买入计划待补：缺少' + missingText }
  }
  // 立场无效（未明）时优先显示原文，避免把复合写法又简化成「未明」
  const raw = typeof c.stance_raw === 'string' && c.stance_raw.trim() ? c.stance_raw.trim() : ''
  const label = (stance && stance !== '未明') ? stance : (raw || stance || '未明')
  return { kind: 'none', missing, text: '未形成买入计划：研究立场为「' + label + '」，没有新增仓位计划' }
}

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
  const code = String((src.item && src.item.code) || '').toUpperCase()
  // 极乐观 30% 只在全账户没有其他 >20% 持仓时可用（恰好 20% 不算占用，留浮点容差）
  const cappedElsewhere = (Array.isArray(account && account.holdings) ? account.holdings : [])
    .some((h) => h && String(h.code || '').toUpperCase() !== code
      && ((num(h.market_value) || 0) / total) * 100 > SINGLE_STOCK_CAP_PCT + 1e-6)
  const capPct = conclusion.position_tier === 'very_optimistic' && !cappedElsewhere
    ? VERY_OPTIMISTIC_CAP_PCT
    : SINGLE_STOCK_CAP_PCT
  const capAmount = round2(total * capPct / 100)
  const existing = code ? heldValueOf(account, code) : 0
  const room = round2(capAmount - existing)
  if (!(room > 0)) {
    out.action = '禁止执行'
    out.blockers.push('exposure_exhausted')
    out.reasons.push('单票暴露已达 ' + capPct + '% 上限，不可再加试仓')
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
  else if (budget === room && room < target) out.reasons.push('受单票 ' + capPct + '% 暴露上限约束')
  return out
}
