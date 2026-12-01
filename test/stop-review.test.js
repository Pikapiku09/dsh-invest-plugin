// 止损人工复核（P2）：纯逻辑，不读环境、不写盘、不碰账本
// 背景：机械止损一键执行会让人跳过「这次是不是误杀」；这里只记录「为什么改、改后什么条件下必须复核」，
// 到期由调用方提醒，复核本身不改 stop/target。
import test from 'node:test'
import assert from 'node:assert/strict'

import { createStopReview, reviewStatus, mergeStopReviews, dueStopReviews, markReviewed } from '../packages/dsh-invest/lib/stop-review.js'

const NOW = new Date(2026, 11, 1, 10, 30, 0) // 本地 2026-12-01 10:30
const base = (patch) => Object.assign({
  code: '600519.SH', planSignature: 'plan-1', reason: '板块错杀，基本面未变',
  newInvalidCondition: '跌破 MA60 或发布年报预亏', reviewUntil: '2026-12-15', now: NOW,
}, patch)

test('合法输入：review 规范化，日期统一 YYYY-MM-DD，不夹带 stop/target', () => {
  const src = base({ reviewUntil: '2026/12/15', stop: 1200, target: 1600 })
  const r = createStopReview(src)
  assert.equal(r.ok, true, JSON.stringify(r.issues))
  assert.deepEqual(r.issues, [])
  assert.equal(r.review.code, '600519.SH')
  assert.equal(r.review.plan_signature, 'plan-1')
  assert.equal(r.review.reason, '板块错杀，基本面未变')
  assert.equal(r.review.new_invalid_condition, '跌破 MA60 或发布年报预亏')
  assert.equal(r.review.review_until, '2026-12-15')
  assert.equal(r.review.created_at, new Date(NOW).toISOString())
  assert.equal('stop' in r.review, false, '不得把止损价夹带进复核记录')
  assert.equal('target' in r.review, false, '不得把止盈价夹带进复核记录')
  assert.equal(src.stop, 1200, '入参不得被修改')
  assert.equal(r.status.overdue, false)
  assert.equal(r.status.status, '待复核')
})

test('理由与新失效条件必填：缺一个都不落库，诊断说明缺什么', () => {
  const noReason = createStopReview(base({ reason: '   ' }))
  assert.equal(noReason.ok, false)
  assert.equal(noReason.review, null)
  assert.ok(noReason.issues.some((s) => /理由/.test(s)), JSON.stringify(noReason.issues))

  const noCondition = createStopReview(base({ newInvalidCondition: '' }))
  assert.equal(noCondition.ok, false)
  assert.ok(noCondition.issues.some((s) => /失效条件/.test(s)), JSON.stringify(noCondition.issues))
})

test('复核日必须是真实日历日，非法日期不伪造', () => {
  for (const bad of ['2026-02-30', '2026-13-01', '下周三', '202611', '', null]) {
    const r = createStopReview(base({ reviewUntil: bad }))
    assert.equal(r.ok, false, '非法日期必须拒绝：' + String(bad))
    assert.equal(r.review, null)
    assert.ok(r.issues.some((s) => /复核日/.test(s)), JSON.stringify(r.issues))
  }
})

test('复核日不得早于今天，当天允许', () => {
  const past = createStopReview(base({ reviewUntil: '2026-11-30' }))
  assert.equal(past.ok, false)
  assert.ok(past.issues.some((s) => /不得早于/.test(s)), JSON.stringify(past.issues))

  const today = createStopReview(base({ reviewUntil: '2026-12-01' }))
  assert.equal(today.ok, true, JSON.stringify(today.issues))
  assert.equal(today.status.overdue, false, '当天仍可复核，不算逾期')
})

test('非法代码与非法 now 返回诊断，不用当前时间兜底', () => {
  const badCode = createStopReview(base({ code: '茅台' }))
  assert.equal(badCode.ok, false)
  assert.ok(badCode.issues.some((s) => /代码/.test(s)))

  const badNow = createStopReview(base({ now: 'not-a-date' }))
  assert.equal(badNow.ok, false)
  assert.ok(badNow.issues.some((s) => /now|时间/.test(s)), JSON.stringify(badNow.issues))
})

test('到期状态：昨天已逾期、今天待复核、明天剩 1 天', () => {
  const mk = (ymd) => ({ code: '600519.SH', review_until: ymd })
  assert.equal(reviewStatus(mk('2026-11-30'), NOW).overdue, true)
  assert.equal(reviewStatus(mk('2026-11-30'), NOW).status, '已逾期')
  assert.equal(reviewStatus(mk('2026-12-01'), NOW).overdue, false)
  assert.equal(reviewStatus(mk('2026-12-01'), NOW).status, '待复核')
  assert.equal(reviewStatus(mk('2026-12-02'), NOW).days_left, 1)
  assert.equal(reviewStatus(mk('2026-12-15'), NOW).days_left, 14)
})

test('列表合并：同一标的新记录覆盖旧记录，不同标的并存且按复核日升序', () => {
  const old = createStopReview(base({ reviewUntil: '2026-12-20' })).review
  const other = createStopReview(base({ code: '000823.SZ', reviewUntil: '2026-12-05' })).review
  const next = createStopReview(base({ reviewUntil: '2026-12-10', reason: '再观察一周' })).review
  const list = [old, other]
  const merged = mergeStopReviews(list, next)
  assert.equal(merged.length, 2)
  assert.equal(merged[0].code, '000823.SZ', '按复核日升序：12-05 在前')
  const same = merged.filter((x) => x.code === '600519.SH')
  assert.equal(same.length, 1, '同一标的不得堆两条')
  assert.equal(same[0].review_until, '2026-12-10', '新记录覆盖旧记录')
  assert.equal(list.length, 2, '不得修改传入列表')
  assert.equal(list[0].review_until, '2026-12-20')
})

test('到期提醒：只报已逾期且未复核的记录，空列表安全', () => {
  // 逾期记录来自历史存档：createStopReview 不允许新建过期计划，这里直接造已存记录
  const overdue = { code: '600519.SH', plan_signature: 'p1', review_until: '2026-11-20', reason: 'x', closed: false }
  const fresh = createStopReview(base({ code: '000823.SZ', reviewUntil: '2026-12-20' })).review
  const done = { code: '601088.SH', plan_signature: 'p1', review_until: '2026-11-20', reason: 'x', closed: true }
  const due = dueStopReviews([overdue, fresh, done], NOW)
  assert.equal(due.length, 1)
  assert.equal(due[0].code, '600519.SH')
  assert.deepEqual(dueStopReviews([], NOW), [])
  assert.deepEqual(dueStopReviews(null, NOW), [])
})
// ── 复审追加（M1-M4 / S1-S4）：复核回写、历史保留、脏记录与截断留痕 ──

test('markReviewed：只生成本轮复核状态，closed_at 用传入 now，不改原记录', () => {
  const { review } = createStopReview(base({ reviewUntil: '2026-12-15' }))
  const frozen = JSON.stringify(review)
  const closedAt = new Date(2026, 11, 3, 9, 0, 0)
  const r = markReviewed(review, closedAt)
  assert.equal(r.ok, true)
  assert.equal(r.review.closed, true)
  assert.equal(r.review.closed_at, closedAt.toISOString())
  assert.equal(r.status.status, '已复核')
  assert.equal(r.status.overdue, false)
  assert.equal(JSON.stringify(review), frozen, '原记录不得被修改')
  assert.equal(r.review.reason, review.reason)
  assert.equal(r.review.review_until, review.review_until)
  assert.equal(r.review.plan_signature, review.plan_signature)
})

test('markReviewed：now 非法时不伪造 closed_at，状态标未知', () => {
  const { review } = createStopReview(base({}))
  const r = markReviewed(review, 'not-a-date')
  assert.equal(r.ok, false)
  assert.equal(r.status.status, '未知')
  assert.equal(r.status.degraded, true)
  assert.equal('closed_at' in r.review, false)
  assert.equal(r.review.closed, false)
})

test('已复核记录不再算逾期，但 days_left 仍留档', () => {
  const old = { code: '600519.SH', plan_signature: 'p1', review_until: '2026-11-20', closed: true, closed_at: '2026-11-21T00:00:00.000Z' }
  const st = reviewStatus(old, NOW)
  assert.equal(st.overdue, false)
  assert.equal(st.status, '已复核')
  assert.equal(st.days_left, -11)
})

test('now 非法：状态未知并标 degraded，不假装待复核', () => {
  const st = reviewStatus({ code: '600519.SH', review_until: '2026-12-15' }, 'x')
  assert.equal(st.status, '未知')
  assert.equal(st.degraded, true)
  assert.equal(st.overdue, false)
  assert.equal(st.days_left, null)
})

test('合并键含计划：换计划后两条都在，同计划未复核才被覆盖', () => {
  const a = { code: '600519.SH', plan_signature: 'p1', review_until: '2026-12-10' }
  const b = { code: '600519.SH', plan_signature: 'p2', review_until: '2026-12-20' }
  const merged = mergeStopReviews([a], b)
  assert.equal(merged.length, 2)
  const next = { code: '600519.SH', plan_signature: 'p2', review_until: '2026-12-25', reason: '延后' }
  const again = mergeStopReviews(merged, next)
  assert.equal(again.filter((x) => x.plan_signature === 'p2').length, 1)
  assert.equal(again.find((x) => x.plan_signature === 'p2').review_until, '2026-12-25')
  assert.equal(again.filter((x) => x.plan_signature === 'p1').length, 1)
})

test('已复核历史永久保留：同计划新记录不删 closed 旧记录', () => {
  const closed = { code: '600519.SH', plan_signature: 'p1', review_until: '2026-11-20', closed: true, closed_at: '2026-11-21T00:00:00.000Z' }
  const fresh = { code: '600519.SH', plan_signature: 'p1', review_until: '2026-12-20' }
  const merged = mergeStopReviews([closed], fresh)
  assert.equal(merged.length, 2)
  assert.equal(merged.filter((x) => x.closed === true).length, 1)
})

test('脏记录不覆盖别人：缺 code/plan 的既有记录原样保留，新脏记录也不挤掉干净记录', () => {
  const dirty = { code: '', plan_signature: '', review_until: '2026-11-10' }
  const good = { code: '600519.SH', plan_signature: 'p1', review_until: '2026-12-10' }
  const merged = mergeStopReviews([dirty, good], good)
  assert.equal(merged.length, 2, '脏记录不得被当同键删除')
  assert.ok(merged.includes(dirty))
  const m2 = mergeStopReviews([good], { code: '', review_until: '2026-11-01' })
  assert.equal(m2.length, 2)
  assert.ok(m2.includes(good))
})

test('到期提醒同一 code+plan 只报最新一条，脏记录不提醒', () => {
  const older = { code: '600519.SH', plan_signature: 'p1', review_until: '2026-11-20', created_at: '2026-11-01T00:00:00.000Z' }
  const newer = { code: '600519.SH', plan_signature: 'p1', review_until: '2026-11-25', created_at: '2026-11-10T00:00:00.000Z' }
  const due = dueStopReviews([older, newer], NOW)
  assert.equal(due.length, 1)
  assert.equal(due[0].review_until, '2026-11-25')
  assert.deepEqual(dueStopReviews([{ review_until: '2026-11-01' }], NOW), [], '缺 code/plan 无法定位，不提醒')
})

test('超长字段截断要留痕：不丢整条，但 truncated 与 issue 说明被截了', () => {
  const r = createStopReview(base({
    reason: '甲'.repeat(240), newInvalidCondition: '乙'.repeat(320), planSignature: 'p'.repeat(130),
  }))
  assert.equal(r.ok, true)
  assert.equal(r.review.reason.length, 200)
  assert.equal(r.review.new_invalid_condition.length, 300)
  assert.equal(r.review.plan_signature.length, 120)
  assert.deepEqual(r.truncated.slice().sort(), ['newInvalidCondition', 'planSignature', 'reason'])
  assert.ok(r.issues.length >= 3)
})

test('markReviewed：已复核记录遇非法 now 也必须原样返回，不得抹掉 closed/closed_at', () => {
  const closed = { code: '600519.SH', plan_signature: 'p1', review_until: '2026-11-20', reason: 'x', closed: true, closed_at: '2026-11-21T00:00:00.000Z' }
  const frozen = JSON.stringify(closed)
  const r = markReviewed(closed, 'not-a-date')
  assert.equal(r.ok, false)
  assert.deepStrictEqual(r.review, closed, '原记录不得被改写')
  assert.equal(JSON.stringify(closed), frozen, '入参对象不得被修改')
  assert.equal(r.status.status, '未知')
})

test('缺计划标识 planSignature 直接拒绝建档：否则落库后永不合并、永不提醒', () => {
  const r = createStopReview(base({ planSignature: '', plan_signature: '' }))
  assert.equal(r.ok, false)
  assert.equal(r.review, null)
  assert.ok(r.issues.some((s) => /计划|planSignature/.test(s)), JSON.stringify(r.issues))
})
