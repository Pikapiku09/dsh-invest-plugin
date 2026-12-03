// 持仓权重口径（v0.88.2，P0）
// 以前后端 recalcPositions 以导入快照 total_asset 优先，前端 holdingsTotalAsset 以「现金+Σ市值」优先；
// 一键刷新现价后界面权重变了，提示词里的权重没变。现在两边同一口径：实时优先，缺现金/缺价才回退快照。
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require0 = createRequire(import.meta.url)
const { recalcPositions } = require0('../src/lib/pure.js')

const pos = (code, shares, cp) => ({ code, shares, current_price: cp, cost: cp })

test('有现金 + 有现价：分母用现金+Σ市值，而不是导入快照', () => {
  const out = recalcPositions([pos('A', 1000, 20), pos('B', 1000, 30)], { total_asset: 1000000, cash: 50000 })
  assert.equal(out[0].weight_pct, 20)
  assert.equal(out[1].weight_pct, 30)
  assert.equal(out[0].market_value, 20000)
})

test('缺现金：回退导入快照 total_asset', () => {
  const out = recalcPositions([pos('A', 1000, 20)], { total_asset: 1000000 })
  assert.equal(out[0].weight_pct, 2)
})

test('全部取不到现价：即使有现金也回退快照（否则分母只剩现金，权重会被放大）', () => {
  const out = recalcPositions([{ code: 'A', shares: 1000, current_price: null }], { total_asset: 200000, cash: 50000 })
  assert.equal(out[0].market_value, null)
  assert.equal(out[0].weight_pct, null)
})

test('两个分母都没有：权重为 null，不猜', () => {
  const out = recalcPositions([pos('A', 1000, 20)], {})
  assert.equal(out[0].weight_pct, null)
})
