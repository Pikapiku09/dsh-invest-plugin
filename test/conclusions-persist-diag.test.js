// P0 执行契约落库（集成测试）
// 背景：persistConclusions 只写结论库，档案同步失败被 catch 静默吞掉，用户完全看不出「结论存了、档案没跟上」；
// 且观察态结论只有 buy_low/buy_high，没有期限与触发条件，行动层无法判断「等什么、等到哪天」。
// 这里走真实流水线 + 真实 HTTP handler 验证：归一字段落库、同标的覆盖、失败可观测、更新接口拒绝非法值。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

import { apply } from '../packages/dsh-invest/lib/index.js'

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'invest-persist-diag-'))
const storeDir = path.join(base, '.dsh-invest', 'store')
fs.mkdirSync(storeDir, { recursive: true })
process.env.DSH_INVEST_BASE_DIR = base
process.env.DSH_INVEST_SKIP_REINDEX = '1'
process.env.DSH_INVEST_WATCH_DAILY = '0'
process.env.DSH_INVEST_SKIP_STOCK_NOTES = '1'
process.env.DSH_INVEST_AUTO_CURATE = '0'

const watchlistPath = path.join(storeDir, 'watchlist.json')
const conclusionsPath = path.join(storeDir, 'conclusions.jsonl')

const stageOutputs = []
// 模拟宿主工具视图：默认有 pwsh；置空可复现「取数通道受限」
let viewTools = ['pwsh']
const routes = new Map()
let tool = null
let failOn = null

const fakeFs = {
  resolve: async (p) => p,
  readText: async (p) => { if (failOn && failOn(p)) throw new Error('EIO: ' + path.basename(p)); return fs.readFileSync(p, 'utf8') },
  writeText: async (p, text) => {
    if (failOn && failOn(p)) throw new Error('EIO: ' + path.basename(p))
    fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(p, text, 'utf8')
  },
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
  webServer: { register: (route) => { routes.set(route.path, route); return () => {} } },
  tools: { register: (t) => { tool = t; return () => {} }, view: () => ({ visible: viewTools }) },
  systemPrompt: { section: () => {} },
}, {})

const run = (args) => tool.execute(args, { callId: 'persist_diag_' + Math.random().toString(36).slice(2), agent: parent, signal: new AbortController().signal })
const reset = () => { failOn = null; viewTools = ['pwsh']; stageOutputs.length = 0; for (const f of [watchlistPath, conclusionsPath]) { try { fs.rmSync(f, { force: true }) } catch { /* ignore */ } } }
const readWatchlist = () => JSON.parse(fs.readFileSync(watchlistPath, 'utf8'))
const findItem = (code) => (readWatchlist().items || []).find((it) => it.code === code)
const readConclusions = () => fs.readFileSync(conclusionsPath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))

async function call(routePath, body, method = 'POST') {
  const route = routes.get(routePath.split('?')[0])
  assert.ok(route, '路由应已注册：' + routePath)
  const payload = body === undefined ? '' : JSON.stringify(body || {})
  const req = {
    method, url: routePath, socket: { remoteAddress: '127.0.0.1' },
    headers: { host: 'localhost:3080', 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(payload)) },
    on() {},
    async *[Symbol.asyncIterator]() { if (payload) yield Buffer.from(payload) },
  }
  let status = 0
  let text = ''
  const res = { setHeader() {}, get statusCode() { return status }, set statusCode(v) { status = v }, end(chunk) { if (chunk) text += String(chunk) } }
  await route.handler(req, res)
  return { status: status || 200, json: text ? JSON.parse(text) : null }
}

test.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))

test('归一字段落库：观望→观察、期限统一、触发结构化，档案同步同一份值', async () => {
  reset()
  stageOutputs.push('【结论结构化】{"code":"300750.SZ","stance":"观望","watch_until":"2026/12/31","trigger":{"kind":"zone","low":180,"high":185},"thesis":"等回踩","invalidate_if":"跌破170"}')
  const r = await run({ mode: '个股', question: '宁德时代怎么看', roles: ['深度'] })
  assert.ok(!r.error, String(r.error))

  const line = readConclusions().find((l) => l.code === '300750.SZ')
  assert.equal(line.stance, '观察', '别名在写库前归一，下游不再各自猜')
  assert.equal(line.watch_until, '2026-12-31')
  assert.deepEqual(line.trigger, { kind: 'zone', low: 180, high: 185, reference: null })

  const it = findItem('300750.SZ')
  assert.equal(it.state, '观察')
  assert.equal(it.watch.watch_until, '2026-12-31', '档案要带期限，行动层才知道计划何时过期')
  assert.deepEqual(it.watch.trigger, { kind: 'zone', low: 180, high: 185, reference: null })
  assert.equal(it.watch.buy_low, 180, '旧字段照旧补齐，界面不用同时改')
  assert.equal(it.watch.buy_high, 185)

  assert.equal(r.conclusionsPersist.written, 1)
  assert.equal(r.conclusionsPersist.failed, 0)
  assert.deepEqual(r.conclusionsPersist.issues, [])
})

test('非法期限/区间不落库，诊断随返回值与 runLog 走，不静默', async () => {
  reset()
  stageOutputs.push('【结论结构化】{"code":"600519.SH","stance":"观察","watch_until":"下周三","trigger":{"kind":"zone","low":12,"high":11}}')
  const r = await run({ mode: '个股', question: '贵州茅台观察', roles: ['深度'] })
  const line = readConclusions().find((l) => l.code === '600519.SH')
  assert.equal(line.watch_until, null, '非法期限不得落库')
  assert.equal(line.trigger, null, '倒挂区间不得落库')
  assert.ok(r.conclusionsPersist.issues.some((s) => /期限/.test(s)), JSON.stringify(r.conclusionsPersist))
  assert.ok(r.conclusionsPersist.issues.some((s) => /区间/.test(s)))

  const it = findItem('600519.SH')
  assert.equal(it.watch.watch_until, null)
  assert.equal(it.watch.trigger, null)
  assert.equal(it.watch.buy_low, null, '没有合法区间就不写买区，不能拿倒挂值凑')
})

test('同一标的再次分析覆盖旧计划，不新增重复档案', async () => {
  reset()
  stageOutputs.push('【结论结构化】{"code":"000823.SZ","stance":"观察","watch_until":"2026-12-05","trigger":{"kind":"zone","low":16,"high":17}}')
  await run({ mode: '个股', question: '超声电子盘中观察', roles: ['深度'] })
  const first = findItem('000823.SZ')
  assert.equal(first.watch.watch_until, '2026-12-05')

  stageOutputs.push('【结论结构化】{"code":"000823.SZ","stance":"观察","watch_until":"2026-12-31","trigger":{"kind":"pullback_confirm","low":17.2,"high":17.6,"reference":17.1}}')
  await run({ mode: '个股', question: '超声电子收盘复核', roles: ['深度'] })
  const items = readWatchlist().items.filter((it) => it.code === '000823.SZ')
  assert.equal(items.length, 1, '同标的不重复建档')
  assert.equal(items[0].watch.watch_until, '2026-12-31', '新一轮计划覆盖旧计划')
  assert.equal(items[0].watch.trigger.kind, 'pullback_confirm')
  assert.equal(items[0].watch.trigger.reference, 17.1)
})

test('档案同步失败必须可观测：结论照常落库，同步错误带回返回值', async () => {
  reset()
  stageOutputs.push('【结论结构化】{"code":"601088.SH","stance":"观察","watch_until":"2026-12-31"}')
  failOn = (p) => p.endsWith('watchlist.json')
  const r = await run({ mode: '个股', question: '中国神华观察', roles: ['深度'] })
  assert.ok(!r.error, '同步失败不该让整轮流水线报错')
  assert.equal(r.conclusionsPersist.written, 1, '结论存了就说存了')
  assert.match(String(r.conclusionsPersist.syncError), /watchlist/, '同步失败必须如实回报：' + JSON.stringify(r.conclusionsPersist))
})

test('结论库写入失败也不能装作成功', async () => {
  reset()
  stageOutputs.push('【结论结构化】{"code":"600011.SH","stance":"观察"}')
  failOn = (p) => p.includes('conclusions.jsonl')
  const r = await run({ mode: '个股', question: '华能国际观察', roles: ['深度'] })
  assert.equal(r.conclusionsPersist.written, 0, '一条都没写成功')
  assert.match(String(r.conclusionsPersist.error), /EIO|conclusions/, '错误必须带回：' + JSON.stringify(r.conclusionsPersist))
})

test('/watchlist/update 接受 watch_until 与 trigger，非法值 400 而不是静默丢', async () => {
  reset()
  fs.writeFileSync(watchlistPath, JSON.stringify({
    version: 1, updated_at: new Date().toISOString(),
    items: [{ code: '300750.SZ', name: '宁德时代', state: '观察',
      watch: { buy_low: null, buy_high: null, ideal_buy: null, buy_qty: null, invalidate_if: '', thesis: '', stance: null, target: null, stop: null, created_at: null, last_conclusion_ts: null },
      position: { cost: null, shares: 0, stop: null, target: null, add_low: null, add_high: null, trim_line: null, trailing_stop: null },
      monitor: { current_price: null, refreshed_at: null, dist_buy_pct: null, dist_stop_pct: null, notify: true, last_signal_key: '', last_signal_at: null } }],
  }, null, 2), 'utf8')

  const ok = await call('/dsh-invest/api/watchlist/update', { code: '300750.SZ', watch: { watch_until: '2026/12/31', trigger: { kind: 'zone', low: 180, high: 185 } } })
  assert.equal(ok.status, 200, JSON.stringify(ok.json))
  assert.equal(ok.json.item.watch.watch_until, '2026-12-31')
  assert.deepEqual(ok.json.item.watch.trigger, { kind: 'zone', low: 180, high: 185, reference: null })

  const badDate = await call('/dsh-invest/api/watchlist/update', { code: '300750.SZ', watch: { watch_until: '2026-02-30' } })
  assert.equal(badDate.status, 400, '非法日期应报错：' + JSON.stringify(badDate.json))
  assert.match(String(badDate.json.error), /期限|watch_until/)

  const badTrigger = await call('/dsh-invest/api/watchlist/update', { code: '300750.SZ', watch: { trigger: { kind: 'chase', low: 1, high: 2 } } })
  assert.equal(badTrigger.status, 400)
  assert.match(String(badTrigger.json.error), /trigger|kind/)

  // 缺参考位只是信息不全：照常保存，reference 置 null（不能把整个计划退回去）
  const noRef = await call('/dsh-invest/api/watchlist/update', { code: '300750.SZ', watch: { trigger: { kind: 'pullback_confirm', low: 180, high: 185 } } })
  assert.equal(noRef.status, 200, JSON.stringify(noRef.json))
  assert.deepEqual(noRef.json.item.watch.trigger, { kind: 'pullback_confirm', low: 180, high: 185, reference: null })

  const after = findItem('300750.SZ')
  assert.equal(after.watch.watch_until, '2026-12-31', '被拒的更新不得破坏已有计划')
  assert.equal(after.watch.trigger.kind, 'pullback_confirm')
})

test('零结论块：任务保持 done，但 job.error 与 job view 明确告知结论未落库', async () => {
  reset()
  stageOutputs.push('深度分析完成，但通篇没有结论块，只有叙述。')
  stageOutputs.push('总判断：维持上面的看法。')

  const started = await call('/dsh-invest/api/run', { templateId: 'stock-quick', code: '002815.SZ' })
  assert.equal(started.status, 202, JSON.stringify(started.json))
  const id = started.json.jobId
  let job = null
  const deadline = Date.now() + 8000
  for (;;) {
    const res = await call('/dsh-invest/api/job?id=' + encodeURIComponent(id), undefined, 'GET')
    assert.equal(res.status, 200, JSON.stringify(res.json))
    job = res.json
    if (job.status !== 'queued' && job.status !== 'running') break
    if (Date.now() > deadline) throw new Error('任务未在 8 秒内结束：' + JSON.stringify(job))
    await new Promise((resolve) => setTimeout(resolve, 25))
  }

  assert.equal(job.status, 'done', '报告仍是有效产出，不能把整轮分析判失败：' + JSON.stringify(job))
  assert.match(String(job.error), /没有任何阶段输出【结论结构化】块/, '必须说明结论为何没落库：' + JSON.stringify(job))
  assert.ok(job.result && job.result.conclusions, '任务视图必须透出结论落库诊断：' + JSON.stringify(job.result))
  assert.equal(job.result.conclusions.written, 0)
  assert.equal(job.result.conclusions.noBlocks, true)
  assert.match(String(job.result.conclusions.error), /结论库与标的档案未更新/)
})

test('取数通道受限：任务判失败，结论与标的档案都不写（P0 数据卫生）', async () => {
  reset()
  viewTools = ['read_page', 'x_search']
  const block = '【结论结构化】{"code":"002815.SZ","stance":"持有","target":20,"stop":17.4,"thesis":"无通道下的猜测"}'
  stageOutputs.push('深度：行情取不到，只能凭记忆。' + block)
  stageOutputs.push('总判断：同意上面的看法。' + block)

  const started = await call('/dsh-invest/api/run', { templateId: 'stock-quick', code: '002815.SZ' })
  assert.equal(started.status, 202, JSON.stringify(started.json))
  const id = started.json.jobId
  let job = null
  const deadline = Date.now() + 8000
  for (;;) {
    const res = await call('/dsh-invest/api/job?id=' + encodeURIComponent(id), undefined, 'GET')
    job = res.json
    if (job.status !== 'queued' && job.status !== 'running') break
    if (Date.now() > deadline) throw new Error('任务未在 8 秒内结束：' + JSON.stringify(job))
    await new Promise((resolve) => setTimeout(resolve, 25))
  }

  assert.equal(job.status, 'failed', '取数受限必须判失败：' + JSON.stringify(job))
  assert.match(String(job.error), /取数通道受限/)
  assert.equal(job.result.conclusions.skipped, 'shell_blocked')
  assert.equal(job.result.conclusions.written, 0)
  assert.ok(!fs.existsSync(conclusionsPath), '受限轮次不得创建结论库')
  const items = fs.existsSync(watchlistPath) ? (JSON.parse(fs.readFileSync(watchlistPath, 'utf8')).items || []) : []
  assert.equal(items.filter((it) => it.code === '002815.SZ').length, 0, '受限轮次不得新建标的档案')
})
