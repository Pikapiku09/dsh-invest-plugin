// 买卖现金结算与「观察标的已经没用」判定的纯函数测试（口径唯一来源在 src/lib/pure.js）
// 覆盖：① 清仓按用户成交价/现价/成本三档价格源退回现金；② 减仓只结算卖出的部分；
//      ③ 建仓/加仓按成本扣现金；④ 现金缺失或价格全缺时只告警不改账；
//      ⑤ syncAccountTotal 只在全部市值齐全时同步总资产；⑥ staleWatchReason 三类标记与阈值。
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const pure = require('../src/lib/pure.js')
const { settleHoldings, syncAccountTotal, recalcPositions, staleWatchReason } = pure

const pos = (code, shares, cost, current_price, name) => ({ code, name: name || code, shares, cost, current_price })
const totalAfter = (account, positions) => syncAccountTotal(account, recalcPositions(positions, account)).total_asset

test('清仓：优先用用户填的成交价，现金增加、成交明细带价格来源', () => {
  const before = [pos('002815.SZ', 1000, 18, 19, '崇达技术')]
  const r = settleHoldings(before, [], { cash: 82000, total_asset: 101000 }, { '002815.SZ': 19.5 })
  assert.equal(r.account.cash, 101500)
  assert.equal(r.account.available_cash, 101500)
  assert.equal(r.cashDelta, 19500)
  assert.deepEqual(r.settlements, [{ code: '002815.SZ', name: '崇达技术', side: 'sell', shares: 1000, price: 19.5, price_source: 'user', amount: 19500 }])
  assert.deepEqual(r.warnings, [])
})

test('清仓：没填成交价就用现价，清仓前后总资产不变', () => {
  const account = { cash: 82000, total_asset: 101000 }
  const before = [pos('002815.SZ', 1000, 18, 19)]
  const totalBefore = totalAfter(account, before)
  const r = settleHoldings(before, [], account, {})
  assert.equal(r.settlements[0].price_source, 'current')
  assert.equal(r.settlements[0].price, 19)
  assert.equal(r.account.cash, 101000)
  assert.equal(totalAfter(r.account, []), totalBefore, '按现价清仓后总资产应与清仓前相等')
})

test('清仓：现价也缺失时退成本价（保本），总资产仍与清仓前一致', () => {
  const account = { cash: 82000, total_asset: 100000 }
  const before = [pos('002815.SZ', 1000, 18, null)]
  const totalBefore = totalAfter(account, before)
  const r = settleHoldings(before, [], account, {})
  assert.equal(r.settlements[0].price_source, 'cost')
  assert.equal(r.settlements[0].price, 18)
  assert.equal(r.account.cash, 100000)
  assert.equal(totalAfter(r.account, []), totalBefore)
})

test('减仓：只结算卖出的那部分，剩余持仓不动', () => {
  const before = [pos('002815.SZ', 1000, 18, 19)]
  const after = [pos('002815.SZ', 400, 18, 19)]
  const r = settleHoldings(before, after, { cash: 82000 }, {})
  assert.equal(r.settlements.length, 1)
  assert.equal(r.settlements[0].shares, 600)
  assert.equal(r.settlements[0].amount, 11400)
  assert.equal(r.account.cash, 93400)
})

test('建仓与加仓：按成本价从现金里扣', () => {
  const build = settleHoldings([], [pos('002815.SZ', 500, 20, 21)], { cash: 82000 }, {})
  assert.equal(build.settlements[0].side, 'buy')
  assert.equal(build.settlements[0].price_source, 'cost')
  assert.equal(build.settlements[0].amount, -10000)
  assert.equal(build.account.cash, 72000)

  const add = settleHoldings([pos('002815.SZ', 500, 20, 21)], [pos('002815.SZ', 1000, 20, 21)], { cash: 72000 }, {})
  assert.equal(add.settlements[0].shares, 500)
  assert.equal(add.account.cash, 62000)
})

test('现金为空：不动账户，只给告警', () => {
  const r = settleHoldings([pos('002815.SZ', 1000, 18, 19)], [], { cash: null }, {})
  assert.equal(r.account.cash, null)
  assert.equal(r.cashDelta, null)
  assert.equal(r.settlements.length, 1, '明细仍要给出，方便人工补录')
  assert.ok(r.warnings.some((w) => w.includes('可用现金')))
})

test('价格全缺：不结算现金，只告警', () => {
  const r = settleHoldings([pos('002815.SZ', 1000, null, null)], [], { cash: 82000 }, {})
  assert.equal(r.settlements.length, 0)
  assert.equal(r.account.cash, 82000)
  assert.ok(r.warnings.some((w) => w.includes('现金未结算')))
})

test('股数没变的标的不会被结算', () => {
  const same = [pos('002815.SZ', 1000, 18, 19)]
  const r = settleHoldings(same, same, { cash: 82000 }, { '002815.SZ': 30 })
  assert.deepEqual(r.settlements, [])
  assert.equal(r.account.cash, 82000)
})

test('syncAccountTotal：市值齐全才同步，任一缺失则保留旧值', () => {
  assert.equal(syncAccountTotal({ cash: 100000, total_asset: 1 }, []).total_asset, 100000)
  assert.equal(syncAccountTotal({ cash: 100000, total_asset: 1 }, [{ market_value: 20000 }, { market_value: null }]).total_asset, 1)
  assert.equal(syncAccountTotal({ cash: null, total_asset: 1 }, []).total_asset, 1)
})

const watch = (over) => Object.assign({
  code: '603009.SH', state: '观察',
  watch: { buy_low: 45.5, buy_high: 47.5, watch_until: '2026-12-31', trigger: { type: 'price', text: '回踩买区' } },
  monitor: { current_price: 59.37, stale_days: 0 },
}, over || {})

test('staleWatchReason：现价高出买区上沿且连续满 5 个日检日才打 far', () => {
  const far = staleWatchReason(watch({ monitor: { current_price: 59.37, stale_days: 5 } }), { today: '2026-12-04' })
  assert.equal(far[0].kind, 'far')
  assert.equal(far[0].days, 5)
  assert.ok(far[0].dist_pct > 24 && far[0].dist_pct < 25, '59.37 相对 47.5 约 +24.99%')
  assert.equal(staleWatchReason(watch({ monitor: { current_price: 59.37, stale_days: 4 } }), { today: '2026-12-04' }), null)
})

test('staleWatchReason：阈值可配、观察期限过期、缺字段各自命中', () => {
  const tight = staleWatchReason(watch({ monitor: { current_price: 59.37, stale_days: 2 } }), { today: '2026-12-04', farPct: 20, farDays: 2 })
  assert.equal(tight[0].kind, 'far')
  const expired = staleWatchReason(watch({ watch: { buy_low: 45.5, buy_high: 47.5, watch_until: '2026-12-01', trigger: { type: 'price' } } }), { today: '2026-12-04' })
  assert.deepEqual(expired.map((r) => r.kind), ['expired'])
  const incomplete = staleWatchReason(watch({ watch: { buy_low: 45.5, buy_high: 47.5 } }), { today: '2026-12-04' })
  assert.deepEqual(incomplete.map((r) => r.kind), ['incomplete'])
})

test('staleWatchReason：非观察状态一律不打标', () => {
  assert.equal(staleWatchReason(watch({ state: '持有' }), { today: '2026-12-04' }), null)
  assert.equal(staleWatchReason(watch({ state: '已移除' }), { today: '2026-12-04' }), null)
  assert.equal(staleWatchReason(null, {}), null)
})

test('staleWatchReason：紧凑 today（20261204）不得把带横线的未到期期限判成过期', () => {
  const ok = staleWatchReason(watch(), { today: '20261204' })
  assert.equal(ok, null, 'watch_until=2026-12-31 未到期，且有 trigger → 不该有任何标记')
  const expired = staleWatchReason(watch({ watch: { buy_low: 45.5, buy_high: 47.5, watch_until: '2026-12-01', trigger: { type: 'price' } } }), { today: '20261204' })
  assert.deepEqual(expired.map((r) => r.kind), ['expired'])
  assert.equal(expired[0].watch_until, '2026-12-01')
})

test('staleWatchReason：期限写成「下周三」这类非法日期按待补录处理，不猜', () => {
  const r = staleWatchReason(watch({ watch: { buy_low: 45.5, buy_high: 47.5, watch_until: '下周三', trigger: { type: 'price' } } }), { today: '2026-12-04' })
  assert.deepEqual(r.map((x) => x.kind), ['incomplete'])
})
