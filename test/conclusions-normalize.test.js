// 结论归一（P0）：立场别名、触发结构、有效期限必须由服务端一次算清
// 背景：结论库同时存在「看多/买入」「观察/观望」「减仓/回避」等写法，各消费方口径不一；
// 触发条件与期限从未落结构，行动层无法判断「等什么、等到哪天」。
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { normalizeConclusion } = require('../src/lib/pure.js')

const norm = (obj) => normalizeConclusion(obj)

test('stance 归一：别名收敛到六态，未知值显式报告且不伪造', () => {
  const map = {
    买入: '看多', 加仓: '看多', 看涨: '看多', 看多: '看多',
    观望: '观察', 中性: '观察', 观察: '观察',
    持有: '持有', 继续持有: '持有',
    减持: '减仓', 回避: '减仓', 减仓: '减仓',
    卖出: '离场', 清仓: '离场', 离场: '离场',
    拒绝买入: '拒绝', 拒绝: '拒绝', 放弃: '拒绝',
  }
  for (const [raw, want] of Object.entries(map)) {
    const r = norm({ code: '600519.SH', stance: raw })
    assert.equal(r.conclusion.stance, want, raw + ' 应归一到 ' + want)
    assert.deepEqual(r.issues, [], raw + ' 是合法写法，不该报问题')
  }
  const bad = norm({ code: '600519.SH', stance: '谨慎乐观' })
  assert.equal(bad.conclusion.stance, null, '未知立场不得猜一个')
  assert.equal(bad.conclusion.stance_raw, '谨慎乐观', '原值留痕，便于事后修提示词')
  assert.ok(bad.issues.length === 1 && /立场/.test(bad.issues[0]), bad.issues.join('|'))
})

test('watch_until：只保留合法日历日，统一 YYYY-MM-DD；非法日期丢弃并报告', () => {
  assert.equal(norm({ code: '600519.SH', stance: '观察', watch_until: '2026-12-31' }).conclusion.watch_until, '2026-12-31')
  assert.equal(norm({ code: '600519.SH', stance: '观察', watch_until: '2026/12/31' }).conclusion.watch_until, '2026-12-31')
  assert.equal(norm({ code: '600519.SH', stance: '观察', watch_until: '20261231' }).conclusion.watch_until, '2026-12-31')
  assert.equal(norm({ code: '600519.SH', stance: '观察', watch_until: '202611' }).conclusion.watch_until, null, '6 位无分隔不是日期，别按 2026-01-01 猜')
  for (const bad of ['2026-02-30', '2026-13-01', '下周三', '待定', 20261231.5]) {
    const r = norm({ code: '600519.SH', stance: '观察', watch_until: bad })
    assert.equal(r.conclusion.watch_until, null, bad + ' 不得落库')
    assert.ok(r.issues.some((s) => /期限/.test(s)), bad + ' 必须出现在诊断里：' + r.issues.join('|'))
  }
  const empty = norm({ code: '600519.SH', stance: '观察' })
  assert.equal(empty.conclusion.watch_until, null, '没给期限就是 null，不能编造')
  assert.deepEqual(empty.issues, [])
})

test('trigger：合法区间保留，倒挂区间/非法 kind 丢弃并报告', () => {
  const ok = norm({ code: '600519.SH', stance: '观察', trigger: { kind: 'zone', low: 10, high: 11 } })
  assert.deepEqual(ok.conclusion.trigger, { kind: 'zone', low: 10, high: 11, reference: null })
  assert.deepEqual(ok.issues, [])

  const inverted = norm({ code: '600519.SH', stance: '观察', trigger: { kind: 'zone', low: 12, high: 11 } })
  assert.equal(inverted.conclusion.trigger, null)
  assert.ok(inverted.issues.some((s) => /区间/.test(s)))

  const badKind = norm({ code: '600519.SH', stance: '观察', trigger: { kind: 'chase', low: 10, high: 11 } })
  assert.equal(badKind.conclusion.trigger, null)
  assert.ok(badKind.issues.some((s) => /kind/.test(s)))

  const notObj = norm({ code: '600519.SH', stance: '观察', trigger: '[10,11]' })
  assert.equal(notObj.conclusion.trigger, null)
  assert.ok(notObj.issues.some((s) => /trigger/.test(s)))
})

test('trigger：非正低价一律无效，不得生成假买入信号', () => {
  const bads = [
    { kind: 'zone', low: 0, high: 11 },
    { kind: 'zone', low: -5, high: 11 },
    { kind: 'zone', low: 10, high: 0 },
    { kind: 'zone', low: 10, high: -1 },
    { kind: 'zone', low: Number.NaN, high: 11 },
    { kind: 'zone', low: 10, high: Number.POSITIVE_INFINITY },
  ]
  for (const t of bads) {
    const r = norm({ code: '600519.SH', stance: '观察', trigger: t })
    assert.equal(r.conclusion.trigger, null, JSON.stringify(t))
    assert.ok(r.issues.length >= 1, '非法价位必须留诊断：' + JSON.stringify(t))
  }

  // 旧字段路径同样不许留 0 或负数买区
  const legacyZero = norm({ code: '600519.SH', stance: '观察', buy_low: 0, buy_high: 11 })
  assert.equal(legacyZero.conclusion.trigger, null)
  assert.equal(legacyZero.conclusion.buy_low, null, '旧字段非正也不得留半截买区')
  assert.equal(legacyZero.conclusion.buy_high, null)
  assert.ok(legacyZero.issues.some((s) => /价格|非正|大于 0/.test(s)))

  const ok = norm({ code: '600519.SH', stance: '观察', trigger: { kind: 'zone', low: 0.01, high: 11 } })
  assert.deepEqual(ok.conclusion.trigger, { kind: 'zone', low: 0.01, high: 11, reference: null }, '合法正数不变')
  assert.deepEqual(ok.issues, [])
})

test('trigger：突破后回踩确认缺参考位时保留区间，reference 置 null 不丢计划', () => {
  const noRef = norm({ code: '600519.SH', stance: '观察', trigger: { kind: 'pullback_confirm', low: 10, high: 11 } })
  assert.deepEqual(noRef.conclusion.trigger, { kind: 'pullback_confirm', low: 10, high: 11, reference: null })
  assert.deepEqual(noRef.issues, [], '缺参考位只是信息不全，不是错误')

  const ok = norm({ code: '600519.SH', stance: '观察', trigger: { kind: 'pullback_confirm', low: 10, high: 11, reference: 12.5 } })
  assert.deepEqual(ok.conclusion.trigger, { kind: 'pullback_confirm', low: 10, high: 11, reference: 12.5 })
})

test('trigger：回踩参考位非正一律按无参考位处理，区间照常保留', () => {
  for (const ref of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
    const r = norm({ code: '600519.SH', stance: '观察', trigger: { kind: 'pullback_confirm', low: 10, high: 11, reference: ref } })
    assert.deepEqual(r.conclusion.trigger, { kind: 'pullback_confirm', low: 10, high: 11, reference: null }, '非正参考位不得当突破位：' + ref)
    assert.ok(r.issues.some((s) => /reference/.test(s)), '要留非致命诊断：' + ref)
  }

  const missing = norm({ code: '600519.SH', stance: '观察', trigger: { kind: 'pullback_confirm', low: 10, high: 11 } })
  assert.deepEqual(missing.conclusion.trigger, { kind: 'pullback_confirm', low: 10, high: 11, reference: null })
  assert.deepEqual(missing.issues, [], '缺参考位仍不打扰用户')

  const ok = norm({ code: '600519.SH', stance: '观察', trigger: { kind: 'pullback_confirm', low: 10, high: 11, reference: 9.8 } })
  assert.deepEqual(ok.conclusion.trigger, { kind: 'pullback_confirm', low: 10, high: 11, reference: 9.8 }, '合法参考位不变')
  assert.deepEqual(ok.issues, [])
})

test('trigger：旧格式只给买入区时按 zone 补齐；无买区也无 trigger 时不造触发', () => {
  const legacy = norm({ code: '600519.SH', stance: '观察', buy_low: 10, buy_high: 11 })
  assert.deepEqual(legacy.conclusion.trigger, { kind: 'zone', low: 10, high: 11, reference: null })

  const none = norm({ code: '600519.SH', stance: '观察', thesis: '只是看看' })
  assert.equal(none.conclusion.trigger, null, '无依据不得造触发')
  assert.deepEqual(none.issues, [], '缺触发不是错误，不打扰用户')
})

test('归一不吞原字段：code/价位/论据原样保留，坏输入返回 null', () => {
  const src = { code: '600519.SH', stance: '买入', target: 1500, stop: 1296, buy_low: 1200, buy_high: 1250, thesis: '趋势', counter_case: '破位' }
  const r = norm(src)
  assert.equal(r.conclusion.code, '600519.SH')
  assert.equal(r.conclusion.target, 1500)
  assert.equal(r.conclusion.stop, 1296)
  assert.equal(r.conclusion.thesis, '趋势')
  assert.equal(r.conclusion.stance, '看多')
  assert.deepEqual(r.conclusion.trigger, { kind: 'zone', low: 1200, high: 1250, reference: null })

  assert.equal(norm(null).conclusion, null)
  assert.equal(norm('x').conclusion, null)
})

test('buy_low/buy_high 与最终 trigger 对齐：倒挂置空，不留半截买区', () => {
  const bad = norm({ code: '600519.SH', stance: '观察', buy_low: 12, buy_high: 11 })
  assert.equal(bad.conclusion.trigger, null)
  assert.equal(bad.conclusion.buy_low, null, '倒挂的买区不得留在库里继续按旧区间报警')
  assert.equal(bad.conclusion.buy_high, null)

  const ok = norm({ code: '600519.SH', stance: '观察', trigger: { kind: 'zone', low: 10, high: 11 }, buy_low: 9.5, buy_high: 9.8 })
  assert.equal(ok.conclusion.buy_low, 10, '库内买区取最终 trigger，不保留原始值')
  assert.equal(ok.conclusion.buy_high, 11)
})

// ── 规格 P0/P4：复合立场不猜测、动作说明单列、只对新增仓位计划提示「待补」 ──
test('复合立场：同向复合收敛为单一枚举，冲突复合仍置空并保留原文', () => {
  // 同向复合（子词全映射到同一枚举）→ 采用主立场，但保留原文与 composite 标记
  const same = norm({ code: '002815.SZ', stance: '减仓/回避' })
  assert.equal(same.conclusion.stance, '减仓')
  assert.equal(same.conclusion.stance_raw, '减仓/回避')
  assert.equal(same.conclusion.stance_composite, true)
  assert.deepEqual(same.issues, [])

  // 冲突复合（持有 vs 减仓）仍不得按首词猜
  for (const raw of ['持有/部分减仓', '持有，部分减仓', '持有、减仓', '持有+减仓', '持有 并 减仓']) {
    const r = norm({ code: '002815.SZ', stance: raw })
    assert.equal(r.conclusion.stance, null, raw + ' 不得被归成任何单一立场')
    assert.equal(r.conclusion.stance_raw, raw)
    assert.equal(r.conclusion.stance_composite, true, raw)
    assert.ok(r.issues.some((s) => /复合写法/.test(s) && /action_note/.test(s)), raw + ' → ' + JSON.stringify(r.issues))
  }
  // 同向但带否定词也是合法单一语义：持有 + 不加仓 = 持有
  assert.equal(norm({ code: '002815.SZ', stance: '持有，不加仓' }).conclusion.stance, '持有')
  // 非复合的未知词只是「不在六态」，不标复合
  const unknown = norm({ code: '002815.SZ', stance: '看看再说' })
  assert.equal(unknown.conclusion.stance, null)
  assert.notEqual(unknown.conclusion.stance_composite, true)
})

test('单字别名补齐：观望→观察、买入→看多', () => {
  assert.equal(norm({ code: '600519.SH', stance: '观望' }).conclusion.stance, '观察')
  assert.equal(norm({ code: '600519.SH', stance: '买入' }).conclusion.stance, '看多')
})

test('action_note：只收字符串、截断到 80 字，不参与立场判定', () => {
  assert.equal(norm({ code: '002815.SZ', stance: '减仓', action_note: '  部分减仓，保留底仓  ' }).conclusion.action_note, '部分减仓，保留底仓')
  assert.equal(norm({ code: '002815.SZ', stance: '减仓', action_note: 'x'.repeat(200) }).conclusion.action_note.length, 80)
  for (const bad of [123, {}, [], '   ', null]) {
    assert.equal('action_note' in norm({ code: '002815.SZ', stance: '减仓', action_note: bad }).conclusion, false, JSON.stringify(bad))
  }
  assert.equal(norm({ code: '002815.SZ', stance: '持有', action_note: '部分减仓' }).conclusion.stance, '持有', '说明文字不得改写主立场')
})

test('P4：只有看多/观察缺 trigger 或 watch_until 才提示待补，且走 notices、不算 issues、不补造', () => {
  const lacking = norm({ code: '600519.SH', stance: '观察' })
  assert.deepEqual(lacking.issues, [], '待补只是提示，不能让结论被当成有问题')
  assert.equal(lacking.notices.length, 1)
  assert.match(lacking.notices[0], /触发条件/)
  assert.match(lacking.notices[0], /有效期/)
  assert.equal(lacking.conclusion.trigger, null, '不补造触发条件')
  assert.equal(lacking.conclusion.watch_until, null, '不补造有效期')

  const partial = norm({ code: '600519.SH', stance: '看多', buy_low: 10, buy_high: 11 })
  assert.equal(partial.conclusion.trigger.kind, 'zone', '既有行为：买区仍能派生 zone 触发')
  assert.match(partial.notices.join(''), /有效期/)
  assert.doesNotMatch(partial.notices.join(''), /触发条件/)

  for (const stance of ['持有', '减仓', '离场', '拒绝']) {
    const r = norm({ code: '600519.SH', stance })
    assert.deepEqual(r.notices, [], stance + ' 不是新增仓位计划，不产生待补提示')
    assert.deepEqual(r.issues, [])
  }
  const full = norm({ code: '600519.SH', stance: '观察', watch_until: '2026-12-31', trigger: { kind: 'zone', low: 10, high: 11 } })
  assert.deepEqual(full.notices, [])
})
