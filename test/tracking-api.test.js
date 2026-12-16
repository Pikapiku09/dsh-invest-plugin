// 跟踪复盘只读路由（v1.0.0）：真实 apply 注册 → 读结论/账本/档案/账本审计/日线 → 返回闭环 JSON
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

import { apply } from '../packages/dsh-invest/lib/index.js'

const pad2 = (n) => String(n).padStart(2, '0')
function bizDates(start, count) {
  const out = []
  let d = new Date(start + 'T00:00:00')
  while (out.length < count) { if (d.getDay() !== 0 && d.getDay() !== 6) out.push(`${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}`); d = new Date(d.getTime() + 86400000) }
  return out
}
const DATES = bizDates('2026-10-01', 40)
const iso = (d) => `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}T02:00:00.000Z`

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'invest-tracking-'))
const dir = path.join(base, '.dsh-invest')
fs.mkdirSync(path.join(dir, 'store'), { recursive: true })
fs.mkdirSync(path.join(dir, 'cache', 'pack'), { recursive: true })
process.env.DSH_INVEST_BASE_DIR = base
const prevOffline = process.env.DSH_INVEST_OFFLINE
process.env.DSH_INVEST_OFFLINE = '1'   // 接口测试不外呼：实时行情/腾讯/Tushare 一律跳过，只验真实缓存路径

const rowsOf = (closes, lows = {}) => DATES.map((d, i) => ({ trade_date: d, open: closes[i], high: (closes[i] || 0) * 1.01, low: lows[i] ?? (closes[i] || 0) * 0.99, close: closes[i] }))
const closes = Array(40).fill(10); closes[8] = 9.1
const rows = rowsOf(closes, { 8: 8.8 })
fs.writeFileSync(path.join(dir, 'cache', 'pack', 'daily_600001_SH_20261214.json'), JSON.stringify({ code: '600001.SH', rows }), 'utf8')
fs.writeFileSync(path.join(dir, 'cache', 'pack', 'daily_000001_SH_20261214.json'), JSON.stringify({ code: '000001.SH', rows: rowsOf(Array(40).fill(0).map((_, i) => 3300 + i * 8)) }), 'utf8')
fs.writeFileSync(path.join(dir, 'store', 'conclusions.jsonl'), [
  { ts: iso(DATES[4]), code: '600001.SH', stance: '看多', stop: 9.3, target: 11.2, stage: '总判断师', action_note: '回踩买', thesis: '合成测试' },
  { ts: iso(DATES[20]), code: '600001.SH', stance: '持有', stop: 9.0, target: 11.5, stage: '股票深度分析师' },
].map((x) => JSON.stringify(x)).join('\n') + '\n', 'utf8')
fs.writeFileSync(path.join(dir, 'store', 'holdings_audit.jsonl'), [
  { ts: iso(DATES[3]), action: 'confirm', source: 'screenshot', positions: [{ code: '600002.SZ', shares: 100, cost: 8 }], diff: { added: ['600002.SZ'], removed: [] }, account: {} },
  { ts: iso(DATES[10]), action: 'watch-sync', watchAction: '清仓', positions: [], diff: { removed: ['600002.SZ'], added: [] }, settlements: [{ code: '600002.SZ', side: 'sell', shares: 100, price: 8.5, price_source: 'current', amount: 850 }], account: {} },
].map((x) => JSON.stringify(x)).join('\n') + '\n', 'utf8')
fs.writeFileSync(path.join(dir, 'store', 'watchlist.json'), JSON.stringify({ version: 1, items: [{ code: '600001.SH', name: '样例股', state: '持有', position: { cost: 10.2, shares: 1000, stop: 9.3, target: 11.2 }, watch: {} }] }), 'utf8')
fs.writeFileSync(path.join(dir, 'store', 'names.json'), JSON.stringify({ '600001.SH': '样例股' }), 'utf8')
fs.writeFileSync(path.join(dir, '持仓.json'), JSON.stringify({ version: 1, account: { total_asset: 10200, cash: 0 }, positions: [{ code: '600001.SH', name: '样例股', shares: 1000, cost: 10.2, current_price: 9.2, pnl_pct: -9.8, weight_pct: 90, market_value: 9200 }, { code: '588710.SH', name: '未覆盖ETF', shares: 1000, cost: 1, current_price: 1.01, pnl_pct: 1, weight_pct: 10, market_value: 1010 }] }), 'utf8')

const registered = []
const fakeFs = { resolve: async (p) => p, readText: async (p) => fs.readFileSync(p, 'utf8'), writeText: async (p, text) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text) } }
apply({
  get(name) {
    if (name === 'fs') return fakeFs
    if (name === 'sandboxPolicy') return { resolve: () => ({}) }
    if (name === 'agents') return { roots: () => [], list: () => [], create: async () => { throw new Error('unused') } }
    if (name === 'llm') return { listProviders: () => [], listModels: async () => [], resolveCallConfig: async () => ({}) }
    return undefined
  },
  webServer: { register: (route) => { registered.push(route); return () => {} } },
  tools: { register: () => () => {} },
  systemPrompt: { section: () => {} },
  effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
}, {})
test.after(() => {
  if (prevOffline === undefined) delete process.env.DSH_INVEST_OFFLINE
  else process.env.DSH_INVEST_OFFLINE = prevOffline
  fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

const ROUTE = '/dsh-invest/api/tracking-review'
async function call(opts = {}) {
  const route = registered.find((item) => item.path === ROUTE)
  assert.ok(route, '路由未注册：' + ROUTE)
  let status = 0; let text = ''
  const req = { method: opts.method || 'GET', url: opts.url || ROUTE, socket: { remoteAddress: opts.remote || '127.0.0.1' }, headers: { host: 'localhost:3080' } }
  const res = { setHeader() {}, set statusCode(v) { status = v }, get statusCode() { return status }, end(v) { text = v === undefined ? '' : String(v) } }
  await route.handler(req, res)
  return { status: status || 200, json: text ? JSON.parse(text) : null }
}

test('跟踪复盘接口：返回跟踪池、退出复盘、实盘对照与下次参考计划', async () => {
  const r = await call()
  assert.equal(r.status, 200, JSON.stringify(r.json).slice(0, 300))
  const j = r.json
  assert.equal(j.ok, true)
  assert.equal(j.market.label, '上证指数')
  assert.equal(j.pool.total, 3, '结论里的 600001 + 已卖出的 600002 + 持仓里未覆盖的 ETF')
  const a = j.pool.items.find((x) => x.code === '600001.SH')
  assert.equal(a.held, true); assert.equal(a.status, '持有中')
  const etf = j.pool.items.find((x) => x.code === '588710.SH')
  assert.equal(etf.coverage, 'uncovered')
  assert.ok(j.exitReview.evaluated >= 1, '有一条到期看多信号')
  assert.ok(j.exitReview.rules.length >= 5, '规则推演存在')
  const pos = j.real.positions.find((p) => p.code === '600001.SH')
  assert.equal(pos.stop, 9.3); assert.equal(pos.stopSource, '标的档案')
  assert.ok(pos.flags.some((f) => /跌破止损线/.test(f.text)), JSON.stringify(pos.flags))
  const etfPos = j.real.positions.find((p) => p.code === '588710.SH')
  assert.ok(etfPos.flags.some((f) => /未设止损位/.test(f.text)))
  assert.equal(j.real.sells.length, 1)
  assert.equal(j.real.sells[0].estimated, true)
  assert.equal(j.real.sells[0].realized, 50)
  assert.ok(Array.isArray(j.plans))
  assert.ok(j.noteDraft.body.includes('跟踪池'))
  assert.ok(j.caveats.length >= 3)
})

test('跟踪复盘接口：非 loopback 403、非 GET 405', async () => {
  assert.equal((await call({ remote: '203.0.113.8' })).status, 403)
  assert.equal((await call({ method: 'POST' })).status, 405)
})

test('跟踪复盘接口：refresh=1（手动刷新）离线时仍返回缓存结果，不因取不到实时行情而报错', async () => {
  const r = await call({ url: ROUTE + '?refresh=1' })
  assert.equal(r.status, 200, JSON.stringify(r.json).slice(0, 300))
  assert.equal(r.json.ok, true)
  const a = r.json.pool.items.find((x) => x.code === '600001.SH')
  assert.equal(a.price.priceSource, '日线收盘', '取不到实时行情时退回日线收盘并标来源')
  assert.equal(a.price.last, 10)
})
