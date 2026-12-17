// 结论落库 → 档案同步的契约测试（规格 P0：立场无效时不得刷新 last_conclusion_ts，也不得改执行价位）
// 走真实流水线（subagents.start 注入假阶段输出 → persistConclusions → syncWatchlistFromConclusions），
// 验证三件事：① 下游复合立场不顶掉已归一的有效候选；② 无效立场只留「本次未采用」的原因；
// ③ 有效结论的采用状态写进 watch.last_sync，供档案页对照块原样回显。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

import { apply } from '../packages/dsh-invest/lib/index.js'

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'invest-concl-contract-'))
const storeDir = path.join(base, '.dsh-invest', 'store')
fs.mkdirSync(storeDir, { recursive: true })
process.env.DSH_INVEST_BASE_DIR = base
process.env.DSH_INVEST_SKIP_REINDEX = '1'
process.env.DSH_INVEST_WATCH_DAILY = '0'
process.env.DSH_INVEST_SKIP_STOCK_NOTES = '1'
process.env.DSH_INVEST_AUTO_CURATE = '0'

const watchlistPath = path.join(storeDir, 'watchlist.json')
const conclusionsPath = path.join(storeDir, 'conclusions.jsonl')

/** 假阶段输出：按调用顺序依次返回 */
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

const run = (args, callId) => tool.execute(args, { callId: callId || 'concl_contract_' + Date.now(), agent: parent, signal: new AbortController().signal })

const readWatchlist = () => JSON.parse(fs.readFileSync(watchlistPath, 'utf8'))
const findItem = (code) => readWatchlist().items.find((it) => it.code === code)
const readConclusions = () => fs.readFileSync(conclusionsPath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
const writeWatchlist = (items) => fs.writeFileSync(watchlistPath, JSON.stringify({ version: 1, updated_at: new Date().toISOString(), items }, null, 2), 'utf8')
const resetConclusions = () => { try { fs.rmSync(conclusionsPath, { force: true }) } catch { /* ignore */ } }

test.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))

test('下游复合立场无效：保留已归一候选，执行价不被研究价覆盖', async () => {
  const oldTs = '2026-11-30T14:40:56.000Z'
  writeWatchlist([{
    code: '002815.SZ', name: '崇达技术', state: '持有',
    watch: { buy_low: null, buy_high: null, ideal_buy: null, buy_qty: null, invalidate_if: '旧失效', thesis: '旧计划', stance: '持有', target: 21.5, stop: 17.4, created_at: null, last_conclusion_ts: oldTs },
    position: { cost: 14.241, shares: 1500, stop: 14.19, target: 17.06, add_low: null, add_high: null, trim_line: null, trailing_stop: null },
    monitor: { current_price: 18.81, refreshed_at: '2026-12-02T07:10:00+08:00', dist_buy_pct: null, dist_stop_pct: null, notify: true, last_signal_key: '', last_signal_at: null },
  }])
  resetConclusions()

  stageOutputs.length = 0
  stageOutputs.push('【结论结构化】{"code":"002815.SZ","stance":"减仓","target":21.5,"stop":17.4,"thesis":"部分减仓保留底仓","invalidate_if":"收盘跌破17.0"}')
  stageOutputs.push('【结论结构化】{"code":"002815.SZ","stance":"持有/部分减仓","target":21.5,"stop":17.4,"thesis":"保留底仓","invalidate_if":"收盘跌破17.0"}')
  const r = await run({ mode: '个股', question: '崇达技术 002815.SZ 复核', roles: ['深度', '总判断'] })
  assert.ok(!r.error, '流水线本身应成功：' + String(r.error))

  const lines = readConclusions()
  assert.equal(lines.length, 1, '同一标的一轮只落一条结论')
  assert.equal(lines[0].stance, '减仓', '无效的复合写法不得顶掉已归一的有效候选')
  assert.equal(lines[0].stage, '股票深度分析师', '落库来源应是保留下来的那一阶段')
  assert.deepEqual(lines[0].stance_conflict, { stage: '总判断师', raw: '持有/部分减仓', kept_stage: '股票深度分析师' }, '冲突原文与保留来源必须留痕')
  assert.equal(lines[0].stance_raw, null, '保留的是有效立场，不应挂上无效原文')

  const it = findItem('002815.SZ')
  assert.equal(it.position.target, 17.06, '执行止盈不得被研究目标覆盖')
  assert.equal(it.position.stop, 14.19, '17.4 高于成本，仍受 positionLevelIssue 成本校验保护，不得写入')
  assert.equal(it.watch.invalidate_if, '收盘跌破17.0', '有效减仓结论的失效条件仍应同步')
  assert.notEqual(it.watch.last_conclusion_ts, oldTs, '采用的是有效候选，结论时间应刷新')
  assert.equal(it.watch.last_sync.adoption, 'research_only', '减仓结论只更新研究/失效条件，不改执行价')
  assert.equal(it.watch.last_sync.stance, '减仓')
  assert.equal(it.watch.last_sync.fields.target, 'n/a')
  assert.equal(it.watch.last_sync.fields.stop, 'skipped', '高于成本的止损仍要标跳过')
  assert.deepEqual(it.watch.last_sync.stance_conflict, { stage: '总判断师', raw: '持有/部分减仓', kept_stage: '股票深度分析师' })
})

test('唯一结论立场无效：观察档案的执行契约原样保留，只留「本次未采用」', async () => {
  const oldTs = '2026-11-01T01:02:03.000Z'
  const oldTrigger = { kind: 'zone', low: 21.5, high: 22.2, reference: null }
  writeWatchlist([{
    code: '002050.SZ', name: '三花智控', state: '观察',
    watch: { buy_low: 21.5, buy_high: 22.2, ideal_buy: null, buy_qty: 500, invalidate_if: '放量跌破20', thesis: '旧计划', stance: '观察', target: 23, stop: 19, watch_until: '2026-12-05', trigger: oldTrigger, created_at: null, last_conclusion_ts: oldTs },
    position: { cost: null, shares: null, stop: null, target: null, add_low: null, add_high: null, trim_line: null, trailing_stop: null },
    monitor: { current_price: 21.8, refreshed_at: null, dist_buy_pct: null, dist_stop_pct: null, notify: true, last_signal_key: '', last_signal_at: null },
  }])
  resetConclusions()

  stageOutputs.length = 0
  stageOutputs.push('【结论结构化】{"code":"002050.SZ","stance":"持有/部分减仓","target":21.5,"stop":17.4,"buy_low":22,"buy_high":23,"watch_until":"2026-12-31","thesis":"复合写法","invalidate_if":"新失效"}')
  await run({ mode: '个股', question: '三花智控 002050.SZ 继续观察', roles: ['深度'] })

  const it = findItem('002050.SZ')
  assert.equal(it.watch.buy_low, 21.5, '无效立场不得改买区下沿')
  assert.equal(it.watch.buy_high, 22.2, '无效立场不得改买区上沿')
  assert.deepEqual(it.watch.trigger, oldTrigger, '无效立场不得改触发条件')
  assert.equal(it.watch.watch_until, '2026-12-05', '无效立场不得改有效期')
  assert.equal(it.watch.target, 23, '无效立场不得改研究价')
  assert.equal(it.watch.stop, 19)
  assert.equal(it.watch.invalidate_if, '放量跌破20', '无效立场不得写失效条件')
  assert.equal(it.watch.last_conclusion_ts, oldTs, '未采用的结论不得刷新档案的 last_conclusion_ts')
  assert.equal(it.watch.last_sync.adoption, 'none', '必须明示本次未采用')
  assert.ok(it.watch.last_sync.reasons.join('').includes('不在六态内'), '未采用原因要能读懂：' + JSON.stringify(it.watch.last_sync.reasons))
  assert.equal(it.watch.last_sync.stance_raw, '持有/部分减仓')

  const line = readConclusions()[0]
  assert.equal(line.stance, '未明', '无效立场按旧口径落为未明')
  assert.equal(line.stance_raw, '持有/部分减仓', '原文必须留痕')
  assert.equal(line.stance_composite, true, '复合写法要能一眼识别')
})

test('持有档案收到唯一无效立场：不刷新结论时间、不改失效条件，只记未采用', async () => {
  const oldTs = '2026-11-30T14:40:56.000Z'
  writeWatchlist([{
    code: '002815.SZ', name: '崇达技术', state: '持有',
    watch: { buy_low: null, buy_high: null, ideal_buy: null, buy_qty: null, invalidate_if: '旧失效条件', thesis: '旧计划', stance: '持有', target: 21.5, stop: 17.4, created_at: null, last_conclusion_ts: oldTs },
    position: { cost: 14.241, shares: 1500, stop: 14.19, target: 17.06, add_low: null, add_high: null, trim_line: null, trailing_stop: null },
    monitor: { current_price: 18.81, refreshed_at: null, dist_buy_pct: null, dist_stop_pct: null, notify: true, last_signal_key: '', last_signal_at: null },
  }])
  resetConclusions()

  stageOutputs.length = 0
  stageOutputs.push('【结论结构化】{"code":"002815.SZ","stance":"持有/部分减仓","target":21.5,"stop":17.4,"thesis":"复合写法","invalidate_if":"收盘跌破17.0"}')
  await run({ mode: '个股', question: '崇达技术 002815.SZ 快诊', roles: ['深度'] })

  const it = findItem('002815.SZ')
  assert.equal(it.position.target, 17.06, '无效立场不得改执行止盈')
  assert.equal(it.position.stop, 14.19, '无效立场不得改执行止损')
  assert.equal(it.watch.invalidate_if, '旧失效条件', '无效立场不得写失效条件')
  assert.equal(it.watch.last_conclusion_ts, oldTs, '未采用的结论不得刷新 last_conclusion_ts')
  assert.equal(it.watch.last_sync.adoption, 'none')
  assert.equal(it.watch.last_sync.stance_raw, '持有/部分减仓')
})

test('有效观察结论：last_sync 标「已采用」并逐项列出采用状态', async () => {
  writeWatchlist([])
  resetConclusions()

  stageOutputs.length = 0
  stageOutputs.push('【结论结构化】{"code":"002050.SZ","stance":"观察","watch_until":"2026-12-31","trigger":{"kind":"zone","low":20,"high":21},"thesis":"回踩买","invalidate_if":"跌破18","action_note":"等回踩 20~21 再买"}')
  await run({ mode: '个股', question: '三花智控回踩买点', roles: ['深度'] })

  const it = findItem('002050.SZ')
  assert.equal(it.state, '观察')
  assert.equal(it.watch.last_sync.adoption, 'full')
  assert.equal(it.watch.last_sync.fields.plan, 'adopted')
  assert.equal(it.watch.last_sync.fields.add_zone, 'adopted')
  assert.equal(it.watch.last_sync.fields.invalidate_if, 'adopted')
  assert.equal(it.watch.last_sync.fields.target, 'n/a', '本轮没给研究价，应标不适用而不是已采用')
  assert.equal(typeof it.watch.last_sync.conclusion_ts, 'string', '同步结果要带结论时间，界面对照才有锚点')
  assert.equal(it.watch.last_sync.action_note, '等回踩 20~21 再买', '动作说明与主立场分开保留')

  const line = readConclusions()[0]
  assert.equal(line.stance, '观察')
  assert.equal(line.stance_raw, null)
  assert.equal(line.stance_composite, false)
  assert.equal(line.action_note, '等回踩 20~21 再买')
})

test('持有结论部分价位被语义校验拒绝：last_sync 标明跳过，执行价按原值保留', async () => {
  writeWatchlist([{
    code: '600011.SH', name: '华能国际', state: '持有',
    watch: { buy_low: null, buy_high: null, ideal_buy: null, buy_qty: null, invalidate_if: '', thesis: '', stance: '持有', target: 9.5, stop: 6.8, created_at: null, last_conclusion_ts: null },
    position: { cost: 7.375, shares: 2500, stop: 6.8, target: 9.5, add_low: null, add_high: null, trim_line: null, trailing_stop: null },
    monitor: { current_price: 7.79, refreshed_at: null, dist_buy_pct: null, dist_stop_pct: null, notify: true, last_signal_key: '', last_signal_at: null },
  }])
  resetConclusions()

  stageOutputs.length = 0
  stageOutputs.push('【结论结构化】{"code":"600011.SH","stance":"持有","target":6.5,"stop":7.0,"thesis":"续持","invalidate_if":"无"}')
  await run({ mode: '个股', question: '华能国际持有评估', roles: ['深度'] })

  const it = findItem('600011.SH')
  assert.equal(it.position.target, 9.5, '低于成本的止盈仍必须被拒')
  assert.equal(it.position.stop, 7.0, '合法止损照常写入')
  assert.equal(it.watch.last_sync.adoption, 'partial', '有价位写入、有价位被拒：既不是完全采用，也不能笼统说「不改执行价」')
  assert.equal(it.watch.last_sync.fields.target, 'skipped', '被拒的价位要标跳过')
  assert.equal(it.watch.last_sync.fields.stop, 'adopted')
  assert.ok(it.watch.last_sync.reasons.join('').includes('语义校验'), '跳过原因要能读懂：' + JSON.stringify(it.watch.last_sync.reasons))
})

test('同步结果回传：未完整采用的结论进 diag.syncOutcomes 与 issues，让失败可见', async () => {
  writeWatchlist([{
    code: '002815.SZ', name: '崇达技术', state: '持有',
    watch: { buy_low: null, buy_high: null, ideal_buy: null, buy_qty: null, invalidate_if: '旧失效', thesis: '旧计划', stance: '持有', target: 21.5, stop: 17.4, created_at: null, last_conclusion_ts: '2026-11-30T14:40:56.000Z' },
    position: { cost: 14.241, shares: 1500, stop: 14.19, target: 17.06, add_low: null, add_high: null, trim_line: null, trailing_stop: null },
    monitor: { current_price: 18.81, refreshed_at: '2026-12-02T07:10:00+08:00', dist_buy_pct: null, dist_stop_pct: null, notify: true, last_signal_key: '', last_signal_at: null },
  }])
  resetConclusions()
  stageOutputs.length = 0
  stageOutputs.push('【结论结构化】{"code":"002815.SZ","stance":"持有/部分减仓","target":21.5,"stop":17.4}')
  const r = await run({ mode: '个股', question: '崇达技术 002815.SZ 复核', roles: ['总判断'] })
  assert.ok(!r.error, String(r.error))
  const d = r.conclusionsPersist
  assert.equal(d.syncError, '', '同步没有抛异常，但采用情况必须另有通道回报')
  assert.equal(d.syncOutcomes.length, 1)
  assert.equal(d.syncOutcomes[0].code, '002815.SZ')
  assert.equal(d.syncOutcomes[0].adoption, 'none')
  assert.equal(d.syncOutcomes[0].stance_raw, '持有/部分减仓')
  assert.ok(d.issues.some((s) => /档案同步：002815.SZ 未完整采用/.test(s)), JSON.stringify(d.issues))
  const it = findItem('002815.SZ')
  assert.equal(it.watch.last_conclusion_ts, '2026-11-30T14:40:56.000Z', '未采用就不刷新结论时间')
  assert.equal(it.position.target, 17.06)
  assert.equal(it.position.stop, 14.19)
})

test('减仓结论的止损只允许上移：低于成本的合法上移采用，下移跳过', async () => {
  const oldTs = '2026-11-30T14:40:56.000Z'
  writeWatchlist([{
    code: '002815.SZ', name: '崇达技术', state: '持有',
    watch: { buy_low: null, buy_high: null, ideal_buy: null, buy_qty: null, invalidate_if: '旧失效', thesis: '旧计划', stance: '持有', target: 21.5, stop: 17.4, created_at: null, last_conclusion_ts: oldTs },
    position: { cost: 14.241, shares: 1500, stop: 12, target: 17.06, add_low: null, add_high: null, trim_line: null, trailing_stop: null },
    monitor: { current_price: 18.96, refreshed_at: null, dist_buy_pct: null, dist_stop_pct: null, notify: true, last_signal_key: '', last_signal_at: null },
  }])
  resetConclusions()

  stageOutputs.length = 0
  stageOutputs.push('【结论结构化】{"code":"002815.SZ","stance":"减仓","target":21.5,"stop":13.5,"invalidate_if":"收盘跌破13.2"}')
  await run({ mode: '个股', question: '崇达技术 002815.SZ 减仓复核', roles: ['深度'] })

  let it = findItem('002815.SZ')
  assert.equal(it.position.stop, 13.5, '合法上移必须采用')
  assert.equal(it.position.target, 17.06, '减仓结论不得改执行止盈')
  assert.equal(it.watch.last_sync.adoption, 'research_only')
  assert.equal(it.watch.last_sync.fields.stop, 'adopted')
  assert.equal(it.watch.last_sync.fields.target, 'n/a')

  stageOutputs.length = 0
  stageOutputs.push('【结论结构化】{"code":"002815.SZ","stance":"减仓","stop":12.8,"invalidate_if":"收盘跌破12.5"}')
  await run({ mode: '个股', question: '崇达技术 002815.SZ 再次减仓', roles: ['深度'] })

  it = findItem('002815.SZ')
  assert.equal(it.position.stop, 13.5, '下移止损不得放宽')
  assert.equal(it.watch.last_sync.fields.stop, 'skipped')
  assert.ok((it.position.sync_ignored || []).some((x) => /只允许上移|不放宽/.test(x.reason)), JSON.stringify(it.position.sync_ignored))
})

test('减仓结论的上移止损离现价不足 3%：跳过并留审计', async () => {
  writeWatchlist([{
    code: '600011.SH', name: '华能国际', state: '持有',
    watch: { buy_low: null, buy_high: null, ideal_buy: null, buy_qty: null, invalidate_if: '旧失效', thesis: '', stance: '持有', target: 16, stop: 13.5, created_at: null, last_conclusion_ts: null },
    position: { cost: 14.241, shares: 1000, stop: 13.5, target: 16, add_low: null, add_high: null, trim_line: null, trailing_stop: null },
    monitor: { current_price: 14.5, refreshed_at: null, dist_buy_pct: null, dist_stop_pct: null, notify: true, last_signal_key: '', last_signal_at: null },
  }])
  resetConclusions()

  stageOutputs.length = 0
  stageOutputs.push('【结论结构化】{"code":"600011.SH","stance":"减仓","stop":14.2}')
  await run({ mode: '个股', question: '华能国际减仓复核', roles: ['深度'] })

  const it = findItem('600011.SH')
  assert.equal(it.position.stop, 13.5, '距现价不足 3% 的止损不得采纳')
  assert.equal(it.watch.last_sync.fields.stop, 'skipped')
  assert.ok((it.position.sync_ignored || []).some((x) => /3%|波动/.test(x.reason)), JSON.stringify(it.position.sync_ignored))
})

test('复合立场兜底：target/stop 都合法时刷新失效条件与结论时间，但不动执行价', async () => {
  const oldTs = '2026-11-30T14:40:56.000Z'
  writeWatchlist([{
    code: '002815.SZ', name: '崇达技术', state: '持有',
    watch: { buy_low: null, buy_high: null, ideal_buy: null, buy_qty: null, invalidate_if: '旧失效', thesis: '旧计划', stance: '持有', target: 21.5, stop: 17.4, created_at: null, last_conclusion_ts: oldTs },
    position: { cost: 14.241, shares: 1500, stop: 12, target: 17.06, add_low: null, add_high: null, trim_line: null, trailing_stop: null },
    monitor: { current_price: 18.96, refreshed_at: null, dist_buy_pct: null, dist_stop_pct: null, notify: true, last_signal_key: '', last_signal_at: null },
  }])
  resetConclusions()

  stageOutputs.length = 0
  stageOutputs.push('【结论结构化】{"code":"002815.SZ","stance":"持有/部分减仓","target":21.5,"stop":13.0,"invalidate_if":"收盘跌破12.8"}')
  await run({ mode: '个股', question: '崇达技术 002815.SZ 快诊', roles: ['深度'] })

  const it = findItem('002815.SZ')
  assert.equal(it.position.target, 17.06, '复合立场仍不得写执行止盈')
  assert.equal(it.position.stop, 12, '复合立场仍不得写执行止损')
  assert.equal(it.watch.invalidate_if, '收盘跌破12.8', '合法研究结论的失效条件应同步')
  assert.notEqual(it.watch.last_conclusion_ts, oldTs, '档案的「上次研究时间」不能停在上周')
  assert.equal(it.watch.last_sync.adoption, 'research_only_composite')
  assert.equal(it.watch.last_sync.stance_raw, '持有/部分减仓')
})

test('持有档案收到个股快诊「观察」结论：按持有口径写入止盈/止损/加仓区/失效条件', async () => {
  writeWatchlist([{
    code: '003032.SZ', name: '传智教育', state: '持有',
    watch: { buy_low: 9.05, buy_high: 9.22, ideal_buy: null, buy_qty: null, invalidate_if: '旧失效', thesis: '旧计划', stance: '观察', target: 10.64, stop: 8.75, created_at: null, last_conclusion_ts: '2026-12-15T01:51:21.689Z' },
    position: { cost: 9.847, shares: 1900, stop: null, target: null, add_low: null, add_high: null, trim_line: null, trailing_stop: null },
    monitor: { current_price: 9.69, refreshed_at: '2026-12-17T10:14:34+08:00', dist_buy_pct: null, dist_stop_pct: null, notify: true, last_signal_key: '', last_signal_at: null },
  }])
  resetConclusions()

  stageOutputs.length = 0
  stageOutputs.push('【结论结构化】{"code":"003032.SZ","stance":"观察","confidence":0.62,"target":10.64,"stop":8.75,"target_basis":"20日高10.64为主目标","stop_basis":"缺口回补线下方0.04元缓冲设8.75","buy_low":9.05,"buy_high":9.14,"invalidate_if":"收盘跌破8.79则观察作废并离场；收盘放量站上10.64重估","action_note":"不追高、不加仓；持仓9.14预警，收盘破8.79离场"}')
  stageOutputs.push('（二次总结占位）')
  await run({ mode: '个股', question: '对 003032.SZ 做快速诊断', roles: ['深度'] })

  const it = findItem('003032.SZ')
  assert.equal(it.position.target, 10.64, '持有档案的观察结论应写入执行止盈')
  assert.equal(it.position.stop, 8.75, '合法止损应写入执行止损')
  assert.equal(it.position.target_basis, '20日高10.64为主目标')
  assert.equal(it.position.stop_basis, '缺口回补线下方0.04元缓冲设8.75')
  assert.equal(it.position.add_low, 9.05, '加仓区间下沿应更新')
  assert.equal(it.position.add_high, 9.14, '加仓区间上沿应更新')
  assert.equal(it.watch.buy_low, 9.05, '建仓线应与最新结论同步')
  assert.equal(it.watch.buy_high, 9.14, '建仓线应与最新结论同步')
  assert.match(it.watch.invalidate_if, /收盘跌破8.79/)
  assert.equal(it.watch.last_sync.adoption, 'full', '持有档案按持有口径完整采用')
  assert.equal(it.watch.last_sync.fields.target, 'adopted')
  assert.equal(it.watch.last_sync.fields.stop, 'adopted')
  assert.equal(it.watch.last_sync.fields.add_zone, 'adopted')
  assert.equal(it.watch.last_sync.fields.invalidate_if, 'adopted')
  assert.ok(it.watch.last_sync.reasons.join('').includes('按持有口径更新监控框架'), '口径映射要留痕')
  assert.notEqual(it.watch.last_conclusion_ts, '2026-12-15T01:51:21.689Z', '结论时间应刷新')
  const line = readConclusions()[0]
  assert.equal(line.target_basis, '20日高10.64为主目标', '技术依据必须落库，否则界面只能显示待补')
  assert.equal(line.stop_basis, '缺口回补线下方0.04元缓冲设8.75')
})
