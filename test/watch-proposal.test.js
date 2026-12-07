// R1 复核提案（2026-12-02）：提案 → 人工确认。
//
// 规格 P1 要求「提案带适用仓位、分档股数、触发口径和报告来源，人工确认才更新规则」。
// 这里锁住最关键的一条：**点「应用提案」但没保存时，watchlist.json 一个字节都不能变**。
// 提案本身是纯前端组装（不发请求），所以服务端侧只需要证明「没有对应写接口被调用」——
// 用同一个 harness 先跑一次「纯读」，再跑一次「保存」，确认只有后者改文件。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

import { apply } from '../packages/dsh-invest/lib/index.js'

const { ruleCompareModel } = await import('../web/src/rule-compare.ts')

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
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'invest-proposal-'))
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

  const raw = () => fs.readFileSync(path.join(storeDir, 'watchlist.json'), 'utf8')
  return { call, raw, cleanup: () => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) }
}

const SEED = () => [watchItem('002815.SZ', '崇达技术', '持有', {
  stance: '持有',
  invalidate_if: '收盘跌破 17.40→清仓',
  last_sync: { adoption: 'none', ts: '2026-12-02T15:10:00', reasons: ['立场无法归一'] },
}, {
  cost: 14.241, shares: 1500, stop: 14.19, target: 17.06,
})]

const conclusion = {
  id: 175, code: '002815.SZ', stance: '未明', stance_raw: '持有/部分减仓',
  target: '21.5', stop: '17.4', stage: '总判断师',
  ts: '2026-12-02T06:52:36.366Z',
  invalidate_if: '收盘跌破 17.40→清仓；破 16.79→波段结束',
  report: 'reports/20261202_145236_ie2m_对_002815_SZ_做快速诊.md',
}

test('提案是纯函数：生成提案不触碰任何接口，watchlist.json 逐字节不变', async () => {
  const h = makeHarness(SEED())
  try {
    const before = h.raw()
    // 前端点「应用提案」走的正是这条路径：只读 state 里的档案 + 结论，算完直接回填表单
    const model = ruleCompareModel(SEED()[0], conclusion)
    assert.equal(model.proposal.ready, true)
    assert.equal(model.proposal.target, '21.5')
    // 再读一次档案确认没被顺手改掉（GET 也不应写盘）
    await h.call('GET', '/dsh-invest/api/watchlist')
    assert.equal(h.raw(), before, '生成提案与读取档案都不该改动 watchlist.json')
  } finally { h.cleanup() }
})

test('只有点「保存监控规则」才写入：save 之前档案仍是旧价位', async () => {
  const h = makeHarness(SEED())
  try {
    const before = JSON.parse(h.raw()).items[0]
    assert.equal(before.position.target, 17.06)
    assert.equal(before.position.stop, 14.19)
    const { status } = await h.call('POST', '/dsh-invest/api/watchlist/update', {
      code: '002815.SZ',
      position: { target: 21.5, stop: 17.4 },
    })
    assert.equal(status, 200)
    const after = JSON.parse(h.raw()).items[0]
    assert.equal(after.position.target, 21.5, '保存后目标价才更新')
    assert.equal(after.position.stop, 17.4, '保存后止损价才更新')
  } finally { h.cleanup() }
})

test('保存非法组合仍被挡住：分档合计超持仓 400 且不落盘', async () => {
  const h = makeHarness(SEED())
  try {
    const before = h.raw()
    const { status, json } = await h.call('POST', '/dsh-invest/api/watchlist/update', {
      code: '002815.SZ',
      position: { target: 21.5, target_qty: 1500, target_2: 19.5, target_2_qty: 500 },
    })
    assert.equal(status, 400)
    assert.match(json.error, /超过持仓/)
    assert.equal(h.raw(), before, '被拒的保存不能留下半个改动')
  } finally { h.cleanup() }
})
