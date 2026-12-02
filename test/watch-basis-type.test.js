// 触发口径（2026-12-02）：同一价位，看盘中触价还是看收盘价，结论完全不同。
//
// 背景：崇达报告写「止损 17.40 是收盘确认口径」，而系统过去所有提醒都是盘中触价即报。
// 这里锁四件事：
//   ① 缺字段时行为与改动前完全一致（旧档案照旧盘中判）；
//   ② 止损 close 口径：盘中跌破不报，上一交易日收盘价跌破才报；
//   ③ 止盈 trailing 口径：只认移动止盈价，固定目标价不参与；
//   ④ 口径写脏值一律 400，且不落盘。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

import { apply } from '../packages/dsh-invest/lib/index.js'

function watchItem(code, name, state, watch, position) {
  return {
    code, name, state,
    watch: {
      buy_low: null, buy_high: null, ideal_buy: null, buy_qty: null,
      invalidate_if: '', thesis: '', stance: state, target: null, stop: null,
      created_at: null, last_conclusion_ts: null,
      ...watch,
    },
    position: {
      cost: null, shares: null, stop: null, target: null,
      add_low: null, add_high: null, trim_line: null, trailing_stop: null,
      target_qty: null, stop_qty: null, target_2: null, target_2_qty: null,
      target_3: null, target_3_qty: null,
      ...position,
    },
    monitor: {
      current_price: null, refreshed_at: null, dist_buy_pct: null, dist_stop_pct: null,
      notify: true, last_signal_key: '', last_signal_at: null,
    },
  }
}

/** 桩行情：现价 13.0（跌破止损 14.0），上一交易日收盘 15.0（没跌破） */
function makeHarness(seedItems, quote) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'invest-basis-'))
  const storeDir = path.join(base, '.dsh-invest', 'store')
  fs.mkdirSync(storeDir, { recursive: true })
  fs.mkdirSync(path.join(base, 'scripts'), { recursive: true })
  process.env.DSH_INVEST_BASE_DIR = base

  fs.writeFileSync(path.join(base, 'scripts', 'realtime_quote.py'), [
    'import json, sys',
    'out = []',
    'for c in sys.argv[1:]:',
    '    d = "".join(ch for ch in c if ch.isdigit())[:6]',
    '    out.append({"code": d, "price": ' + String(quote.price) + ', "prev_close": ' + String(quote.prevClose ? quote.prevClose : 'None') + '})',
    'print(json.dumps({"ok": True, "quotes": out, "fetched_at": "2026-12-02T14:00:00+08:00"}))',
  ].join('\n'))

  fs.writeFileSync(
    path.join(storeDir, 'watchlist.json'),
    JSON.stringify({ version: 1, updated_at: null, items: seedItems }, null, 2),
  )

  const registered = []
  const fakeFs = {
    resolve: async (p) => p,
    readText: async (p) => fs.readFileSync(p, 'utf8'),
    writeText: async (p, text) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text) },
  }
  apply({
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
  }, {})

  async function call(method, pathAndQuery, body) {
    const route = registered.find((item) => item.path === pathAndQuery.split('?')[0])
    assert.ok(route, '路由未注册：' + pathAndQuery)
    const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body))]
    const req = {
      method,
      url: pathAndQuery,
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

  const file = () => JSON.parse(fs.readFileSync(path.join(storeDir, 'watchlist.json'), 'utf8'))
  const itemOf = (code) => file().items.find((x) => x.code === code)
  return { call, file, itemOf, base, cleanup: () => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) }
}

const REFRESH = '/dsh-invest/api/watchlist/refresh'

test('口径缺字段：旧档案照旧盘中触价判定（回归）', async () => {
  // 现价 13.0 跌破止损 14.0；prev_close 15.0 没跌破
  const h = makeHarness(
    [watchItem('600118.SH', '中国卫星', '持有', { stance: '持有' }, { cost: 15, shares: 100, stop: 14, target: 40 })],
    { price: 13, prevClose: 15 },
  )
  try {
    const { json } = await h.call('POST', REFRESH, {})
    assert.equal(json.ok, true)
    const fired = json.alerts || []
    const stop = fired.find((x) => x.kind === 'stop')
    assert.ok(stop, '缺字段时应该按盘中触价报止损：' + JSON.stringify(fired.map((x) => x.kind)))
    assert.match(stop.message, /现价 13/, '缺省口径的文案不应出现「收盘价」')
    assert.doesNotMatch(stop.message, /收盘价/)
  } finally { h.cleanup() }
})

test('止损 close 口径：盘中跌破不报，收盘价跌破才报', async () => {
  const h = makeHarness(
    [watchItem('600118.SH', '中国卫星', '持有', { stance: '持有' }, { cost: 15, shares: 100, stop: 14, target: 40, stop_basis_type: 'close' })],
    { price: 13, prevClose: 15 },
  )
  try {
    const { json } = await h.call('POST', REFRESH, {})
    assert.equal(json.ok, true)
    assert.ok(!(json.alerts || []).some((x) => x.kind === 'stop'), '收盘口径下，盘中跌破止损不该报')
  } finally { h.cleanup() }
})

test('止损 close 口径：收盘价跌破要报，且文案写明收盘价', async () => {
  const h = makeHarness(
    [watchItem('600118.SH', '中国卫星', '持有', { stance: '持有' }, { cost: 15, shares: 100, stop: 14, target: 40, stop_basis_type: 'close' })],
    { price: 13.5, prevClose: 13.2 },
  )
  try {
    const { json } = await h.call('POST', REFRESH, {})
    assert.equal(json.ok, true)
    const stop = (json.alerts || []).find((x) => x.kind === 'stop')
    assert.ok(stop, '收盘价 13.2 跌破止损 14，必须报：' + JSON.stringify((json.alerts || []).map((x) => x.kind)))
    assert.match(stop.message, /收盘价 13\.2/)
    assert.match(stop.message, /收盘确认/)
  } finally { h.cleanup() }
})

test('止盈 trailing 口径：只认移动止盈价，固定目标价不参与', async () => {
  // 现价 20 已越过固定 target 18，但移动止盈价 25 还没到 → 不该报
  const h = makeHarness(
    [watchItem('002815.SZ', '崇达技术', '持有', { stance: '持有' }, { cost: 14, shares: 100, stop: 12, target: 18, trailing_stop: 25, target_basis_type: 'trailing' })],
    { price: 20, prevClose: 20 },
  )
  try {
    const { json } = await h.call('POST', REFRESH, {})
    assert.equal(json.ok, true)
    assert.ok(!(json.alerts || []).some((x) => x.kind === 'target'), 'trailing 口径下固定目标价不该触发止盈')
  } finally { h.cleanup() }
})

test('止盈 trailing 口径：到达移动止盈价要报', async () => {
  const h = makeHarness(
    [watchItem('002815.SZ', '崇达技术', '持有', { stance: '持有' }, { cost: 14, shares: 100, stop: 12, target: 18, trailing_stop: 19.5, target_basis_type: 'trailing' })],
    { price: 20, prevClose: 20 },
  )
  try {
    const { json } = await h.call('POST', REFRESH, {})
    assert.equal(json.ok, true)
    const hit = (json.alerts || []).find((x) => x.kind === 'target')
    assert.ok(hit, '现价 20 达到移动止盈 19.5，必须报：' + JSON.stringify((json.alerts || []).map((x) => x.kind)))
    assert.match(hit.message, /移动止盈价 19\.5/)
  } finally { h.cleanup() }
})

test('口径写脏值：保存时 400 且不落盘', async () => {
  const h = makeHarness(
    [watchItem('600118.SH', '中国卫星', '持有', { stance: '持有' }, { cost: 15, shares: 100, stop: 14, target: 40 })],
    { price: 13, prevClose: 15 },
  )
  try {
    const { status, json } = await h.call('POST', '/dsh-invest/api/watchlist/update', {
      code: '600118.SH',
      position: { stop_basis_type: '收盘' },
    })
    assert.equal(status, 400)
    assert.match(json.error, /止损口径/)
    assert.match(json.error, /intraday \/ close \/ trailing/)
    assert.equal(h.itemOf('600118.SH').position.stop_basis_type, undefined, '脏值不该落盘')
  } finally { h.cleanup() }
})

test('口径 enum 合法值能保存', async () => {
  const h = makeHarness(
    [watchItem('600118.SH', '中国卫星', '持有', { stance: '持有' }, { cost: 15, shares: 100, stop: 14, target: 40 })],
    { price: 13, prevClose: 15 },
  )
  try {
    const { status, json } = await h.call('POST', '/dsh-invest/api/watchlist/update', {
      code: '600118.SH',
      position: { stop_basis_type: 'close', target_basis_type: 'intraday' },
    })
    assert.equal(status, 200, JSON.stringify(json))
    assert.equal(h.itemOf('600118.SH').position.stop_basis_type, 'close')
    assert.equal(h.itemOf('600118.SH').position.target_basis_type, 'intraday')
  } finally { h.cleanup() }
})

test('trailing 口径没填移动止盈价：保存时 400', async () => {
  const h = makeHarness(
    [watchItem('600118.SH', '中国卫星', '持有', { stance: '持有' }, { cost: 15, shares: 100, stop: 14, target: 40 })],
    { price: 13, prevClose: 15 },
  )
  try {
    const { status, json } = await h.call('POST', '/dsh-invest/api/watchlist/update', {
      code: '600118.SH',
      position: { target_basis_type: 'trailing' },
    })
    assert.equal(status, 400)
    assert.match(json.error, /移动止盈价/)
  } finally { h.cleanup() }
})
