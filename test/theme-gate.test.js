// H5 主题集中度门禁（v0.52）
//
// 为什么必须钉住：这是把「板块集中 40%」从提示词自觉变成可计算门禁的那一步。
// 若 themes.json 缺失时静默跳过，界面会显示「无硬约束」，用户会误以为集中度合格——
// 本测试就是防这种「假装查过」。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'invest-theme-gate-'))
const store = path.join(base, '.dsh-invest', 'store')
const scripts = path.join(base, 'scripts')
fs.mkdirSync(store, { recursive: true })
fs.mkdirSync(scripts, { recursive: true })
// 必须在动态 import 之前设置：BASE_DIR 在模块加载时读取一次
process.env.DSH_INVEST_BASE_DIR = base

// 账本：只剩崇达一只（3000 股 × 14.38 = 43,140 = 43.14%），泛电子必然超 40%
fs.writeFileSync(path.join(base, '.dsh-invest', '持仓.json'), JSON.stringify({
  version: 1,
  account: { total_asset: 100000, cash: 56860, available_cash: 56860 },
  positions: [{ code: '002815.SZ', name: '崇达技术', pool: '实盘', shares: 3000, cost: 14, current_price: 14.38 }],
}), 'utf8')

const THEMES = {
  version: 1,
  caps: { theme_pct: 40, stock_pct: 20 },
  themes: { 泛电子: { codes: ['000823.SZ', '002815.SZ'] } },
  exempt: { codes: [] },
}
const THEMES_FILE = path.join(store, 'themes.json')
fs.writeFileSync(THEMES_FILE, JSON.stringify(THEMES), 'utf8')

const STOCKS = [
  {
    code: '000823.SZ', name: '超声电子', industry: '元器件', asof: '20261124', stale: false,
    close: 19.1, chg_pct: -3.97, ma5: 18.4, ma10: 18.13, ma20: 17.76, ma60: 19.79, dist_ma20_pct: 7.55,
    pct5: 14.78, pct20: 7.3, pct60: 30.38, hi250: 29.77, lo250: 11.6, drawdown_pct: -35.84,
    pe_ttm: 28.68, pb: 1.95, total_mv_yi: 113.64, turnover_rate: 12.3, volume_ratio: 1.8,
    mf5_wan: 21500.5, mf20_wan: 64212.9, roe: 6.57, netprofit_yoy: 97.52, or_yoy: 18.2,
    gpm: 21.4, debt_ratio: 42.1, excess20: 10.04, excess60: 38.97,
  },
  {
    code: '002815.SZ', name: '崇达技术', industry: '元器件', asof: '20261124', stale: false,
    close: 14.38, chg_pct: -3.88, ma5: 14.02, ma10: 14.47, ma20: 14.95, ma60: 18.15, dist_ma20_pct: -3.81,
    pct5: 7.15, pct20: -12.8, pct60: 7.63, hi250: 26.26, lo250: 10.7, drawdown_pct: -45.24,
    pe_ttm: 26.94, pb: 1.92, total_mv_yi: 177.94, turnover_rate: 23.35, volume_ratio: 2.34,
    mf5_wan: 56309.93, mf20_wan: 94818.71, roe: 7.17, netprofit_yoy: 107.33, or_yoy: 35.55,
    gpm: 24.22, debt_ratio: 30.25, excess20: -10.06, excess60: 16.23,
  },
]
const STUB = path.join(scripts, 'compare_pack.js')
fs.writeFileSync(STUB, 'process.stdout.write(' + JSON.stringify(JSON.stringify({
  ok: true, asof: '20261124', stale_codes: [], warnings: [], stocks: STOCKS,
})) + ' + "\\n")\n', 'utf8')

fs.writeFileSync(path.join(store, 'watchlist.json'), JSON.stringify({
  version: 1,
  items: [
    { code: '002815.SZ', name: '崇达技术', state: '持有', watch: { buy_low: 13, buy_high: 14, stop: 13.4, stance: '持有' }, position: { cost: 14, shares: 3000, target: 17 }, monitor: { current_price: 14.38 } },
    { code: '000823.SZ', name: '超声电子', state: '观察', watch: { buy_low: 17.2, buy_high: 18.4, stop: 16.8, stance: '观察' }, position: {}, monitor: { current_price: 19.1 } },
  ],
  alerts: [],
}), 'utf8')

const { apply } = await import('../packages/dsh-invest/lib/index.js')

const registered = []
apply({
  get(name) { return name === 'fs'
    ? {
      resolve: async (p) => p,
      readText: async (p) => fs.readFileSync(p, 'utf8'),
      writeText: async (p, text) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text, 'utf8') },
    }
    : undefined },
  effect(fn) { fn() },
  webServer: { register: (route) => { registered.push(route); return () => {} } },
  tools: { register: () => () => {} },
  systemPrompt: { section: () => {} },
}, {})

const ROUTE = '/dsh-invest/api/compare'
async function call(body) {
  const route = registered.find((item) => item.path === ROUTE)
  assert.ok(route, '对比路由未注册')
  const req = {
    method: 'POST', url: ROUTE, socket: { remoteAddress: '127.0.0.1' },
    headers: { host: 'localhost:3080', 'content-type': 'application/json' },
    on() {},
    async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body), 'utf8') },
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
const PAIR = { codes: ['000823.SZ', '002815.SZ'], withAnswer: false }

test('H5：已持标的命中超限主题 → warn「不得加仓」', async () => {
  const r = await call(PAIR)
  assert.equal(r.status, 200)
  const g = r.json.verdict.gates
  const held = g.find((x) => x.rule === 'H5' && x.code === '002815.SZ')
  assert.ok(held, '已持有的崇达必须被 H5 拦下：' + JSON.stringify(g))
  assert.equal(held.level, 'warn')
  assert.match(held.text, /泛电子/)
  assert.match(held.text, /不得加仓/)
  assert.match(held.text, /43\.1%/)
})

test('H5：空仓标的属于超限主题 → bad「新建仓会进一步集中」', async () => {
  const g = (await call(PAIR)).json.verdict.gates
  const fresh = g.find((x) => x.rule === 'H5' && x.code === '000823.SZ')
  assert.ok(fresh, '空仓的超声电子同属泛电子，必须被标 bad')
  assert.equal(fresh.level, 'bad')
  assert.match(fresh.text, /新建仓会进一步集中|先减该主题/)
})

test('verdict.theme 带出各主题占用，供总判断引用', async () => {
  const v = (await call(PAIR)).json.verdict.theme
  assert.equal(v.cap_pct, 40)
  assert.deepEqual(v.over, ['泛电子'])
  const fe = v.rows.find((t) => t.name === '泛电子')
  assert.equal(fe.weight_pct, 43.14)
  assert.equal(fe.level, 'bad')
  assert.deepEqual(fe.codes, ['002815.SZ'], 'codes 只列「实际持有」的成员，空仓成员不该算进占用')
  assert.equal(v.warning, '')
})

test('themes.json 缺失：不出 H5，但必须显式告警未校验（不得假装合规）', async () => {
  fs.rmSync(THEMES_FILE)
  try {
    const r = await call(PAIR)
    assert.equal(r.status, 200)
    assert.ok(!r.json.verdict.gates.some((x) => x.rule === 'H5'), '没有主题表就不该编出 H5')
    assert.equal(r.json.verdict.theme.rows.length, 0)
    assert.ok(r.json.warnings.some((w) => /未校验主题集中度/.test(w)), '必须告警：' + JSON.stringify(r.json.warnings))
  } finally {
    fs.writeFileSync(THEMES_FILE, JSON.stringify(THEMES), 'utf8')
  }
})
