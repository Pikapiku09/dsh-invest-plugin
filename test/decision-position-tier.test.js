// 单票仓位分档（normal 20% / very_optimistic 30% 且全账户同时仅一只）
//
// 规则：普通单票上限 20%；仅当结论 position_tier='very_optimistic' 且账本里
// 除本票外没有其他持仓权重 >20% 时，本票上限才放宽到 30%。其他票仍各守 20%。
import test from 'node:test'
import assert from 'node:assert/strict'

import { evaluateAction, SINGLE_STOCK_CAP_PCT, VERY_OPTIMISTIC_CAP_PCT } from '../packages/dsh-invest/lib/decision.js'

const NOW = '2026-12-01T10:00:00.000+08:00'
const ITEM = '002050.SZ'

// 基准：总资产 10 万、现金 5 万、现价 10 在买区 9.5~10.5，触发已发生、人工检查已确认。
// 5% 试仓目标 = 5000；单票上限 20% = 20000，30% = 30000。
const base = (over = {}) => Object.assign({
  item: { code: ITEM, name: '三花智控' },
  conclusion: {
    stance: '看多', target: 13, stop: 9, buy_low: 9.5, buy_high: 10.5,
    watch_until: '2026-12-05',
    trigger: { kind: 'zone', low: 9.5, high: 10.5, reference: null },
    position_tier: 'normal',
  },
  account: { total_asset: 100000, cash: 50000, holdings: [] },
  now: NOW,
  quote: { price: 10, at: '2026-12-01T09:50:00.000+08:00' },
  triggered: { matched: true, signature: 'zone:' + ITEM + ':2026-12-01:10' },
  manualChecks: { 追高: true, 主题集中度: true },
  regime: 'neutral',
}, over)

const optimistic = (over = {}) => {
  const b = base(over)
  b.conclusion = { ...b.conclusion, position_tier: 'very_optimistic' }
  return b
}

test('常量：普通 20%、极乐观 30%', () => {
  assert.equal(SINGLE_STOCK_CAP_PCT, 20)
  assert.equal(VERY_OPTIMISTIC_CAP_PCT, 30)
})

test('normal（含缺省 position_tier）：本票已有 17% 时仍按 20% 上限算，只给 3000 元', () => {
  const r = evaluateAction(base({
    account: { total_asset: 100000, cash: 50000, holdings: [{ code: ITEM, market_value: 17000 }] },
  }))
  assert.equal(r.action, '可试仓')
  assert.equal(r.planQty, 300)            // room = 20000 - 17000 = 3000
  assert.equal(r.planAmount, 3000)
  assert.ok(r.reasons.some((s) => /受单票 20% 暴露上限约束/.test(s)), r.reasons.join(' | '))

  const missingTier = evaluateAction(base({
    account: { total_asset: 100000, cash: 50000, holdings: [{ code: ITEM, market_value: 17000 }] },
    conclusion: { ...base().conclusion, position_tier: undefined },
  }))
  assert.equal(missingTier.planQty, 300)
  assert.ok(missingTier.reasons.some((s) => /受单票 20% 暴露上限约束/.test(s)))
})

test('normal 用满 20% → exposure_exhausted，原因写明 20%', () => {
  const r = evaluateAction(base({
    account: { total_asset: 100000, cash: 50000, holdings: [{ code: ITEM, market_value: 20000 }] },
  }))
  assert.equal(r.action, '禁止执行')
  assert.ok(r.blockers.includes('exposure_exhausted'))
  assert.equal(r.planQty, null)
  assert.ok(r.reasons.some((s) => /20%/.test(s) && /上限/.test(s)), r.reasons.join(' | '))
})

test('very_optimistic 且无其他 >20% 持仓：本票已有 27% 仍可加到 30%', () => {
  const r = evaluateAction(optimistic({
    account: { total_asset: 100000, cash: 50000, holdings: [{ code: ITEM, market_value: 27000 }] },
  }))
  assert.equal(r.action, '可试仓')
  assert.equal(r.planQty, 300)            // room = 30000 - 27000 = 3000
  assert.equal(r.planAmount, 3000)
  assert.ok(r.reasons.some((s) => /受单票 30% 暴露上限约束/.test(s)), r.reasons.join(' | '))
  assert.ok(!r.reasons.some((s) => /20%/.test(s)), r.reasons.join(' | '))
})

test('very_optimistic 用满 30% → exposure_exhausted，原因写明 30%', () => {
  const r = evaluateAction(optimistic({
    account: { total_asset: 100000, cash: 50000, holdings: [{ code: ITEM, market_value: 30000 }] },
  }))
  assert.equal(r.action, '禁止执行')
  assert.ok(r.blockers.includes('exposure_exhausted'))
  assert.ok(r.reasons.some((s) => /30%/.test(s) && /上限/.test(s)), r.reasons.join(' | '))
})

test('第二只 very_optimistic 被压回 20%：已有其他持仓 >20% 时新票只按 20% 算', () => {
  const r = evaluateAction(optimistic({
    account: {
      total_asset: 100000, cash: 50000,
      holdings: [{ code: '600519.SH', market_value: 25000 }, { code: ITEM, market_value: 19000 }],
    },
  }))
  assert.equal(r.action, '可试仓')
  assert.equal(r.planQty, 100)            // room = 20000 - 19000 = 1000（若误按 30% 会买 500 股）
  assert.equal(r.planAmount, 1000)
  assert.ok(r.reasons.some((s) => /受单票 20% 暴露上限约束/.test(s)), r.reasons.join(' | '))
})

test('已有一只 >20% 持仓时，新票即使标 very_optimistic 也只有 20% 上限', () => {
  const r = evaluateAction(optimistic({
    account: {
      total_asset: 100000, cash: 50000,
      holdings: [{ code: '600519.SH', market_value: 21000 }, { code: ITEM, market_value: 17000 }],
    },
  }))
  assert.equal(r.action, '可试仓')
  assert.equal(r.planQty, 300)            // 20% → room 3000；30% → room 13000 会买 500 股
  assert.equal(r.planAmount, 3000)
  assert.ok(r.reasons.some((s) => /受单票 20% 暴露上限约束/.test(s)), r.reasons.join(' | '))

  // 新票自己已有 20% 而另一只票已 >20% → 仍按 20% 卡死
  const full = evaluateAction(optimistic({
    account: {
      total_asset: 100000, cash: 50000,
      holdings: [{ code: '600519.SH', market_value: 25000 }, { code: ITEM, market_value: 20000 }],
    },
  }))
  assert.equal(full.action, '禁止执行')
  assert.ok(full.blockers.includes('exposure_exhausted'))
  assert.ok(full.reasons.some((s) => /20%/.test(s) && /上限/.test(s)), full.reasons.join(' | '))
})

test('其他持仓恰好 20% 不算占用 30% 槽位', () => {
  const r = evaluateAction(optimistic({
    account: {
      total_asset: 100000, cash: 50000,
      holdings: [{ code: '600519.SH', market_value: 20000 }, { code: ITEM, market_value: 27000 }],
    },
  }))
  assert.equal(r.action, '可试仓')
  assert.equal(r.planQty, 300)            // 仍可用 30%：room = 30000 - 27000
  assert.ok(r.reasons.some((s) => /受单票 30% 暴露上限约束/.test(s)), r.reasons.join(' | '))
})

test('浮点容差：权重算出来是 20% 的浮点噪声不算 >20%；超过 20% 才算占用', () => {
  // 60000 / 300000 在浮点下可能略大于 20%，按容差仍视作恰好 20%
  const exactish = evaluateAction(optimistic({
    item: { code: ITEM },
    account: {
      total_asset: 300000, cash: 100000,
      holdings: [{ code: '600519.SH', market_value: 60000 }, { code: ITEM, market_value: 80000 }],
    },
  }))
  // 30% = 90000，room = 10000；5% 目标 = 15000，现金 100000 → 受 30% 约束买 1000 股
  assert.equal(exactish.action, '可试仓')
  assert.equal(exactish.planQty, 1000)
  assert.ok(exactish.reasons.some((s) => /受单票 30% 暴露上限约束/.test(s)), exactish.reasons.join(' | '))

  const over = evaluateAction(optimistic({
    item: { code: ITEM },
    account: {
      total_asset: 300000, cash: 100000,
      holdings: [{ code: '600519.SH', market_value: 60000.01 }, { code: ITEM, market_value: 80000 }],
    },
  }))
  // 20% = 60000，本票已 80000 → 禁止加仓，原因写 20%
  assert.equal(over.action, '禁止执行')
  assert.ok(over.blockers.includes('exposure_exhausted'))
  assert.ok(over.reasons.some((s) => /20%/.test(s) && /上限/.test(s)), over.reasons.join(' | '))
})

test('本票代号大小写/带后缀与账本一致时才视为本票，不误把本票当占用槽位', () => {
  const r = evaluateAction(optimistic({
    item: { code: '002050.sz' },
    account: { total_asset: 100000, cash: 50000, holdings: [{ code: '002050.SZ', market_value: 27000 }] },
  }))
  assert.equal(r.action, '可试仓')
  assert.equal(r.planQty, 300)
  assert.ok(r.reasons.some((s) => /受单票 30% 暴露上限约束/.test(s)), r.reasons.join(' | '))
})

test('30% 只放宽单票暴露上限：5% 试仓目标、现金约束、100 股取整与防御闸门不变', () => {
  const empty = evaluateAction(optimistic())
  assert.equal(empty.action, '可试仓')
  assert.equal(empty.planQty, 500)        // 目标仍是总资产 5%
  assert.equal(empty.planAmount, 5000)

  const lowCash = evaluateAction(optimistic({
    account: { total_asset: 100000, cash: 1500, holdings: [{ code: ITEM, market_value: 27000 }] },
  }))
  assert.equal(lowCash.action, '可试仓')
  assert.equal(lowCash.planQty, 100)      // 受现金约束
  assert.ok(lowCash.reasons.some((s) => /现金/.test(s)))

  const defensive = evaluateAction(optimistic({ regime: '防御' }))
  assert.equal(defensive.action, '禁止执行')
  assert.ok(defensive.blockers.includes('regime_defensive'))
})
