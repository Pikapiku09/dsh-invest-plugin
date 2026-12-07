// 今日行动卡 API（P1b/P1c）：GET /decisions + POST /decisions/confirm
//
// 为什么要接口级测试：行动卡一旦在「数据陈旧/需要人工确认」时仍显示可试仓，
// 用户就会真的下单。这里锁死三件事：
//   ① 报价时间只能用真实 fetched_at，缺失就 price_snapshot_stale，绝不拿 now 冒充；
//   ② 默认带「用户复核」人工检查项，未接受前不得直接可试仓；
//   ③ 意向只写 decisions.jsonl，绝不改账本；同签名重复确认不重复写。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

import { apply } from '../packages/dsh-invest/lib/index.js'
import { decisionSignature, decisionTriggerMatch } from '../packages/dsh-invest/lib/index.js'

const pad = (n) => String(n).padStart(2, '0')
const localYmd = (d = new Date()) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
const futureYmd = (days = 5) => { const d = new Date(); d.setDate(d.getDate() + days); return localYmd(d) }
const nowIso = () => new Date().toISOString()
const minutesAgo = (m) => new Date(Date.now() - m * 60000).toISOString()

function watchItem(code, name, watch, position, monitor) {
  return {
    code, name, state: '观察',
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

// 交易时段内冻结时钟：行动卡按「现在是否开盘」裁决，测试不能随运行时刻漂移
const SESSION_OPEN = Date.parse('2026-12-01T10:00:00+08:00')
const SESSION_CLOSED = Date.parse('2026-12-01T20:00:00+08:00')
const freeze = (t, ms = SESSION_OPEN) => t.mock.timers.enable({ apis: ['Date'], now: ms })

function makeHarness(opts = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'invest-decisions-'))
  const storeDir = path.join(base, '.dsh-invest', 'store')
  fs.mkdirSync(storeDir, { recursive: true })
  fs.mkdirSync(path.join(base, 'scripts'), { recursive: true })
  process.env.DSH_INVEST_BASE_DIR = base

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

  fs.writeFileSync(path.join(storeDir, 'conclusions.jsonl'), (opts.conclusions || [conclusionOf()]).map((c) => JSON.stringify(c)).join('\n') + '\n')
  fs.writeFileSync(path.join(base, '.dsh-invest', '持仓.json'), JSON.stringify({
    version: 1, updated_at: '2026-12-01T09:00:00.000Z',
    account: { total_asset: 100000, cash: 50000 }, positions: [],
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
  const ledgerBytes = () => fs.readFileSync(path.join(base, '.dsh-invest', '持仓.json'), 'utf8')
  return { call, readDecisions, ledgerBytes, cleanup: () => fs.rmSync(base, { recursive: true, force: true }), base }
}

test('行动签名：同标的同计划稳定，计划版本（触发区间/有效期）变化即换签名', () => {
  const c = conclusionOf()
  const a = decisionSignature('600519.SH', c)
  assert.equal(a, decisionSignature('600519.sh', conclusionOf()))
  assert.notEqual(a, decisionSignature('600519.SH', conclusionOf({ trigger: { kind: 'zone', low: 9.6, high: 10.5, reference: null } })))
  assert.notEqual(a, decisionSignature('600519.SH', conclusionOf({ watch_until: futureYmd(9) })))
  assert.ok(a.includes('600519.SH'))
})

test('触发判定：非交易时段/陈旧报价/时间未知都不算有效匹配', () => {
  const now = nowIso()
  const trigger = { kind: 'zone', low: 9.5, high: 10.5, reference: null }
  const base = { trigger, signature: 'sig', price: 10, at: minutesAgo(1), now }
  assert.equal(decisionTriggerMatch({ ...base, requireSession: true, inSession: false }).reason, 'off_session')
  assert.equal(decisionTriggerMatch({ ...base, at: minutesAgo(20) }).reason, 'quote_stale')
  assert.equal(decisionTriggerMatch({ ...base, at: null }).reason, 'quote_time_unknown')
  assert.equal(decisionTriggerMatch({ ...base, price: 8 }).matched, false)
  assert.equal(decisionTriggerMatch({ ...base, price: 11 }).matched, false)
  const hit = decisionTriggerMatch({ ...base, requireSession: true, inSession: true })
  assert.equal(hit.matched, true)
  assert.equal(hit.reason, '')
})

test('GET /decisions：新鲜报价在买区内也只到「待人工确认」，默认带用户复核', async (t) => {
  freeze(t)
  const h = makeHarness()
  t.after(h.cleanup)
  const { status, json } = await h.call('GET', '/dsh-invest/api/decisions')
  assert.equal(status, 200)
  assert.equal(json.ok, true)
  assert.equal(json.items.length, 1)
  const item = json.items[0]
  assert.equal(item.code, '600519.SH')
  assert.equal(item.action, '待人工确认')
  assert.equal(item.planQty, null, '未确认前不得给计划数量')
  assert.match(item.reasons.join(' '), /用户复核/)
  assert.equal(item.userDecision, '未决')
  assert.ok(item.signature)
  assert.equal(json.account.total_asset, 100000)
  assert.equal(json.account.cash, 50000)
  assert.ok(json.generatedAt)
})

test('GET /decisions：报价没有真实抓取时间就标 price_snapshot_stale，不拿当前时间冒充', async (t) => {
  freeze(t)
  const h = makeHarness({
    items: [watchItem('600519.SH', '贵州茅台',
      { buy_low: 9.5, buy_high: 10.5, stop: 9, target: 13, watch_until: futureYmd(5), trigger: { kind: 'zone', low: 9.5, high: 10.5, reference: null } },
      {}, { current_price: 10, refreshed_at: null })],
  })
  t.after(h.cleanup)
  const { json } = await h.call('GET', '/dsh-invest/api/decisions')
  assert.equal(json.items[0].action, '禁止执行')
  assert.ok(json.items[0].blockers.includes('price_snapshot_stale'), JSON.stringify(json.items[0].blockers))
})

test('GET /decisions：价格已涨出买区上沿 → 计划失效，不改成追涨', async (t) => {
  freeze(t)
  const h = makeHarness({
    items: [watchItem('600519.SH', '贵州茅台',
      { buy_low: 9.5, buy_high: 10.5, stop: 9, target: 13, watch_until: futureYmd(5), trigger: { kind: 'zone', low: 9.5, high: 10.5, reference: null } },
      {}, { current_price: 11, refreshed_at: nowIso() })],
  })
  t.after(h.cleanup)
  const { json } = await h.call('GET', '/dsh-invest/api/decisions')
  assert.equal(json.items[0].action, '计划失效')
})

test('已清仓 / 已移除不进今日行动卡：档案状态不该继续派执行动作', async (t) => {
  freeze(t)
  // 现象：三只早已清仓的票仍在行动卡里要求「接受/放弃」——档案已标已清仓，决策层只挡了已移除
  const mk = (code, name, state) => {
    const it = watchItem(code, name,
      { buy_low: 9.5, buy_high: 10.5, stop: 9, target: 13, stance: '看多', buy_qty: 500, watch_until: futureYmd(5), trigger: { kind: 'zone', low: 9.5, high: 10.5, reference: null } },
      {}, { current_price: 10, refreshed_at: nowIso() })
    it.state = state
    return it
  }
  const h = makeHarness({
    items: [
      mk('600519.SH', '贵州茅台', '持有'),
      mk('603606.SH', '东方电缆', '已清仓'),
      mk('600011.SH', '华能国际', '已移除'),
    ],
  })
  t.after(h.cleanup)
  const { status, json } = await h.call('GET', '/dsh-invest/api/decisions')
  assert.equal(status, 200)
  // 在管 = 持有 / 观察：清仓与移除的标的只留在档案里，不再进执行队列
  assert.deepEqual(json.items.map((it) => it.code), ['600519.SH'])
})

test('POST /decisions/confirm：只记意向、不改账本；同签名重复确认不重复写', async (t) => {
  freeze(t)
  const h = makeHarness()
  t.after(h.cleanup)
  const before = await h.call('GET', '/dsh-invest/api/decisions')
  const item = before.json.items[0]
  const ledgerBefore = h.ledgerBytes()

  assert.equal((await h.call('POST', '/dsh-invest/api/decisions/confirm', { code: item.code, signature: item.signature, decision: '加仓', reason: '' })).status, 400)
  assert.equal((await h.call('POST', '/dsh-invest/api/decisions/confirm', { code: item.code, signature: 'forged', decision: '接受', reason: '' })).status, 400)
  assert.equal((await h.call('POST', '/dsh-invest/api/decisions/confirm', { code: item.code, decision: '接受', reason: '' })).status, 400)

  const ok = await h.call('POST', '/dsh-invest/api/decisions/confirm', { code: item.code, signature: item.signature, decision: '接受', reason: '趋势确认' })
  assert.equal(ok.status, 200)
  assert.equal(ok.json.ok, true)
  assert.equal(h.ledgerBytes(), ledgerBefore, '意向不得改动账本')

  const lines = h.readDecisions()
  assert.equal(lines.length, 1)
  assert.equal(lines[0].decision, '接受')
  assert.equal(lines[0].signature, item.signature)
  assert.equal(lines[0].reason, '趋势确认')
  assert.ok(lines[0].snapshot, '必须留当时的输入快照')

  const again = await h.call('POST', '/dsh-invest/api/decisions/confirm', { code: item.code, signature: item.signature, decision: '接受', reason: '重复点击' })
  assert.equal(again.status, 200)
  assert.equal(again.json.duplicate, true)
  assert.equal(h.readDecisions().length, 1, '同签名重复确认不得重复落库')
  assert.equal(h.ledgerBytes(), ledgerBefore)
})

test('接受之后：用户复核视为已确认，满足条件才升到可试仓并给出计划数量', async (t) => {
  freeze(t)
  const h = makeHarness()
  t.after(h.cleanup)
  const before = await h.call('GET', '/dsh-invest/api/decisions')
  const item = before.json.items[0]
  await h.call('POST', '/dsh-invest/api/decisions/confirm', { code: item.code, signature: item.signature, decision: '接受', reason: '' })
  const after = await h.call('GET', '/dsh-invest/api/decisions')
  const next = after.json.items[0]
  assert.equal(next.action, '可试仓')
  assert.equal(next.userDecision, '接受')
  assert.equal(next.planQty, 500)          // 10 万 × 5% ÷ 10 元 = 500 股
  assert.equal(next.planAmount, 5000)
})

test('回踩确认缺参考位：必须补「确认突破参考位」人工检查项，未确认前不可试仓', async (t) => {
  freeze(t)
  const h = makeHarness({
    conclusions: [conclusionOf({ trigger: { kind: 'pullback_confirm', low: 9.5, high: 10.5, reference: null } })],
    items: [watchItem('600519.SH', '贵州茅台',
      { buy_low: 9.5, buy_high: 10.5, stop: 9, target: 13, watch_until: futureYmd(5), trigger: { kind: 'pullback_confirm', low: 9.5, high: 10.5, reference: null } },
      {}, { current_price: 10, refreshed_at: nowIso() })],
  })
  t.after(h.cleanup)
  const first = await h.call('GET', '/dsh-invest/api/decisions')
  await h.call('POST', '/dsh-invest/api/decisions/confirm', { code: '600519.SH', signature: first.json.items[0].signature, decision: '接受', reason: '' })
  const after = await h.call('GET', '/dsh-invest/api/decisions')
  assert.equal(after.json.items[0].action, '待人工确认')
  assert.match(after.json.items[0].reasons.join(' '), /确认突破参考位/)
  assert.equal(after.json.items[0].planQty, null)
})

test('主题表缺失：不再阻断行动卡（集中度已退出闸门，只在持仓工作区展示）', async (t) => {
  freeze(t)
  const h = makeHarness({ themes: null })
  t.after(h.cleanup)
  const first = await h.call('GET', '/dsh-invest/api/decisions')
  await h.call('POST', '/dsh-invest/api/decisions/confirm', { code: '600519.SH', signature: first.json.items[0].signature, decision: '接受', reason: '' })
  const after = await h.call('GET', '/dsh-invest/api/decisions')
  const item = after.json.items[0]
  assert.equal(item.action, '可试仓')
  assert.equal(item.planQty, 500)
  assert.ok(!item.reasons.join(' ').includes('集中度'), '不应再出现集中度理由：' + item.reasons.join(' '))
  assert.ok(!('主题集中度' in (item.manualChecks || {})), '不应再有主题集中度人工检查项')
})

test('非交易时段：GET 不产生有效触发，接受之后也不能升到可试仓', async (t) => {
  freeze(t, SESSION_CLOSED)
  const h = makeHarness()
  t.after(h.cleanup)
  const first = await h.call('GET', '/dsh-invest/api/decisions')
  assert.equal(first.json.session.inSession, false)
  assert.equal(first.json.items[0].matched, false)
  assert.notEqual(first.json.items[0].action, '可试仓')
  await h.call('POST', '/dsh-invest/api/decisions/confirm', {
    code: '600519.SH', signature: first.json.items[0].signature, decision: '接受', reason: '',
  })
  const after = await h.call('GET', '/dsh-invest/api/decisions')
  assert.equal(after.json.items[0].userDecision, '接受')
  assert.notEqual(after.json.items[0].action, '可试仓', '收盘后即使已接受也不得可试仓')
  assert.equal(after.json.items[0].planQty, null)
})

test('看空立场（减仓/离场/拒绝）：价格落进买区也不得变可试仓，映射为计划失效', async (t) => {
  freeze(t)
  const h = makeHarness({ conclusions: [conclusionOf({ stance: '减仓' })] })
  t.after(h.cleanup)
  const first = await h.call('GET', '/dsh-invest/api/decisions')
  await h.call('POST', '/dsh-invest/api/decisions/confirm', {
    code: '600519.SH', signature: first.json.items[0].signature, decision: '接受', reason: '',
  })
  const after = await h.call('GET', '/dsh-invest/api/decisions')
  const item = after.json.items[0]
  assert.equal(item.action, '计划失效')
  assert.equal(item.planQty, null)
  assert.match(item.reasons.join(' '), /减仓/)
})

test('行动卡留复算字段：报价时间、公式版本、5%/20%/100 股、现金预留 0、费用滑点未计', async (t) => {
  freeze(t)
  const h = makeHarness()
  t.after(h.cleanup)
  const first = await h.call('GET', '/dsh-invest/api/decisions')
  const item = first.json.items[0]
  assert.ok(item.quoteAt, '必须带报价时间')
  assert.equal(Date.parse(item.quoteAt), Date.parse(nowIso()))
  assert.equal(item.formulaVersion, 'action-v1')
  assert.equal(item.pilot_pct, 5)
  assert.equal(item.single_stock_cap_pct, 20)
  assert.equal(item.lot_size, 100)
  assert.equal(item.cash_reserve_pct, 0)
  assert.equal(item.fees_included, false)
  await h.call('POST', '/dsh-invest/api/decisions/confirm', {
    code: item.code, signature: item.signature, decision: '接受', reason: '留痕',
  })
  const intent = h.readDecisions().find((r) => r.kind === 'intent')
  assert.equal(intent.snapshot.quoteAt, item.quoteAt)
  assert.equal(intent.snapshot.formulaVersion, 'action-v1')
})


test('行动卡带市场节奏：状态只作输入留痕，未知时明确降级', async (t) => {
  freeze(t)
  const h = makeHarness()
  t.after(h.cleanup)
  const { json } = await h.call('GET', '/dsh-invest/api/decisions')
  assert.ok(json.market, '必须返回市场状态')
  assert.ok(['上行', '下行', '震荡', '未知'].includes(json.market.state))
  assert.equal(typeof json.market.degraded, 'boolean')
  assert.ok(['正常', '降低', '暂停'].includes(json.market.rhythm.frequency))
  assert.equal(json.items[0].regime, json.market.state)
})


test('市场状态：读到上证缓存时给出真实状态与节奏，不联网也不伪造', async (t) => {
  freeze(t)
  const h = makeHarness()
  t.after(h.cleanup)
  const dir = path.join(h.base, '.dsh-invest', 'cache', 'pack')
  fs.mkdirSync(dir, { recursive: true })
  const rows = []
  for (let i = 0; i < 30; i += 1) {
    const d = new Date(Date.UTC(2026, 9, 28 + i))
    rows.push({ trade_date: localYmd(d).replace(/-/g, ''), close: 100 + i })
  }
  fs.writeFileSync(path.join(dir, 'daily_000001_SH_20261130.json'), JSON.stringify({ code: '000001.SH', rows }))
  const { json } = await h.call('GET', '/dsh-invest/api/decisions')
  assert.equal(json.market.state, '上行')
  assert.equal(json.market.degraded, false)
  assert.equal(json.market.lastDate, '2026-11-26')
  assert.equal(json.market.rhythm.frequency, '正常')
  assert.equal(json.market.rhythm.allowAdd, true)
  assert.equal(json.items[0].regime, '上行')
})
test('止损复核 API：理由与新失效条件必填，落库不改账本，可标记已复核', async (t) => {
  freeze(t)
  const h = makeHarness()
  t.after(h.cleanup)
  const before = h.ledgerBytes()
  const first = await h.call('GET', '/dsh-invest/api/decisions')
  const signature = first.json.items[0].signature
  const missing = await h.call('POST', '/dsh-invest/api/stop-reviews', {
    code: '600519.SH', planSignature: signature, reviewUntil: futureYmd(3), reason: '  ',
  })
  assert.equal(missing.status, 400)
  assert.match(missing.json.error, /理由/)
  const stale = await h.call('POST', '/dsh-invest/api/stop-reviews', {
    code: '600519.SH', planSignature: 'sig-old', reviewUntil: futureYmd(3),
    reason: '旧计划也想留一条', newInvalidCondition: '收盘再破 9.00 立即清仓',
  })
  assert.equal(stale.status, 400)
  assert.match(stale.json.error, /已失效/)
  const created = await h.call('POST', '/dsh-invest/api/stop-reviews', {
    code: '600519.SH', planSignature: signature, reviewUntil: futureYmd(3),
    reason: '跌破后主力仍在，按收盘确认再做', newInvalidCondition: '收盘再破 9.00 立即清仓',
  })
  assert.equal(created.status, 200)
  assert.equal(created.json.review.code, '600519.SH')
  assert.equal(created.json.review.closed, false)
  assert.equal(created.json.status.status, '待复核')
  assert.equal(h.ledgerBytes(), before, '复核记录不得改账本')
  const listed = await h.call('GET', '/dsh-invest/api/stop-reviews')
  assert.equal(listed.json.items.length, 1)
  assert.equal(listed.json.items[0].status.status, '待复核')
  assert.equal(listed.json.due.length, 0)
  const closed = await h.call('POST', '/dsh-invest/api/stop-reviews', {
    code: '600519.SH', planSignature: signature, closed: true,
  })
  assert.equal(closed.status, 200)
  assert.equal(closed.json.review.closed, true)
  assert.equal(closed.json.status.status, '已复核')
  const again = await h.call('GET', '/dsh-invest/api/stop-reviews')
  assert.equal(again.json.due.length, 0)
  assert.equal(again.json.items[0].status.status, '已复核')
})

test('机会成本 API：缺缓存日线时明确不可评估，不伪造收益', async (t) => {
  freeze(t)
  const h = makeHarness()
  t.after(h.cleanup)
  const { status, json } = await h.call('GET', '/dsh-invest/api/opportunity')
  assert.equal(status, 200)
  assert.equal(json.ok, true)
  assert.equal(json.scope.scanned, 1)
  assert.equal(json.scope.noBars, 1)
  assert.deepEqual(json.scope.noBarsList, ['600519.SH'])
  assert.equal(json.scope.indexBars, 0)
  assert.equal(json.summary.total, 1)
  assert.equal(json.summary.unevaluable, 1)
  assert.equal(json.summary.avgRet5, null)
  assert.equal(json.summary.opportunityCostBasis, 'excess_vs_sse_net_of_costs')
  assert.equal(json.samples[0].date, '2026-12-01', '结论日志的 ts 必须映射成推演基准日')
  assert.equal(json.samples[0].reason, 'no_bars', '缺日线才是不可评估原因，不能是 date_missing')
})
test('放弃/延后复核必须写理由，接受可不写', async (t) => {
  freeze(t)
  const h = makeHarness()
  t.after(h.cleanup)
  const first = await h.call('GET', '/dsh-invest/api/decisions')
  const item = first.json.items[0]
  const giveUp = await h.call('POST', '/dsh-invest/api/decisions/confirm', {
    code: item.code, signature: item.signature, decision: '放弃', reason: '   ',
  })
  assert.equal(giveUp.status, 400)
  assert.match(giveUp.json.error, /理由/)
  const later = await h.call('POST', '/dsh-invest/api/decisions/confirm', {
    code: item.code, signature: item.signature, decision: '延后复核',
  })
  assert.equal(later.status, 400)
  const accept = await h.call('POST', '/dsh-invest/api/decisions/confirm', {
    code: item.code, signature: item.signature, decision: '接受',
  })
  assert.equal(accept.status, 200)
})

