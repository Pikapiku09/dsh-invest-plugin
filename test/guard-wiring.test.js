// 流水线接线测试（不调模型、不发真实网络）：
// 事件排雷卡注入 / 缺源待核实 / high 强制观察写入结论库并同步档案 / 结论 Schema 重试与降级。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../packages/dsh-invest/lib/index.js'

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'invest-guard-wiring-'))
const storeDir = path.join(base, '.dsh-invest', 'store')
fs.mkdirSync(storeDir, { recursive: true })
process.env.DSH_INVEST_BASE_DIR = base
process.env.DSH_INVEST_SKIP_REINDEX = '1'
process.env.DSH_INVEST_WATCH_DAILY = '0'
process.env.DSH_INVEST_SKIP_STOCK_NOTES = '1'
process.env.DSH_INVEST_AUTO_CURATE = '0'

const watchlistPath = path.join(storeDir, 'watchlist.json')
const conclusionsPath = path.join(storeDir, 'conclusions.jsonl')
const stageOutputs = []
const stagePrompts = []
const stageLabels = []
let tool = null

const fakeFs = {
  resolve: async (p) => p,
  readText: async (p) => fs.readFileSync(p, 'utf8'),
  writeText: async (p, text) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text, 'utf8') },
}
const parent = { session: { append() {} }, options: { provider: 'p', model: 'm' } }
apply({
  get(name) {
    if (name === 'fs') return fakeFs
    if (name === 'sandboxPolicy') return { resolve: () => ({}) }
    if (name === 'subagents') return {
      start: (modeOrSpec, maybeSpec) => {
        const spec = maybeSpec || modeOrSpec || {}
        const text = Array.isArray(spec && spec.prompt) ? spec.prompt.map((b) => (b && b.text) || '').join('\n') : String(spec && spec.prompt || '')
        stagePrompts.push(text)
        stageLabels.push(String(spec && spec.label || ''))
        return { result: Promise.resolve({ stopReason: 'stop', output: [{ type: 'text', text: stageOutputs.shift() || '（无内容）' }] }) }
      },
    }
    if (name === 'agents') return { roots: () => [parent], create: async () => ({ agent: parent, dispose: async () => {} }) }
    if (name === 'llm') return { listProviders: () => [], listModels: async () => [], resolveCallConfig: async () => ({}) }
    return undefined
  },
  effect(fn) { fn() },
  webServer: { register: () => () => {} },
  tools: { register: (t) => { tool = t; return () => {} } },
  systemPrompt: { section: () => {} },
}, {})

const run = (args) => tool.execute(args, { callId: 'guard_wire_' + Math.random().toString(36).slice(2), agent: parent, signal: new AbortController().signal })
const reset = () => {
  stageOutputs.length = 0
  stagePrompts.length = 0
  stageLabels.length = 0
  for (const f of [watchlistPath, conclusionsPath]) { try { fs.rmSync(f, { force: true }) } catch { /* ignore */ } }
  delete process.env.DSH_INVEST_EVENTS
  delete process.env.DSH_INVEST_SKIP_EVENTS
}
const readWatchlist = () => JSON.parse(fs.readFileSync(watchlistPath, 'utf8'))
const findItem = (code) => (readWatchlist().items || []).find((it) => it.code === code)
const readConclusions = () => fs.existsSync(conclusionsPath)
  ? fs.readFileSync(conclusionsPath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  : []
const blockText = (obj) => '【结论结构化】' + JSON.stringify(obj)
const pad = (tag) => (tag + '：' + '分析正文'.repeat(40))

test.after(() => fs.rmSync(base, { recursive: true, maxRetries: 5, retryDelay: 100 }))

test('事件卡注入提示词 + 缺源待核实：very_optimistic 被压回 normal 并记录新字段（SKIP 不发网络）', async () => {
  reset()
  process.env.DSH_INVEST_SKIP_EVENTS = '1'
  stageOutputs.push(pad('深度报告') + '\n' + blockText({
    code: '600519.SH', stance: '看多', confidence: 0.9,
    target: 13, stop: 9, buy_low: 10, buy_high: 11,
    trigger: { kind: 'zone', low: 10, high: 11 }, watch_until: '2026-12-31',
    position_tier: 'very_optimistic',
    checklist: [{ name: '趋势', status: '通过' }, { name: '风险', status: '通过' }],
    thesis: '测试', invalidate_if: '跌破 9',
  }))
  stageOutputs.push('（二次总结占位）')
  const r = await run({ mode: '个股', question: '600519.SH 深度分析', roles: ['深度'] })
  assert.ok(!r.error, String(r.error))
  // 1) 事件卡注入阶段提示词（在账本/历史之前）
  assert.ok(stagePrompts.length >= 2)
  const stagePrompt = stagePrompts[0]
  assert.ok(stagePrompt.includes('【防守型事件排雷卡｜确定性取数】'), '提示词应注入事件排雷卡')
  assert.ok(stagePrompt.includes('600519.SH'))
  assert.match(stagePrompt, /事件风险等级：unknown（【待核实】）/)
  assert.match(stagePrompt, /缺源【待核实】：em_bignews、em_operations、em_predict/)
  // 2) 结论照常落库但被守卫降档留痕
  const out = r.outputs[0]
  assert.equal(out.ok, true)
  assert.equal(out.degraded, undefined)
  const diag = r.conclusionsPersist
  assert.equal(diag.written, 1)
  assert.equal(diag.failed, 0)
  assert.deepEqual(diag.issues, [], '守卫 issues 不进 diag.issues，保持旧断言兼容')
  const line = readConclusions().find((l) => l.code === '600519.SH')
  assert.ok(line, '结论应落库')
  assert.equal(line.stance, '看多', '缺源不直接改 stance')
  assert.equal(line.position_tier, 'normal', '待核实不得 very_optimistic')
  assert.equal(line.data_status, '待核实')
  assert.equal(line.event_risk_level, 'unknown')
  assert.equal(line.degraded, true)
  assert.ok(Array.isArray(line.validator_issues) && line.validator_issues.some((s) => /待核实|缺源/.test(s)), JSON.stringify(line.validator_issues))
  assert.ok(line.validator_issues.some((s) => /极乐观|very_optimistic|normal/.test(s)), JSON.stringify(line.validator_issues))
  assert.equal(line.target, 13)
  assert.equal(line.stop, 9)
  // 3) 档案同步照常建立观察档案
  const it = findItem('600519.SH')
  assert.ok(it, '看多结论应建观察档案')
  assert.equal(it.state, '观察')
  assert.equal(it.watch.stance, '看多')
})

test('事件 high + 看多：强制 stance=观察 写入结论库并同步档案（三路真实 payload 形状经 stub fetch）', async () => {
  reset()
  process.env.DSH_INVEST_EVENTS = '1'
  const originalFetch = globalThis.fetch
  const requested = []
  // 未来第 5 天（中国日历日）大比例解禁 5% → high
  const liftDate = new Date(Date.now() + 8 * 3600 * 1000 + 5 * 86400000).toISOString().slice(0, 10)
  const bignews = { xsjj: [{ LIFT_DATE: liftDate + ' 00:00:00', TOTAL_SHARES_RATIO: 5, LIFT_TYPE: '首发限售股份', LIFT_NUM: 1234567 }], sdgdcgbd: [], ggcgbd: [], wgcl: [], dstx: { code: 0, data: [] } }
  const operations = { zxgg: [] }
  const predict = { result: { data: [] }, success: true }
  globalThis.fetch = async (url) => {
    const u = String(url)
    requested.push(u)
    const body = u.includes('CompanyBigNews') ? JSON.stringify(bignews)
      : u.includes('OperationsRequired') ? 'cb(' + JSON.stringify(operations) + ');'
        : u.includes('RPT_PUBLIC_OP_NEWPREDICT') ? JSON.stringify(predict)
          : ''
    return { ok: true, status: 200, text: async () => body }
  }
  try {
    stageOutputs.push(pad('深度报告') + '\n' + blockText({
      code: '600123.SH', stance: '看多', confidence: 0.88,
      target: 13, stop: 9, buy_low: 10, buy_high: 11,
      trigger: { kind: 'zone', low: 10, high: 11 }, watch_until: '2026-12-31',
      thesis: '测试', invalidate_if: '跌破 9',
    }))
    stageOutputs.push('（二次总结占位）')
    const r = await run({ mode: '个股', question: '600123.SH 深度分析', roles: ['深度'] })
    assert.ok(!r.error, String(r.error))
    assert.equal(requested.length, 3, '应只请求该票三路东财接口')
    assert.ok(requested.some((u) => u.includes('CompanyBigNews') && u.includes('SH600123')))
    assert.ok(requested.some((u) => u.includes('OperationsRequired') && u.includes('SH600123')))
    assert.ok(requested.some((u) => u.includes('RPT_PUBLIC_OP_NEWPREDICT') && u.includes('%22600123%22')))
    const stagePrompt = stagePrompts[0]
    assert.ok(stagePrompt.includes('【防守型事件排雷卡｜确定性取数】'))
    assert.match(stagePrompt, /事件风险等级：high/)
    assert.match(stagePrompt, /\[high\] unlock：未来20日内限售解禁/)
    assert.match(stagePrompt, /em_bignews/)
    assert.match(stagePrompt, /缺源【待核实】：无/)
    const line = readConclusions().find((l) => l.code === '600123.SH')
    assert.ok(line)
    assert.equal(line.stance, '观察', 'high 风险 + 看多强制降为观察')
    assert.equal(line.event_risk_level, 'high')
    assert.equal(line.data_status, '已核实')
    assert.equal(line.position_tier, 'normal')
    assert.equal(line.degraded, true)
    assert.ok(line.validator_issues.some((s) => /高风险/.test(s) && /观察/.test(s)), JSON.stringify(line.validator_issues))
    const it = findItem('600123.SH')
    assert.ok(it, '降级后的观察结论应同步建档')
    assert.equal(it.state, '观察')
    assert.equal(it.watch.stance, '观察', '档案同步的是降级后的 stance')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('结论 Schema 第一次失败带字段错误重试一次；第二次仍错返回 ok:true + degraded + note，不落库', async () => {
  reset()
  process.env.DSH_INVEST_SKIP_EVENTS = '1'
  const bad = (tag) => pad(tag) + '\n' + blockText({
    code: '600519.SH', stance: '看多', confidence: 0.8,
    target: 8, stop: 9, buy_low: 10, buy_high: 11, // 目标价低于止损/买区 → 价格次序硬错误
    trigger: { kind: 'zone', low: 10, high: 11 }, watch_until: '2026-12-31',
  })
  stageOutputs.push(bad('第一次'), bad('第二次'), '（二次总结占位）')
  const r = await run({ mode: '个股', question: '600519.SH 结论校验', roles: ['深度'] })
  assert.ok(!r.error, '格式校验失败不能把整份报告判失败：' + String(r.error))
  // 深度阶段 + 重试一次 + 二次总结占位
  assert.equal(stagePrompts.length, 3, '应恰好重试一次后进入总结')
  assert.equal(stageLabels[1], '股票深度分析师(重试)')
  assert.ok(stagePrompts[1].includes('【上次执行失败，错误信息】'))
  assert.ok(stagePrompts[1].includes('【结论结构化校验失败】'))
  assert.ok(stagePrompts[1].includes('target'))
  const out = r.outputs[0]
  assert.equal(out.ok, true, '第二次仍错报告保留')
  assert.equal(out.degraded, true)
  assert.match(out.note, /结论校验降级：/)
  assert.match(out.note, /target/)
  assert.ok(out.text.includes('第二次'), '保留的是第二次报告正文')
  // 结论硬错误不落库，诊断可见字段错误
  const diag = r.conclusionsPersist
  assert.equal(diag.written, 0)
  assert.equal(diag.failed, 1)
  assert.equal(readConclusions().length, 0)
  assert.ok(diag.issues.some((s) => /结论结构化校验失败/.test(s) && /target/.test(s)), JSON.stringify(diag.issues))
})

test('confidence 越界重试后仍错：persist 兼容降级落库，confidence=null、执行价全清、degraded + validator_issues', async () => {
  reset()
  process.env.DSH_INVEST_SKIP_EVENTS = '1'
  const bad = (tag) => pad(tag) + '\n' + blockText({
    code: '600519.SH', stance: '看多', confidence: 3.5,
    target: 13, stop: 9, buy_low: 10, buy_high: 11,
    trigger: { kind: 'zone', low: 10, high: 11 }, watch_until: '2026-12-31',
  })
  stageOutputs.push(bad('第一次'), bad('第二次'), '（二次总结占位）')
  const r = await run({ mode: '个股', question: '600519.SH 置信度兼容', roles: ['深度'] })
  assert.ok(!r.error, String(r.error))
  assert.equal(stagePrompts.length, 3, '仍按新契约重试一次')
  assert.ok(stagePrompts[1].includes('【结论结构化校验失败】') && stagePrompts[1].includes('confidence'))
  const out = r.outputs[0]
  assert.equal(out.ok, true)
  assert.equal(out.degraded, true)
  assert.match(out.note, /结论校验降级：/)
  const diag = r.conclusionsPersist
  assert.equal(diag.written, 1)
  assert.equal(diag.failed, 0)
  const line = readConclusions().find((l) => l.code === '600519.SH')
  assert.ok(line, 'confidence 兼容降级仍落库')
  assert.equal(line.confidence, null, '越界置信度置 null')
  assert.equal(line.degraded, true)
  assert.ok(line.validator_issues.some((s) => /confidence/.test(s)), JSON.stringify(line.validator_issues))
  for (const f of ['target', 'stop', 'buy_low', 'buy_high', 'trigger']) assert.equal(line[f], null, f + ' 应清空')
})

test('结论 Schema 第一次失败、第二次修正：重试后正常落库且不标 degraded', async () => {
  reset()
  process.env.DSH_INVEST_SKIP_EVENTS = '1'
  stageOutputs.push(pad('第一次') + '\n' + blockText({ code: '600519.SH', stance: '观察', confidence: 1.5, trigger: { kind: 'zone', low: 10, high: 11 }, stop: 9, target: 13 }))
  stageOutputs.push(pad('第二次修正') + '\n' + blockText({ code: '600519.SH', stance: '观察', confidence: 0.7, trigger: { kind: 'zone', low: 10, high: 11 }, stop: 9, target: 13, watch_until: '2026-12-31', buy_low: 10, buy_high: 11 }))
  stageOutputs.push('（二次总结占位）')
  const r = await run({ mode: '个股', question: '600519.SH 重试修正', roles: ['深度'] })
  assert.ok(!r.error, String(r.error))
  assert.equal(stagePrompts.length, 3)
  assert.ok(stagePrompts[1].includes('confidence'))
  const out = r.outputs[0]
  assert.equal(out.ok, true)
  assert.equal(out.degraded, undefined)
  assert.ok(!/结论校验降级/.test(out.note || ''))
  const line = readConclusions().find((l) => l.code === '600519.SH')
  assert.ok(line, '修正后的结论应落库')
  assert.equal(line.stance, '观察')
  assert.equal(line.confidence, 0.7)
  assert.equal(r.conclusionsPersist.written, 1)
  assert.equal(r.conclusionsPersist.failed, 0)
})

test('无效/复合立场：沿用旧行为落库为「未明」审计记录，但执行价全清、degraded + validator_issues；不触发重试', async () => {
  reset()
  process.env.DSH_INVEST_SKIP_EVENTS = '1'
  stageOutputs.push(pad('深度') + '\n' + blockText({
    code: '002815.SZ', stance: '持有/部分减仓', target: 21.5, stop: 17.4,
    buy_low: 22, buy_high: 23, watch_until: '2026-12-31',
    trigger: { kind: 'zone', low: 22, high: 23 }, thesis: '复合写法', invalidate_if: '旧失效',
  }))
  stageOutputs.push('（二次总结占位）')
  const r = await run({ mode: '个股', question: '002815.SZ 复核', roles: ['深度'] })
  assert.ok(!r.error, String(r.error))
  assert.equal(stagePrompts.length, 2, '无效立场不得触发 runStage 重试')
  const line = readConclusions().find((l) => l.code === '002815.SZ')
  assert.ok(line, '沿用旧行为保留未明审计记录')
  assert.equal(line.stance, '未明')
  assert.equal(line.stance_raw, '持有/部分减仓')
  assert.equal(line.stance_composite, true)
  assert.equal(line.target, null)
  assert.equal(line.stop, null)
  assert.equal(line.buy_low, null)
  assert.equal(line.buy_high, null)
  assert.equal(line.trigger, null)
  assert.equal(line.degraded, true)
  assert.ok(Array.isArray(line.validator_issues) && line.validator_issues.some((s) => /stance|立场/.test(s)), JSON.stringify(line.validator_issues))
  const diag = r.conclusionsPersist
  assert.equal(diag.written, 1)
  assert.equal(diag.failed, 0)
})
