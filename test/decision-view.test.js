// P1 概览「今日行动卡」：排序、数量金额、空态与人工意向（纯函数，不依赖 DOM）
// 契约见 docs/superpowers/specs/2026-12-01-decision-execution-and-dao-design.md 与 task-12
import test from 'node:test'
import assert from 'node:assert/strict'

const { DECISION_ORDER, sortDecisions, visibleDecisions, planText, buildConfirmPayload, intentReasonError, acceptBlockedReason, sameDecisionTarget } = await import('../web/src/decision.ts')

test('排序：禁止执行 → 可试仓 → 待人工确认 → 计划失效 → 等待触发', () => {
  assert.deepEqual(DECISION_ORDER, ['禁止执行', '可试仓', '待人工确认', '计划失效', '等待触发'])
  const items = ['等待触发', '计划失效', '待人工确认', '可试仓', '禁止执行'].map((action, i) => ({ action, id: i }))
  assert.deepEqual(sortDecisions(items).map((x) => x.action), DECISION_ORDER)
})

test('排序：未知状态排最后，不抢高频区；同状态保持原顺序', () => {
  const items = [
    { action: '等待触发', id: 'a' },
    { action: '已成交', id: 'b' },
    { action: '等待触发', id: 'c' },
    { action: '禁止执行', id: 'd' },
  ]
  assert.deepEqual(sortDecisions(items).map((x) => x.id), ['d', 'a', 'c', 'b'])
})

test('概览高频区默认最多 3 张，其余不占首屏', () => {
  const many = Array.from({ length: 5 }, (_, i) => ({ action: '等待触发', code: String(i) }))
  assert.equal(visibleDecisions(many).length, 3)
  assert.equal(visibleDecisions(many, 2).length, 2)
  assert.deepEqual(visibleDecisions([]), [])
})

test('数量金额缺失或非法时显示待定，不拿 0 或 NaN 冒充计划', () => {
  for (const [qty, amount] of [[null, null], [undefined, undefined], [Number.NaN, Number.POSITIVE_INFINITY], [0, 0], [-100, -2000]]) {
    const out = planText(qty, amount)
    assert.equal(out.missing, true, JSON.stringify([qty, amount]))
    assert.match(out.qty, /待定/)
    assert.match(out.amount, /待定/)
    assert.doesNotMatch(out.qty + out.amount, /NaN|Infinity/)
  }
  const ok = planText(500, 25000)
  assert.equal(ok.missing, false)
  assert.equal(ok.qty, '500 股')
  assert.equal(ok.amount, '¥25,000')
})

test('人工意向只提交 code/signature/decision/reason，绝不夹带账本字段', () => {
  const item = { code: '600519.SH', signature: 'sig-1', planQty: 500, planAmount: 25000, action: '可试仓' }
  const payload = buildConfirmPayload(item, '接受', '  趋势确认  ')
  assert.deepEqual(Object.keys(payload).sort(), ['code', 'decision', 'reason', 'signature'])
  assert.deepEqual(payload, { code: '600519.SH', signature: 'sig-1', decision: '接受', reason: '趋势确认' })
  assert.equal(buildConfirmPayload(item, '接受').reason, '')
  for (const bad of ['加仓', '买入', '', null]) {
    assert.throws(() => buildConfirmPayload(item, bad), /意向/)
  }
})

test('缺少 signature 或 code 时拒绝提交，避免把意向记到错的结论上', () => {
  assert.throws(() => buildConfirmPayload({ code: '600519.SH' }, '接受'), /signature/)
  assert.throws(() => buildConfirmPayload({ signature: 's' }, '接受'), /code/)
})

test('理由必填：放弃 / 延后复核不写理由不得提交，接受可选', () => {
  assert.equal(intentReasonError('接受', ''), null)
  assert.equal(intentReasonError('接受', '   '), null)
  assert.match(String(intentReasonError('放弃', '')), /理由/)
  assert.match(String(intentReasonError('延后复核', '   ')), /理由/)
  assert.equal(intentReasonError('放弃', ' 位置太高 '), null)
  const item = { code: '600519.SH', signature: 'sig-1' }
  assert.throws(() => buildConfirmPayload(item, '放弃', '   '), /理由/)
  assert.throws(() => buildConfirmPayload(item, '延后复核'), /理由/)
  const payload = buildConfirmPayload(item, '延后复核', '  等回踩  ')
  assert.deepEqual(payload, { code: '600519.SH', signature: 'sig-1', decision: '延后复核', reason: '等回踩' })
  assert.deepEqual(Object.keys(payload).sort(), ['code', 'decision', 'reason', 'signature'])
})
test('接受只在可试仓 / 待人工确认开放，其余档位给可解释的禁用理由', () => {
  assert.equal(acceptBlockedReason('可试仓'), null)
  assert.equal(acceptBlockedReason('待人工确认'), null)
  assert.match(String(acceptBlockedReason('禁止执行')), /阻断/)
  assert.match(String(acceptBlockedReason('计划失效')), /失效/)
  assert.match(String(acceptBlockedReason('等待触发')), /触发/)
  assert.ok(String(acceptBlockedReason('')).length > 0)
  assert.ok(String(acceptBlockedReason('未知档位')).length > 0)
})

test('重绘恢复输入焦点时按 code+signature 定位，不能落到第一张同字段的卡', () => {
  const a = { code: '600519.SH', signature: 'sig-a' }
  assert.equal(sameDecisionTarget(a, { code: '600519.SH', signature: 'sig-a' }), true)
  assert.equal(sameDecisionTarget(a, { code: '600519.SH', signature: 'sig-b' }), false)
  assert.equal(sameDecisionTarget(a, { code: '000001.SZ', signature: 'sig-a' }), false)
  assert.equal(sameDecisionTarget({}, {}), true)
})
