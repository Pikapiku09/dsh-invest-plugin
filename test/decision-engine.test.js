// 行动判定纯函数契约（P1 / 规格 6.2）
//
// 为什么要单测而不是只靠集成：行动卡一旦多给一手，用户在触发当刻就会真的下手；
// 所以「五态顺序、数据陈旧、价位倒挂、现金与暴露上限、100 股取整」都必须逐条锁死。
// 纯函数不写盘、不下单、不读环境。
import test from 'node:test'
import assert from 'node:assert/strict'

import { evaluateAction, PILOT_PCT, SINGLE_STOCK_CAP_PCT, LOT_SIZE, SNAPSHOT_MAX_AGE_MS } from '../packages/dsh-invest/lib/decision.js'

const NOW = '2026-12-01T10:00:00.000+08:00'

// 基准：现价 10 在买区 9.5~10.5 内，触发已发生，人工检查全确认，市场中性。
const base = (over = {}) => Object.assign({
  item: { code: '002050.SZ', name: '三花智控' },
  conclusion: {
    stance: '观察', target: 13, stop: 9, buy_low: 9.5, buy_high: 10.5,
    watch_until: '2026-12-05',
    trigger: { kind: 'zone', low: 9.5, high: 10.5, reference: null },
  },
  account: { total_asset: 100000, cash: 50000, holdings: [] },
  now: NOW,
  quote: { price: 10, at: '2026-12-01T09:50:00.000+08:00' },
  triggered: { matched: true, signature: 'zone:002050.SZ:2026-12-01:10' },
  manualChecks: { 追高: true, 主题集中度: true },
  regime: 'neutral',
}, over)

test('常量与规格一致：5% 试仓、20% 单票上限、100 股整手、快照 15 分钟', () => {
  assert.equal(PILOT_PCT, 0.05)
  assert.equal(SINGLE_STOCK_CAP_PCT, 20)
  assert.equal(LOT_SIZE, 100)
  assert.equal(SNAPSHOT_MAX_AGE_MS, 15 * 60 * 1000)
})

test('五态之一：全部通过 → 可试仓，数量按 5% 目标资金计算', () => {
  const r = evaluateAction(base())
  assert.equal(r.action, '可试仓')
  assert.deepEqual(r.blockers, [])
  assert.equal(r.planQty, 500)          // 100000*5% = 5000，价格 10 → 500 股
  assert.equal(r.planAmount, 5000)
  assert.equal(r.userDecision, '未决')
  assert.equal(r.reviewAt, '2026-12-05T23:59:59+08:00')
  assert.ok(r.reasons.length > 0)
})

test('五态之二：触发未发生 → 等待触发，不给数量', () => {
  const r = evaluateAction(base({ triggered: { matched: false, signature: 'zone:002050.SZ:2026-12-01:10' } }))
  assert.equal(r.action, '等待触发')
  assert.equal(r.planQty, null)
  assert.equal(r.planAmount, null)
  assert.equal(r.reviewAt, '2026-12-05T23:59:59+08:00')
})

test('五态之三：人工检查未确认 → 待人工确认，不伪装成可试仓', () => {
  for (const checks of [{ 追高: true, 主题集中度: false }, ['赔率'] ]) {
    const r = evaluateAction(base({ manualChecks: checks }))
    assert.equal(r.action, '待人工确认')
    assert.equal(r.planQty, null)
    assert.match(r.reasons.join(' '), /人工/)
  }
})

test('五态之四：有效期已过 → 计划失效；现价越过买区上沿 → 计划失效（不追买）', () => {
  const expired = evaluateAction(base({
    now: '2026-12-06T09:30:00.000+08:00',
    quote: { price: 10, at: '2026-12-06T09:25:00.000+08:00' },
    triggered: { matched: false },
  }))
  assert.equal(expired.action, '计划失效')
  assert.equal(expired.planQty, null)
  assert.equal(expired.reviewAt, null)

  const chased = evaluateAction(base({ quote: { price: 10.8, at: '2026-12-01T09:55:00.000+08:00' } }))
  assert.equal(chased.action, '计划失效')
  assert.match(chased.reasons.join(' '), /买区/)
  assert.equal(chased.planQty, null)
})

test('五态之五：硬门槛失败 → 禁止执行，且列出全部阻断原因', () => {
  const r = evaluateAction(base({ quote: { price: 10, at: '2026-12-01T09:40:00.000+08:00' } }))  // 20 分钟前
  assert.equal(r.action, '禁止执行')
  assert.ok(r.blockers.includes('price_snapshot_stale'))
  assert.equal(r.planQty, null)
  assert.equal(r.planAmount, null)
  assert.equal(r.reviewAt, null)
})

test('数据陈旧边界：恰 15 分钟可用，超 1 毫秒禁止', () => {
  const ok = evaluateAction(base({ quote: { price: 10, at: '2026-12-01T09:45:00.000+08:00' } }))
  assert.equal(ok.action, '可试仓')
  const bad = evaluateAction(base({ quote: { price: 10, at: '2026-12-01T09:44:59.999+08:00' } }))
  assert.equal(bad.action, '禁止执行')
})

test('缺失与倒挂逐项列为 blockers 且数量为 null', () => {
  const cases = [
    ['price_untrusted',      { quote: null }],
    ['cash_missing',         { account: { total_asset: 100000, holdings: [] } }],
    ['buy_zone_missing',     { conclusion: { ...base().conclusion, buy_low: null } }],
    ['buy_zone_inverted',    { conclusion: { ...base().conclusion, buy_low: 11, buy_high: 10 } }],
    ['stop_missing',         { conclusion: { ...base().conclusion, stop: null } }],
    ['stop_inverted',        { conclusion: { ...base().conclusion, stop: 10.5 } }],
    ['trigger_missing',      { conclusion: { ...base().conclusion, trigger: null } }],
    ['trigger_invalid',      { conclusion: { ...base().conclusion, trigger: { kind: 'chase', low: 9.5, high: 10.5 } } }],
    ['watch_until_missing',  { conclusion: { ...base().conclusion, watch_until: null } }],
    ['total_asset_missing',  { account: {} }],
  ]
  for (const [code, over] of cases) {
    const r = evaluateAction(base(over))
    assert.equal(r.action, '禁止执行', code)
    assert.ok(r.blockers.includes(code), code + ' → ' + JSON.stringify(r.blockers))
    assert.equal(r.planQty, null, code)
    assert.equal(r.planAmount, null, code)
  }
})

test('无候选（缺结论）由本层兜底为不交易，不伪造股数', () => {
  for (const input of [null, undefined, {}, { now: NOW }]) {
    const r = evaluateAction(input)
    assert.equal(r.action, '不交易')
    assert.equal(r.planQty, null)
    assert.equal(r.planAmount, null)
    assert.equal(r.reviewAt, null)
  }
})

test('现金约束：目标 5% 大于可用现金时按现金买，且仍向下取整到 100 股', () => {
  const r = evaluateAction(base({ account: { total_asset: 100000, cash: 1500, holdings: [] } }))
  assert.equal(r.action, '可试仓')
  assert.equal(r.planQty, 100)          // 1500/10 = 150 股 → 100
  assert.equal(r.planAmount, 1000)
  assert.ok(r.reasons.some(s => /现金/.test(s)))
})

test('100 股向下取整：高价股只买得起 1 手就只给 1 手', () => {
  const q = { price: 33.48, at: '2026-12-01T09:50:00.000+08:00' }
  const r = evaluateAction(base({
    quote: q,
    conclusion: {
      ...base().conclusion, buy_low: 33, buy_high: 34, stop: 31,
      trigger: { kind: 'zone', low: 33, high: 34, reference: null },
    },
    triggered: { matched: true, signature: 'zone:002050.SZ:2026-12-01:33.48' },
  }))
  assert.equal(r.action, '可试仓')
  assert.equal(r.planQty, 100)
  assert.equal(r.planAmount, 3348)
})

test('单票暴露上限：已用满 20% 则不可试仓；不足 100 股同样不可试仓', () => {
  const full = evaluateAction(base({ account: { total_asset: 100000, cash: 50000, holdings: [{ code: '002050.SZ', market_value: 20000 }] } }))
  assert.equal(full.action, '禁止执行')
  assert.ok(full.blockers.includes('exposure_exhausted'))
  assert.equal(full.planQty, null)

  const thin = evaluateAction(base({ account: { total_asset: 100000, cash: 50000, holdings: [{ code: '002050.SZ', market_value: 19500 }] } }))
  assert.equal(thin.action, '禁止执行')                    // 只剩 500 元 → 50 股
  assert.ok(thin.blockers.includes('qty_below_lot'))
  assert.equal(thin.planQty, null)
})

test('现金不足一手同样不可试仓', () => {
  const r = evaluateAction(base({ account: { total_asset: 100000, cash: 300, holdings: [] } }))
  assert.equal(r.action, '禁止执行')
  assert.ok(r.blockers.includes('qty_below_lot'))
  assert.equal(r.planQty, null)
})

test('市场状态：防御/下行禁止新增试仓，但不越过其它纪律（人工未确认仍是待人工确认）', () => {
  const defensive = evaluateAction(base({ regime: '防御' }))
  assert.equal(defensive.action, '禁止执行')
  assert.ok(defensive.blockers.includes('regime_defensive'))
  assert.equal(defensive.planQty, null)

  const pending = evaluateAction(base({ regime: '下行', manualChecks: { 追高: false } }))
  assert.equal(pending.action, '待人工确认')

  const attack = evaluateAction(base({ regime: '进攻' }))
  assert.equal(attack.action, '可试仓')
  assert.equal(attack.planQty, 500)     // 进攻只调节奏，不放宽也不加码
})

test('触发签名：同一签名重复计算结果一致，触发对象缺 matched 视为未触发', () => {
  const a = evaluateAction(base())
  const b = evaluateAction(base())
  assert.deepEqual(a, b)
  const r = evaluateAction(base({ triggered: { signature: 'zone:002050.SZ:2026-12-01:10' } }))
  assert.equal(r.action, '等待触发')
})

test('userDecision 只接受白名单，其它值退回未决', () => {
  assert.equal(evaluateAction(base({ userDecision: '接受' })).userDecision, '接受')
  assert.equal(evaluateAction(base({ userDecision: '延后复核' })).userDecision, '延后复核')
  assert.equal(evaluateAction(base({ userDecision: '随便' })).userDecision, '未决')
})

test('缺 trigger 的旧结论（只有 buy_low/high）仍可判定，不伪造触发', () => {
  const legacy = { ...base().conclusion, trigger: undefined }
  const r = evaluateAction(base({ conclusion: legacy }))
  assert.equal(r.action, '禁止执行')
  assert.ok(r.blockers.includes('trigger_missing'))
  assert.equal(r.planQty, null)
})
// ── review 回归：以下四组先写失败，再改实现 ──

test('回归1：现价低于买区下沿时，即使触发签名已 matched 也不可试仓', () => {
  const r = evaluateAction(base({
    quote: { price: 9.0, at: '2026-12-01T09:55:00.000+08:00' },
    conclusion: { ...base().conclusion, stop: 8.5 },
  }))
  assert.equal(r.action, '等待触发')
  assert.equal(r.planQty, null)
  assert.equal(r.planAmount, null)
  assert.doesNotMatch(r.reasons.join(' '), /在买区/)   // 不得谎称在买区
})

test('回归1b：pullback_confirm 与 zone 同样用 trigger.low/high 判确认区', () => {
  const c = { ...base().conclusion, trigger: { kind: 'pullback_confirm', low: 9.5, high: 10.5, reference: 10.4 } }
  const inside = evaluateAction(base({ conclusion: c }))
  assert.equal(inside.action, '可试仓')
  assert.equal(inside.planQty, 500)

  const above = evaluateAction(base({ conclusion: c, quote: { price: 10.8, at: '2026-12-01T09:55:00.000+08:00' } }))
  assert.equal(above.action, '计划失效')

  const below = evaluateAction(base({ conclusion: c, quote: { price: 9.0, at: '2026-12-01T09:55:00.000+08:00' }, conclusion: { ...c, stop: 8.5 } }))
  assert.equal(below.action, '等待触发')
  assert.equal(below.planQty, null)
})

test('回归2：非正数/无穷值一律硬阻断，输出不得出现 Infinity 或 NaN', () => {
  const at = '2026-12-01T09:55:00.000+08:00'
  const bad = [
    { quote: { price: 0, at } },
    { quote: { price: -3, at } },
    { quote: { price: Infinity, at } },
    { quote: { price: NaN, at } },
    { conclusion: { ...base().conclusion, stop: 0 } },
    { conclusion: { ...base().conclusion, stop: -1 } },
    { conclusion: { ...base().conclusion, stop: Infinity } },
    { conclusion: { ...base().conclusion, buy_low: 0 } },
    { conclusion: { ...base().conclusion, buy_high: -5 } },
    { conclusion: { ...base().conclusion, trigger: { kind: 'zone', low: 0, high: 10.5 } } },
    { account: { total_asset: 0, cash: 50000, holdings: [] } },
  ]
  for (const over of bad) {
    const r = evaluateAction(base(over))
    assert.equal(r.action, '禁止执行', JSON.stringify(over, (k, v) => (typeof v === 'number' && !Number.isFinite(v) ? String(v) : v)))
    assert.equal(r.planQty, null)
    assert.equal(r.planAmount, null)
  }
})

test('回归3：watch_until 必须是真的日历日，2026-99-99 之类不得放过', () => {
  for (const d of ['2026-99-99', '2026-02-30', '2026-13-01', '2026-00-10']) {
    const r = evaluateAction(base({ conclusion: { ...base().conclusion, watch_until: d } }))
    assert.equal(r.action, '禁止执行', d)
    assert.ok(r.blockers.includes('watch_until_invalid'), d + ' → ' + JSON.stringify(r.blockers))
    assert.equal(r.planQty, null)
  }
  // 合法闰日仍可通过
  const leap = evaluateAction(base({ conclusion: { ...base().conclusion, watch_until: '2028-02-29' } }))
  assert.equal(leap.action, '可试仓')
})

test('回归4：quote.at 超前 >60 秒阻断，小偏差（时钟漂移）容忍', () => {
  const future = evaluateAction(base({ quote: { price: 10, at: '2026-12-01T10:02:00.000+08:00' } }))  // +120s
  assert.equal(future.action, '禁止执行')
  assert.ok(future.blockers.includes('price_snapshot_future'))
  assert.equal(future.planQty, null)

  const skew = evaluateAction(base({ quote: { price: 10, at: '2026-12-01T10:00:30.000+08:00' } }))   // +30s
  assert.equal(skew.action, '可试仓')
})

// 回归5：trigger 的确认区必须自带上下沿。缺任一边就不可判定触发，
// 不能悄悄回退到 buy_low/buy_high 再放行——旧结论的兼容由上游显式补全。
const halfTriggerCases = [
  ["low 缺失", { kind: 'zone', high: 10.5 }],
  ["high 缺失", { kind: 'zone', low: 9.5 }],
  ["low 为 null", { kind: 'zone', low: null, high: 10.5 }],
  ["high 为 null", { kind: 'zone', low: 9.5, high: null }],
  ["上下沿皆缺（pullback_confirm）", { kind: 'pullback_confirm', low: null, high: null }],
]
for (const [label, trig] of halfTriggerCases) {
  test('回归5：trigger 缺 ' + label + ' → 禁止执行，不回退 buy_low/high', () => {
    const r = evaluateAction(base({ conclusion: { ...base().conclusion, trigger: trig } }))
    assert.equal(r.action, '禁止执行', label + ' → ' + JSON.stringify(r.blockers))
    assert.ok(r.blockers.includes('trigger_invalid'), label + ' → ' + JSON.stringify(r.blockers))
    assert.equal(r.planQty, null)
    assert.equal(r.planAmount, null)
  })
}
