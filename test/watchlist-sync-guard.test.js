// v0.53.0 持有期价位语义校验（集成测试）
// 背景：超声电子 000823.SZ 多次分析后出现「止盈 16.68 < 止损 17.35 < 成本 18.855」。
// 根因：syncWatchlistFromConclusions 对 stance=持有/减仓/离场 的结论 target/stop 无条件覆盖——
//      减仓结论里的 target 其实是回踩位/减仓参考价；且 evalWatchSignal 的 p>=target 又拿它误触止盈提醒。
// 这里走真实流水线（subagents.start 注入假阶段输出 → persistConclusions → 档案同步）验证：
// ① 减仓/离场结论不再写持有期价位；② 持有结论写入前做语义校验，非法值拒绝并留审计；③ 脏止盈不触发提醒。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

import { apply } from '../packages/dsh-invest/lib/index.js'

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'invest-sync-guard-'))
const storeDir = path.join(base, '.dsh-invest', 'store')
fs.mkdirSync(storeDir, { recursive: true })
process.env.DSH_INVEST_BASE_DIR = base
process.env.DSH_INVEST_SKIP_REINDEX = '1'
process.env.DSH_INVEST_WATCH_DAILY = '0'
process.env.DSH_INVEST_SKIP_STOCK_NOTES = '1'
process.env.DSH_INVEST_AUTO_CURATE = '0'

const watchlistPath = path.join(storeDir, 'watchlist.json')
const conclusionsPath = path.join(storeDir, 'conclusions.jsonl')

/** 假阶段输出：按调用顺序依次返回（每个元素是一轮 subagents.start 的返回文本） */
const stageOutputs = []
let tool = null

const fakeFs = {
  resolve: async (p) => p,
  readText: async (p) => fs.readFileSync(p, 'utf8'),
  writeText: async (p, text) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text, 'utf8') },
}
const parent = { session: { append() {} }, options: { provider: 'p', model: 'm' } }
apply({
  get(name) {
    if (name === 'fs') return fakeFs
    if (name === 'sandboxPolicy') return { resolve: () => ({}) }
    if (name === 'subagents') return {
      start: () => ({ result: Promise.resolve({ stopReason: 'stop', output: [{ type: 'text', text: stageOutputs.shift() || '（无内容）' }] }) }),
    }
    if (name === 'agents') return { roots: () => [parent], create: async () => ({ agent: parent, dispose: async () => {} }) }
    if (name === 'llm') return { listProviders: () => [], listModels: async () => [], resolveCallConfig: async () => ({}) }
    return undefined
  },
  effect(fn) { fn() },
  webServer: { register: () => () => {} },
  tools: { register: (t) => { tool = t; return () => {} } },
  systemPrompt: { section: () => {} },
}, {})

const run = (args, callId) => tool.execute(args, { callId: callId || 'sync_guard_' + Date.now(), agent: parent, signal: new AbortController().signal })

const readWatchlist = () => JSON.parse(fs.readFileSync(watchlistPath, 'utf8'))
const findItem = (code) => readWatchlist().items.find((it) => it.code === code)

test.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))

test('减仓/离场结论不覆盖持有期价位（止盈不再被回踩位越改越低）', async () => {
  // 起始档案：持有 000823.SZ，成本 18.855，止盈 20.15，止损 17.35（均为合法值）
  fs.writeFileSync(watchlistPath, JSON.stringify({
    version: 1, updated_at: new Date().toISOString(),
    items: [{
      code: '000823.SZ', name: '超声电子', state: '持有',
      watch: { buy_low: null, buy_high: null, ideal_buy: null, buy_qty: null, invalidate_if: '', thesis: '', stance: '持有', target: 20.15, stop: 17.3, created_at: null, last_conclusion_ts: null },
      position: { cost: 18.855, shares: 1000, stop: 17.35, target: 20.15, add_low: null, add_high: null, trim_line: null, trailing_stop: null },
      monitor: { current_price: 17.43, refreshed_at: '2026-11-13T13:55:11+08:00', dist_buy_pct: null, dist_stop_pct: 0.46, notify: true, last_signal_key: '', last_signal_at: null },
    }],
  }, null, 2), 'utf8')
  try { fs.rmSync(conclusionsPath, { force: true }) } catch { /* ignore */ }

  // 减仓结论：target=16.68（回踩位，低于成本）、stop=17.35 —— 都不得写入持有期字段
  stageOutputs.length = 0
  stageOutputs.push(['## 减仓建议', '', '【结论结构化】{"code":"000823.SZ","stance":"减仓","target":16.68,"stop":17.35,"thesis":"反弹至压力位，建议减仓","invalidate_if":"放量跌破16.5"}'].join('\n'))
  const r = await run({ mode: '个股', question: '超声电子 000823.SZ 减仓建议', roles: ['深度'] })
  assert.ok(!r.error, '流水线本身应成功：' + String(r.error))

  const it = findItem('000823.SZ')
  assert.equal(it.position.target, 20.15, '减仓结论的回踩位 16.68 不得覆盖止盈目标')
  assert.equal(it.position.stop, 17.35, '减仓结论的止损可保留原值（未变化）')
  assert.ok(it.watch.invalidate_if.includes('16.5'), '失效条件仍应正常同步')

  // 离场结论同样不碰价位
  stageOutputs.length = 0
  stageOutputs.push('【结论结构化】{"code":"000823.SZ","stance":"离场","target":15.0,"stop":14.0,"thesis":"趋势破坏","invalidate_if":"无"}')
  await run({ mode: '个股', question: '超声电子离场评估', roles: ['深度'] })
  const it2 = findItem('000823.SZ')
  assert.equal(it2.position.target, 20.15, '离场结论同样不得改持有期价位')

  // 结论库本身不受影响：照常落库（校验只作用于档案同步）
  const lines = fs.readFileSync(conclusionsPath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  assert.equal(lines.filter((l) => l.code === '000823.SZ').length, 2, '两条结论都应照常进结论库')
})

test('持有结论写入价位做语义校验：非法值拒绝并留审计，合法值照常写入', async () => {
  fs.writeFileSync(watchlistPath, JSON.stringify({
    version: 1, updated_at: new Date().toISOString(),
    items: [{
      code: '600011.SH', name: '华能国际', state: '持有',
      watch: { buy_low: null, buy_high: null, ideal_buy: null, buy_qty: null, invalidate_if: '', thesis: '', stance: '持有', target: 9.5, stop: 6.8, created_at: null, last_conclusion_ts: null },
      position: { cost: 7.375, shares: 2500, stop: 6.8, target: 9.5, add_low: null, add_high: null, trim_line: null, trailing_stop: null },
      monitor: { current_price: 7.79, refreshed_at: null, dist_buy_pct: null, dist_stop_pct: null, notify: true, last_signal_key: '', last_signal_at: null },
    }],
  }, null, 2), 'utf8')
  try { fs.rmSync(conclusionsPath, { force: true }) } catch { /* ignore */ }

  // 持有结论：target=6.5 低于成本 7.375 → 必须被拒；stop=7.0 低于成本且低于现有止盈 → 合法，应写入
  stageOutputs.length = 0
  stageOutputs.push('【结论结构化】{"code":"600011.SH","stance":"持有","target":6.5,"stop":7.0,"thesis":"续持","invalidate_if":"无"}')
  await run({ mode: '个股', question: '华能国际持有评估', roles: ['深度'] })
  let it = findItem('600011.SH')
  assert.equal(it.position.target, 9.5, '低于成本的止盈价必须被拒（保留原值）')
  assert.equal(it.position.stop, 7.0, '低于成本且低于止盈的止损价是合法值，应正常写入')
  const ignored = it.position.sync_ignored || []
  assert.equal(ignored.length, 1, '只拒绝了一个值，应留一条审计：' + JSON.stringify(ignored))
  assert.equal(ignored[0].field, 'target')
  assert.equal(ignored[0].value, 6.5)
  assert.ok(ignored[0].reason.includes('成本'), '拒绝原因应点明成本约束')

  // 合法持有结论：target 10.2 > 成本、stop 6.5 < 成本 → 正常写入
  stageOutputs.length = 0
  stageOutputs.push('【结论结构化】{"code":"600011.SH","stance":"持有","target":10.2,"stop":6.5,"thesis":"上调目标","invalidate_if":"无"}')
  await run({ mode: '个股', question: '华能国际目标复核', roles: ['深度'] })
  it = findItem('600011.SH')
  assert.equal(it.position.target, 10.2, '合法止盈应写入')
  assert.equal(it.position.stop, 6.5, '合法止损应写入')

  // 结论库不受档案校验影响
  const lines = fs.readFileSync(conclusionsPath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  assert.equal(lines.filter((l) => l.code === '600011.SH').length, 2)
})
test('持有期结论的买区写进加仓区间，顺序异常只拒写并留审计', async () => {
  fs.writeFileSync(watchlistPath, JSON.stringify({
    version: 1, updated_at: new Date().toISOString(),
    items: [{
      code: '600011.SH', name: '华能国际', state: '持有',
      watch: { buy_low: null, buy_high: null, ideal_buy: null, buy_qty: null, invalidate_if: '', thesis: '', stance: '持有', target: 9.5, stop: 6.8, created_at: null, last_conclusion_ts: null },
      position: { cost: 7.375, shares: 2500, stop: 7.5, target: 9.5, add_low: null, add_high: null, trim_line: null, trailing_stop: null },
      monitor: { current_price: 7.79, refreshed_at: null, dist_buy_pct: null, dist_stop_pct: null, notify: true, last_signal_key: '', last_signal_at: null },
    }],
  }, null, 2), 'utf8')
  try { fs.rmSync(conclusionsPath, { force: true }) } catch { /* ignore */ }

  // 买区 7.0~7.2 低于清仓线 7.5：用户 2026-11-30 明确要求照常写入，不拿清仓线当门槛
  stageOutputs.length = 0
  stageOutputs.push('【结论结构化】{"code":"600011.SH","stance":"持有","buy_low":7.0,"buy_high":7.2,"thesis":"回踩加仓","invalidate_if":"无"}')
  await run({ mode: '个股', question: '华能国际回踩加仓位', roles: ['深度'] })
  let it = findItem('600011.SH')
  assert.equal(it.position.add_low, 7.0, '低于清仓线的加仓下沿也应写入')
  assert.equal(it.position.add_high, 7.2)
  assert.equal(it.state, '持有', '加仓区同步不得改变档案状态')

  // 下沿 ≥ 上沿：拒写、保留原值、写一条 field=add 的审计
  stageOutputs.length = 0
  stageOutputs.push('【结论结构化】{"code":"600011.SH","stance":"减仓","buy_low":7.4,"buy_high":7.1,"thesis":"区间写反","invalidate_if":"无"}')
  await run({ mode: '个股', question: '华能国际加仓区复核', roles: ['深度'] })
  it = findItem('600011.SH')
  assert.equal(it.position.add_low, 7.0, '非法区间不得覆盖原值')
  assert.equal(it.position.add_high, 7.2)
  const ignored = (it.position.sync_ignored || []).filter((row) => row.field === 'add')
  assert.equal(ignored.length, 1, '应留一条加仓区审计：' + JSON.stringify(it.position.sync_ignored))
  assert.match(String(ignored[0].reason), /上沿/)
})
test('结论的技术依据随止盈止损写入，缺依据则清空不残留旧依据', async () => {
  fs.writeFileSync(watchlistPath, JSON.stringify({
    version: 1, updated_at: new Date().toISOString(),
    items: [{
      code: '601088.SH', name: '中国神华', state: '持有',
      watch: { buy_low: null, buy_high: null, ideal_buy: null, buy_qty: null, invalidate_if: '', thesis: '', stance: '持有', target: 45, stop: 36, created_at: null, last_conclusion_ts: null },
      position: { cost: 38.5, shares: 800, stop: 36, target: 45, add_low: null, add_high: null, trim_line: null, trailing_stop: null },
      monitor: { current_price: 41, refreshed_at: null, dist_buy_pct: null, dist_stop_pct: null, notify: true, last_signal_key: '', last_signal_at: null },
    }],
  }, null, 2), 'utf8')
  try { fs.rmSync(conclusionsPath, { force: true }) } catch { /* ignore */ }

  // 结论带技术依据：价位与依据一起落库（界面拿它证明价位不是拍出来的）
  stageOutputs.length = 0
  stageOutputs.push('【结论结构化】{"code":"601088.SH","stance":"持有","target":46.2,"stop":37.8,"target_basis":"前高 46.10 + 周线平台顶 46.30","stop_basis":"MA20 37.60 下方 0.5%","thesis":"依据随价位落库","invalidate_if":"无"}')
  await run({ mode: '个股', question: '中国神华价位与依据', roles: ['深度'] })
  let it = findItem('601088.SH')
  assert.equal(it.position.target, 46.2)
  assert.equal(it.position.target_basis, '前高 46.10 + 周线平台顶 46.30')
  assert.equal(it.position.stop_basis, 'MA20 37.60 下方 0.5%')

  // 下一轮只给价位不给依据：价位更新，止盈依据必须清空（旧依据描述的是旧价位）
  stageOutputs.length = 0
  stageOutputs.push('【结论结构化】{"code":"601088.SH","stance":"持有","target":47.5,"thesis":"上调目标","invalidate_if":"无"}')
  await run({ mode: '个股', question: '中国神华目标上调', roles: ['深度'] })
  it = findItem('601088.SH')
  assert.equal(it.position.target, 47.5)
  assert.equal(it.position.target_basis, null, '未给依据不得沿用旧依据')
  assert.equal(it.position.stop_basis, 'MA20 37.60 下方 0.5%', '本轮没碰止损，止损依据保持')
})

test('观察结论带上期限与触发条件，档案能直接回答「等什么、等到哪天」', async () => {
  fs.writeFileSync(watchlistPath, JSON.stringify({ version: 1, updated_at: new Date().toISOString(), items: [] }, null, 2), 'utf8')
  try { fs.rmSync(conclusionsPath, { force: true }) } catch { /* ignore */ }

  stageOutputs.length = 0
  stageOutputs.push('【结论结构化】{"code":"002050.SZ","stance":"观望","watch_until":"2026-12-31","trigger":{"kind":"pullback_confirm","low":21.5,"high":22.2,"reference":21.3},"buy_low":21.5,"buy_high":22.2,"thesis":"等突破后回踩","invalidate_if":"放量跌破20"}')
  const r = await run({ mode: '个股', question: '三花智控观察计划', roles: ['深度'] })
  assert.ok(!r.error, String(r.error))

  const it = findItem('002050.SZ')
  assert.equal(it.state, '观察', '观望归一到观察态')
  assert.equal(it.watch.watch_until, '2026-12-31')
  assert.deepEqual(it.watch.trigger, { kind: 'pullback_confirm', low: 21.5, high: 22.2, reference: 21.3 })
  assert.equal(it.watch.buy_low, 21.5)

  // 结论库与档案同源：库里也是归一后的值
  const line = fs.readFileSync(conclusionsPath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))[0]
  assert.equal(line.stance, '观察')
  assert.equal(line.watch_until, '2026-12-31')
  assert.equal(line.trigger.kind, 'pullback_confirm')
})

test('新一轮观察计划不带触发条件时，旧买区一并清空（避免按过期买区报警）', async () => {
  fs.writeFileSync(watchlistPath, JSON.stringify({
    version: 1, updated_at: new Date().toISOString(),
    items: [{
      code: '002050.SZ', name: '三花智控', state: '观察',
      watch: { buy_low: 21.5, buy_high: 22.2, ideal_buy: null, buy_qty: 500, invalidate_if: '', thesis: '旧计划', stance: '观察', target: null, stop: null, watch_until: '2026-12-05', trigger: { kind: 'zone', low: 21.5, high: 22.2, reference: null }, created_at: null, last_conclusion_ts: null },
      position: { cost: null, shares: null, stop: null, target: null, add_low: null, add_high: null, trim_line: null, trailing_stop: null },
      monitor: { current_price: 21.8, refreshed_at: null, dist_buy_pct: null, dist_stop_pct: null, notify: true, last_signal_key: '', last_signal_at: null },
    }],
  }, null, 2), 'utf8')
  try { fs.rmSync(conclusionsPath, { force: true }) } catch { /* ignore */ }

  // 只说「继续观察、暂不设价」：旧买区必须一起清掉，否则现价落进旧区间仍会天天发买入提醒
  stageOutputs.length = 0
  stageOutputs.push('【结论结构化】{"code":"002050.SZ","stance":"观察","watch_until":"2026-12-31","thesis":"等三季报","invalidate_if":"放量跌破20"}')
  await run({ mode: '个股', question: '三花智控继续观察', roles: ['深度'] })
  const it = findItem('002050.SZ')
  assert.equal(it.watch.buy_low, null, '无触发条件时旧买区下沿必须清空')
  assert.equal(it.watch.buy_high, null, '无触发条件时旧买区上沿必须清空')
  assert.equal(it.watch.trigger, null)
  assert.equal(it.watch.watch_until, '2026-12-31')

  // 有触发条件时，买区与触发区间一致
  stageOutputs.length = 0
  stageOutputs.push('【结论结构化】{"code":"002050.SZ","stance":"观察","trigger":{"kind":"zone","low":20,"high":21},"thesis":"回踩买","invalidate_if":"跌破18"}')
  await run({ mode: '个股', question: '三花智控回踩买点', roles: ['深度'] })
  const it2 = findItem('002050.SZ')
  assert.equal(it2.watch.buy_low, 20, '买区取 trigger 下沿')
  assert.equal(it2.watch.buy_high, 21)
})
