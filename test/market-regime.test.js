// 市场状态纯函数契约（task-30 / 供 task-17 接线）
//
// 为什么要单测：回测里「同一周几十条结论共享同一段行情」会让样本同质化，
// 上/下行误判又会直接改变节奏门禁（下行禁加仓），所以口径必须逐条锁死。
// 纯函数：不取数、不读环境、不写盘；指数日线由调用方传入。
import test from 'node:test'
import assert from 'node:assert/strict'

import { regimeAt, rhythmOf } from '../packages/dsh-invest/lib/market-regime.js'

// 2026-11-01 起按自然日编号，避免测试依赖真实交易日历。
const day = (n) => new Date(Date.UTC(2026, 10, 1) + n * 86400000).toISOString().slice(0, 10)
const ymd = (n) => day(n).replace(/-/g, '')
const bars = (closes) => closes.map((close, i) => ({ trade_date: ymd(i), close }))

const up = bars(Array.from({ length: 25 }, (_, i) => 100 + i))
const down = bars(Array.from({ length: 25 }, (_, i) => 124 - i))
const flat = bars(Array.from({ length: 25 }, () => 100))

test('上行：收盘在 MA20 上方且 20 日涨跌为正 → 上行', () => {
  assert.equal(regimeAt(up, ymd(24)), '上行')
})

test('下行：收盘在 MA20 下方且 20 日涨跌为负 → 下行', () => {
  assert.equal(regimeAt(down, ymd(24)), '下行')
})

test('双确认不一致：收盘>MA20 但 20 日涨跌为负 → 震荡', () => {
  const mixed = Array.from({ length: 26 }, () => 100)
  mixed[5] = 200   // 20 日前的高价把 ret20 压成负值
  mixed[25] = 101  // 收盘仍在 MA20 上方
  assert.equal(regimeAt(bars(mixed), ymd(25)), '震荡')
})

test('平盘：收盘等于 MA20 且 20 日涨跌为 0 → 震荡', () => {
  assert.equal(regimeAt(flat, ymd(24)), '震荡')
})

test('日期对齐：ymd 落在周末取其后第一个交易日', () => {
  assert.equal(regimeAt(up, '2026-11-24'), '上行')
})

test('区间不足 20 根 → 未知', () => {
  assert.equal(regimeAt(up.slice(0, 19), ymd(18)), '未知')
})

test('ymd 早于首根 → 未知', () => {
  assert.equal(regimeAt(up, '2026-10-01'), '未知')
})

test('空数据 / 坏价（非数字、0、负数）→ 未知', () => {
  assert.equal(regimeAt([], ymd(0)), '未知')
  assert.equal(regimeAt(null, ymd(0)), '未知')
  for (const bad of [null, 'x', 0, -1]) {
    const b = up.map((x) => ({ ...x }))
    b[24] = { trade_date: b[24].trade_date, close: bad }
    assert.equal(regimeAt(b, ymd(24)), '未知')
  }
})

test('live：数据最后一日距今超过 7 个自然日 → 未知', () => {
  const stale = { live: true }
  assert.equal(regimeAt(up, ymd(24), { ...stale, now: '2026-11-25T10:00:00+08:00' }), '上行')
  assert.equal(regimeAt(up, ymd(24), { ...stale, now: '2026-12-03T10:00:00+08:00' }), '未知')
})

test('live：最后一日恰好 7 天前仍判定，8 天前才转未知', () => {
  assert.equal(regimeAt(up, ymd(24), { live: true, now: '2026-12-02T15:00:00+08:00' }), '上行')
  assert.equal(regimeAt(up, ymd(24), { live: true, now: '2026-12-03T15:00:00+08:00' }), '未知')
})

test('live：请求日期在未来 → 未知', () => {
  assert.equal(regimeAt(up, '2026-12-10', { live: true, now: '2026-11-25T10:00:00+08:00' }), '未知')
})

test('回测（显式 ymd、非 live）不套陈旧判断', () => {
  assert.equal(regimeAt(up, ymd(24), { now: '2027-06-01T10:00:00+08:00' }), '上行')
})

test('节奏映射：上行正常、震荡降低频率、下行/未知禁止加仓', () => {
  assert.deepEqual(rhythmOf('上行'), { regime: '上行', frequency: '正常', allowAdd: true })
  assert.deepEqual(rhythmOf('震荡'), { regime: '震荡', frequency: '降低', allowAdd: true })
  assert.equal(rhythmOf('下行').allowAdd, false)
  assert.equal(rhythmOf('未知').allowAdd, false)
  assert.equal(rhythmOf('下行').frequency, '暂停')
  assert.equal(rhythmOf('未知').frequency, '暂停')
})

test('节奏映射：未知输入按未知兜底，禁止加仓', () => {
  assert.deepEqual(rhythmOf('随便'), { regime: '未知', frequency: '暂停', allowAdd: false })
})
