// 观察类机会成本（P2 / 规格 10.1、15.7）
//
// 这份统计会被拿去决定「要不要放宽买区/纪律」。口径错一条，结论就会把「错过上涨」
// 放大成「规则太保守」——所以逐条钉死：只有结论后真实触及确认区才假设成交、
// 成交价含滑点且收益扣费、未到期/行情不足/一字板不得混称无成交、上涨下跌一起进分母。
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  computeOpportunityCost, SLIPPAGE_PCT, COMMISSION_PCT, STAMP_DUTY_PCT, EXIT_WINDOWS,
  PILOT_PCT, LOT_SIZE,
} from '../packages/dsh-invest/lib/opportunity.js'
import * as decision from '../packages/dsh-invest/lib/decision.js'

const NOW = '2026-12-10T15:00:00.000+08:00'

const tradingDates = (start, n) => {
  const out = []
  let t = Date.parse(start + 'T00:00:00Z')
  while (out.length < n) {
    const d = new Date(t)
    const wd = d.getUTCDay()
    if (wd !== 0 && wd !== 6) out.push(d.toISOString().slice(0, 10))
    t += 86400000
  }
  return out
}
const DATES = tradingDates('2026-11-02', 26)
const ymd = (d) => d.replace(/-/g, '')
const bar = (d, o, h, l, c) => ({ trade_date: ymd(d), open: o, high: h, low: l, close: c })
const flatRange = (dates, n) => dates.slice(0, n).map((d, i) => bar(d, 12 + 0.01 * i, 12.2 + 0.01 * i, 11.6 + 0.01 * i, 12 + 0.01 * i))

// 主样本：11-02 结论日当天就在买区（不得触发），11-03 才是首个触及日；此后单边上涨，
// 5 日退出价 11.0、20 日退出价 12.5，方便手算。
const risingBars = DATES.map((d, i) => {
  const close = 10.4 + 0.1 * i
  return bar(d, close, close + 0.2, close - 0.2, close)
})
const risingIndex = DATES.map((d, i) => bar(d, 3000, 3010, 2990, 3000 + 5 * i))

const conclusion = (over = {}) => Object.assign({
  code: '002050.SZ', name: '三花智控', stance: '观察',
  created_at: '2026-11-02T09:00:00.000+08:00',
  stop: 9.5, watch_until: '2026-11-30',
  trigger: { kind: 'zone', low: 10, high: 10.5, reference: null },
}, over)

const run = (conclusions, over = {}) => computeOpportunityCost(Object.assign({
  conclusions,
  dailyByCode: { '002050.SZ': risingBars },
  indexDaily: risingIndex,
  now: NOW,
  totalAsset: 100000,
}, over))

test('常量取自 decision.js，费用与窗口显式导出', () => {
  assert.equal(PILOT_PCT, decision.PILOT_PCT)
  assert.equal(LOT_SIZE, decision.LOT_SIZE)
  assert.equal(PILOT_PCT, 0.05)
  assert.deepEqual(EXIT_WINDOWS, [5, 20])
  assert.ok(SLIPPAGE_PCT > 0 && COMMISSION_PCT > 0 && STAMP_DUTY_PCT > 0)
})

test('盈利样本：结论日当天不触发，次日触及后按买区上沿含滑点成交，5/20 日收益与超额', () => {
  const { samples, summary } = run([conclusion()])
  const s = samples[0]
  assert.equal(s.status, '已评估')
  assert.equal(s.triggered, true)
  assert.equal(s.triggerDate, '2026-11-03', '结论日 11-02 收在买区内也不得触发')
  assert.ok(Math.abs(s.entry - 10.5 * (1 + SLIPPAGE_PCT)) < 1e-9, 'entry=' + s.entry)
  assert.equal(s.qty, 400)
  assert.equal(s.qty % LOT_SIZE, 0)
  assert.ok(s.qty * s.entry <= 100000 * PILOT_PCT + 1e-6)

  const net5 = 11.0 * (1 - SLIPPAGE_PCT - COMMISSION_PCT - STAMP_DUTY_PCT) / (s.entry * (1 + COMMISSION_PCT)) - 1
  assert.ok(Math.abs(s.ret5 - net5) < 1e-9, 'ret5=' + s.ret5)
  assert.ok(s.ret20 > s.ret5)
  assert.ok(Math.abs(s.excess5 - (s.ret5 - (3030 / 3005 - 1))) < 1e-9)
  assert.ok(s.mae < 0 && s.mae > -0.03, 'MAE 用盘中最低价，从实际 entry 起算：' + s.mae)
  assert.equal(s.peakDrawdown, 0, '单边上涨按收盘算的峰值回撤为 0')
  assert.equal(s.stopped, false)
  assert.equal(summary.filled, 1)
  assert.equal(summary.executionRate, 1)
})

test('亏损样本：MAE 用盘中低点、peakDrawdown 用收盘，两者不混称且都未漏止损', () => {
  const dates = tradingDates('2026-11-02', 12)
  const bars = dates.map((d, i) => {
    const c = i === 0 ? 10.4 : (i === 1 ? 10.5 : 10.5 - 0.15 * (i - 1))
    return bar(d, c, c + 0.1, i === 3 ? 9.0 : c - 0.1, c)
  })
  const { samples } = run([conclusion()], { dailyByCode: { '002050.SZ': bars } })
  const s = samples[0]
  assert.equal(s.status, '已评估')
  assert.ok(s.ret5 < 0, 'ret5=' + s.ret5)
  assert.ok(s.peakDrawdown < 0, 'peakDrawdown=' + s.peakDrawdown)
  assert.ok(s.mae < s.peakDrawdown, 'MAE 应比收盘回撤更深：mae=' + s.mae + ' peak=' + s.peakDrawdown)
  assert.equal(s.stopped, true, '区间 low 跌破止损 9.5')
  assert.equal(s.ret20, null)
  assert.match(s.reason, /20 日/)
})

test('未触发：窗口已过且行情覆盖到窗口末端 → 无成交，不给价格与收益', () => {
  const bars = flatRange(DATES, 21) // 11-02 ~ 11-30，全程在买区上方
  const { samples, summary } = run([conclusion()], { dailyByCode: { '002050.SZ': bars } })
  const s = samples[0]
  assert.equal(s.status, '未触发')
  assert.equal(s.triggered, false)
  assert.equal(s.entry, null)
  assert.equal(s.ret5, null)
  assert.equal(summary.notTriggered, 1)
  assert.equal(summary.filled, 0)
})

test('未到期：仍在有效期内且未触发 → 未到期，不计入收益', () => {
  const bars = flatRange(DATES, 10)
  const { samples, summary } = run([conclusion()], {
    dailyByCode: { '002050.SZ': bars }, now: '2026-11-20T15:00:00.000+08:00',
  })
  const s = samples[0]
  assert.equal(s.status, '未到期')
  assert.equal(summary.notDue, 1)
  assert.equal(summary.avgRet5, null, '没有已评估样本时均值必须是 null 而不是 0')
})

test('行情不足：窗口已过但个股 K 线没覆盖到窗口末端 → 不可评估，不冒充「未触发」', () => {
  const bars = flatRange(DATES, 7) // 只到 11-10
  const { samples } = run([conclusion()], { dailyByCode: { '002050.SZ': bars } })
  assert.equal(samples[0].status, '不可评估')
  assert.equal(samples[0].reason, 'bars_incomplete')
})

test('周末不误判：watch_until 是周日时，用指数交易日历的最后交易日判定行情是否覆盖', () => {
  const bars = DATES.slice(0, 20).map((d, i) => bar(d, 12 + 0.01 * i, 12.2 + 0.01 * i, 11.6 + 0.01 * i, 12 + 0.01 * i)) // 到 11-27
  const { samples } = run([conclusion({ watch_until: '2026-11-29' })], { dailyByCode: { '002050.SZ': bars } })
  assert.equal(samples[0].status, '未触发', '11-29 是周日，最后交易日 11-27 已被覆盖，不得判行情不足')
})

test('已成交待收益：触发后 5 日窗口还没到 → 独立状态，不算未触发也不算未成交', () => {
  const bars = risingBars.slice(0, 4) // 触发 11-03，最后 K 线 11-05
  const { samples, summary } = run([conclusion()], {
    dailyByCode: { '002050.SZ': bars }, now: '2026-11-05T15:00:00.000+08:00',
  })
  const s = samples[0]
  assert.equal(s.status, '已成交待收益')
  assert.equal(s.triggered, true, '已假设成交，triggered 必须为 true')
  assert.equal(s.ret5, null)
  assert.equal(summary.filled, 1, '已成交待收益也计入成交数')
  assert.equal(summary.byStatus['已成交待收益'], 1)
})

test('立场为空：不可评估，禁止默认成观察', () => {
  const { samples } = run([conclusion({ stance: null })])
  assert.equal(samples[0].status, '不可评估')
  assert.equal(samples[0].reason, 'stance_missing')
  assert.equal(samples[0].stance, null)
})

test('trigger 是唯一买区来源：不再回退 buy_low/buy_high，缺失或倒挂一律不可评估', () => {
  const noTrigger = conclusion({ trigger: null, buy_low: 10, buy_high: 10.5 })
  assert.equal(run([noTrigger]).samples[0].status, '不可评估')
  assert.equal(run([noTrigger]).samples[0].reason, 'trigger_missing')

  const inverted = conclusion({ trigger: { kind: 'zone', low: 10.5, high: 10 } })
  assert.equal(run([inverted]).samples[0].reason, 'trigger_invalid')
})

test('一字涨停不可买：主板 10% 与创业板 20% 分别按板块阈值判定', () => {
  const dates = tradingDates('2026-11-02', 8)
  const prev = dates.map((d, i) => bar(d, 9.5, 9.6, 9.4, 9.5))
  // 主板 10%：9.5→10.45 一字，落在买区内，但买不进
  const mainBars = prev.slice(0, 2).concat([bar(dates[2], 10.45, 10.45, 10.45, 10.45)])
  const main = run([conclusion()], { dailyByCode: { '002050.SZ': mainBars } }).samples[0]
  assert.equal(main.status, '不可成交')
  assert.equal(main.reason, 'limit_up_one_word')
  assert.equal(main.triggered, false, '一字涨停不能假设成交')

  // 创业板 20%：9.5→10.6 一字不是涨停（10% 判会误报），只能标为无成交区间
  const gem = run([conclusion({ code: '300300.SZ', trigger: { kind: 'zone', low: 10, high: 11 } })], {
    dailyByCode: { '300300.SZ': prev.slice(0, 2).concat([bar(dates[2], 10.6, 10.6, 10.6, 10.6)]) },
  }).samples[0]
  assert.equal(gem.status, '不可成交')
  assert.equal(gem.reason, 'no_trade_range', '创业板 10.6 未触 20% 涨停，不能误报 limit_up')
})

test('预算不足 1 手：单列资金受限，不伪造数量，也不计入买入失败/执行率分母', () => {
  const { samples, summary } = run([conclusion()], { totalAsset: 10000 })
  const s = samples[0]
  assert.equal(s.status, '不可成交')
  assert.equal(s.reason, 'budget_below_lot')
  assert.equal(s.capitalBlocked, true)
  assert.equal(s.entry, null)
  assert.equal(s.qty, null)
  assert.equal(summary.capitalBlocked, 1)
  assert.equal(summary.unfillable, 0, '资金不足不是「市场买不进」')
  assert.equal(summary.executionRate, null, '资金受限样本不进执行率分母')
})

test('S4：资金受限与买不进分开，执行率分母同时排除资金受限样本', () => {
  const highBars = DATES.map((d) => bar(d, 100, 100.2, 99.8, 100))
  const conclusions = [conclusion(), conclusion({ code: '600002.SH', trigger: { kind: 'zone', low: 100, high: 100.5 } })]
  const { summary } = run(conclusions, {
    dailyByCode: { '002050.SZ': risingBars, '600002.SH': highBars },
    totalAsset: 30000,
  })
  assert.equal(summary.capitalBlocked, 1)
  assert.equal(summary.unfillable, 0)
  assert.equal(summary.filled, 1)
  assert.equal(summary.executionRate, 1, '分母 = 2 − 1 资金受限')
})

test('S1：20 日退出日停牌时，MAE/回撤按 20 日日期覆盖，不能止步于 5 日', () => {
  const bars = DATES.map((d, i) => {
    if (i === 21) return null // 20 日退出日停牌
    const close = 10.4 + 0.1 * i
    return bar(d, close, close + 0.2, i === 10 ? 8.0 : close - 0.2, close)
  }).filter(Boolean)
  const { samples } = run([conclusion()], { dailyByCode: { '002050.SZ': bars } })
  const s = samples[0]
  assert.equal(s.triggered, true)
  assert.equal(s.holdingBlocked, true, '20 日退出日停牌')
  assert.equal(s.returnBasis20, 'mark_to_market_suspended')
  assert.ok(s.mae < -0.2, '20 日区间内的深低点必须计入 MAE：' + s.mae)
})

test('S2：指数日历存在但陈旧，不得自证未触发，判 index_calendar_stale', () => {
  const bars = flatRange(DATES, 21) // 个股行情到 11-30
  const staleIndex = risingIndex.slice(0, 15) // 指数只到 11-20
  const { samples } = run([conclusion()], { dailyByCode: { '002050.SZ': bars }, indexDaily: staleIndex })
  assert.equal(samples[0].status, '不可评估')
  assert.equal(samples[0].reason, 'index_calendar_stale')
})

test('S3：holdingBlocked 不重复计 exitBlocked', () => {
  const dates = tradingDates('2026-11-02', 10)
  const bars = dates.map((d, i) => bar(d, 10.4 + 0.1 * i, 10.6 + 0.1 * i, 10.2 + 0.1 * i, 10.4 + 0.1 * i))
    .filter((b) => b.trade_date !== ymd(dates[6]))
  const { samples, summary } = run([conclusion()], { dailyByCode: { '002050.SZ': bars } })
  assert.equal(samples[0].holdingBlocked, true)
  assert.equal(samples[0].exitBlocked, true)
  assert.equal(summary.holdingBlocked, 1)
  assert.equal(summary.exitBlocked, 0, '停牌只计 holdingBlocked，不重复计 exitBlocked')
})

test('一字跌停不可卖：买入仍算成交，退出按收盘净清算估值保留最差样本', () => {
  const dates = tradingDates('2026-11-02', 10)
  const bars = dates.map((d, i) => {
    const c = i === 0 ? 9.7 : (i === 1 ? 10.5 : (i <= 5 ? 10.5 - 0.2 * (i - 1) : 8.73))
    if (i === 6) return bar(d, 8.73, 8.73, 8.73, 8.73) // 5 日退出日：一字跌停
    return bar(d, c, c + 0.1, c - 0.1, c)
  })
  const { samples, summary } = run([conclusion()], { dailyByCode: { '002050.SZ': bars } })
  const s = samples[0]
  assert.equal(s.triggered, true, '买入发生在触发日，之后的跌停不影响成交事实')
  assert.equal(s.status, '已评估')
  assert.equal(s.exitBlocked, true)
  assert.equal(s.holdingBlocked, false, '跌停日有成交价，不是停牌')
  assert.equal(s.returnBasis, 'mark_to_market_exit_blocked', '收益按收盘估值，非实际成交')
  assert.ok(s.ret5 !== null, '不能因卖不出就丢掉样本')
  assert.match(s.reason, /估值/)
  assert.equal(summary.unfillable, 0, '卖出受阻不得计入买入失败')
  assert.equal(summary.exitBlocked, 1)
  assert.equal(summary.holdingBlocked, 0)
})

test('R1：缺指数日历且需要证明覆盖时判 index_calendar_missing，不用个股 K 线自证', () => {
  const bars = flatRange(DATES, 21)
  const { samples } = run([conclusion()], { dailyByCode: { '002050.SZ': bars }, indexDaily: [] })
  assert.equal(samples[0].status, '不可评估')
  assert.equal(samples[0].reason, 'index_calendar_missing')
})

test('执行率分母排除未到期样本：未触发/不可评估之外才算过题', () => {
  const flatBars = flatRange(DATES, 10)
  const conclusions = [
    conclusion(),                                   // 成交
    conclusion({ code: '600003.SH' }),              // 未到期
    conclusion({ code: '600004.SH' }),              // 无行情 → 不可评估
  ]
  const { summary } = run(conclusions, {
    dailyByCode: { '002050.SZ': risingBars, '600003.SH': flatBars },
    now: '2026-11-20T15:00:00.000+08:00',
  })
  assert.equal(summary.notDue, 1)
  assert.equal(summary.unevaluable, 1)
  assert.equal(summary.filled, 1)
  assert.equal(summary.executionRate, 1, '分母 = 3 − 1 未到期 − 1 不可评估 = 1')
})

test('首触日一字涨停买不进：继续在有效期内找首个可成交日，触发日与成交日分开', () => {
  const dates = tradingDates('2026-11-02', 8)
  const prev = dates.map((d) => bar(d, 9.5, 9.6, 9.4, 9.5))
  const bars = prev.slice(0, 2).concat([
    bar(dates[2], 10.45, 10.45, 10.45, 10.45), // 首触：一字涨停，买不进
    bar(dates[3], 10.2, 10.4, 10.1, 10.3),     // 次日可成交
    bar(dates[4], 10.3, 10.4, 10.2, 10.3),
  ])
  const s = run([conclusion()], { dailyByCode: { '002050.SZ': bars }, now: '2026-11-06T15:00:00.000+08:00' }).samples[0]
  assert.equal(s.triggered, true, '次日买到即算成交')
  assert.equal(s.triggerDate, '2026-11-04')
  assert.equal(s.entryDate, '2026-11-05')
  assert.equal(s.status, '已成交待收益')
})

test('板块 20/30% 优先于 ST 5%：创业板 ST 按 20% 判，不误报一字涨停', () => {
  const dates = tradingDates('2026-11-02', 8)
  const prev = dates.map((d) => bar(d, 9.5, 9.6, 9.4, 9.5))
  const bars = prev.slice(0, 2).concat([bar(dates[2], 10.6, 10.6, 10.6, 10.6)])
  const s = run([conclusion({ code: '300300.SZ', name: '*ST测试', trigger: { kind: 'zone', low: 10, high: 11 } })], {
    dailyByCode: { '300300.SZ': bars },
  }).samples[0]
  assert.equal(s.status, '不可成交')
  assert.equal(s.reason, 'no_trade_range', '20% 板 10.6 未涨停，不能被 ST 5% 规则误判')
})

test('已成交待收益也计算 MAE 与止损命中，不得提前返回丢指标', () => {
  const dates = tradingDates('2026-11-02', 5)
  const bars = [
    bar(dates[0], 10.4, 10.5, 10.3, 10.4),
    bar(dates[1], 10.5, 10.6, 9.0, 10.4),   // 触发日盘中跌破止损 9.5
    bar(dates[2], 10.4, 10.5, 10.3, 10.4),
  ]
  const s = run([conclusion()], { dailyByCode: { '002050.SZ': bars }, now: '2026-11-05T15:00:00.000+08:00' }).samples[0]
  assert.equal(s.status, '已成交待收益')
  assert.ok(s.mae !== null && s.mae < -0.1, 'mae=' + s.mae)
  assert.equal(s.stopped, true)
  assert.ok(s.peakDrawdown !== null)
})

test('退出日缺 bar 且日历证明停牌：holdingBlocked 按最近收盘估值，不判 bars_incomplete', () => {
  const dates = tradingDates('2026-11-02', 10)
  const bars = dates.map((d, i) => bar(d, 10.4 + 0.1 * i, 10.6 + 0.1 * i, 10.2 + 0.1 * i, 10.4 + 0.1 * i))
    .filter((b) => b.trade_date !== ymd(dates[6])) // 5 日退出日停牌
  const s = run([conclusion()], { dailyByCode: { '002050.SZ': bars } }).samples[0]
  assert.equal(s.triggered, true)
  assert.equal(s.status, '已评估')
  assert.equal(s.holdingBlocked, true)
  assert.equal(s.exitBlocked, true)
  assert.equal(s.returnBasis, 'mark_to_market_suspended')
  assert.ok(s.ret5 !== null)
})

test('摘要口径：净机会成本明确标注为相对上证 excess 且已扣费', () => {
  const { summary } = run([conclusion({ stance: '拒绝' })])
  assert.equal(summary.abandoned.basis, 'excess_vs_sse_net_of_costs')
  assert.equal(summary.opportunityCostBasis, 'excess_vs_sse_net_of_costs')
})

test('执行率：分母只用可评估样本，另保留全样本率', () => {
  const conclusions = [
    conclusion(),
    conclusion({ code: '600001.SH', stance: '拒绝' }),
    conclusion({ code: '600003.SH' }),
    conclusion({ code: '600004.SH' }),
  ]
  const lossBars = tradingDates('2026-11-02', 12).map((d, i) => {
    const c = i === 0 ? 10.4 : (i === 1 ? 10.5 : 10.5 - 0.15 * (i - 1))
    return bar(d, c, c + 0.1, c - 0.1, c)
  })
  const flatBars = flatRange(DATES, 21)
  const { summary } = run(conclusions, {
    dailyByCode: { '002050.SZ': risingBars, '600001.SH': lossBars, '600003.SH': flatBars },
  })
  // 600004 无行情 → 不可评估；其余 3 条可评估，成交 2 条
  assert.equal(summary.total, 4)
  assert.equal(summary.evaluable, 3)
  assert.equal(summary.filled, 2)
  assert.ok(Math.abs(summary.executionRate - 2 / 3) < 1e-6, 'executionRate=' + summary.executionRate)
  assert.equal(summary.executionRateAll, 0.5)
  assert.equal(summary.unevaluable, 1)
})

test('放弃净机会成本：missedGain5 − avoidedLoss5 并保留两项原始合计', () => {
  const lossBars = tradingDates('2026-11-02', 12).map((d, i) => {
    const c = i === 0 ? 10.4 : (i === 1 ? 10.5 : 10.5 - 0.15 * (i - 1))
    return bar(d, c, c + 0.1, c - 0.1, c)
  })
  const conclusions = [
    conclusion({ code: '600001.SH', stance: '拒绝' }),
    conclusion({ code: '600002.SH', stance: '拒绝' }),
  ]
  const { samples, summary } = run(conclusions, { dailyByCode: { '600001.SH': risingBars, '600002.SH': lossBars } })
  const up = samples[0].excess5
  const down = samples[1].excess5
  assert.ok(up > 0 && down < 0)
  assert.equal(summary.abandoned.count, 2)
  assert.equal(summary.abandoned.measured, 2)
  assert.ok(Math.abs(summary.abandoned.missedGain5 - up) < 1e-6)
  assert.ok(Math.abs(summary.abandoned.avoidedLoss5 - (-down)) < 1e-6)
  assert.ok(Math.abs(summary.abandoned.netOpportunityCost5 - (up + down)) < 1e-6, '净机会成本 = 错过收益 − 避开的亏损')
})

test('输入契约：归一后「拒绝」即放弃；迁移期原文「放弃」仍按放弃统计，其它立场不乱入', () => {
  const rejected = run([conclusion({ code: '600001.SH', stance: '拒绝' })], { dailyByCode: { '600001.SH': risingBars } })
  const legacy = run([conclusion({ code: '600001.SH', stance: '放弃' })], { dailyByCode: { '600001.SH': risingBars } })
  assert.equal(rejected.summary.abandoned.count, 1)
  assert.equal(legacy.summary.abandoned.count, 1)
  const held = run([conclusion({ stance: '持有' })])
  assert.equal(held.summary.abandoned.count, 0)
  assert.equal(held.samples[0].status, '已评估', '合法立场照常推演，只是不计入放弃')
})

test('基准缺失：个股收益照算，超额为 null 并说明原因', () => {
  const { samples } = run([conclusion()], { indexDaily: [] })
  const s = samples[0]
  assert.equal(s.status, '已评估')
  assert.ok(s.ret5 !== null)
  assert.equal(s.excess5, null)
  assert.match(s.reason, /基准/)
})

test('输入兜底：空/坏输入返回空样本与零计数，不抛', () => {
  for (const bad of [undefined, {}, { conclusions: 'x' }, { conclusions: [null, 3] }]) {
    const r = computeOpportunityCost(bad)
    assert.equal(r.samples.length, 0)
    assert.equal(r.summary.total, 0)
    assert.equal(r.summary.executionRate, null)
    assert.equal(r.summary.executionRateAll, null)
    assert.equal(r.summary.avgRet5, null)
  }
})

test('重复访问不受输入污染：同一输入两次结果一致', () => {
  assert.deepEqual(run([conclusion()]), run([conclusion()]))
})
