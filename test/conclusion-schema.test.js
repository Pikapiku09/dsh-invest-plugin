// 结论块 Schema 校验 + 守卫规则（纯函数，不联网、不调模型）
import test from 'node:test'
import assert from 'node:assert/strict'
import { validateConclusionSchema, applyGuardRules } from '../packages/dsh-invest/lib/guard.js'

const okBase = (extra = {}) => Object.assign({
  code: '600519.SH', stance: '看多', confidence: 0.86,
  target: 1800, stop: 1500, buy_low: 1550, buy_high: 1600,
  trigger: { kind: 'zone', low: 1550, high: 1600 },
  watch_until: '2026-12-31', position_tier: 'normal',
  checklist: [{ name: '仓位', status: '通过' }],
}, extra)
const fieldsOf = (r) => r.errors.map((e) => e.field)
const verifiedLow = { risk_level: 'low', flags: [], sources_ok: ['em_bignews', 'em_operations', 'em_predict'], sources_missing: [] }
const verifiedHigh = { risk_level: 'high', flags: [{ level: 'high', type: 'unlock', detail: '未来20日内限售解禁：占总股本5%', date: '2026-12-25', source: 'em_bignews', as_of: '2026-12-20' }], sources_ok: ['em_bignews', 'em_operations', 'em_predict'], sources_missing: [] }
const veryOpt = (extra = {}) => Object.assign({
  code: '600519.SH', stance: '看多', confidence: 0.9, position_tier: 'very_optimistic',
  checklist: [{ name: '趋势', status: '通过' }, { name: '风险', status: '通过' }],
}, extra)

test('合法结论：完整字段通过，缺省 position_tier 归 normal，不改原始对象', () => {
  const raw = okBase()
  const r = validateConclusionSchema(raw)
  assert.equal(r.ok, true, JSON.stringify(r.errors))
  assert.deepEqual(r.errors, [])
  assert.equal(r.value.code, '600519.SH')
  assert.equal(r.value.position_tier, 'normal')
  const noTier = okBase({ stance: '持有', target: null, stop: null, buy_low: null, buy_high: null, trigger: null, watch_until: null })
  delete noTier.position_tier
  const r2 = validateConclusionSchema(noTier)
  assert.equal(r2.ok, true, JSON.stringify(r2.errors))
  assert.equal(r2.value.position_tier, 'normal')
  assert.equal('position_tier' in noTier, false, '默认值只写进返回值，不改原始')
  assert.equal(okBase({ code: '600519.sh' }).code, '600519.sh', '校验不修改原始对象')
  assert.equal(validateConclusionSchema(okBase({ code: '600519.sh' })).value.code, '600519.SH', '返回值代码统一大写')
})

test('code：必须是 6 位数字 + .SH/.SZ/.BJ', () => {
  for (const good of ['600519.SH', '002815.SZ', '830799.BJ', '600519.sh']) {
    assert.equal(validateConclusionSchema(okBase({ code: good })).ok, true, good)
  }
  for (const bad of ['', '600519', '60051.SH', '6005190.SH', '600519.HK', 'ABC123.SH', '600519.SHX', null, 600519]) {
    const r = validateConclusionSchema(okBase({ code: bad }))
    assert.equal(r.ok, false, String(bad))
    assert.ok(fieldsOf(r).includes('code'), String(bad) + ' → ' + JSON.stringify(r.errors))
  }
  assert.equal(validateConclusionSchema(null).ok, false)
  assert.equal(validateConclusionSchema([]).ok, false)
})

test('stance：白名单六态，非法/缺失/复合写法报字段错误', () => {
  for (const s of ['看多', '观察', '持有', '减仓', '离场', '拒绝']) {
    assert.equal(validateConclusionSchema({ code: '600519.SH', stance: s }).ok, true, s)
  }
  for (const bad of ['持有/部分减仓', '谨慎乐观', '', null, '买入']) {
    const r = validateConclusionSchema({ code: '600519.SH', stance: bad })
    assert.equal(r.ok, false, String(bad))
    assert.ok(fieldsOf(r).includes('stance'), String(bad) + ' → ' + JSON.stringify(r.errors))
  }
})

test('confidence：给了就必须是 [0,1] 有限数，边界 0/1 与 0.8 合法', () => {
  for (const good of [0, 1, 0.8, 0.72, '0.65']) {
    assert.equal(validateConclusionSchema(okBase({ confidence: good })).ok, true, String(good))
  }
  for (const bad of [-0.01, 1.01, 2, 'abc', NaN, Infinity, -Infinity, true, {}]) {
    const r = validateConclusionSchema(okBase({ confidence: bad }))
    assert.equal(r.ok, false, String(bad))
    assert.ok(fieldsOf(r).includes('confidence'), String(bad) + ' → ' + JSON.stringify(r.errors))
  }
  const absent = okBase(); delete absent.confidence
  assert.equal(validateConclusionSchema(absent).ok, true, '缺省 confidence 不报错')
})

test('价格：给出的 target/stop/buy_low/buy_high 必须 >0 且有限', () => {
  for (const f of ['target', 'stop', 'buy_low', 'buy_high']) {
    for (const bad of [0, -1, NaN, Infinity, 'abc', true]) {
      const r = validateConclusionSchema(okBase({ [f]: bad }))
      assert.equal(r.ok, false, f + '=' + String(bad))
      assert.ok(fieldsOf(r).includes(f), f + ' → ' + JSON.stringify(r.errors))
    }
  }
  const nulls = okBase({ target: null, stop: null, buy_low: null, buy_high: null, trigger: null })
  assert.equal(validateConclusionSchema(nulls).ok, true, 'null 视为未给价')
})

test('价格次序：仅看多/观察强制 stop<buy_low<=buy_high 且 target>stop、target>buy_low', () => {
  for (const stance of ['看多', '观察']) {
    const invBuy = validateConclusionSchema(okBase({ stance, buy_low: 1600, buy_high: 1550, trigger: null }))
    assert.equal(invBuy.ok, false, stance + ' buy 倒挂')
    assert.ok(fieldsOf(invBuy).includes('buy_low'))
    const invStop = validateConclusionSchema(okBase({ stance, stop: 1550, buy_low: 1550, buy_high: 1600 }))
    assert.equal(invStop.ok, false, stance + ' stop==buy_low')
    assert.ok(fieldsOf(invStop).includes('stop'))
    const invTargetStop = validateConclusionSchema(okBase({ stance, target: 1500, stop: 1500 }))
    assert.equal(invTargetStop.ok, false, stance + ' target==stop')
    assert.ok(fieldsOf(invTargetStop).includes('target'))
    const invTargetBuy = validateConclusionSchema(okBase({ stance, target: 1550, buy_low: 1550 }))
    assert.equal(invTargetBuy.ok, false, stance + ' target==buy_low')
    assert.ok(fieldsOf(invTargetBuy).includes('target'))
    const good = validateConclusionSchema(okBase({ stance, stop: 1499.99, buy_low: 1500, buy_high: 1600, target: 1600.01, trigger: null }))
    assert.equal(good.ok, true, JSON.stringify(good.errors))
  }
  // 持有/减仓/离场/拒绝：研究价次序交给档案同步既有语义校验，Schema 只要求有限正数
  for (const stance of ['持有', '减仓', '离场', '拒绝']) {
    const research = validateConclusionSchema(okBase({ stance, target: 6.5, stop: 7.0, buy_low: 7.4, buy_high: 7.1, trigger: null }))
    assert.equal(research.ok, true, stance + ' 研究价次序不应在 Schema 拦截：' + JSON.stringify(research.errors))
  }
})

test('trigger：kind 白名单、low/high 正数且 low<high，pullback_confirm.reference 给了须 >0', () => {
  for (const t of [
    { kind: 'zone', low: 10, high: 11 },
    { kind: 'pullback_confirm', low: 10, high: 11 },
    { kind: 'pullback_confirm', low: 10, high: 11, reference: 12.5 },
    { kind: 'zone', low: 10, high: 11, reference: null },
  ]) {
    assert.equal(validateConclusionSchema(okBase({ trigger: t })).ok, true, JSON.stringify(t))
  }
  const cases = [
    [{ kind: 'chase', low: 10, high: 11 }, 'trigger.kind'],
    [{ kind: 'zone', low: 11, high: 11 }, 'trigger.low'],
    [{ kind: 'zone', low: 12, high: 11 }, 'trigger.low'],
    [{ kind: 'zone', low: 0, high: 11 }, 'trigger.low'],
    [{ kind: 'zone', low: 10, high: -1 }, 'trigger.high'],
    [{ kind: 'zone', low: 10 }, 'trigger.high'],
    [{ kind: 'pullback_confirm', low: 10, high: 11, reference: 0 }, 'trigger.reference'],
    [{ kind: 'pullback_confirm', low: 10, high: 11, reference: -2 }, 'trigger.reference'],
    [{ kind: 'pullback_confirm', low: 10, high: 11, reference: 'abc' }, 'trigger.reference'],
    ['not-json', 'trigger'],
    [42, 'trigger'],
  ]
  for (const [trigger, field] of cases) {
    const r = validateConclusionSchema(okBase({ trigger }))
    assert.equal(r.ok, false, JSON.stringify(trigger))
    assert.ok(fieldsOf(r).includes(field), JSON.stringify(trigger) + ' → ' + JSON.stringify(r.errors))
  }
})

test('watch_until：只接受真实日历日，格式兼容 YYYY-MM-DD / YYYY/M/D / 8 位', () => {
  for (const good of ['2026-12-31', '2026/12/31', '2026-1-5', '20261231', '2028-02-29']) {
    const r = validateConclusionSchema(okBase({ watch_until: good }))
    assert.equal(r.ok, true, String(good) + ' → ' + JSON.stringify(r.errors))
  }
  assert.equal(validateConclusionSchema(okBase({ watch_until: '2026/12/31' })).value.watch_until, '2026-12-31')
  for (const bad of ['2026-02-30', '2026-02-29', '2026-13-01', '2026-00-10', '下周三', '待定', '202611', 20261231.5, true]) {
    const r = validateConclusionSchema(okBase({ watch_until: bad }))
    assert.equal(r.ok, false, String(bad))
    assert.ok(fieldsOf(r).includes('watch_until'), String(bad) + ' → ' + JSON.stringify(r.errors))
  }
  assert.equal(validateConclusionSchema(okBase({ watch_until: null })).ok, true)
})

test('position_tier：normal|very_optimistic，缺省 normal，非法值报错', () => {
  assert.equal(validateConclusionSchema(okBase({ position_tier: 'normal' })).value.position_tier, 'normal')
  assert.equal(validateConclusionSchema(okBase({ position_tier: 'very_optimistic' })).value.position_tier, 'very_optimistic')
  for (const bad of ['aggressive', 'VERY_OPTIMISTIC', 1, '极乐观']) {
    const r = validateConclusionSchema(okBase({ position_tier: bad }))
    assert.equal(r.ok, false, String(bad))
    assert.ok(fieldsOf(r).includes('position_tier'))
  }
})

test('checklist：对象/数组皆可，status 限 通过/拒绝/未知，兼容 approved 布尔', () => {
  const goodShapes = [
    [{ name: '趋势', status: '通过' }, { name: '估值', status: '拒绝' }, { name: '事件', status: '未知' }],
    { 趋势: '通过', 估值: { status: '拒绝' }, 事件: '未知' },
    { items: [{ name: 'a', status: '通过' }, { name: 'b', status: '未知' }] },
    [{ name: 'a', approved: true }, { name: 'b', approved: false }],
    { 趋势: true, 估值: false, 事件: { approved: true } },
    ['通过', '拒绝', '未知'],
    { status: '通过' },
    { approved: false },
    {},
    [],
  ]
  for (const shape of goodShapes) {
    const r = validateConclusionSchema(okBase({ stance: '观察', checklist: shape }))
    assert.equal(r.ok, true, JSON.stringify(shape) + ' → ' + JSON.stringify(r.errors))
  }
  for (const bad of ['bad', 123, [{ name: 'a', status: 'maybe' }], { 趋势: '未知数' }, [{ name: 'a', approved: 'yes' }]]) {
    const r = validateConclusionSchema(okBase({ stance: '观察', checklist: bad }))
    assert.equal(r.ok, false, JSON.stringify(bad))
    assert.ok(fieldsOf(r).some((f) => f.startsWith('checklist')), JSON.stringify(bad) + ' → ' + JSON.stringify(r.errors))
  }
  // 看多 + checklist 明确拒绝 → 硬错误
  const rejected = validateConclusionSchema(okBase({ stance: '看多', checklist: [{ name: '趋势', status: '拒绝' }] }))
  assert.equal(rejected.ok, false)
  assert.ok(fieldsOf(rejected).includes('checklist'), JSON.stringify(rejected.errors))
  // 未知不是明确拒绝：看多不因未知直接报错（very_optimistic 由守卫压回 normal）
  const unknown = validateConclusionSchema(okBase({ stance: '看多', checklist: [{ name: '趋势', status: '未知' }] }))
  assert.equal(unknown.ok, true, JSON.stringify(unknown.errors))
})

test('applyGuardRules：event high + 看多 → 强制观察并记 validator_issues，原对象不变', () => {
  const original = okBase({ position_tier: 'very_optimistic', confidence: 0.9, checklist: [{ status: '通过' }] })
  const before = JSON.stringify(original)
  const r = applyGuardRules(original, { eventCard: verifiedHigh })
  assert.equal(r.block.stance, '观察')
  assert.equal(r.block.event_risk_level, 'high')
  assert.equal(r.block.data_status, '已核实')
  assert.equal(r.block.position_tier, 'normal', 'high 风险不得保留 very_optimistic')
  assert.equal(r.degraded, true)
  assert.ok(r.issues.length >= 1)
  assert.ok(r.issues.some((s) => /高风险/.test(s) && /观察/.test(s)), JSON.stringify(r.issues))
  assert.equal(JSON.stringify(original), before, '不得修改原始 block')
  // 非看多不改 stance
  const hold = applyGuardRules(okBase({ stance: '持有', target: 12, stop: 10, buy_low: null, buy_high: null, trigger: null }), { eventCard: verifiedHigh })
  assert.equal(hold.block.stance, '持有')
  assert.equal(hold.block.event_risk_level, 'high')
  assert.equal(hold.degraded, false)
})

test('applyGuardRules：事件缺失/未知/部分缺源 → data_status 待核实、issue、禁 very_optimistic', () => {
  const cards = [
    undefined,
    null,
    { risk_level: 'unknown', flags: [], sources_ok: ['em_bignews'], sources_missing: ['em_operations', 'em_predict'] },
    { risk_level: 'low', flags: [], sources_ok: ['em_bignews', 'em_operations'], sources_missing: ['em_predict'] },
  ]
  for (const card of cards) {
    const r = applyGuardRules(veryOpt(), { eventCard: card })
    assert.equal(r.block.data_status, '待核实', JSON.stringify(card))
    assert.equal(r.block.event_risk_level, 'unknown', JSON.stringify(card))
    assert.equal(r.block.position_tier, 'normal')
    assert.equal(r.block.stance, '看多', '缺源不直接改 stance')
    assert.equal(r.degraded, true)
    assert.ok(r.issues.some((s) => /待核实|缺源|缺失/.test(s)), JSON.stringify(r.issues))
    assert.ok(r.issues.some((s) => /very_optimistic|极乐观|normal/.test(s)), JSON.stringify(r.issues))
  }
})

test('applyGuardRules：very_optimistic 需高置信 + checklist 全通过且非未知/缺失', () => {
  // 三路已验证无雷 + conf 0.9 + 全通过 → 保留 very_optimistic
  const keep = applyGuardRules(veryOpt(), { eventCard: verifiedLow })
  assert.equal(keep.block.position_tier, 'very_optimistic')
  assert.equal(keep.block.data_status, '已核实')
  assert.equal(keep.degraded, false)
  // 边界 0.8 保留；0.799 降 normal
  assert.equal(applyGuardRules(veryOpt({ confidence: 0.8 }), { eventCard: verifiedLow }).block.position_tier, 'very_optimistic')
  const lowConf = applyGuardRules(veryOpt({ confidence: 0.799 }), { eventCard: verifiedLow })
  assert.equal(lowConf.block.position_tier, 'normal')
  assert.equal(lowConf.degraded, true)
  assert.ok(lowConf.issues.some((s) => /confidence/.test(s)))
  // 缺 confidence / 非数
  for (const conf of [undefined, null, 'abc', 1.2]) {
    const b = veryOpt(); delete b.confidence
    if (conf !== undefined) b.confidence = conf
    const r = applyGuardRules(b, { eventCard: verifiedLow })
    assert.equal(r.block.position_tier, 'normal', String(conf))
  }
  // checklist 有拒绝 / 未知 / 缺失 / 空 / 非白名单 → 降 normal
  for (const checklist of [
    [{ status: '通过' }, { status: '拒绝' }],
    [{ status: '通过' }, { status: '未知' }],
    { 趋势: '通过', 估值: '拒绝' },
    [{ approved: true }, { approved: false }],
    [],
    {},
    undefined,
    [{ status: '乱写' }],
    'bad',
  ]) {
    const b = veryOpt()
    if (checklist === undefined) delete b.checklist
    else b.checklist = checklist
    const r = applyGuardRules(b, { eventCard: verifiedLow })
    assert.equal(r.block.position_tier, 'normal', JSON.stringify(checklist))
    assert.equal(r.degraded, true, JSON.stringify(checklist))
    assert.ok(r.issues.some((s) => /checklist/.test(s)), JSON.stringify(r.issues))
  }
  // medium 且来源完整：不强制降档（仅 high/待核实禁止）
  const medCard = { risk_level: 'medium', flags: [], sources_ok: ['em_bignews', 'em_operations', 'em_predict'], sources_missing: [] }
  const med = applyGuardRules(veryOpt(), { eventCard: medCard })
  assert.equal(med.block.position_tier, 'very_optimistic')
  assert.equal(med.block.data_status, '已核实')
})
