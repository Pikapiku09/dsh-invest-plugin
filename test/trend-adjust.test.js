import test from 'node:test'
import assert from 'node:assert/strict'
import * as T from '../packages/dsh-invest/lib/trend.js'

const eff = (level, applied = true) => ({ applied, level, scope: '上证', reason: applied ? 'confirmed' : 'single_source', snapshotVersion: 4, tradeDate: '2026-11-30' })
const card = (code, action, odds, level = '偏强') => ({
  code, action, odds,
  trendEffect: T.packEffect({ effect: eff(level), adj: { applied: false, label: '', reason: 'not_applicable' }, baseline: action }),
})

test('偏弱：已过检查且已触发的加仓 → 待复核；未过检查、未触发、偏强、未加权都不动', () => {
  assert.deepEqual(T.annotateKind({ effect: eff('偏弱'), kind: 'add', passed: true, triggered: true }), { applied: true, label: '待复核', reason: 'weak_confirmed_add' })
  assert.equal(T.annotateKind({ effect: eff('偏弱'), kind: 'add', passed: false, triggered: true }).reason, 'baseline_not_passed')
  assert.equal(T.annotateKind({ effect: eff('偏弱'), kind: 'add', passed: true, triggered: false }).reason, 'not_triggered')
  assert.equal(T.annotateKind({ effect: eff('偏强'), kind: 'add', passed: true, triggered: true }).reason, 'level_not_weak')
  assert.equal(T.annotateKind({ effect: eff('无', false), kind: 'add', passed: true, triggered: true }).reason, 'single_source')
  assert.equal(T.annotateKind({ effect: null, kind: 'add', passed: true, triggered: true }).reason, 'no_snapshot')
})

test('偏弱：已触发止盈 → 优先复核；止损与观察失效永远按原规则', () => {
  assert.deepEqual(T.annotateKind({ effect: eff('偏弱'), kind: 'target', triggered: true }), { applied: true, label: '优先复核', reason: 'weak_confirmed_target' })
  assert.equal(T.annotateKind({ effect: eff('偏弱'), kind: 'target', triggered: false }).applied, false)
  assert.equal(T.annotateKind({ effect: eff('偏强'), kind: 'target', triggered: true }).applied, false)
  for (const kind of ['stop', 'invalidate']) {
    for (const effect of [eff('偏弱'), eff('偏强'), null]) {
      const r = T.annotateKind({ effect, kind, triggered: true, passed: true })
      assert.deepEqual(r, { applied: false, label: '', reason: 'stop_unchanged' })
    }
  }
  assert.equal(T.annotateKind({ effect: eff('偏弱'), kind: 'buy', triggered: true }).reason, 'not_applicable')
})

test('赔率依据：缺失、倒挂、目标不高于现价都返回 null', () => {
  assert.equal(T.oddsOf(10, 13, 9), 3)
  assert.equal(T.oddsOf(10, 9, 8), null)
  assert.equal(T.oddsOf(10, 13, 11), null)
  assert.equal(T.oddsOf(null, 13, 9), null)
  assert.equal(T.oddsOf(10, 13, undefined), null)
})

test('偏强：同档同范围且有赔率依据的候选只在原位置间重排，其余位置不动', () => {
  const A = card('600001.SH', '可试仓', 2)
  const W = card('600009.SH', '等待触发', 9)
  const B = card('600002.SH', '可试仓', 5)
  const C = card('600003.SH', '可试仓', 3.5)
  const G = card('300001.SZ', '可试仓', 8)
  const out = T.applyRank([A, W, B, C, G])
  assert.deepEqual(out.map((x) => x.code), ['600002.SH', '600009.SH', '600003.SH', '600001.SH', '300001.SZ'])
  assert.equal(B.trendEffect.applied, true)
  assert.equal(B.trendEffect.label, '排序调整')
  assert.equal(B.trendEffect.rank.baselineIndex, 2)
  assert.equal(B.trendEffect.rank.adjustedIndex, 0)
  assert.equal(G.trendEffect.rank.reason, 'rank_single')
  assert.equal(W.trendEffect.rank, undefined)
  assert.equal(A.action, '可试仓')
})

test('偏强排序：档内有非偏强成员或缺赔率依据时整档保持基线顺序', () => {
  const mixed = [card('600001.SH', '可试仓', 2), card('600002.SH', '可试仓', 5, '无')]
  assert.deepEqual(T.applyRank(mixed).map((x) => x.code), ['600001.SH', '600002.SH'])
  assert.equal(mixed[0].trendEffect.rank.reason, 'level_not_strong')
  const noBasis = [card('600001.SH', '可试仓', 2), card('600002.SH', '可试仓', null)]
  assert.deepEqual(T.applyRank(noBasis).map((x) => x.code), ['600001.SH', '600002.SH'])
  assert.equal(noBasis[1].trendEffect.rank.reason, 'rank_basis_missing')
  assert.deepEqual(T.applyRank([]), [])
  assert.deepEqual(T.applyRank(null), [])
})

test('优先复核：同档内前移，不跨档', () => {
  const mk = (code, action, label) => ({ code, action, trendEffect: { label } })
  const out = T.prioritizeReview([mk('a', '等待触发', ''), mk('b', '等待触发', '优先复核'), mk('c', '可试仓', '优先复核'), mk('d', '可试仓', '')])
  assert.deepEqual(out.map((x) => x.code), ['b', 'a', 'c', 'd'])
})

test('packEffect：基线与调整结果并存，附原因文字', () => {
  const p = T.packEffect({ effect: eff('偏弱'), adj: T.annotateKind({ effect: eff('偏弱'), kind: 'add', passed: true, triggered: true }), baseline: '可试仓' })
  assert.equal(p.baseline, '可试仓')
  assert.equal(p.adjusted, '待复核')
  assert.equal(p.applied, true)
  assert.equal(p.snapshotVersion, 4)
  assert.match(p.reasonLabel, /加仓建议进入复核/)
  const none = T.packEffect({ effect: eff('偏强'), adj: { applied: false, label: '', reason: 'not_applicable' }, baseline: '等待触发' })
  assert.equal(none.adjusted, '等待触发')
  assert.equal(none.applied, false)
  const empty = T.packEffect({})
  assert.equal(empty.level, '无')
  assert.equal(empty.snapshotVersion, null)
})
