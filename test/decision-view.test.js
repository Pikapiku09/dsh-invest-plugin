// P1 概览「今日行动卡」：排序、分层文案、分区与人工意向（纯函数，不依赖 DOM）
// 契约见 docs/今日行动卡判定与展示方案.md（行动卡分层）与 task-fe
import test from 'node:test'
import assert from 'node:assert/strict'

const {
  DECISION_ORDER, decisionRank, sortDecisions, visibleDecisions, hiddenCount,
  partitionDecisions, intentLabel, planText, buildConfirmPayload, intentReasonError,
  acceptBlockedReason, sameDecisionTarget, blockerView, researchStanceText, holdingRiskView, decisionTone,
} = await import('../web/src/decision.ts')

test('排序：禁止执行 → 可试仓 → 待人工确认 → 计划失效 → 等待触发 → 未形成买入计划', () => {
  assert.deepEqual(DECISION_ORDER, ['禁止执行', '可试仓', '待人工确认', '计划失效', '等待触发', '未形成买入计划'])
  const items = ['未形成买入计划', '等待触发', '计划失效', '待人工确认', '可试仓', '禁止执行'].map((action, i) => ({ action, id: i }))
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

test('排序：看空研究立场紧跟真阻断，但仍排在禁止执行之后，且同档稳定', () => {
  const items = [
    { action: '可试仓', id: 'buy', researchStance: null },
    { action: '等待触发', id: 'bear-1', researchStance: { bearish: true } },
    { action: '禁止执行', id: 'block', researchStance: { bearish: true } },
    { action: '未形成买入计划', id: 'gap' },
    { action: '等待触发', id: 'bear-2', researchStance: { bearish: true } },
    { action: '待人工确认', id: 'manual' },
  ]
  const out = sortDecisions(items).map((x) => x.id)
  assert.deepEqual(out, ['block', 'bear-1', 'bear-2', 'buy', 'manual', 'gap'])
  // decisionRank 只表达档位，不负责排序
  assert.ok(decisionRank({ action: '禁止执行', researchStance: { bearish: true } }) < decisionRank({ action: '等待触发', researchStance: { bearish: true } }))
  assert.ok(decisionRank({ action: '等待触发', researchStance: { bearish: true } }) < decisionRank({ action: '可试仓' }))
  assert.ok(decisionRank({ action: '未形成买入计划' }) > decisionRank({ action: '等待触发' }))
  assert.ok(decisionRank({ action: '未知档位' }) > decisionRank({ action: '未形成买入计划' }))
})

test('概览高频区默认最多 3 张，其余不占首屏；hiddenCount 报出剩余条数', () => {
  const many = Array.from({ length: 5 }, (_, i) => ({ action: '等待触发', code: String(i) }))
  assert.equal(visibleDecisions(many).length, 3)
  assert.equal(visibleDecisions(many, 2).length, 2)
  assert.deepEqual(visibleDecisions([]), [])
  assert.equal(hiddenCount(many), 2)
  assert.equal(hiddenCount(many, 5), 0)
  assert.equal(hiddenCount(many, 8), 0)
  assert.equal(hiddenCount([]), 0)
  assert.equal(hiddenCount(many, 0), 5)
})

test('已处理分区：优先服务端 handled；旧接口按「放弃且无生效持仓风险」兜底', () => {
  const items = [
    { code: 'A', handled: true, userDecision: '放弃' },
    { code: 'B', handled: false, userDecision: '放弃', holdingRisk: { active: true } },
    { code: 'C', userDecision: '放弃', holdingRisk: { active: true } },
    { code: 'D', userDecision: '放弃', holdingRisk: { active: false } },
    { code: 'E', userDecision: '延后复核' },
    { code: 'F' },
  ]
  const out = partitionDecisions(items)
  assert.deepEqual(out.handled.map((x) => x.code), ['A', 'D'])
  assert.deepEqual(out.active.map((x) => x.code), ['B', 'C', 'E', 'F'])
  assert.deepEqual(partitionDecisions(undefined), { active: [], handled: [] })
})

test('意向展示名：延后复核 → 暂不处理，其余保持原值', () => {
  assert.equal(intentLabel('延后复核'), '暂不处理')
  assert.equal(intentLabel('放弃'), '放弃')
  assert.equal(intentLabel('接受'), '接受')
  assert.equal(intentLabel(''), '')
  assert.equal(intentLabel(null), '')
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

test('理由必填：放弃 / 暂不处理不写理由不得提交，接受可选', () => {
  assert.equal(intentReasonError('接受', ''), null)
  assert.equal(intentReasonError('接受', '   '), null)
  assert.match(String(intentReasonError('放弃', '')), /理由/)
  assert.match(String(intentReasonError('延后复核', '   ')), /理由/)
  // 参数仍是存储值「延后复核」，但面向用户的文案用「暂不处理」
  assert.match(String(intentReasonError('延后复核', '')), /暂不处理/)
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
  assert.match(String(acceptBlockedReason('未形成买入计划')), /买入计划/)
  assert.match(String(acceptBlockedReason('未形成买入计划')), /触发条件/)
  assert.ok(String(acceptBlockedReason('')).length > 0)
  assert.ok(String(acceptBlockedReason('未知档位')).length > 0)
})

test('阻断分层：计划缺口不进红框，旧接口也不把机器码当文案', () => {
  const fresh = blockerView({
    blockerDetails: [
      { code: 'buy_zone_missing', text: '缺少买入区间', kind: 'plan' },
      { code: 'trigger_missing', text: '缺少触发条件', kind: 'plan' },
      { code: 'cash_insufficient', text: '可用资金不足', kind: 'risk' },
    ],
    blockers: ['buy_zone_missing', 'trigger_missing', 'cash_insufficient'],
    reasons: ['缺少买入区间', '缺少触发条件', '可用资金不足'],
  })
  assert.deepEqual(fresh.plan, ['缺少买入区间', '缺少触发条件'])
  assert.deepEqual(fresh.risk, [{ code: 'cash_insufficient', text: '可用资金不足' }])

  const legacyPlan = blockerView({ blockers: ['buy_zone_missing', 'trigger_missing', 'watch_until_missing'], reasons: ['缺买入区间', '缺触发条件', '缺有效期'] })
  assert.deepEqual(legacyPlan.risk, [])
  assert.match(legacyPlan.plan.join('｜'), /缺买入区间/)
  assert.doesNotMatch(JSON.stringify(legacyPlan), /buy_zone_missing|trigger_missing|watch_until_missing/)

  const legacyRisk = blockerView({ blockers: ['price_untrusted', 'buy_zone_missing'], reasons: ['价格不可信', '缺买入区间'] })
  assert.equal(legacyRisk.risk.length, 1)
  assert.match(legacyRisk.risk[0].text, /价格不可信/)

  assert.deepEqual(blockerView({}), { risk: [], plan: [] })
})

test('研究立场文案：原文存在即标「立场无效」，未明不装成正常立场', () => {
  assert.deepEqual(researchStanceText({ stance: '减仓' }), { text: '减仓', invalid: false })
  assert.deepEqual(researchStanceText({ stance: null, raw: '持有/部分减仓' }), { text: '立场无效：持有/部分减仓', invalid: true })
  assert.deepEqual(researchStanceText({ stance: '未明' }), { text: '未明', invalid: true })
  // 复合写法即使没带 raw，也不能按首词猜成单一立场
  assert.deepEqual(researchStanceText({ stance: '持有/部分减仓' }), { text: '立场无效：持有/部分减仓', invalid: true })
  assert.deepEqual(researchStanceText({ stance: '减仓 并 观察' }), { text: '立场无效：减仓 并 观察', invalid: true })
  assert.deepEqual(researchStanceText(null), { text: '未明', invalid: true })
})

test('持仓风险视图：执行价与研究价并列，冲突只提示不改价位', () => {
  const view = holdingRiskView({
    rule: '档案执行规则',
    exec: { stop: 5.75, target: 17.06, stop_basis: '成本线', target_basis: 'MA20', trim_line: null, trailing_stop: null, shares: 1500 },
    research: { stop: 6.293, target: 21.5 },
    conflict: { stop: true, target: true },
    todaySignal: { kind: 'target', at: '2026-12-02T07:10:44Z' },
    active: true,
  })
  assert.equal(view.rule, '档案执行规则')
  assert.deepEqual(view.rows.map((r) => r.label), ['止损', '止盈'])
  assert.equal(view.rows[0].exec, '5.75')
  assert.equal(view.rows[0].research, '6.293')
  assert.equal(view.rows[0].conflict, true)
  assert.equal(view.rows[1].exec, '17.06')
  assert.match(view.conflicts.join('｜'), /执行以档案为准/)
  assert.equal(view.signal.label, '止盈')
  assert.equal(view.active, true)
  const noSignal = holdingRiskView({ exec: { stop: null, target: null }, research: { stop: null, target: null }, conflict: {} })
  assert.equal(noSignal.signal, null)
  assert.equal(noSignal.rows[0].exec, '—')
  assert.equal(noSignal.active, false)
})

test('卡片色调：红色只给禁止执行，未形成计划与失效用灰、看空靠研究层单独提示', () => {
  assert.equal(decisionTone('禁止执行'), 'bad')
  assert.equal(decisionTone('可试仓'), 'good')
  assert.equal(decisionTone('待人工确认'), 'warn')
  assert.equal(decisionTone('计划失效'), 'muted')
  assert.equal(decisionTone('未形成买入计划'), 'muted')
  assert.equal(decisionTone('等待触发'), 'info')
  assert.equal(decisionTone('未知档位'), 'info')
  assert.equal(decisionTone(null), 'info')
})

test('重绘恢复输入焦点时按 code+signature 定位，不能落到第一张同字段的卡', () => {
  const a = { code: '600519.SH', signature: 'sig-a' }
  assert.equal(sameDecisionTarget(a, { code: '600519.SH', signature: 'sig-a' }), true)
  assert.equal(sameDecisionTarget(a, { code: '600519.SH', signature: 'sig-b' }), false)
  assert.equal(sameDecisionTarget(a, { code: '000001.SZ', signature: 'sig-a' }), false)
  assert.equal(sameDecisionTarget({}, {}), true)
})
