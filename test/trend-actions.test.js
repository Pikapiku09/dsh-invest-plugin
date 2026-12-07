// 行动对照：同一份持仓、报价、策略，分别跑 基线 / 偏弱 / 偏强，核对 /api/decisions 的差异
// 数据目录必须在加载插件之前设好（wechat.js 在模块加载时固定目录），所以这里用动态 import。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'invest-trend-actions-'))
process.env.DSH_INVEST_BASE_DIR = base
const { apply } = await import('../packages/dsh-invest/lib/index.js')
const T = await import('../packages/dsh-invest/lib/trend.js')

const D = path.join(base, '.dsh-invest')
const W = path.join(D, 'wechat')
const STORE = path.join(D, 'store')
const NOW = Date.parse('2026-12-01T10:00:00+08:00')
const PUB = '2026-11-30 19:08'
const COLLECTED = Date.parse('2026-11-30T19:10:00+08:00')

const watchItem = (code, name, state, watch, monitor = {}) => ({
  code, name, state,
  watch: { buy_low: 9.5, buy_high: 10.5, ideal_buy: null, buy_qty: 500, invalidate_if: '', thesis: '核心逻辑', stance: '看多', target: 13, stop: 9, watch_until: '2026-12-10', trigger: { kind: 'zone', low: 9.5, high: 10.5, reference: null }, created_at: null, last_conclusion_ts: null, ...watch },
  position: { cost: null, shares: null, stop: null, target: null, add_low: null, add_high: null, trim_line: null, trailing_stop: null },
  monitor: { current_price: 10, refreshed_at: '2026-12-01T10:00:00+08:00', dist_buy_pct: null, dist_stop_pct: null, notify: true, last_signal_key: '', last_signal_at: null, ...monitor },
})
const concl = (code, name, over = {}) => ({ code, name, ts: '2026-12-01T01:30:00.000Z', stance: '看多', buy_low: 9.5, buy_high: 10.5, stop: 9, target: 13, watch_until: '2026-12-10', trigger: { kind: 'zone', low: 9.5, high: 10.5, reference: null }, thesis: '核心逻辑', counter_case: '反方理由', invalidate_if: '跌破失效', ...over })

const ITEMS = [
  watchItem('300750.SZ', '宁德样本', '持有', {}),
  watchItem('300059.SZ', '东财样本', '持有', {}, { last_signal_key: '300059.SZ|target|20261201', last_signal_at: '2026-12-01T09:50:00+08:00' }),
  watchItem('300001.SZ', '创业甲', '观察', { target: 12, stop: 9 }),
  watchItem('300002.SZ', '创业乙', '观察', { target: 15, stop: 9.5, buy_low: 9.6 }),
  watchItem('600519.SH', '上证样本', '观察', {}),
  watchItem('300003.SZ', '止损样本', '持有', {}, { last_signal_key: '300003.SZ|stop|20261201', last_signal_at: '2026-12-01T09:51:00+08:00' }),
]
const CONCL = ITEMS.map((i) => concl(i.code, i.name, { target: i.watch.target, stop: i.watch.stop, buy_low: i.watch.buy_low }))

const gtimg = (price, prev) => {
  const line = (sym) => { const f = new Array(35).fill(''); f[3] = String(price); f[4] = String(prev); f[30] = '20261201095500'; return 'v_' + sym + '="' + f.join('~') + '";' }
  return line('sh000001') + '\n' + line('sz399006')
}

// scenario: 'base' 无文章；'weak' 两位作者偏空且行情下跌；'strong' 两位作者偏多且行情上涨
function seed(scenario) {
  fs.rmSync(D, { recursive: true, force: true })
  fs.mkdirSync(STORE, { recursive: true })
  fs.mkdirSync(path.join(base, 'scripts'), { recursive: true })
  fs.writeFileSync(path.join(base, 'scripts', 'realtime_quote.py'), [
    'import json, sys', 'out = []', 'for c in sys.argv[1:]:', '    d = "".join(ch for ch in c if ch.isdigit())[:6]', '    out.append({"code": d, "price": 10.0})',
    'print(json.dumps({"ok": True, "quotes": out, "fetched_at": "2026-12-01T10:00:00+08:00"}))',
  ].join('\n'))
  fs.writeFileSync(path.join(STORE, 'watchlist.json'), JSON.stringify({ version: 1, updated_at: '2026-12-01T09:00:00.000Z', items: ITEMS }, null, 2))
  fs.writeFileSync(path.join(STORE, 'conclusions.jsonl'), CONCL.map((c) => JSON.stringify(c)).join('\n') + '\n')
  fs.writeFileSync(path.join(STORE, 'themes.json'), JSON.stringify({ caps: { theme_pct: 40 }, themes: { '样本主题': { codes: ['300750.SZ', '300059.SZ', '300003.SZ', '300001.SZ', '300002.SZ', '600519.SH'] } } }))
  fs.writeFileSync(path.join(D, '持仓.json'), JSON.stringify({ version: 1, updated_at: '2026-12-01T09:00:00.000Z', account: { total_asset: 1000000, cash: 500000 }, positions: [{ code: '300750.SZ', name: '宁德样本', shares: 1000, cost: 9 }, { code: '300059.SZ', name: '东财样本', shares: 1000, cost: 9 }, { code: '300003.SZ', name: '止损样本', shares: 1000, cost: 9 }] }, null, 2))
  if (scenario === 'base') return
  const dir = scenario === 'weak' ? '偏空' : '偏多'
  const word = scenario === 'weak' ? '回落' : '反弹'
  const body = (a) => '明天创业板大概率' + dir + word + '，' + a + '观点仅供复盘参考。'
  const quote = '明天创业板大概率' + dir + word
  const arts = [['x1', '投资明见'], ['q1', '全民操盘手']].map(([sn, account]) => ({ sn, account, title: '周一看法', publishedAt: PUB, savedAt: COLLECTED, firstCollectedAt: COLLECTED, markdown: body(account), images: [], date: '2026-11-30' }))
  fs.mkdirSync(W, { recursive: true })
  fs.writeFileSync(path.join(W, 'index.json'), JSON.stringify({ days: [{ date: '2026-11-30', accounts: arts.map((a) => ({ sn: a.sn, account: a.account, title: a.title })) }] }))
  const ex = path.join(W, 'trend', '_extract')
  fs.mkdirSync(ex, { recursive: true })
  for (const a of arts) {
    const dd = path.join(W, '2026-11-30', a.sn)
    fs.mkdirSync(dd, { recursive: true })
    fs.writeFileSync(path.join(dd, 'article.json'), JSON.stringify(a))
    const items = T.validateExtraction(JSON.stringify([{ scope: '创业板', horizon: '次日', direction: dir, quote, revision: false }]), a).items
    assert.equal(items.length, 1, '抽取缓存构造失败')
    const key = T.extractKey(a, '2026-12-01', 'x1')
    fs.writeFileSync(path.join(ex, key + '.json'), JSON.stringify({ key, tradeDate: '2026-12-01', sn: a.sn, at: NOW, items, rejected: [] }))
  }
}

async function run(t, scenario) {
  seed(scenario)
  try { t.mock.timers.reset() } catch (e) { /* 首次未启用 */ }
  t.mock.timers.enable({ apis: ['Date'], now: NOW })
  const realFetch = globalThis.fetch
  const prev = 3200
  const price = scenario === 'weak' ? 3100 : 3300
  globalThis.fetch = async (url) => {
    if (String(url).includes('qt.gtimg.cn')) { const text = gtimg(price, prev); return { arrayBuffer: async () => new TextEncoder().encode(text).buffer, text: async () => text } }
    throw new Error('offline')
  }
  t.after(() => { globalThis.fetch = realFetch })
  const registered = []
  const fakeFs = { resolve: async (p) => p, readText: async (p) => fs.readFileSync(p, 'utf8'), writeText: async (p, x) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, x) } }
  const ctx = {
    get(n) { if (n === 'fs') return fakeFs; if (n === 'sandboxPolicy') return { resolve: () => ({}) }; if (n === 'agents') return { roots: () => [], create: async () => { throw new Error('unused') } }; if (n === 'llm') return { listProviders: () => [], listModels: async () => [], resolveCallConfig: async () => ({}) }; return undefined },
    effect(fn) { fn() }, webServer: { register: (r) => { registered.push(r); return () => {} } }, tools: { register: () => () => {} }, systemPrompt: { section: () => {} },
  }
  apply(ctx, {})
  const call = async (method, p, body) => {
    const route = registered.find((r) => r.path === p)
    const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body))]
    let status = 0, text = ''
    const req = { method, url: p, socket: { remoteAddress: '127.0.0.1' }, headers: { host: 'localhost:3080' }, async *[Symbol.asyncIterator]() { for (const c of chunks) yield c } }
    const res = { setHeader() {}, set statusCode(v) { status = v }, get statusCode() { return status }, end(v) { text = v === undefined ? '' : String(v) } }
    await route.handler(req, res)
    return { status: status || 200, json: text ? JSON.parse(text) : null }
  }
  return { call }
}

const DEC = '/dsh-invest/api/decisions'
const ledgerBytes = () => fs.readFileSync(path.join(D, '持仓.json'), 'utf8')
// 同一份持仓、报价、策略：先「接受」持仓标的 300750，让它过全部检查成为可试仓，再取行动卡
async function scenarioDoc(t, scenario) {
  const h = await run(t, scenario)
  const ledger0 = ledgerBytes()
  const wl0 = fs.readFileSync(path.join(STORE, 'watchlist.json'), 'utf8')
  const first = (await h.call('GET', DEC)).json
  const mine = first.items.find((x) => x.code === '300750.SZ')
  const r = await h.call('POST', DEC + '/confirm', { code: mine.code, signature: mine.signature, decision: '接受', reason: '' })
  assert.equal(r.status, 200)
  const doc = (await h.call('GET', DEC)).json
  assert.equal(ledgerBytes(), ledger0, '行动卡只读：账本字节不变（' + scenario + '）')
  const wl1 = JSON.parse(fs.readFileSync(path.join(STORE, 'watchlist.json'), 'utf8'))
  const wl0o = JSON.parse(wl0)
  for (const it of wl0o.items) {
    const cur = wl1.items.find((x) => x.code === it.code)
    assert.deepEqual([cur.watch.stop, cur.watch.target, cur.position.shares, cur.position.stop, cur.position.target], [it.watch.stop, it.watch.target, it.position.shares, it.position.stop, it.position.target], '档案价位与股数不变：' + it.code)
  }
  return { doc, by: Object.fromEntries(doc.items.map((x) => [x.code, x])), order: doc.items.map((x) => x.code) }
}

test('基线：无文章，所有标注为空，持仓标的升到可试仓', async (t) => {
  const b = await scenarioDoc(t, 'base')
  assert.equal(b.doc.trend.status, 'empty')
  assert.equal(b.by['300750.SZ'].action, '可试仓')
  for (const x of b.doc.items) { assert.equal(x.trendEffect.applied, false, x.code); assert.equal(x.trendEffect.label, '', x.code) }
})

test('偏弱：已触发加仓待复核、止盈优先复核；止损与范围不匹配不变；动作与账本不变', async (t) => {
  const b = await scenarioDoc(t, 'base')
  const w = await scenarioDoc(t, 'weak')
  assert.equal(w.doc.trend.status, 'active')
  for (const x of w.doc.items) assert.equal(x.action, b.by[x.code].action, '动作必须与基线一致：' + x.code)
  assert.equal(w.by['300750.SZ'].trendEffect.label, '待复核')
  assert.equal(w.by['300750.SZ'].trendEffect.baseline, '可试仓')
  assert.equal(w.by['300059.SZ'].trendEffect.label, '优先复核')
  assert.equal(w.by['300003.SZ'].trendEffect.label, '')
  assert.equal(w.by['300003.SZ'].trendEffect.reason, 'stop_unchanged')
  assert.equal(w.by['600519.SH'].trendEffect.applied, false)
  assert.equal(w.by['600519.SH'].trendEffect.reason, 'scope_mismatch')
  for (const c of ['300001.SZ', '300002.SZ']) assert.equal(w.by[c].trendEffect.label, '', '观察标的不触发加仓复核：' + c)
  const pos = (r, c) => r.order.filter((x) => r.by[x].action === r.by[c].action).indexOf(c)
  assert.ok(pos(w, '300059.SZ') <= pos(b, '300059.SZ'), '优先复核只在同档内前移')
})

test('偏强：只在同档同范围候选间按赔率重排；动作不变；无复核标注', async (t) => {
  const b = await scenarioDoc(t, 'base')
  const s = await scenarioDoc(t, 'strong')
  for (const x of s.doc.items) assert.equal(x.action, b.by[x.code].action, x.code)
  for (const x of s.doc.items) assert.notEqual(x.trendEffect.label, '待复核', x.code)
  const idx = (r, c) => r.order.indexOf(c)
  assert.ok(idx(s, '300002.SZ') < idx(s, '300001.SZ'), '赔率 10 的候选排到赔率 2 之前')
  assert.equal(s.by['300002.SZ'].trendEffect.rank.applied, true)
  assert.equal(s.by['600519.SH'].trendEffect.applied, false, '范围不匹配回基线')
  assert.equal([...s.order].sort().join(), [...b.order].sort().join(), '只重排，不增不减')
})


