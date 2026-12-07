// 盘中/日检重决策：liveTick 与 watch-daily 必须把「今日行动」重算并留痕
//
// 锁死两件事：
//   ① 盘中 tick 之后 decisions.jsonl 有一条 source=live-tick 的评估记录（可审计）；
//   ② 非交易时段不产生 matched=true 的触发（避免收盘后假装能买）；
//   ③ 日检即使无触发也要重算一次行动（source=watch-daily），不能只在有信号时更新。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

import { apply } from '../packages/dsh-invest/lib/index.js'

const pad = (n) => String(n).padStart(2, '0')
const futureYmd = (days = 5) => {
  const d = new Date(); d.setDate(d.getDate() + days)
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
}
const nowIso = () => new Date().toISOString()

const watchItem = (code, watch, monitor) => ({
  code, name: code, state: '观察',
  watch: {
    buy_low: null, buy_high: null, ideal_buy: null, buy_qty: null,
    invalidate_if: '', thesis: '', stance: '观察', target: null, stop: null,
    watch_until: null, trigger: null, created_at: null, last_conclusion_ts: null,
    ...watch,
  },
  position: { cost: null, shares: null, stop: null, target: null, add_low: null, add_high: null, trim_line: null, trailing_stop: null },
  monitor: { current_price: null, refreshed_at: null, dist_buy_pct: null, dist_stop_pct: null, notify: true, last_signal_key: '', last_signal_at: null, ...monitor },
})

function makeHarness(opts = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'invest-live-decisions-'))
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
    'print(json.dumps({"ok": True, "quotes": out, "fetched_at": "' + nowIso() + '"}))',
  ].join('\n'))

  const code = opts.code || '600519.SH'
  const zone = opts.zone || { low: 9.5, high: 10.5 }
  const watch = {
    buy_low: zone.low, buy_high: zone.high, stop: 9, target: 13, buy_qty: 500,
    watch_until: futureYmd(5), trigger: { kind: 'zone', low: zone.low, high: zone.high, reference: null },
    thesis: '核心逻辑', stance: '看多',
  }
  fs.writeFileSync(path.join(storeDir, 'watchlist.json'), JSON.stringify({
    version: 1, updated_at: nowIso(),
    items: opts.items || [watchItem(code, watch, { current_price: 10, refreshed_at: nowIso() })],
  }, null, 2))
  fs.writeFileSync(path.join(storeDir, 'conclusions.jsonl'), JSON.stringify({
    code, name: code, ts: '2026-12-01T01:30:00.000Z', stance: '看多',
    buy_low: zone.low, buy_high: zone.high, stop: 9, target: 13,
    watch_until: futureYmd(5), trigger: { kind: 'zone', low: zone.low, high: zone.high, reference: null },
    thesis: '核心逻辑', counter_case: '反方', invalidate_if: '跌破失效',
  }) + '\n')
  fs.writeFileSync(path.join(base, '.dsh-invest', '持仓.json'), JSON.stringify({
    version: 1, updated_at: nowIso(), account: { total_asset: 100000, cash: 50000 }, positions: [],
  }, null, 2))
  fs.writeFileSync(path.join(storeDir, 'themes.json'), JSON.stringify({ caps: { theme_pct: 40 }, themes: { 白酒: { codes: [code] } } }))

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

test('盘中 tick 后重算行动并留痕；非交易时段不产生有效触发', async (t) => {
  const h = makeHarness()
  t.after(h.cleanup)
  const tick = await h.call('POST', '/dsh-invest/api/live-watch/tick', { manual: true })
  assert.equal(tick.status, 200)
  assert.equal(tick.json.ok, true)

  const evals = h.readDecisions().filter((r) => r.kind === 'eval' && r.source === 'live-tick')
  assert.equal(evals.length, 1, '每次盘中 tick 都要写一条评估记录')
  const rec = evals[0]
  assert.equal(typeof rec.inSession, 'boolean')
  assert.ok(Array.isArray(rec.items))
  assert.equal(rec.items.length, 1)
  if (rec.inSession === false) {
    for (const item of rec.items) assert.equal(item.matched, false, '非交易时段不得出现有效触发')
  }
  assert.ok(rec.ts)
})

test('存量脏区间（0/负/倒挂/相等）不得推买入提醒，合法区间照常提醒', async (t) => {
  const dirty = (code, low, high) => watchItem(code, {
    buy_low: low, buy_high: high, stop: null, target: null,
    watch_until: futureYmd(5), trigger: { kind: 'zone', low, high, reference: null }, stance: '观察',
  }, { current_price: 10, refreshed_at: nowIso() })
  const h = makeHarness({
    items: [
      dirty('600001.SH', 0, 10),
      dirty('600002.SH', 10, 10),
      dirty('600003.SH', 12, 10),
      watchItem('600004.SH', {
        buy_low: 9.5, buy_high: 10.5, stop: null, watch_until: futureYmd(5),
        trigger: { kind: 'zone', low: 9.5, high: 10.5, reference: null }, stance: '观察',
      }, { current_price: 10, refreshed_at: nowIso() }),
    ],
  })
  t.after(h.cleanup)
  const r = await h.call('POST', '/dsh-invest/api/watchlist/refresh')
  assert.equal(r.status, 200)
  const buys = (r.json.alerts || []).filter((a) => a.kind === 'buy')
  assert.deepEqual(buys.map((a) => a.code), ['600004.SH'])
})

test('日检无信号也要重算行动（source=watch-daily），不能只在有信号时才更新', async (t) => {
  const h = makeHarness({ zone: { low: 20, high: 21 } })   // 报价 10 元远低于买区，无信号
  t.after(h.cleanup)
  const run = await h.call('POST', '/dsh-invest/api/watch-daily/run', {})
  assert.equal(run.status, 200)
  assert.equal(run.json.status, 'no-trigger')

  const evals = h.readDecisions().filter((r) => r.kind === 'eval' && r.source === 'watch-daily')
  assert.equal(evals.length, 1)
  assert.equal(evals[0].items.length, 1)
  assert.equal(evals[0].items[0].matched, false)
})

test('watch_until 不是真实日历日（2026-99-99 / 2026-02-30）一律视为过期，不推买入', async (t) => {
  const item = (code, until) => watchItem(code, {
    buy_low: 9.5, buy_high: 10.5, stop: null, watch_until: until,
    trigger: { kind: 'zone', low: 9.5, high: 10.5, reference: null }, stance: '观察',
  }, { current_price: 10, refreshed_at: nowIso() })
  const h = makeHarness({
    items: [
      item('600001.SH', '2026-99-99'),
      item('600002.SH', '2026-02-30'),
      item('600003.SH', futureYmd(5)),
    ],
  })
  t.after(h.cleanup)
  const r = await h.call('POST', '/dsh-invest/api/watchlist/refresh')
  assert.equal(r.status, 200)
  const buys = (r.json.alerts || []).filter((a) => a.kind === 'buy')
  assert.deepEqual(buys.map((a) => a.code), ['600003.SH'], '只有合法日历日才允许推买入')
})

