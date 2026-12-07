// 全市场海选「四个阶段都不给任何持仓信息」测试（2026-12-04 用户要求）
// 捕获真实阶段提示词，验证
// ① 海选（mode=选股）下选股/消息/深度/总判断都不注入持仓账本、持仓代码、排除清单、主题集中度；
// ② 非海选模式（如个股体检）仍注入完整持仓表；
// ③ 海选模板的问题文本不再要求「排除账户当前持仓」。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

import { apply } from '../packages/dsh-invest/lib/index.js'

const HOLDINGS = {
  version: 1,
  updated_at: '2026-11-09T02:00:00.000Z',
  account: { total_asset: 1148969.5, cash: 100000, available_cash: 100000 },
  positions: [
    { code: '603606.SH', name: '东方电缆', shares: 500, cost: 27.787, current_price: 29, status: '持有' },
    { code: '600011.SH', name: '华能国际', shares: 3000, cost: 7.418, current_price: 7.65, status: '持有' },
  ],
}

function makeHarness() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'invest-screen-'))
  fs.mkdirSync(path.join(base, '.dsh-invest', 'store'), { recursive: true })
  fs.mkdirSync(path.join(base, '.dsh-invest', 'reports'), { recursive: true })
  fs.writeFileSync(path.join(base, '.dsh-invest', '持仓.json'), JSON.stringify(HOLDINGS, null, 2))
  process.env.DSH_INVEST_BASE_DIR = base
  delete process.env.DSH_INVEST_JOB_CONCURRENCY

  const prompts = []
  const registered = []
  let capturedTool = null
  const fakeFs = {
    resolve: async (p) => p,
    readText: async (p) => fs.readFileSync(p, 'utf8'),
    writeText: async (p, text) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text) },
  }
  const fakeSubagents = {
    start: (kind, spec) => {
      const text = Array.isArray(spec.prompt) ? spec.prompt.map((b) => (b && b.text) || '').join('\n') : String(spec.prompt || '')
      prompts.push({ label: String(spec.label || ''), persona: String(spec.persona || ''), text })
      return { result: Promise.resolve({ stopReason: 'stop', output: [{ type: 'text', text: '阶段输出：测试用文本。' }] }) }
    },
  }
  const ctx = {
    get(name) {
      if (name === 'fs') return fakeFs
      if (name === 'sandboxPolicy') return { resolve: () => ({}) }
      if (name === 'subagents') return fakeSubagents
      if (name === 'subagent') return undefined
      if (name === 'agents') {
        return {
          roots: () => [],
          create: async () => ({
            agent: { session: { append() {} }, options: { provider: 'p', model: 'm' } },
            dispose: async () => {},
          }),
        }
      }
      if (name === 'llm') return { listProviders: () => [], listModels: async () => [], resolveCallConfig: async () => ({}) }
      return undefined
    },
    effect(fn) { fn() },
    webServer: { register: (route) => { registered.push(route); return () => {} } },
    tools: { register: (tool) => { capturedTool = tool; return () => {} } },
    systemPrompt: { section: () => {} },
  }
  apply(ctx, {})
  const agent = { session: { append() {} }, options: { provider: 'p', model: 'm' } }
  return {
    prompts,
    registered,
    run: (args) => capturedTool.execute(args, { callId: 'test-run', agent, signal: new AbortController().signal }),
    cleanup: () => fs.rmSync(base, { recursive: true, force: true }),
  }
}

test('海选四个阶段都不含任何持仓信息与集中度', async (t) => {
  const h = makeHarness()
  t.after(h.cleanup)

  const result = await h.run({
    mode: '选股',
    question: '做一次全市场海选，找新机会',
    roles: ['选股', '消息', '深度', '总判断'],
  })
  assert.ok(Array.isArray(result.outputs) && result.outputs.length >= 4, '应跑完四个阶段')

  for (const label of ['选股', '消息', '深度', '总判断']) {
    const stage = h.prompts.find((p) => p.label.includes(label))
    assert.ok(stage, '应有' + label + '阶段提示词')
    assert.doesNotMatch(stage.text, /【当前持仓账本/, label + '不应注入持仓账本')
    assert.doesNotMatch(stage.text, /【账本使用规则】/, label + '不应注入账本使用规则')
    assert.doesNotMatch(stage.text, /603606\.SH/, label + '不应出现持仓代码')
    assert.doesNotMatch(stage.text, /600011\.SH/, label + '不应出现持仓代码')
    assert.doesNotMatch(stage.text, /【选股硬约束：只找新标的】/, label + '不应再有排除清单')
    assert.doesNotMatch(stage.text, /【主题集中度/, label + '不应注入主题集中度')
    assert.doesNotMatch(stage.text, /【主题预算硬约束/, label + '不应注入主题预算')
    assert.match(stage.text, /【本轮为全市场海选·只看新标的】/, label + '应带海选声明')
  }
})

test('非海选模式仍注入完整持仓表（个股体检需要仓位与成本）', async (t) => {
  const h = makeHarness()
  t.after(h.cleanup)

  await h.run({ mode: '个股', question: '分析 600011.SH', roles: ['深度'] })
  const deep = h.prompts.find((p) => p.label.includes('深度'))
  assert.ok(deep, '应有深度阶段提示词')
  assert.match(deep.text, /【当前持仓账本/)
  assert.match(deep.text, /【账本使用规则】/)
  assert.doesNotMatch(deep.text, /【本轮为全市场海选·只看新标的】/)
  assert.doesNotMatch(deep.text, /【主题集中度/, '集中度已退出分析环节')
})

test('海选模板的问题文本不再要求排除当前持仓', async (t) => {
  const h = makeHarness()
  t.after(h.cleanup)
  const route = h.registered.find((r) => r.path === '/dsh-invest/api/templates')
  assert.ok(route, '应注册 templates 路由')

  let body = ''
  const req = { method: 'GET', url: '/dsh-invest/api/templates', socket: { remoteAddress: '127.0.0.1' }, headers: { host: 'localhost:3080' }, async *[Symbol.asyncIterator]() {} }
  const res = { setHeader() {}, statusCode: 0, end(v) { body = String(v || '') } }
  await route.handler(req, res)
  const json = JSON.parse(body)
  const full = json.templates.find((x) => x.id === 'market-screen-full')
  const quick = json.templates.find((x) => x.id === 'market-screen')
  assert.ok(full)
  // 全市场海选快版已下线：一键任务里由「观察仓日检」取代
  assert.equal(quick, undefined, 'market-screen 不应再出现在模板列表')

  const runRoute = h.registered.find((r) => r.path === '/dsh-invest/api/run')
  const jobsRoute = h.registered.find((r) => r.path === '/dsh-invest/api/jobs')
  const post = async (target, payload) => {
    let out = ''
    const rq = {
      method: 'POST', url: target.path, socket: { remoteAddress: '127.0.0.1' }, headers: { host: 'localhost:3080' },
      async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(payload)) },
    }
    const rs = { setHeader() {}, statusCode: 0, end(v) { out = String(v || '') } }
    await target.handler(rq, rs)
    return JSON.parse(out)
  }
  await post(runRoute, { templateId: 'market-screen-full' })
  let jobsBody = ''
  const jr = { method: 'GET', url: '/dsh-invest/api/jobs', socket: { remoteAddress: '127.0.0.1' }, headers: { host: 'localhost:3080' }, async *[Symbol.asyncIterator]() {} }
  const js = { setHeader() {}, statusCode: 0, end(v) { jobsBody = String(v || '') } }
  await jobsRoute.handler(jr, js)
  const jobs = JSON.parse(jobsBody).jobs || []
  const fullJob = jobs.find((j) => j.templateId === 'market-screen-full')
  assert.ok(fullJob, '全流程海选应能入队')
  assert.doesNotMatch(fullJob.question, /排除账户当前持仓/)
  assert.doesNotMatch(fullJob.question, /结合当前持仓避免重复暴露/)
  assert.match(fullJob.question, /只放新建仓机会/)
})
