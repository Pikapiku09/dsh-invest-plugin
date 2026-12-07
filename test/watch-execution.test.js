// P0 观察档案执行规则：触发条件与有效期的展示文案（纯函数，不依赖 DOM）
// 契约见 docs/superpowers/specs/2026-12-01-decision-execution-and-dao-design.md §6.1
import test from 'node:test'
import assert from 'node:assert/strict'

const { triggerSummary, watchUntilSummary } = await import('../web/src/watch-execution.ts')

test('旧档案没有 trigger：显示待补，不拿买入区间或现价编造', () => {
  for (const value of [undefined, null, {}]) {
    const out = triggerSummary(value)
    assert.equal(out.missing, true)
    assert.match(out.text, /待补/)
    assert.doesNotMatch(out.text, /回踩买入区（/)
  }
})

test('zone：进入回踩买入区，带出区间', () => {
  const out = triggerSummary({ kind: 'zone', low: 51.5, high: 53.5, reference: null })
  assert.equal(out.missing, false)
  assert.equal(out.text, '进入回踩买入区 51.5 ~ 53.5')
})

test('pullback_confirm：突破后回到确认区 + 参考位，语义不是追买', () => {
  const out = triggerSummary({ kind: 'pullback_confirm', low: 18, high: 19, reference: 20.4 })
  assert.equal(out.missing, false)
  assert.match(out.text, /突破后回到确认区 18 ~ 19/)
  assert.match(out.text, /突破参考位 20\.4/)
  assert.doesNotMatch(out.text, /追买/)
})

test('reference 为 null：不编造参考位，也不因此判为待补', () => {
  const out = triggerSummary({ kind: 'pullback_confirm', low: 18, high: 19, reference: null })
  assert.equal(out.missing, false)
  assert.doesNotMatch(out.text, /参考位/)
})

test('非法 kind：待补且带出原值，便于排查', () => {
  const out = triggerSummary({ kind: 'chase', low: 1, high: 2, reference: null })
  assert.equal(out.missing, true)
  assert.match(out.text, /待补/)
  assert.match(out.text, /chase/)
})

test('有效期：合法日期原样显示，过期标注需重估，缺失显示待补', () => {
  assert.deepEqual(watchUntilSummary('2999-12-31'), { text: '2999-12-31', missing: false })
  const expired = watchUntilSummary('2000-01-01')
  assert.equal(expired.missing, true)
  assert.match(expired.text, /2000-01-01（已过期，需重估）/)
  for (const bad of [undefined, null, '', '2026/12/01', '2026-13-01', '明天']) {
    const out = watchUntilSummary(bad)
    assert.equal(out.missing, true)
    assert.match(out.text, /待补/)
  }
})
test('非法日历日期不能被 Date 顺延当成有效（2026-02-30 / 2026-04-31 / 2026-13-01）', () => {
  for (const bad of ['2026-02-30', '2026-04-31', '2026-13-01', '2025-02-29']) {
    const out = watchUntilSummary(bad)
    assert.equal(out.missing, true, bad + ' 不得被当成有效有效期')
    assert.match(out.text, /待补|无效/, bad)
  }
})

test('触发区间倒挂（low > high）必须 missing 并说明倒挂，不显示成正常触发', () => {
  for (const kind of ['zone', 'pullback_confirm']) {
    const out = triggerSummary({ kind, low: 60, high: 50, reference: null })
    assert.equal(out.missing, true, kind + ' 倒挂必须待补高亮')
    assert.match(out.text, /倒挂|无效/, kind)
    assert.doesNotMatch(out.text, /进入回踩买入区 60 ~ 50|突破后回到确认区 60 ~ 50/)
  }
})

test('NaN / Infinity 不得出现在展示文案里，且必须 missing', () => {
  const cases = [
    { kind: 'zone', low: Number.NaN, high: 5, reference: null },
    { kind: 'zone', low: 5, high: Number.POSITIVE_INFINITY, reference: null },
    { kind: 'pullback_confirm', low: Number.NEGATIVE_INFINITY, high: 5, reference: null },
    { kind: 'zone', low: 5, high: 6, reference: Number.NaN },
  ]
  for (const c of cases) {
    const out = triggerSummary(c)
    assert.equal(out.missing, true)
    assert.doesNotMatch(out.text, /NaN|Infinity/)
    assert.match(out.text, /待补|无效/)
  }
})

test('非正数区间（0 / 负数）必须 missing，不当作正常触发', () => {
  for (const c of [
    { kind: 'zone', low: 0, high: 5, reference: null },
    { kind: 'zone', low: -3, high: 5, reference: null },
    { kind: 'pullback_confirm', low: -1, high: -0.5, reference: null },
    { kind: 'zone', low: 0, high: 0, reference: null },
  ]) {
    const out = triggerSummary(c)
    assert.equal(out.missing, true, JSON.stringify(c))
    assert.match(out.text, /待补|无效/)
  }
})
