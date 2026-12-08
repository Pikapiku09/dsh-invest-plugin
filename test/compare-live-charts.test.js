// 对比页三件事的端到端契约（2026-12-08）
//
//   ① 盘中实时价覆盖「现价 / 权重 / 赔率」，技术指标仍用日线收盘（不许混用）；
//   ② 模型解释超时或失败也要给出完整结论（规则版），解释上限由 600 字放宽到 1200 字；
//   ③ 返回图表路径（viz.js compare + 每只票 candle），且必须落在 charts 白名单内。
//
// 线上接口经 DSH 鉴权（401），肉眼看不到服务端返回什么，所以这三条都必须在测试里钉死。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

import { apply } from '../packages/dsh-invest/lib/index.js'

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'invest-compare-live-'))
const store = path.join(base, '.dsh-invest', 'store')
const chartsDir = path.join(base, '.dsh-invest', 'charts')
const scripts = path.join(base, 'scripts')
for (const dir of [store, chartsDir, scripts]) fs.mkdirSync(dir, { recursive: true })
process.env.DSH_INVEST_BASE_DIR = base

// —— 腾讯行情兜底：python 可用走 python 桩，不可用走 Node fetch 桩，两条路都必须确定性 ——
const realFetch = globalThis.fetch
let gtimgMode = 'ok'
const QUOTES = [
  { code: '000823', price: 20.5, change_pct: 7.33, time: '20261125103000' },
  { code: '002815', price: 15.1, change_pct: 5.0, time: '20261125103000' },
]
const tencentLine = (q) => {
  const f = new Array(40).fill('')
  f[0] = '1'; f[1] = 'STUB'; f[2] = q.code; f[3] = String(q.price); f[4] = '19.1'
  f[30] = q.time; f[32] = String(q.change_pct)
  return 'v_' + q.code + '="' + f.join('~') + '";'
}
globalThis.fetch = async (url, init) => {
  const u = String(url && url.url ? url.url : url)
  if (!u.includes('qt.gtimg.cn')) return realFetch(url, init)
  if (gtimgMode === 'fail') throw new Error('腾讯行情不可用（测试）')
  const body = QUOTES.map(tencentLine).join('\n')
  return new Response(Buffer.from(body, 'utf8'), { status: 200 })
}

const STOCKS = [
  {
    code: '000823.SZ', name: '超声电子', industry: '元器件', market: '主板', list_date: '19971008',
    asof: '20261124', stale: false,
    close: 19.1, chg_pct: -3.97,
    ma5: 18.4, ma10: 18.13, ma20: 17.76, ma60: 19.79, dist_ma20_pct: 7.55,
    pct5: 14.78, pct20: 7.3, pct60: 30.38,
    hi250: 29.77, lo250: 11.6, drawdown_pct: -35.84,
    pe: 51.08, pe_ttm: 28.68, pb: 1.95, total_mv_yi: 113.64, circ_mv_yi: 102.6,
    turnover_rate: 12.3, volume_ratio: 1.8,
    mf5_wan: 21500.5, mf20_wan: 64212.9, mf_latest_date: '20261123',
    fina_end_date: '20260930', roe: 6.57, netprofit_yoy: 97.52, or_yoy: 18.2,
    gpm: 21.4, debt_ratio: 42.1, excess20: 10.04, excess60: 38.97,
  },
  {
    code: '002815.SZ', name: '崇达技术', industry: '元器件', market: '主板', list_date: '20161012',
    asof: '20261124', stale: false,
    close: 14.38, chg_pct: -3.88,
    ma5: 14.02, ma10: 14.47, ma20: 14.95, ma60: 18.15, dist_ma20_pct: -3.81,
    pct5: 7.15, pct20: -12.8, pct60: 7.63,
    hi250: 26.26, lo250: 10.7, drawdown_pct: -45.24,
    pe: 54.92, pe_ttm: 26.94, pb: 1.92, total_mv_yi: 177.94, circ_mv_yi: 111.75,
    turnover_rate: 23.35, volume_ratio: 2.34,
    mf5_wan: 56309.93, mf20_wan: 94818.71, mf_latest_date: '20261123',
    fina_end_date: '20260930', roe: 7.17, netprofit_yoy: 107.33, or_yoy: 35.55,
    gpm: 24.22, debt_ratio: 30.25, excess20: -10.06, excess60: 16.23,
  },
]

const PACK = path.join(scripts, 'compare_pack.js')
const RT = path.join(scripts, 'realtime_quote.py')
const VIZ = path.join(scripts, 'viz.js')
const STOCKCHART = path.join(scripts, 'stockchart.js')

function writePackStub() {
  const payload = { ok: true, asof: '20261124', stale_codes: [], warnings: [], stocks: STOCKS }
  fs.writeFileSync(PACK, 'process.stdout.write(' + JSON.stringify(JSON.stringify(payload)) + ' + "\\n")\n', 'utf8')
}
function writeRealtimeStub() {
  fs.writeFileSync(RT, [
    'import json, os, sys',
    'raw = os.environ.get("RT_STUB", "[]")',
    'if raw == "FAIL":',
    '    print(json.dumps({"ok": False, "error": "腾讯行情不可用（测试）"}, ensure_ascii=False))',
    '    sys.exit(1)',
    'print(json.dumps({"ok": True, "source": "tencent", "fetched_at": "2026-11-25T10:30:00+08:00", "quotes": json.loads(raw)}, ensure_ascii=False))',
  ].join('\n'), 'utf8')
}
function writeChartStubs() {
  fs.writeFileSync(VIZ, [
    'const dir = String(process.env.DSH_INVEST_BASE_DIR || "").replace(/\\\\/g, "/") + "/.dsh-invest/charts/"',
    'console.log(JSON.stringify({ ok: true, charts: [{ type: "bar", svg: dir + "compare_20261124_abc123.svg" }], digest: "d", warnings: [] }))',
  ].join('\n'), 'utf8')
  fs.writeFileSync(STOCKCHART, [
    'const dir = String(process.env.DSH_INVEST_BASE_DIR || "").replace(/\\\\/g, "/") + "/.dsh-invest/charts/"',
    'const code = String(process.argv[2] || "").replace(/\\./g, "_")',
    'console.log(JSON.stringify({ ok: true, charts: [{ type: "candle", svg: dir + code + "_candle.svg" }], digest: "d", warnings: [] }))',
  ].join('\n'), 'utf8')
}
writePackStub()
writeRealtimeStub()
writeChartStubs()

fs.writeFileSync(path.join(base, '.dsh-invest', '持仓.json'), JSON.stringify({
  version: 1,
  account: { total_asset: 114763.31, cash: 22228.91, available_cash: 22228.91 },
  positions: [
    { code: '000823.SZ', name: '超声电子', pool: '实盘', shares: 2200, cost: 17.999, current_price: 19.5 },
  ],
}), 'utf8')

fs.writeFileSync(path.join(store, 'watchlist.json'), JSON.stringify({
  version: 1,
  items: [
    {
      code: '000823.SZ', name: '超声电子', state: '持有',
      watch: { buy_low: 17.2, buy_high: 18.4, stop: 16.8, stance: '持有' },
      position: { cost: 17.999, shares: 2200, stop: 17.35, target: 22 },
      monitor: { current_price: 19.1 },
    },
    {
      code: '002815.SZ', name: '崇达技术', state: '观察',
      watch: { buy_low: 13, buy_high: 14, stop: 12.5, stance: '观察', invalidate_if: '季报毛利率跌破 20%' },
      position: {},
      monitor: { current_price: 14.38 },
    },
  ],
  alerts: [],
}), 'utf8')

const fakeFs = {
  resolve: async (p) => p,
  readText: async (p) => fs.readFileSync(p, 'utf8'),
  writeText: async (p, text) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text, 'utf8') },
}

const sessions = [{ id: 'sess-cmp', header: { cwd: base } }]
const agentsApi = {
  list: () => sessions.map((session) => ({ id: session.id, session, options: {} })),
  get: (id) => sessions.filter((s) => s.id === id).map((session) => ({ id: session.id, session }))[0],
  create: async () => { throw new Error('no agent factory in test') },
}

// mode：ok = 正常返回；hang = 永不返回（测超时）；fail = 直接抛错
let mode = 'ok'
const calls = []
const subagents = {
  startActivation(spec) {
    calls.push(spec)
    if (mode === 'fail') return Promise.reject(new Error('模型不可用（测试）'))
    if (mode === 'hang') return { result: new Promise(() => {}) }
    return { result: Promise.resolve({ output: [{ type: 'text', text: '模型解释正文：先减超声电子。' }] }) }
  },
}

const registered = []
apply({
  get(name) {
    if (name === 'fs') return fakeFs
    if (name === 'agents') return agentsApi
    if (name === 'subagents') return subagents
    if (name === 'llm') return { listProviders: () => [], listModels: async () => [], resolveCallConfig: async () => ({}) }
    return undefined
  },
  effect(fn) { fn() },
  webServer: { register: (route) => { registered.push(route); return () => {} } },
  tools: { register: () => () => {} },
  systemPrompt: { section: () => {} },
}, {})

const ROUTE = '/dsh-invest/api/compare'

async function callAt(method, url, body) {
  const route = registered.find((item) => item.path === url.split('?')[0])
  assert.ok(route, '对比路由未注册：' + url)
  const req = {
    method, url,
    socket: { remoteAddress: '127.0.0.1' },
    headers: { host: 'localhost:3080', 'content-type': 'application/json' },
    on() {},
    async *[Symbol.asyncIterator]() { if (body !== undefined) yield Buffer.from(JSON.stringify(body), 'utf8') },
  }
  let status = 0
  let text = ''
  const res = {
    setHeader() {},
    set statusCode(v) { status = v },
    get statusCode() { return status },
    end(v) { text = v === undefined ? '' : String(v) },
  }
  await route.handler(req, res)
  return { status: status || 200, json: text ? JSON.parse(text) : null }
}

const call = (body) => callAt('POST', ROUTE, body)

const PAIR = ['000823.SZ', '002815.SZ']
const norm = (p) => String(p || '').replace(/\\/g, '/')

test.after(() => {
  globalThis.fetch = realFetch
  delete process.env.RT_STUB
  delete process.env.DSH_INVEST_COMPARE_TIMEOUT_MS
  fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

test('实时价覆盖现价/权重/赔率，技术指标仍用日线收盘', async () => {
  mode = 'ok'
  gtimgMode = 'ok'
  process.env.RT_STUB = JSON.stringify(QUOTES)
  const r = await call({ codes: PAIR, withAnswer: false })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  const u = r.json.stocks.find((s) => s.code === '000823.SZ')
  assert.equal(u.price, 20.5, '现价用实时价')
  assert.equal(u.price_live, true)
  assert.equal(u.price_chg_pct, 7.33)
  assert.equal(u.price_time, '20261125103000')
  assert.equal(u.close, 19.1, '日线收盘原样保留，技术指标不许被实时价污染')
  assert.equal(u.drawdown_pct, -35.84)
  assert.equal(u.ma20, 17.76)
  // 市值/权重/浮盈/赔率都按实时价重算
  assert.equal(u.plan.mv, 2200 * 20.5)
  assert.ok(Math.abs(u.plan.weight_pct - 39.3) < 0.05, '权重应按实时价：' + u.plan.weight_pct)
  assert.ok(Math.abs(u.plan.pnl_pct - 13.9) < 0.05, '浮盈应按实时价：' + u.plan.pnl_pct)
  assert.ok(Math.abs(u.plan.odds - 0.48) < 0.01, '赔率应按实时价：' + u.plan.odds)
  // 赔率 <3:1 的硬约束按实时价重判
  assert.ok(r.json.verdict.gates.some((g) => g.rule === 'H3' && g.code === '000823.SZ' && /0\.48:1/.test(g.text)))
})

test('实时价不可用 → 事实表按收盘价照常返回', async () => {
  mode = 'ok'
  gtimgMode = 'fail'
  process.env.RT_STUB = 'FAIL'
  const r = await call({ codes: PAIR, withAnswer: false })
  assert.equal(r.status, 200)
  const u = r.json.stocks.find((s) => s.code === '000823.SZ')
  assert.equal(u.price, 19.1, '退回日线收盘')
  assert.equal(u.price_live, false)
  assert.equal(u.price_time, '20261124')
  assert.equal(u.plan.odds, 1.66, '收盘口径赔率不变')
  gtimgMode = 'ok'
})

test('解释提示词：上限 1200 字，且带同口径事实与实时价口径', async () => {
  mode = 'ok'
  gtimgMode = 'ok'
  process.env.RT_STUB = JSON.stringify(QUOTES)
  calls.length = 0
  const r = await call({ codes: PAIR })
  assert.equal(r.status, 200)
  assert.equal(calls.length, 1, '一次对比只起一个解释子代理')
  const promptText = calls[0].prompt.map((b) => b.text).join('\n')
  assert.match(promptText, /1200 字/)
  assert.doesNotMatch(promptText, /600 字/)
  assert.match(promptText, /同口径事实 as-of 20261124/)
  assert.match(promptText, /实时/, 'prompt 要说清现价是实时价还是收盘价')
  assert.match(promptText, /"price":20\.5/)
  assert.equal(r.json.answerSource, 'model')
  assert.match(r.json.answer, /模型解释正文/)
})

test('模型超时 → 规则版解释照样完整，answerError 如实保留', async () => {
  mode = 'hang'
  gtimgMode = 'ok'
  process.env.RT_STUB = JSON.stringify(QUOTES)
  process.env.DSH_INVEST_COMPARE_TIMEOUT_MS = '400'
  const r = await call({ codes: PAIR })
  delete process.env.DSH_INVEST_COMPARE_TIMEOUT_MS
  mode = 'ok'
  assert.equal(r.status, 200)
  assert.equal(r.json.stocks.length, 2, '事实表必须照常返回')
  assert.equal(r.json.answerSource, 'rule')
  assert.ok(r.json.answer && r.json.answer.length > 40, '超时不等于没内容：' + String(r.json.answer))
  assert.match(r.json.answer, /规则版/)
  assert.match(r.json.answerError, /超时/)
})

test('模型直接失败 → 同样回规则版解释', async () => {
  mode = 'fail'
  const r = await call({ codes: PAIR })
  mode = 'ok'
  assert.equal(r.status, 200)
  assert.equal(r.json.answerSource, 'rule')
  assert.match(r.json.answer, /规则版/)
  assert.match(r.json.answerError, /模型不可用/)
})

test('图表：返回 compare 柱图 + 每只票 K 线，路径都在 charts 白名单内', async () => {
  mode = 'ok'
  gtimgMode = 'ok'
  process.env.RT_STUB = JSON.stringify(QUOTES)
  const r = await call({ codes: PAIR, withAnswer: false })
  assert.equal(r.status, 200)
  const charts = r.json.charts
  assert.ok(Array.isArray(charts), 'charts 必须是数组')
  assert.equal(charts.length, 3, '1 张对比图 + 2 张 K 线：' + JSON.stringify(charts))
  const bar = charts.find((c) => c.type === 'bar')
  assert.ok(bar && /compare_20261124_abc123\.svg$/.test(norm(bar.path)), JSON.stringify(charts))
  assert.equal(bar.code, null)
  const candles = charts.filter((c) => c.type === 'candle').map((c) => norm(c.path))
  assert.equal(candles.length, 2)
  assert.ok(candles.some((p) => /000823_SZ_candle\.svg$/.test(p)))
  assert.ok(candles.some((p) => /002815_SZ_candle\.svg$/.test(p)))
  for (const c of charts) {
    assert.ok(norm(c.path).startsWith(norm(chartsDir)), '图表路径越界：' + c.path)
  }
})

test('出图脚本缺失 → charts 为空数组，事实表不受影响', async () => {
  mode = 'ok'
  const viz = fs.readFileSync(VIZ)
  const stockchart = fs.readFileSync(STOCKCHART)
  fs.rmSync(VIZ)
  fs.rmSync(STOCKCHART)
  try {
    const r = await call({ codes: PAIR, withAnswer: false })
    assert.equal(r.status, 200)
    assert.deepEqual(r.json.charts, [])
    assert.equal(r.json.stocks.length, 2)
  } finally {
    fs.writeFileSync(VIZ, viz)
    fs.writeFileSync(STOCKCHART, stockchart)
  }
})

test('图表路径越界（脚本返回 charts 目录外的 svg）→ 不进返回', async () => {
  mode = 'ok'
  const viz = fs.readFileSync(VIZ)
  fs.writeFileSync(VIZ, 'console.log(JSON.stringify({ ok: true, charts: [{ type: "bar", svg: "E:/elsewhere/evil.svg" }], digest: "d", warnings: [] }))\n', 'utf8')
  try {
    const r = await call({ codes: PAIR, withAnswer: false })
    assert.equal(r.status, 200)
    assert.ok(!r.json.charts.some((c) => /evil\.svg/.test(norm(c.path))), JSON.stringify(r.json.charts))
  } finally {
    fs.writeFileSync(VIZ, viz)
  }
})

// —— 异步任务：工作台是宿主面板里的 iframe，切窗口/切面板会被卸载，在途 fetch 随之被掐断。
//    对比必须改成「后端登记任务 + 前端轮询」，任务在服务端跑完，切走再回来结果还在。
test('异步对比：立刻给任务号，轮询能取回完整结果', async () => {
  mode = 'ok'
  gtimgMode = 'ok'
  process.env.RT_STUB = JSON.stringify(QUOTES)
  const started = await call({ codes: PAIR, withAnswer: false, async: true })
  assert.equal(started.status, 200, JSON.stringify(started.json))
  assert.ok(started.json.jobId, '必须立刻给任务号，不能等结果')
  assert.equal(started.json.status, 'running')

  let job = null
  for (let i = 0; i < 80; i++) {
    await new Promise((resolve) => setTimeout(resolve, 50))
    const r = await callAt('GET', '/dsh-invest/api/compare/job?id=' + encodeURIComponent(started.json.jobId))
    assert.equal(r.status, 200, JSON.stringify(r.json))
    job = r.json
    if (job.status !== 'running') break
  }
  assert.equal(job.status, 'done', JSON.stringify(job))
  assert.equal(job.result.ok, true)
  assert.equal(job.result.stocks.length, 2)
  assert.ok(Array.isArray(job.result.charts))
  assert.ok(job.result.stocks[0].price > 0, '异步路径同样带现价口径')
})

test('异步对比：输入错误当场 400，不塞进任务里让人白等', async () => {
  const r = await call({ codes: ['000823.SZ'], async: true })
  assert.equal(r.status, 400)
  assert.match(r.json.error, /至少需要 2 只/)
})

test('异步对比：任务不存在或已过期 → 404', async () => {
  const r = await callAt('GET', '/dsh-invest/api/compare/job?id=cmp_not_exists')
  assert.equal(r.status, 404)
})

test('异步对比：服务端失败要落到任务里，不能静默卡在 running', async () => {
  const pack = fs.readFileSync(PACK)
  fs.writeFileSync(PACK, 'process.stdout.write(JSON.stringify({ ok: false, error: "tushare 权限不足" }) + "\\n")\n', 'utf8')
  try {
    const started = await call({ codes: PAIR, withAnswer: false, async: true })
    assert.equal(started.status, 200, JSON.stringify(started.json))
    let job = null
    for (let i = 0; i < 80; i++) {
      await new Promise((resolve) => setTimeout(resolve, 50))
      job = (await callAt('GET', '/dsh-invest/api/compare/job?id=' + encodeURIComponent(started.json.jobId))).json
      if (job.status !== 'running') break
    }
    assert.equal(job.status, 'error', JSON.stringify(job))
    assert.match(job.error, /权限不足/)
  } finally {
    fs.writeFileSync(PACK, pack)
  }
})
