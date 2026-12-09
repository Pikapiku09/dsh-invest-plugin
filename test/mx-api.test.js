// 外部数据源（妙想）路由集成测试：真实加载 lib/index.js，假 ctx + 临时 BASE_DIR + stub fetch
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

import { apply } from '../packages/dsh-invest/lib/index.js'

function makeHarness() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'invest-mx-'))
  fs.mkdirSync(path.join(base, '.dsh-invest', 'store'), { recursive: true })
  process.env.DSH_INVEST_BASE_DIR = base

  const registered = []
  const fakeFs = {
    resolve: async (p) => p,
    readText: async (p) => fs.readFileSync(p, 'utf8'),
    writeText: async (p, text) => {
      fs.mkdirSync(path.dirname(p), { recursive: true })
      fs.writeFileSync(p, text)
    },
  }
  const ctx = {
    get(name) {
      if (name === 'fs') return fakeFs
      if (name === 'agents') return { roots: () => [{ options: { provider: 'p', model: 'm' } }], create: async () => { throw new Error('不应调用') } }
      if (name === 'llm') return { listProviders: () => [], listModels: async () => [], resolveCallConfig: async () => ({}) }
      if (name === 'sandboxPolicy') return { resolve: () => ({}) }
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

  return { call, base, cleanup: () => fs.rmSync(base, { recursive: true, force: true }), mxDir: path.join(base, '.dsh-invest', 'mx') }
}

const DATA_FIXTURE = {
  status: 0,
  data: { data: { searchDataResultDTO: { dataTableDTOList: [{
    title: '贵州茅台(600519.SH)的收盘价',
    table: { headName: ['2026-12-08(日)'], f2: [1502] },
    nameMap: { f2: '收盘价' },
    indicatorOrder: ['f2'],
  }] } } },
}

/** 装一个假 fetch，记录调用并返回指定响应 */
function stubFetch(t, responder) {
  const calls = []
  const original = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return responder(String(url), init)
  }
  t.after(() => { globalThis.fetch = original })
  return calls
}

const jsonResponse = (payload, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  text: async () => JSON.stringify(payload),
})

test('mx/query：未配置 MX_APIKEY 时给出明确错误，不发请求', async (t) => {
  const h = makeHarness()
  t.after(h.cleanup)
  const prev = process.env.MX_APIKEY
  delete process.env.MX_APIKEY
  t.after(() => { if (prev === undefined) delete process.env.MX_APIKEY; else process.env.MX_APIKEY = prev })
  const calls = stubFetch(t, () => jsonResponse(DATA_FIXTURE))

  const { status, json } = await h.call('POST', '/dsh-invest/api/mx/query', { capability: 'data', query: '贵州茅台最新价' })
  assert.equal(status, 400)
  assert.match(json.error, /MX_APIKEY/)
  assert.equal(calls.length, 0)
})

test('mx/query：未知能力与空问句返回 400', async (t) => {
  const h = makeHarness()
  t.after(h.cleanup)
  process.env.MX_APIKEY = 'mkt_test'
  t.after(() => { delete process.env.MX_APIKEY })

  const unknown = await h.call('POST', '/dsh-invest/api/mx/query', { capability: 'moni', query: 'x' })
  assert.equal(unknown.status, 400)
  const empty = await h.call('POST', '/dsh-invest/api/mx/query', { capability: 'data', query: '  ' })
  assert.equal(empty.status, 400)
  assert.match(empty.json.error, /查询/)
})

test('mx/query：成功时带 apikey 调妙想、归一化结果并落盘', async (t) => {
  const h = makeHarness()
  t.after(h.cleanup)
  process.env.MX_APIKEY = 'mkt_test'
  t.after(() => { delete process.env.MX_APIKEY })
  const calls = stubFetch(t, () => jsonResponse(DATA_FIXTURE))

  const { status, json } = await h.call('POST', '/dsh-invest/api/mx/query', { capability: 'data', query: '贵州茅台最新价' })
  assert.equal(status, 200)
  assert.equal(json.ok, true)
  assert.equal(json.capability, 'data')
  assert.equal(json.result.kind, 'table')
  assert.deepEqual(json.result.tables[0].columns, ['date', '收盘价'])
  // 请求头必须带 apikey，问句走 toolQuery
  assert.equal(calls[0].url, 'https://mkapi2.dfcfs.com/finskillshub/api/claw/query')
  assert.equal(calls[0].init.headers.apikey, 'mkt_test')
  assert.deepEqual(JSON.parse(calls[0].init.body), { toolQuery: '贵州茅台最新价' })
  // 落盘可回看
  const files = fs.readdirSync(h.mxDir)
  assert.equal(files.length, 1)
  const saved = JSON.parse(fs.readFileSync(path.join(h.mxDir, files[0]), 'utf8'))
  assert.equal(saved.capability, 'data')
  assert.equal(saved.query, '贵州茅台最新价')
  assert.equal(saved.result.tables[0].rows[0]['收盘价'], '1502')
})

test('mx/query：妙想业务错误（当日上限）回 200 + reason，不当传输失败', async (t) => {
  const h = makeHarness()
  t.after(h.cleanup)
  process.env.MX_APIKEY = 'mkt_test'
  t.after(() => { delete process.env.MX_APIKEY })
  stubFetch(t, () => jsonResponse({ status: 113, message: '今日调用次数已达上限' }))

  const { status, json } = await h.call('POST', '/dsh-invest/api/mx/query', { capability: 'search', query: '中国卫星最新公告' })
  assert.equal(status, 200)
  assert.equal(json.ok, false)
  assert.match(json.reason, /113/)
})

test('mx/query：HTTP 401 与非 JSON 响应都报真实原因', async (t) => {
  const h = makeHarness()
  t.after(h.cleanup)
  process.env.MX_APIKEY = 'mkt_test'
  t.after(() => { delete process.env.MX_APIKEY })
  stubFetch(t, () => jsonResponse({ message: 'unauthorized' }, 401))

  const unauthorized = await h.call('POST', '/dsh-invest/api/mx/query', { capability: 'data', query: 'x' })
  assert.equal(unauthorized.status, 502)
  assert.match(unauthorized.json.error, /401/)

  stubFetch(t, () => ({ ok: true, status: 200, text: async () => '<html>网关错误</html>' }))
  const notJson = await h.call('POST', '/dsh-invest/api/mx/query', { capability: 'data', query: 'x' })
  assert.equal(notJson.status, 502)
  assert.match(notJson.json.error, /JSON/)
})

test('mx/history：回看最近查询并回显 key 是否配置', async (t) => {
  const h = makeHarness()
  t.after(h.cleanup)
  process.env.MX_APIKEY = 'mkt_test'
  t.after(() => { delete process.env.MX_APIKEY })
  stubFetch(t, () => jsonResponse(DATA_FIXTURE))
  await h.call('POST', '/dsh-invest/api/mx/query', { capability: 'data', query: '贵州茅台最新价' })

  const { status, json } = await h.call('GET', '/dsh-invest/api/mx/history?limit=5')
  assert.equal(status, 200)
  assert.equal(json.configured, true)
  assert.equal(json.items.length, 1)
  assert.equal(json.items[0].capability, 'data')
  assert.equal(json.items[0].query, '贵州茅台最新价')
  assert.equal(json.items[0].ok, true)
})
