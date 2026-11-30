// 止损位合理性（v0.78.0）
//
// 为什么要有这组测试：一份止损同时记在账本与标的档案里，历史脏值（观察期买区下限
// 被误写进 position.stop）会让工作台显示「已破 xx%」的假破位，并每天推一条假止损。
// 这里钉住两件事：
//   1. 判定函数不能把「价格跌破止损」误判成配置错误（否则真正的破位提醒会被吞掉）；
//   2. 快照层遇到「高于现价且不低于成本」的脏值，必须回退账本口径或标记异常，
//      不得输出负的距止损、不得当作已跌破。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

import { apply } from '../packages/dsh-invest/lib/index.js'

const require = createRequire(import.meta.url)
const { stopLevelFlag } = require('../src/lib/pure.js')

const ROUTE = '/dsh-invest/api/live-watch'

function makeHarness(holdings, items) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'invest-stop-'))
  const store = path.join(base, '.dsh-invest', 'store')
  fs.mkdirSync(store, { recursive: true })
  process.env.DSH_INVEST_BASE_DIR = base
  fs.writeFileSync(path.join(base, '.dsh-invest', '持仓.json'), JSON.stringify({
    version: 1,
    updated_at: new Date().toISOString(),
    account: { available_cash: 100000, cash: 100000, total_asset: 100000 },
    positions: holdings,
  }, null, 2), 'utf8')
  fs.writeFileSync(path.join(store, 'watchlist.json'), JSON.stringify({
    version: 1, updated_at: new Date().toISOString(), items,
  }, null, 2), 'utf8')

  const registered = []
  const fakeFs = {
    resolve: async (p) => p,
    readText: async (p) => fs.readFileSync(p, 'utf8'),
    writeText: async (p, text) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text, 'utf8') },
  }
  apply({
    get(name) { return name === 'fs' ? fakeFs : undefined },
    effect(fn) { fn() },
    webServer: { register: (route) => { registered.push(route); return () => {} } },
    tools: { register: () => () => {} },
    systemPrompt: { section: () => {} },
  }, {})

  const route = registered.find((item) => item.path === ROUTE)
  const call = async () => {
    const req = { method: 'GET', url: ROUTE, headers: { host: 'localhost:3080', 'content-type': 'application/json' }, socket: { remoteAddress: '127.0.0.1' }, on() {}, async *[Symbol.asyncIterator]() {} }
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
  return { call, readWatchlist: () => JSON.parse(fs.readFileSync(path.join(store, 'watchlist.json'), 'utf8')) }
}

test('stopLevelFlag：低于现价正常、移动止损、高于现价且不低于成本才是配置错误', () => {
  assert.equal(stopLevelFlag(null, 10, 12).flag, 'none', '未设止损')
  assert.equal(stopLevelFlag(9, 10, 12).flag, 'ok', '低于现价与成本')
  assert.equal(stopLevelFlag(11, 12, 10).flag, 'above_cost', '已上移至成本之上但仍低于现价 → 移动止损，合法')
  assert.equal(stopLevelFlag(11.5, 11, 10).flag, 'above_price', '高于现价且不低于成本 → 配置错误')
  // 关键回归：价格跌破止损、但止损仍低于成本 —— 这是正常破位，必须照常报
  assert.equal(stopLevelFlag(9.5, 9, 12).flag, 'ok', '跌破止损但低于成本 → 正常破位，不能当配置错误')
  assert.equal(stopLevelFlag(55.7, 49.69, 54.197).flag, 'above_price', '中国卫星实盘脏值')
  assert.equal(stopLevelFlag(43.33, 49.69, 54.197).flag, 'ok', '同票的账本口径正常')
})

test('快照：脏止损回退账本口径，输出正的距离并标记来源', async () => {
  const h = makeHarness([
    { code: '600118.SH', name: '中国卫星', pool: '实盘', shares: 500, cost: 54.197, stop: 43.33 },
  ], [{
    code: '600118.SH', name: '中国卫星', state: '持有',
    watch: { buy_low: 55.7, buy_high: 58, stop: 54.3 },
    position: { cost: 54.197, shares: 500, stop: 55.7 },
    monitor: { current_price: 49.69, prev_close: 46.54, change_pct: 6.77 },
  }])
  const r = await h.call()
  assert.equal(r.status, 200)
  const row = r.json.snapshot.holdings.find((x) => x.code === '600118.SH')
  assert.equal(row.eff_stop, 43.33, '档案 55.7 高于现价，回退账本止损')
  assert.equal(row.eff_stop_src, '账本')
  assert.equal(row.stop_abnormal, false)
  assert.equal(row.dist_stop_pct, Math.round(((49.69 - 43.33) / 43.33) * 100 * 100) / 100)
  assert.match(row.stop_state, /缓冲/)
})

test('快照：账本也没有合理止损时标异常，不给负距离、不判已破', async () => {
  const h = makeHarness([
    { code: '002815.SZ', name: '崇达技术', pool: '实盘', shares: 1500, cost: 14.241 },
  ], [{
    code: '002815.SZ', name: '崇达技术', state: '持有',
    watch: { buy_low: 20, buy_high: 21, stop: 13.95 },
    position: { cost: 14.241, shares: 1500, stop: 20 },
    monitor: { current_price: 16.79, prev_close: 15.62, change_pct: 7.49 },
  }])
  const r = await h.call()
  const row = r.json.snapshot.holdings.find((x) => x.code === '002815.SZ')
  assert.equal(row.eff_stop, 20, '没有可回退的账本值，保留原值以便人工修正')
  assert.equal(row.stop_abnormal, true)
  assert.equal(row.dist_stop_pct, null, '异常态不得输出距离，避免前端当正常显示')
  // 口径与「已破 x%」一致：以止损价为分母，即 (现价 − 止损) / 止损
  assert.equal(row.stop_abnormal_pct, Math.abs(Math.round(((16.79 - 20) / 20) * 100 * 100) / 100))
  assert.match(row.stop_state, /止损位异常/)
  assert.doesNotMatch(row.stop_state, /已破/)
})
