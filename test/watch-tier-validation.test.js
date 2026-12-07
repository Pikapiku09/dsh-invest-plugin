// 分批股数保存校验（2026-12-02）
//
// 背景：价位顺序异常只提示不拦（用户 2026-11-30 明确要求），但股数不是「提示」级别——
// 合计超过持仓意味着提醒会让人卖出不存在的票。这里锁住四件事：
//   ① 合计超过持仓、单档超过持仓、非正整数一律 400 且档案不落盘；
//   ② 合法分档（合计正好等于持仓）能保存；
//   ③ 只改名称这类无关保存，不被历史脏分档拦住；
//   ④ 持仓未知时不猜，只校验形态（正整数），不按 0 或 null 推断。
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

function makeHarness(seedItems) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'invest-tier-'))
  const storeDir = path.join(base, '.dsh-invest', 'store')
  fs.mkdirSync(storeDir, { recursive: true })
  process.env.DSH_INVEST_BASE_DIR = base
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
  return { call, file, itemOf, cleanup: () => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) }
}

const SEED = () => [watchItem('002815.SZ', '崇达技术', '持有', { stance: '持有' }, {
  cost: 14.241, shares: 1500, stop: 14.19, target: 17.06, target_qty: null,
})]

test('止盈各档合计超过持仓：400，且档案保持原样', async (t) => {
  const h = makeHarness(SEED())
  t.after(h.cleanup)

  const r = await h.call('POST', '/dsh-invest/api/watchlist/update', {
    code: '002815.SZ',
    position: { target_2: 18.5, target_2_qty: 1000, target_3: 19.5, target_3_qty: 800 },
  })
  assert.equal(r.status, 400)
  assert.match(String(r.json.error), /合计 1800 股超过持仓 1500 股/)
  assert.equal(h.itemOf('002815.SZ').position.target_2_qty, null, '校验失败不得部分落盘')
  assert.equal(h.itemOf('002815.SZ').position.target_3_qty, null)
})

test('单档股数超过持仓、或不是正整数：一律 400 并说明是哪一档', async (t) => {
  const h = makeHarness(SEED())
  t.after(h.cleanup)

  const over = await h.call('POST', '/dsh-invest/api/watchlist/update', { code: '002815.SZ', position: { target_qty: 1600 } })
  assert.equal(over.status, 400)
  assert.match(String(over.json.error), /首档止盈股数 1600 超过持仓 1500 股/)

  const stopOver = await h.call('POST', '/dsh-invest/api/watchlist/update', { code: '002815.SZ', position: { stop_qty: 2000 } })
  assert.equal(stopOver.status, 400)
  assert.match(String(stopOver.json.error), /止损股数 2000 超过持仓/)

  for (const bad of [0, -100, 12.5]) {
    const r = await h.call('POST', '/dsh-invest/api/watchlist/update', { code: '002815.SZ', position: { target_qty: bad } })
    assert.equal(r.status, 400, '应拒绝 ' + bad)
    assert.match(String(r.json.error), /必须是正整数/)
  }
  assert.equal(h.itemOf('002815.SZ').position.target_qty, null)
})

test('合法分档（合计正好等于持仓）能保存', async (t) => {
  const h = makeHarness(SEED())
  t.after(h.cleanup)

  const r = await h.call('POST', '/dsh-invest/api/watchlist/update', {
    code: '002815.SZ',
    position: { target_2: 18.5, target_2_qty: 500, target_3: 19.5, target_3_qty: 400, target_qty: 600 },
  })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  const it = h.itemOf('002815.SZ')
  assert.equal(it.position.target_qty, 600)
  assert.equal(it.position.target_2_qty, 500)
  assert.equal(it.position.target_3_qty, 400)
})

test('只改名称时不被历史脏分档拦住（校验只针对本次真的改动的字段）', async (t) => {
  const seed = SEED()
  seed[0].position.target_qty = 99999       // 历史脏数据：远超持仓
  const h = makeHarness(seed)
  t.after(h.cleanup)

  const rename = await h.call('POST', '/dsh-invest/api/watchlist/update', { code: '002815.SZ', name: '崇达技术（改名）' })
  assert.equal(rename.status, 200, '无关保存不该因历史脏值失败：' + JSON.stringify(rename.json))
  assert.equal(h.itemOf('002815.SZ').name, '崇达技术（改名）')

  const touch = await h.call('POST', '/dsh-invest/api/watchlist/update', { code: '002815.SZ', position: { stop: 14.0 } })
  assert.equal(touch.status, 400, '一旦动持仓字段，历史超额分档必须暴露出来')
  assert.match(String(touch.json.error), /超过持仓/)
})

test('持仓未知时不猜：只校验正整数，不按 0 推断超限', async (t) => {
  const seed = [watchItem('600519.SH', '贵州茅台', '观察', {}, { shares: null })]
  const h = makeHarness(seed)
  t.after(h.cleanup)

  const unknown = await h.call('POST', '/dsh-invest/api/watchlist/update', { code: '600519.SH', position: { target_qty: 500, target_2_qty: 300 } })
  assert.equal(unknown.status, 200, '持仓未知时不能瞎拦：' + JSON.stringify(unknown.json))

  const bad = await h.call('POST', '/dsh-invest/api/watchlist/update', { code: '600519.SH', position: { target_qty: 10.5 } })
  assert.equal(bad.status, 400)
  assert.match(String(bad.json.error), /必须是正整数/)
})
