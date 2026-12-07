// 今日行动卡（P0 语义纠偏）：区分「没有买入计划」与「计划被真阻断」
//
// 为什么单独锁这些语义：
//   ① 满屏红框把「信息不全」渲染成「风险」，用户会误以为 14 只是 14 笔待办；
//   ② 看空立场被买入门槛吞掉后，研究观点在行动卡上完全不可见；
//   ③ 持仓风险必须同时给出研究价与执行价，否则「研究止损 6.29 / 执行止损 5.75」这类
//      差异会被用户当成一套规则；
//   ④ 意向去重曾把「放弃 → 延后 → 放弃」的第三次拦成重复，用户改不回放弃。
//
// 这里的用例全部走真实接口（假宿主 + 临时目录），不 mock buildDecisions 内部。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

import { apply } from '../packages/dsh-invest/lib/index.js'
import {
  PLAN_GAP_BLOCKERS, BLOCKER_LABELS, BEARISH_STANCES, classifyBlockers, blockerDetails,
} from '../packages/dsh-invest/lib/decision.js'

const pad = (n) => String(n).padStart(2, '0')
const localYmd = (d = new Date()) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
const futureYmd = (days = 5) => { const d = new Date(); d.setDate(d.getDate() + days); return localYmd(d) }
const nowIso = () => new Date().toISOString()

function watchItem(code, name, watch, position, monitor, state = '观察') {
  return {
    code, name, state,
    watch: {
      buy_low: null, buy_high: null, ideal_buy: null, buy_qty: null,
      invalidate_if: '', thesis: '', stance: '观察', target: null, stop: null,
      watch_until: null, trigger: null, created_at: null, last_conclusion_ts: null,
      ...watch,
    },
    position: {
      cost: null, shares: null, stop: null, target: null,
      add_low: null, add_high: null, trim_line: null, trailing_stop: null,
      ...position,
    },
    monitor: {
      current_price: null, refreshed_at: null, dist_buy_pct: null, dist_stop_pct: null,
      notify: true, last_signal_key: '', last_signal_at: null,
      ...monitor,
    },
  }
}

const conclusionOf = (over = {}) => Object.assign({
  code: '600519.SH', name: '贵州茅台', ts: '2026-12-01T01:30:00.000Z', stance: '看多',
  buy_low: 9.5, buy_high: 10.5, stop: 9, target: 13,
  watch_until: futureYmd(5),
  trigger: { kind: 'zone', low: 9.5, high: 10.5, reference: null },
  thesis: '核心逻辑', counter_case: '反方理由', invalidate_if: '跌破失效',
}, over)

const THEMES = { caps: { theme_pct: 40 }, themes: { '白酒': { codes: ['600519.SH'] } } }

const SESSION_OPEN = Date.parse('2026-12-01T10:00:00+08:00')
const freeze = (t, ms = SESSION_OPEN) => t.mock.timers.enable({ apis: ['Date'], now: ms })

function makeHarness(opts = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'invest-card-semantics-'))
  const storeDir = path.join(base, '.dsh-invest', 'store')
  fs.mkdirSync(storeDir, { recursive: true })
  fs.mkdirSync(path.join(base, 'scripts'), { recursive: true })
  process.env.DSH_INVEST_BASE_DIR = base
  // 测试环境不调度自动日检、不重建索引（避免定时器与外部脚本拖住临时目录）
  process.env.DSH_INVEST_WATCH_DAILY = '0'
  process.env.DSH_INVEST_SKIP_REINDEX = '1'

  fs.writeFileSync(path.join(base, 'scripts', 'realtime_quote.py'), [
    'import json, sys',
    'out = []',
    'for c in sys.argv[1:]:',
    '    d = "".join(ch for ch in c if ch.isdigit())[:6]',
    '    out.append({"code": d, "price": 10.0})',
    'print(json.dumps({"ok": True, "quotes": out, "fetched_at": "2026-12-01T10:00:00+08:00"}))',
  ].join('\n'))

  fs.writeFileSync(path.join(storeDir, 'watchlist.json'), JSON.stringify({
    version: 1, updated_at: '2026-12-01T09:00:00.000Z',
    items: opts.items || [watchItem('600519.SH', '贵州茅台',
      { buy_low: 9.5, buy_high: 10.5, stop: 9, target: 13, buy_qty: 500, watch_until: futureYmd(5), trigger: { kind: 'zone', low: 9.5, high: 10.5, reference: null }, thesis: '核心逻辑', stance: '看多' },
      {}, { current_price: 10, refreshed_at: nowIso() })],
  }, null, 2))

  const conclusions = opts.conclusions === undefined ? [conclusionOf()] : opts.conclusions
  fs.writeFileSync(path.join(storeDir, 'conclusions.jsonl'), conclusions.map((c) => JSON.stringify(c)).join('\n') + '\n')
  fs.writeFileSync(path.join(base, '.dsh-invest', '持仓.json'), JSON.stringify({
    version: 1, updated_at: '2026-12-01T09:00:00.000Z',
    account: opts.account || { total_asset: 100000, cash: 50000 },
    positions: opts.positions || [],
  }, null, 2))
  if (opts.themes !== null) fs.writeFileSync(path.join(storeDir, 'themes.json'), JSON.stringify(opts.themes || THEMES, null, 2))

  const registered = []
  const fakeFs = {
    resolve: async (p) => p,
    readText: async (p) => fs.readFileSync(p, 'utf8'),
    writeText: async (p, text) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text) },
  }
  const ctx = {
    get(name) {
      if (name === 'fs') return fakeFs
      if (name === 'sandboxPolicy') return { resolve: () => ({}) }
      if (name === 'agents') return { roots: () => [], create: async () => { throw new Error('unused') } }
      if (name === 'llm') return { listProviders: () => [], listModels: async () => [], resolveCallConfig: async () => ({}) }
      return undefined
    },
    effect(fn) { fn() },
    webServer: { register: (route) => { registered.push(route); return () => {} } },
    tools: { register: () => () => {} },
    systemPrompt: { section: () => {} },
  }
  apply(ctx, {})

  async function call(method, pathAndQuery, body) {
    const route = registered.find((item) => item.path === pathAndQuery.split('?')[0])
    assert.ok(route, '路由未注册：' + pathAndQuery)
    const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body))]
    const req = {
      method, url: pathAndQuery,
      socket: { remoteAddress: '127.0.0.1' },
      headers: { host: 'localhost:3080' },
      async *[Symbol.asyncIterator]() { for (const chunk of chunks) yield chunk },
    }
    let status = 0
    let text = ''
    const res = {
      setHeader() {},
      set statusCode(value) { status = value },
      get statusCode() { return status },
      end(value) { text = value === undefined ? '' : String(value) },
    }
    await route.handler(req, res)
    return { status: status || 200, json: text ? JSON.parse(text) : null }
  }

  const decisionsFile = path.join(storeDir, 'decisions.jsonl')
  const readDecisions = () => (fs.existsSync(decisionsFile)
    ? fs.readFileSync(decisionsFile, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l))
    : [])
  return { call, readDecisions, base, cleanup: () => fs.rmSync(base, { recursive: true, force: true }) }
}

// ── 纯函数：阻断码分类与中文标签 ──

test('阻断码分类：只有买入计划缺口才算「没计划」，混入真阻断一律按风险处理', () => {
  assert.ok(PLAN_GAP_BLOCKERS instanceof Set)
  assert.deepEqual([...PLAN_GAP_BLOCKERS].sort(), ['buy_zone_missing', 'stop_missing', 'trigger_missing', 'watch_until_missing'])
  assert.ok(BEARISH_STANCES instanceof Set)
  for (const s of ['减仓', '离场', '拒绝']) assert.ok(BEARISH_STANCES.has(s), s)
  assert.equal(BEARISH_STANCES.has('持有'), false)

  assert.deepEqual(classifyBlockers(['buy_zone_missing', 'trigger_missing']), {
    plan: ['buy_zone_missing', 'trigger_missing'], risk: [], onlyPlanGap: true,
  })
  const mixed = classifyBlockers(['buy_zone_missing', 'price_untrusted'])
  assert.deepEqual(mixed.plan, ['buy_zone_missing'])
  assert.deepEqual(mixed.risk, ['price_untrusted'])
  assert.equal(mixed.onlyPlanGap, false)
  assert.equal(classifyBlockers([]).onlyPlanGap, false, '空阻断不是「没计划」')
})

test('阻断码标签：decision.js 可能产生的每个阻断码都有中文短句，未知码保留 code', () => {
  const known = [
    'conclusion_missing', 'price_untrusted', 'price_snapshot_stale', 'price_snapshot_future',
    'cash_missing', 'cash_invalid', 'total_asset_missing', 'total_asset_invalid',
    'buy_zone_missing', 'buy_zone_invalid', 'buy_zone_inverted',
    'stop_missing', 'stop_invalid', 'stop_inverted',
    'trigger_missing', 'trigger_invalid', 'watch_until_missing', 'watch_until_invalid',
    'regime_defensive', 'exposure_exhausted', 'qty_below_lot',
  ]
  for (const code of known) {
    assert.equal(typeof BLOCKER_LABELS[code], 'string', code + ' 缺中文标签')
    assert.ok(BLOCKER_LABELS[code].trim(), code + ' 标签为空')
  }
  const details = blockerDetails(['buy_zone_missing', 'price_untrusted'])
  assert.deepEqual(details.map((x) => x.code), ['buy_zone_missing', 'price_untrusted'])
  assert.equal(details[0].kind, 'plan')
  assert.equal(details[1].kind, 'risk')
  assert.equal(details[0].text, BLOCKER_LABELS.buy_zone_missing)
  const unknown = blockerDetails(['mystery_code'])
  assert.equal(unknown[0].code, 'mystery_code', '未知码必须保留，便于排查')
  assert.equal(unknown[0].kind, 'risk')
  assert.ok(unknown[0].text && unknown[0].text !== 'mystery_code', '未知码不得直接把代号当文案')
})

// ── 接口：没有买入计划 ≠ 计划被阻断 ──

test('计划缺口：研究立场为「持有」且没有买入计划 → 未形成买入计划，中性说明而不是红框', async (t) => {
  freeze(t)
  const h = makeHarness({
    items: [watchItem('600519.SH', '贵州茅台', { stance: '持有' }, {}, { current_price: 10, refreshed_at: nowIso() })],
    conclusions: [conclusionOf({ stance: '持有', buy_low: null, buy_high: null, stop: null, target: null, watch_until: null, trigger: null })],
  })
  t.after(h.cleanup)
  const { status, json } = await h.call('GET', '/dsh-invest/api/decisions')
  assert.equal(status, 200)
  const item = json.items[0]
  assert.equal(item.action, '未形成买入计划')
  assert.equal(item.planQty, null)
  assert.equal(item.planAmount, null)
  assert.equal(item.planGap.kind, 'none')
  assert.deepEqual(item.planGap.missing, ['买入区间', '触发条件', '有效期', '止损位'])
  assert.equal(item.planGap.text, '未形成买入计划：研究立场为「持有」，没有新增仓位计划')
  assert.equal(item.blockerDetails.length, item.blockers.length)
  assert.ok(item.blockerDetails.every((d) => d.kind === 'plan'))
})

test('计划缺口：看多但缺触发/有效期 → 未形成买入计划（计划待补），不补造触发条件', async (t) => {
  freeze(t)
  const h = makeHarness({
    items: [watchItem('600519.SH', '贵州茅台',
      { buy_low: 9.5, buy_high: 10.5, stop: 9, target: 13, stance: '看多' },
      {}, { current_price: 10, refreshed_at: nowIso() })],
    conclusions: [conclusionOf({ buy_low: 9.5, buy_high: 10.5, stop: 9, target: 13, trigger: null, watch_until: null })],
  })
  t.after(h.cleanup)
  const { json } = await h.call('GET', '/dsh-invest/api/decisions')
  const item = json.items[0]
  assert.equal(item.action, '未形成买入计划')
  assert.equal(item.planGap.kind, 'incomplete')
  assert.deepEqual(item.planGap.missing, ['触发条件', '有效期'])
  assert.equal(item.planGap.text, '买入计划待补：缺少触发条件、有效期')
  assert.equal(item.trigger, null, '绝不凭买区补造触发条件')
  assert.equal(item.watch_until, null, '绝不按默认交易日数补造有效期')
})

test('计划缺口：结论带了买区字段但立场是「持有」 → 仍按待补处理', async (t) => {
  freeze(t)
  const h = makeHarness({
    items: [watchItem('600519.SH', '贵州茅台', { stance: '持有' }, {}, { current_price: 10, refreshed_at: nowIso() })],
    conclusions: [conclusionOf({ stance: '持有', trigger: null, watch_until: null })],
  })
  t.after(h.cleanup)
  const { json } = await h.call('GET', '/dsh-invest/api/decisions')
  assert.equal(json.items[0].planGap.kind, 'incomplete')
})

test('真阻断不得洗白：price_untrusted 混入计划缺口时仍是禁止执行，planGap 为 null', async (t) => {
  freeze(t)
  const h = makeHarness({
    items: [watchItem('600519.SH', '贵州茅台', { stance: '持有' }, {}, { current_price: null, refreshed_at: null })],
    conclusions: [conclusionOf({ stance: '持有', buy_low: null, buy_high: null, stop: null, target: null, watch_until: null, trigger: null })],
  })
  t.after(h.cleanup)
  const { json } = await h.call('GET', '/dsh-invest/api/decisions')
  const item = json.items[0]
  assert.equal(item.action, '禁止执行')
  assert.equal(item.planGap, null)
  assert.ok(item.blockers.includes('price_untrusted'))
  const risk = item.blockerDetails.find((d) => d.code === 'price_untrusted')
  const plan = item.blockerDetails.find((d) => d.code === 'buy_zone_missing')
  assert.equal(risk.kind, 'risk')
  assert.equal(plan.kind, 'plan')
  assert.match(risk.text, /现价|价格/)
})

// ── 接口：研究立场独立可见 ──

test('看空立场在有阻断项时依然出现在 researchStance，并带时间与来源', async (t) => {
  freeze(t)
  const h = makeHarness({
    items: [watchItem('600519.SH', '贵州茅台',
      { buy_low: 9.5, buy_high: 10.5, stop: 9, target: 13, stance: '减仓' },
      {}, { current_price: 10, refreshed_at: nowIso() })],
    conclusions: [conclusionOf({
      stance: '减仓', trigger: null, watch_until: null,
      stage: '股票深度分析师', report: 'reports/20261201_贵州茅台.md', callId: 'call_123',
    })],
  })
  t.after(h.cleanup)
  const { json } = await h.call('GET', '/dsh-invest/api/decisions')
  const item = json.items[0]
  // 计划缺口把 action 改写成中性态，但立场不受任何 blockers 影响
  assert.equal(item.action, '未形成买入计划')
  assert.equal(item.researchStance.stance, '减仓')
  assert.equal(item.researchStance.bearish, true)
  assert.equal(item.researchStance.raw, null)
  assert.equal(item.researchStance.ts, '2026-12-01T01:30:00.000Z')
  assert.deepEqual(item.researchStance.source, {
    kind: 'conclusion', stage: '股票深度分析师',
    report: 'reports/20261201_贵州茅台.md', callId: 'call_123',
  })
  assert.match(item.researchStance.note, /不新增仓位/)
  assert.match(item.researchStance.note, /不是当日卖出指令/)
  assert.match(item.researchStance.note, /不生成卖出股数/)
  assert.equal(item.planQty, null, '看空不得生成卖出/买入股数')
})

test('看空立场遇到真阻断也不被吞掉：action 仍是禁止执行，researchStance 照常输出', async (t) => {
  freeze(t)
  const h = makeHarness({
    items: [watchItem('600519.SH', '贵州茅台',
      { buy_low: 9.5, buy_high: 10.5, stop: 9, target: 13, stance: '减仓' },
      {}, { current_price: null, refreshed_at: null })],
    conclusions: [conclusionOf({ stance: '离场' })],
  })
  t.after(h.cleanup)
  const { json } = await h.call('GET', '/dsh-invest/api/decisions')
  const item = json.items[0]
  assert.equal(item.action, '禁止执行')
  assert.equal(item.researchStance.stance, '离场')
  assert.equal(item.researchStance.bearish, true)
  assert.ok(item.researchStance.note)
})

test('看空立场在没有阻断项时仍按原规则映射为计划失效（既有行为不退化）', async (t) => {
  freeze(t)
  const h = makeHarness({ conclusions: [conclusionOf({ stance: '减仓' })] })
  t.after(h.cleanup)
  const first = await h.call('GET', '/dsh-invest/api/decisions')
  await h.call('POST', '/dsh-invest/api/decisions/confirm', {
    code: '600519.SH', signature: first.json.items[0].signature, decision: '接受', reason: '',
  })
  const { json } = await h.call('GET', '/dsh-invest/api/decisions')
  const item = json.items[0]
  assert.equal(item.action, '计划失效')
  assert.equal(item.researchStance.bearish, true, '看空是否可见不再由 action 决定')
})

test('没有结构化结论时研究立场退回档案，并标明来源是档案', async (t) => {
  freeze(t)
  const h = makeHarness({
    conclusions: [],
    items: [watchItem('600519.SH', '贵州茅台',
      { stance: '观察', last_conclusion_ts: '2026-11-20T10:00:00.000Z', buy_low: 9.5, buy_high: 10.5, stop: 9, target: 13, watch_until: futureYmd(5), trigger: { kind: 'zone', low: 9.5, high: 10.5, reference: null } },
      {}, { current_price: 10, refreshed_at: nowIso() })],
  })
  t.after(h.cleanup)
  const { json } = await h.call('GET', '/dsh-invest/api/decisions')
  const rs = json.items[0].researchStance
  assert.equal(rs.stance, '观察')
  assert.equal(rs.source.kind, 'archive')
  assert.equal(rs.source.stage, null)
  assert.equal(rs.ts, '2026-11-20T10:00:00.000Z')
  assert.equal(rs.bearish, false)
  assert.equal(rs.note, '')
})

test('立场无效：只有 stance_raw 时保留原文，不按首词猜成「持有」或「减仓」', async (t) => {
  freeze(t)
  const h = makeHarness({
    items: [watchItem('600519.SH', '贵州茅台', { stance: '持有' }, {}, { current_price: 10, refreshed_at: nowIso() })],
    conclusions: [conclusionOf({
      stance: null, stance_raw: '持有/部分减仓',
      buy_low: null, buy_high: null, stop: null, target: null, watch_until: null, trigger: null,
    })],
  })
  t.after(h.cleanup)
  const { json } = await h.call('GET', '/dsh-invest/api/decisions')
  const item = json.items[0]
  assert.equal(item.researchStance.stance, null)
  assert.equal(item.researchStance.raw, '持有/部分减仓')
  assert.equal(item.researchStance.bearish, false, '复合立场不得猜成看空')
  assert.equal(item.action, '未形成买入计划')
  assert.equal(item.planGap.kind, 'none')
  assert.match(item.planGap.text, /持有\/部分减仓/, '文案显示原文，而不是笼统的「未明」')
})

// ── 接口：持仓风险（研究价 vs 执行价） ──

test('持仓风险：执行价取档案规则，研究价单独并列，偏差超过 5% 标 conflict，并识别今日信号', async (t) => {
  freeze(t)
  const code = '600519.SH'
  const h = makeHarness({
    items: [watchItem(code, '贵州茅台',
      {
        buy_low: 9.5, buy_high: 10.5, stop: 5.75, target: 20, watch_until: futureYmd(5),
        trigger: { kind: 'zone', low: 9.5, high: 10.5, reference: null },
        stance: '持有', stop_basis: '成本', target_basis: '研究',
      },
      { cost: 6, shares: 1000, stop: 5.75, target: 20, trim_line: 18.5, trailing_stop: 5.2 },
      { current_price: 10, refreshed_at: nowIso(), last_signal_key: code + '|target|' + localYmd().replace(/-/g, ''), last_signal_at: nowIso() },
      '持有')],
    conclusions: [conclusionOf({ stance: '持有', stop: 6.293, target: 21.5 })],
    positions: [{ code, name: '贵州茅台', pool: '实盘', shares: 1000, cost: 6, stop: 5.75, market_value: 10000 }],
  })
  t.after(h.cleanup)
  const { json } = await h.call('GET', '/dsh-invest/api/decisions')
  const item = json.items[0]
  assert.ok(item.holdingRisk, '持有档案必须给出持仓风险')
  assert.equal(item.holdingRisk.rule, '档案执行规则')
  assert.equal(item.holdingRisk.exec.stop, 5.75)
  assert.equal(item.holdingRisk.exec.target, 20)
  assert.equal(item.holdingRisk.exec.stop_basis, '成本')
  assert.equal(item.holdingRisk.exec.target_basis, '研究')
  assert.equal(item.holdingRisk.exec.trim_line, 18.5)
  assert.equal(item.holdingRisk.exec.trailing_stop, 5.2)
  assert.equal(item.holdingRisk.exec.shares, 1000)
  assert.deepEqual(item.holdingRisk.research, { stop: 6.293, target: 21.5 })
  assert.equal(item.holdingRisk.conflict.stop, true, '|6.293-5.75|/5.75 ≈ 9.4% > 5%')
  assert.equal(item.holdingRisk.conflict.target, true, '|21.5-20|/20 = 7.5% > 5%')
  assert.equal(item.holdingRisk.todaySignal.kind, 'target')
  assert.equal(item.holdingRisk.active, true)
})

test('持仓风险：观察态不产生持仓风险对象', async (t) => {
  freeze(t)
  const h = makeHarness({
    items: [watchItem('600519.SH', '贵州茅台',
      { buy_low: 9.5, buy_high: 10.5, stop: 5.75, target: 20, watch_until: futureYmd(5), trigger: { kind: 'zone', low: 9.5, high: 10.5, reference: null }, stance: '观察' },
      { cost: 6, shares: 1000, stop: 5.75, target: 20 },
      { current_price: 10, refreshed_at: nowIso() })],
    conclusions: [conclusionOf({ stance: '持有', stop: 5.8, target: 20.2 })],
  })
  t.after(h.cleanup)
  const { json } = await h.call('GET', '/dsh-invest/api/decisions')
  const item = json.items[0]
  assert.equal(item.holdingRisk, null)
})

test('持仓风险：止损位配置异常（key 里是 stopcfg）也算生效中的风险，对外统一成 stop-config', async (t) => {
  freeze(t)
  const code = '600519.SH'
  const h = makeHarness({
    items: [watchItem(code, '贵州茅台',
      { buy_low: 9.5, buy_high: 10.5, stop: 11, target: 13, watch_until: futureYmd(5), trigger: { kind: 'zone', low: 9.5, high: 10.5, reference: null }, stance: '持有' },
      { cost: 10, shares: 1000, stop: 11, target: 13 },
      { current_price: 10, refreshed_at: nowIso(), last_signal_key: code + '|stopcfg|' + localYmd().replace(/-/g, ''), last_signal_at: nowIso() },
      '持有')],
    conclusions: [conclusionOf({ stance: '持有' })],
  })
  t.after(h.cleanup)
  const { json } = await h.call('GET', '/dsh-invest/api/decisions')
  const hr = json.items[0].holdingRisk
  assert.equal(hr.todaySignal.kind, 'stop-config')
  assert.equal(hr.active, true)
})

test('持仓风险：持有态无今日信号时 active=false，研究价与执行价接近不误报冲突', async (t) => {
  freeze(t)
  const code = '600519.SH'
  const h = makeHarness({
    items: [watchItem(code, '贵州茅台',
      { buy_low: 9.5, buy_high: 10.5, stop: 5.75, target: 20, watch_until: futureYmd(5), trigger: { kind: 'zone', low: 9.5, high: 10.5, reference: null }, stance: '持有' },
      { cost: 6, shares: 1000, stop: 5.75, target: 20 },
      { current_price: 10, refreshed_at: nowIso(), last_signal_key: '', last_signal_at: null },
      '持有')],
    conclusions: [conclusionOf({ stance: '持有', stop: 5.8, target: 20.2 })],
  })
  t.after(h.cleanup)
  const { json } = await h.call('GET', '/dsh-invest/api/decisions')
  const hr = json.items[0].holdingRisk
  assert.equal(hr.conflict.stop, false)
  assert.equal(hr.conflict.target, false)
  assert.equal(hr.todaySignal, null)
  assert.equal(hr.active, false)
})

test('持仓风险：加仓类信号不算生效中的风险，不阻止已处理归档', async (t) => {
  freeze(t)
  const code = '600519.SH'
  const h = makeHarness({
    items: [watchItem(code, '贵州茅台',
      { buy_low: 9.5, buy_high: 10.5, stop: 5.75, target: 20, watch_until: futureYmd(5), trigger: { kind: 'zone', low: 9.5, high: 10.5, reference: null }, stance: '持有' },
      { cost: 6, shares: 1000, stop: 5.75, target: 20 },
      { current_price: 10, refreshed_at: nowIso(), last_signal_key: code + '|add|' + localYmd().replace(/-/g, ''), last_signal_at: nowIso() },
      '持有')],
    conclusions: [conclusionOf({ stance: '持有', stop: 5.8, target: 20.2 })],
  })
  t.after(h.cleanup)
  const { json } = await h.call('GET', '/dsh-invest/api/decisions')
  const hr = json.items[0].holdingRisk
  assert.equal(hr.todaySignal.kind, 'add')
  assert.equal(hr.active, false)
})

// ── 接口：已处理（handled） ──

test('handled：放弃且无生效中的持仓风险 → 已处理；延后复核不算已处理', async (t) => {
  freeze(t)
  const h = makeHarness()
  t.after(h.cleanup)
  const first = await h.call('GET', '/dsh-invest/api/decisions')
  const sig = first.json.items[0].signature
  await h.call('POST', '/dsh-invest/api/decisions/confirm', { code: '600519.SH', signature: sig, decision: '放弃', reason: '不追高' })
  const after = await h.call('GET', '/dsh-invest/api/decisions')
  const item = after.json.items[0]
  assert.equal(item.userDecision, '放弃')
  assert.equal(item.handled, true)
  assert.ok(item.userDecisionAt)
  assert.equal(item.userDecisionReason, '不追高')
  // 意向仍留在 items 里，由前端分到「已处理」，服务端不擅自过滤
  assert.equal(after.json.items.length, 1)
})

test('handled：放弃但持仓风险信号生效中 → 不得标已处理（风险提醒不能消失）', async (t) => {
  freeze(t)
  const code = '600519.SH'
  const h = makeHarness({
    items: [watchItem(code, '贵州茅台',
      { buy_low: 9.5, buy_high: 10.5, stop: 9, target: 13, watch_until: futureYmd(5), trigger: { kind: 'zone', low: 9.5, high: 10.5, reference: null }, stance: '持有' },
      { cost: 10, shares: 1000, stop: 9, target: 13 },
      { current_price: 10, refreshed_at: nowIso(), last_signal_key: code + '|stop|' + localYmd().replace(/-/g, ''), last_signal_at: nowIso() },
      '持有')],
    conclusions: [conclusionOf({ stance: '持有' })],
  })
  const item0 = h.call('GET', '/dsh-invest/api/decisions')
  t.after(h.cleanup)
  const first = await item0
  assert.equal(first.json.items[0].holdingRisk.active, true)
  await h.call('POST', '/dsh-invest/api/decisions/confirm', { code, signature: first.json.items[0].signature, decision: '放弃', reason: '先不管' })
  const after = await h.call('GET', '/dsh-invest/api/decisions')
  const item = after.json.items[0]
  assert.equal(item.userDecision, '放弃')
  assert.equal(item.handled, false, '持仓风险 active 时不能沉到已处理')
})

test('handled：未决 / 接受都不算已处理', async (t) => {
  freeze(t)
  const h = makeHarness()
  t.after(h.cleanup)
  const first = await h.call('GET', '/dsh-invest/api/decisions')
  assert.equal(first.json.items[0].handled, false)
  await h.call('POST', '/dsh-invest/api/decisions/confirm', { code: '600519.SH', signature: first.json.items[0].signature, decision: '接受', reason: '' })
  const after = await h.call('GET', '/dsh-invest/api/decisions')
  assert.equal(after.json.items[0].handled, false)
  assert.equal(after.json.items[0].userDecision, '接受')
})

// ── 接口：意向去重只和最新一条比 ──

test('意向去重：放弃 → 延后 → 放弃，第三次必须写入；连续两次相同意向才算幂等', async (t) => {
  freeze(t)
  const h = makeHarness()
  t.after(h.cleanup)
  const first = await h.call('GET', '/dsh-invest/api/decisions')
  const sig = first.json.items[0].signature
  const post = (decision, reason) => h.call('POST', '/dsh-invest/api/decisions/confirm', { code: '600519.SH', signature: sig, decision, reason })

  const a = await post('放弃', '先放弃')
  assert.equal(a.status, 200)
  assert.equal(a.json.duplicate, false)
  const b = await post('延后复核', '再想想')
  assert.equal(b.json.duplicate, false)
  const c = await post('放弃', '还是放弃')
  assert.equal(c.json.duplicate, false, '和最新一条（延后）不同，必须写入')
  assert.equal(h.readDecisions().filter((r) => r.kind === 'intent').length, 3)
  const d = await post('放弃', '重复点击')
  assert.equal(d.json.duplicate, true)
  assert.equal(h.readDecisions().filter((r) => r.kind === 'intent').length, 3)

  const e1 = await post('接受', '')
  assert.equal(e1.json.duplicate, false)
  const e2 = await post('接受', '重复点击')
  assert.equal(e2.json.duplicate, true, '连续两次相同意向仍幂等')
  assert.equal(h.readDecisions().filter((r) => r.kind === 'intent').length, 4)
})

// ── 接口：评估留痕追加新字段（additive） ──

test('recordDecisionEval 留痕追加 planGapKind / stance / handled，旧字段不变', async (t) => {
  freeze(t)
  const code = '600519.SH'
  const h = makeHarness({
    items: [watchItem(code, '贵州茅台',
      { buy_low: 100, buy_high: 110, stance: '持有' },
      {}, { current_price: 10, refreshed_at: nowIso() })],
    conclusions: [conclusionOf({ stance: '持有', buy_low: null, buy_high: null, stop: null, target: null, watch_until: null, trigger: null })],
  })
  t.after(h.cleanup)
  const run = await h.call('POST', '/dsh-invest/api/watch-daily/run', {})
  assert.equal(run.status, 200)
  const evals = h.readDecisions().filter((r) => r.kind === 'eval' && r.source === 'watch-daily')
  assert.equal(evals.length, 1)
  const row = evals[0].items.find((x) => x.code === code)
  assert.ok(row, '评估行必须包含该标的')
  assert.equal(row.action, '未形成买入计划')
  assert.equal(row.planGapKind, 'none')
  assert.equal(row.stance, '持有')
  assert.equal(row.handled, false)
  assert.ok('blockers' in row, '既有字段保持不变')
  assert.ok('formulaVersion' in row)
})
