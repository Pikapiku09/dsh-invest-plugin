// 跟踪复盘纯逻辑（v1.0.0）：把「选股结论 → 后续走势 → 止损止盈 → 实盘对照 → 下次参考」钉住
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildTrackingReview, evaluateSignal, regimeAt, trackingBarsFetchDue } from '../packages/dsh-invest/lib/tracking.js'

const pad2 = (n) => String(n).padStart(2, '0')
function bizDates(start, count) {
  const out = []
  let d = new Date(start + 'T00:00:00')
  while (out.length < count) {
    const wd = d.getDay()
    if (wd !== 0 && wd !== 6) out.push(`${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}`)
    d = new Date(d.getTime() + 86400000)
  }
  return out
}
const DATES = bizDates('2026-09-01', 40)
const isoOf = (ymd) => `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}T02:00:00.000Z`
const tsOfIdx = (i) => isoOf(DATES[i])

function flatRows(closes, highs = {}, lows = {}, opens = {}) {
  return DATES.slice(0, closes.length).map((d, i) => ({
    trade_date: d, open: opens[i] ?? closes[i], high: highs[i] ?? closes[i], low: lows[i] ?? closes[i], close: closes[i],
  }))
}
const idxCloses = DATES.map((_, i) => (i < 28 ? 3300 + i * 12 : 3640 - (i - 28) * 14))
const INDEX = flatRows(idxCloses)

test('市场状态：站上 20 日线且 20 日上涨为上行，跌破且下跌为下行', () => {
  assert.equal(regimeAt(INDEX, DATES[27]), '上行')
  assert.equal(regimeAt(INDEX, DATES[39]), '下行')
  assert.equal(regimeAt(INDEX.slice(0, 10), DATES[9]), null, '不足 20 日不给状态')
})

test('evaluateSignal：先触止损、被洗出、先到止盈、卖早、同日双触分开算', () => {
  // 基准日 = 结论日之后第一个交易日（DATES[3] 的结论 → DATES[4] 收盘 10）
  const base = Array(30).fill(10)
  base[8] = 10.6
  // 先止损：DATES[6] 最低 9.0 ≤ 止损 9.2；之后 DATES[8] 收盘 10.6 又站回买入价 → 被洗出
  const stopRows = flatRows(base, {}, { 6: 9.0 }, { 6: 9.6 })
  const stopSig = evaluateSignal({ ts: tsOfIdx(3), stance: '看多', stop: 9.2, target: 11 }, stopRows, INDEX)
  assert.equal(stopSig.status, 'ok')
  assert.equal(stopSig.firstHit, 'stop')
  assert.equal(stopSig.whipsaw, true)
  assert.equal(stopSig.daysToFirst, 2)
  // 先到止盈：DATES[6] 最高 11.2 ≥ 11；之后 DATES[8] 最高 12 → 卖早 9.09%
  const targetRows = flatRows(base, { 6: 11.2, 8: 12 })
  const t = evaluateSignal({ ts: tsOfIdx(3), stance: '看多', stop: 9.2, target: 11 }, targetRows, INDEX)
  assert.equal(t.firstHit, 'target')
  assert.equal(t.sellEarlyPct, 9.09)
  // 同日双触：不猜先后
  const bothRows = flatRows(base, { 6: 11.5 }, { 6: 9.0 })
  assert.equal(evaluateSignal({ ts: tsOfIdx(3), stance: '看多', stop: 9.2, target: 11 }, bothRows, INDEX).firstHit, 'sameDay')
  // 都没碰到
  assert.equal(evaluateSignal({ ts: tsOfIdx(3), stance: '看多', stop: 9.2, target: 11 }, flatRows(base), INDEX).firstHit, 'neither')
})

test('evaluateSignal：观察类只有触及买区才按买区上沿假设成交，未触及如实记 notTriggered', () => {
  const rows = flatRows(Array(30).fill(10.5), {}, { 7: 9.7 }, { 7: 10.2 })
  const obs = { ts: tsOfIdx(3), stance: '观察', stop: 9.0, target: 11.5, buy_low: 9.5, buy_high: 9.9 }
  const ev = evaluateSignal(obs, rows, INDEX)
  assert.equal(ev.status, 'ok')
  assert.equal(ev.entryKind, 'buyZone')
  assert.equal(ev.entryPrice, 9.9, '当日最低触及买区上沿，按上沿成交')
  const never = evaluateSignal(obs, flatRows(Array(30).fill(10.5)), INDEX)
  assert.equal(never.status, 'notTriggered')
  const pending = evaluateSignal({ ts: tsOfIdx(39), stance: '看多', stop: 9, target: 11 }, rows, INDEX)
  assert.equal(pending.status, 'pendingBase')
})

function makeReview(extra = {}) {
  // 600001：看多 10 → 止损 9.2 / 止盈 11；DATES[6] 最低 9.0 先止损，之后收盘 10.6 收回
  const closesA = Array(30).fill(10)
  closesA[8] = 10.6
  const rowsA = flatRows(closesA, {}, { 6: 9.0 }, { 6: 9.5 })
  // 600002：观察，买区 9.5–9.9，DATES[7] 最低 9.7 成交 9.9，DATES[10] 最高 11.8 到止盈 11.5
  const rowsB = flatRows(Array(30).fill(10.5), { 10: 11.8 }, { 7: 9.7 }, { 7: 10.2 })
  // 600004：已卖出（现价估算），后续价格可算
  const rowsD = flatRows(Array(30).fill(8.5))
  const conclusions = [
    { ts: tsOfIdx(3), code: '600001.SH', stance: '看多', stop: 9.2, target: 11, stage: '总判断师', action_note: '回踩买入' },
    { ts: tsOfIdx(3), code: '600002.SZ', stance: '观察', stop: 9.0, target: 11.5, buy_low: 9.5, buy_high: 9.9, stage: '选股分析师' },
    { ts: tsOfIdx(3), code: '600003.SH', stance: '看多', stop: 9.0, target: 12, stage: '总判断师' },
    { ts: tsOfIdx(3), code: '600009.SH', stance: '拒绝', stop: 9.0, target: 12, stage: '总判断师' },
    { ts: isoOf(DATES[8]), code: '600004.SH', stance: '观察', stop: 8.1, target: 9.6, stage: '股票深度分析师' },
    { ts: tsOfIdx(12), code: '600004.SH', stance: '减仓', stage: '股票深度分析师', action_note: '先走一半' },
  ]
  const auditRows = [
    { ts: tsOfIdx(5), action: 'confirm', source: 'screenshot', positions: [{ code: '600004.SH', shares: 2200, cost: 8.137, name: '卖出样例' }], diff: { added: [], removed: [] }, account: {} },
    { ts: tsOfIdx(10), action: 'watch-sync', watchAction: '清仓', positions: [], diff: { removed: ['600004.SH'], added: [] }, settlements: [{ code: '600004.SH', side: 'sell', shares: 2200, price: 8.69, price_source: 'current', amount: 19118 }], account: {} },
  ]
  return buildTrackingReview({
    conclusions,
    holdingsDoc: {
      positions: [
        { code: '600001.SH', name: '持仓样例', shares: 1000, cost: 10.5, current_price: 9.15, pnl_pct: -12.86, weight_pct: 55, market_value: 9150, source: 'screenshot' },
        { code: '588710.SH', name: '未覆盖ETF', shares: 26800, cost: 0.835, current_price: 0.843, pnl_pct: 0.96, weight_pct: 18, market_value: 22592 },
      ],
    },
    watchlist: { items: [{ code: '600001.SH', name: '持仓样例', state: '持有', position: { stop: 9.2, target: 11, shares: 1000, cost: 10.5 } }] },
    auditRows,
    names: {},
    dailyByCode: { '600001.SH': rowsA, '600002.SZ': rowsB, '600004.SH': rowsD, '000001.SH': INDEX },
    indexDaily: INDEX,
    now: isoOf(DATES[22]),
    ...extra,
  })
}

test('buildTrackingReview：跟踪池覆盖买入和没买的，缺行情如实标出、未覆盖 ETF 也有一席', () => {
  const out = makeReview()
  assert.equal(out.ok, true)
  assert.equal(out.pool.total, 6, '所有出现过的代码 + 持仓里没有结论的 ETF')
  const a = out.pool.items.find((x) => x.code === '600001.SH')
  assert.equal(a.held, true)
  assert.equal(a.status, '持有中')
  assert.equal(a.path.firstHit, 'stop')
  const b = out.pool.items.find((x) => x.code === '600002.SZ')
  assert.equal(b.bought, false)
  assert.equal(b.path.entryKind, 'buyZone')
  assert.equal(b.path.firstHit, 'target')
  const c = out.pool.items.find((x) => x.code === '600003.SH')
  assert.equal(c.status, '缺行情')
  const etf = out.pool.items.find((x) => x.code === '588710.SH')
  assert.equal(etf.coverage, 'uncovered')
  assert.equal(etf.status, '持有中')
  const sold = out.pool.items.find((x) => x.code === '600004.SH')
  assert.equal(sold.status, '已卖出')
  assert.equal(sold.bought, true)
})

test('buildTrackingReview：退出复盘把先触止损/先到止盈/被洗出/卖早算清，并给出规则对比', () => {
  const out = makeReview()
  const ex = out.exitReview
  assert.ok(ex.evaluated >= 2)
  assert.ok(ex.levelEvaluated >= 2)
  const stopA = ex.outcome.firstStop >= 1
  const targetB = ex.outcome.firstTarget >= 1
  assert.ok(stopA && targetB, '合成数据里应有一条先止损、一条先到止盈')
  assert.ok(ex.outcome.whipsaw >= 1)
  assert.ok(ex.byRegime.length === 3)
  const keys = ex.rules.map((r) => r.key)
  for (const k of ['fixed5', 'fixed8', 'fixed10', 'ma10', 'ma20', 'target', 'time5', 'time10', 'time20']) assert.ok(keys.includes(k), '缺规则 ' + k)
  const targetRule = ex.rules.find((r) => r.key === 'target')
  assert.ok(targetRule.overall.winRate > 0)
  assert.ok(ex.evidence.some((x) => /仅作记录/.test(x)), '样本不足 30 条必须有提示')
})

test('buildTrackingReview：我的实盘——跌破止损线、权重超限、未设止损、AI 未覆盖都给反馈', () => {
  const out = makeReview()
  const pos = out.real.positions.find((p) => p.code === '600001.SH')
  assert.equal(pos.stop, 9.2)
  assert.equal(pos.stopSource, '标的档案')
  assert.equal(pos.stopDistancePct, -0.5)
  assert.ok(pos.flags.some((f) => f.tone === 'bad' && /跌破止损线/.test(f.text)))
  assert.ok(pos.flags.some((f) => /超过 30% 上限/.test(f.text)), '单票 55% 超过极乐观 30% 上限要预警')
  const etf = out.real.positions.find((p) => p.code === '588710.SH')
  assert.equal(etf.stop, null)
  assert.ok(etf.flags.some((f) => /未设止损位/.test(f.text)))
  assert.ok(etf.flags.some((f) => /从未覆盖/.test(f.text)))
})

test('buildTrackingReview：账本卖出按现价标估算、已实现盈亏用卖出前成本、只用卖出时刻之前的 AI 结论', () => {
  const out = makeReview()
  assert.equal(out.real.sells.length, 1)
  const s = out.real.sells[0]
  assert.equal(s.estimated, true)
  assert.equal(s.priceSource, 'current')
  assert.equal(s.realized, 1216.6)
  assert.equal(s.aiStance, '观察', '卖出时刻之后才出的减仓不能算到当时')
  assert.equal(s.afterAvailable, true)
  assert.ok(s.afterPct < 0)
  assert.equal(out.real.totals.userPriceCount, 0)
  assert.equal(out.real.totals.estimatedCount, 1)
  assert.equal(out.real.removals.length, 1)
})

test('buildTrackingReview：下次参考计划只给仍在跟踪的票，并说明样本依据', () => {
  const out = makeReview()
  const planCodes = out.plans.map((p) => p.code)
  assert.ok(planCodes.includes('600001.SH'))
  assert.ok(planCodes.includes('600002.SZ'))
  assert.ok(!planCodes.includes('600009.SH'), '拒绝类不生成参考计划')
  const plan = out.plans.find((p) => p.code === '600001.SH')
  assert.equal(plan.stop, 9.2)
  assert.equal(plan.horizonDays, 20)
  assert.ok(plan.basis.length > 0)
  assert.ok(out.noteDraft.body.includes('市场'))
  assert.ok(out.noteDraft.body.includes('跟踪池'))
})

test('trackingBarsFetchDue：强制刷新一律外呼；缓存落后最新交易日要补拉；盘中刚补拉的 5 分钟内复用', () => {
  const now = 1_000_000_000
  assert.equal(trackingBarsFetchDue({ fresh: true, ownMtime: now - 1000, cachedLastYmd: '20261216', latestYmd: '20261216', nowMs: now }), true)
  assert.equal(trackingBarsFetchDue({ ownMtime: now - 6 * 60 * 1000, cachedLastYmd: '20261124', latestYmd: '20261216', nowMs: now }), true, '停在 11-24 的 pack 缓存必须补拉')
  assert.equal(trackingBarsFetchDue({ ownMtime: now - 6 * 60 * 1000, cachedLastYmd: '20261216', latestYmd: '20261216', nowMs: now }), false, '缓存已到最新交易日不重复外呼')
  assert.equal(trackingBarsFetchDue({ ownMtime: now - 1000, cachedLastYmd: '20261215', latestYmd: '20261216', nowMs: now }), false, '盘中刚补拉过的自有缓存 5 分钟内复用')
  assert.equal(trackingBarsFetchDue({ ownMtime: 0, cachedLastYmd: '', latestYmd: '20261216', nowMs: now }), true, '没有任何缓存时尝试补拉')
})

test('buildTrackingReview：现价优先实时行情，持仓盈亏、卖出后走势同步用实时价；缺实时行情退回日线收盘', () => {
  const quotes = {
    '600001.SH': { price: 12.5, date: '20261218', time: '14:35' },
    '600004.SH': { price: 8.9, date: '20261218', time: '14:35' },
    '588710.SH': { price: 0.9, date: '20261218', time: '14:35' },
  }
  const out = makeReview({ quotes })
  const a = out.pool.items.find((x) => x.code === '600001.SH')
  assert.equal(a.price.last, 12.5)
  assert.equal(a.price.lastDate, '2026-12-18')
  assert.equal(a.price.lastTime, '14:35')
  assert.equal(a.price.priceSource, '实时行情')
  assert.equal(a.price.retSinceFirstPct, 25, '入选以来按实时价 12.5 对首个收盘 10 计算')
  assert.equal(a.price.maxHighPct, 6)
  assert.equal(a.price.minLowPct, -10)
  const b = out.pool.items.find((x) => x.code === '600002.SZ')
  assert.equal(b.price.last, 10.5, '没有实时行情退回日线收盘')
  assert.equal(b.price.priceSource, '日线收盘')
  const etfPool = out.pool.items.find((x) => x.code === '588710.SH')
  assert.equal(etfPool.price.last, 0.9, '未覆盖 ETF 同样用实时价')
  const pos = out.real.positions.find((x) => x.code === '600001.SH')
  assert.equal(pos.price, 12.5)
  assert.equal(pos.priceSource, '实时行情 14:35')
  assert.equal(pos.pnlPct, 19.05, '实时价 12.5 对账本成本 10.5')
  assert.ok(!pos.flags.some((f) => /跌破止损线/.test(f.text)), '实时价站回止损线之上后不再报跌破')
  const etf = out.real.positions.find((x) => x.code === '588710.SH')
  assert.equal(etf.price, 0.9)
  assert.equal(etf.pnlPct, 7.78)
  const s = out.real.sells[0]
  assert.equal(s.afterAvailable, true)
  assert.equal(s.afterDate, '2026-12-18')
  assert.equal(s.afterPct, 2.42, '卖出后走势用实时价 8.9 对卖出估算价 8.69')
  assert.equal(out.real.removals[0].afterPct, 2.42)
})
