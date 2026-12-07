// 阶段子代理取数通道（2026-12-03）
//
// 线上现象：11-17 之后 78 份 _raw 报告里有 21 份自述「本会话无 pwsh / 未挂载 shell /
// 批准已被自动拒绝」。没有 pwsh 就没有 Tushare、没有图表、没有 last-trade-date.json；
// 模型要么改爬公开 HTTP，要么空转，但任务仍然显示 done。
//
// 这里钉住三件事：
//   ① 专用执行 Agent / 轻量子代理的会话必须同时补 sandbox/mode 与 permission/preset，
//      否则子代理继承不到 danger-full-access（宿主 captureDelegatedPolicyOverrides 只看父 preset）；
//   ② 阶段报告自述没有 shell → 报告头标【取数通道受限】且任务降为 failed；
//   ③ 宿主工具视图里连 pwsh/shell 都没有 → 同样失败，不留「看起来成功」的假象。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

import { apply } from '../packages/dsh-invest/lib/index.js'

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'invest-shell-access-'))
const storeDir = path.join(base, '.dsh-invest', 'store')
fs.mkdirSync(storeDir, { recursive: true })
process.env.DSH_INVEST_BASE_DIR = base
process.env.DSH_INVEST_SKIP_REINDEX = '1'
process.env.DSH_INVEST_WATCH_DAILY = '0'
process.env.DSH_INVEST_SKIP_STOCK_NOTES = '1'
process.env.DSH_INVEST_AUTO_CURATE = '0'
process.env.DSH_INVEST_SUMMARY = '0'

const stageOutputs = []
const routes = new Map()
const sessionEvents = []
const createCalls = []
const presetMounts = []
let tool = null
let toolsView = null

const fakeFs = {
  resolve: async (p) => p,
  readText: async (p) => fs.readFileSync(p, 'utf8'),
  writeText: async (p, text) => {
    fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(p, text, 'utf8')
  },
}
const parent = {
  ctx: {},
  session: { append: (type, payload) => { sessionEvents.push({ type, payload }) } },
  options: { provider: 'p', model: 'm' },
}
apply({
  get(name) {
    if (name === 'fs') return fakeFs
    if (name === 'sandboxPolicy') return { resolve: () => ({}), overrideOf: () => undefined }
    if (name === 'agentPresets') return {
      composedPreset: (agentCtx) => (agentCtx === parent.ctx ? 'desk-default' : undefined),
      mount: async (agentCtx, id) => { presetMounts.push(id === undefined ? '(default)' : id); return { id } },
    }
    if (name === 'subagents') return {
      start: () => ({ result: Promise.resolve({ stopReason: 'stop', output: [{ type: 'text', text: stageOutputs.shift() || '（无内容）' }] }) }),
    }
    if (name === 'agents') {
      return {
        roots: () => [parent],
        list: () => [parent],
        create: async (opts) => {
          createCalls.push(opts)
          if (typeof opts.setup === 'function') await opts.setup({ session: parent.session })
          return { agent: parent, dispose: async () => {} }
        },
      }
    }
    if (name === 'llm') return { listProviders: () => [], listModels: async () => [], resolveCallConfig: async () => ({}) }
    return undefined
  },
  effect(fn) { fn() },
  webServer: { register: (route) => { routes.set(route.path, route); return () => {} } },
  tools: {
    register: (t) => { tool = t; return () => {} },
    view: () => toolsView,
  },
  systemPrompt: { section: () => {} },
}, {})

async function call(method, routePath, body) {
  const route = routes.get(routePath.split('?')[0])
  assert.ok(route, '路由应已注册：' + routePath)
  const payload = body === undefined ? '' : JSON.stringify(body)
  const req = {
    method, url: routePath, socket: { remoteAddress: '127.0.0.1' },
    headers: { host: 'localhost:3080', 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(payload)) },
    on() {},
    async *[Symbol.asyncIterator]() { if (payload) yield Buffer.from(payload) },
  }
  let status = 0
  let text = ''
  const res = {
    setHeader() {},
    get statusCode() { return status },
    set statusCode(v) { status = v },
    end(chunk) { if (chunk) text += String(chunk) },
  }
  await route.handler(req, res)
  return { status: status || 200, json: text ? JSON.parse(text) : null }
}

async function runJob(code = '002815.SZ') {
  const started = await call('POST', '/dsh-invest/api/run', { templateId: 'stock-quick', code })
  assert.equal(started.status, 202, JSON.stringify(started.json))
  const id = started.json.jobId
  const deadline = Date.now() + 8000
  for (;;) {
    const res = await call('GET', '/dsh-invest/api/job?id=' + encodeURIComponent(id))
    assert.equal(res.status, 200, JSON.stringify(res.json))
    if (res.json.status !== 'queued' && res.json.status !== 'running') return res.json
    if (Date.now() > deadline) throw new Error('任务未在 8 秒内结束：' + JSON.stringify(res.json))
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

const reset = () => {
  stageOutputs.length = 0
  sessionEvents.length = 0
  createCalls.length = 0
  presetMounts.length = 0
  toolsView = null
}

test.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))

test('专用执行 Agent 会话同时补 sandbox/mode 与 permission/preset', async () => {
  reset()
  stageOutputs.push('深度分析完成，但没有结论块')
  stageOutputs.push('总判断完成，也没有结论块')
  const job = await runJob()
  assert.equal(job.status, 'done', '没有 shell 故障时任务仍按阶段成功收尾：' + JSON.stringify(job))

  const types = sessionEvents.map((e) => e.type)
  assert.ok(types.includes('sandbox/mode'), '应保留原有 sandbox/mode：' + JSON.stringify(sessionEvents))
  assert.ok(types.includes('permission/preset'), '必须补 permission/preset，子代理才继承得到：' + JSON.stringify(sessionEvents))
  const preset = sessionEvents.find((e) => e.type === 'permission/preset')
  assert.deepEqual(preset.payload, { preset: 'danger-full-access' })
})

test('阶段自述没有 pwsh → 报告头标【取数通道受限】，任务降为 failed', async () => {
  reset()
  toolsView = { visible: new Map([['pwsh', {}], ['read', {}]]) }
  stageOutputs.push('本会话无 pwsh，TuShare 脚本不可用；改用东财/腾讯 HTTP。')
  stageOutputs.push('总判断：未生成图表。')
  const job = await runJob()
  assert.equal(job.status, 'failed', '取数通道受限不能显示成功：' + JSON.stringify(job))
  assert.match(String(job.error), /取数通道受限|无 pwsh|shell/, String(job.error))
  assert.equal(job.result.shellChannel.ok, false)
  assert.ok(job.result.shellChannel.blockedStages.includes('股票深度分析师'))

  const reportPath = (job.result.reports || [])[0]
  assert.ok(reportPath, '报告仍应归档：' + JSON.stringify(job.result.reports))
  const report = fs.readFileSync(reportPath, 'utf8')
  assert.match(report, /【取数通道受限】/, '报告头部必须明确标注取数通道受限')
})

test('工具视图完全没有 shell → 任务失败并带回探针诊断', async () => {
  reset()
  toolsView = { visible: new Map([['read', {}], ['write', {}]]) }
  stageOutputs.push('阶段一完成')
  stageOutputs.push('阶段二完成')
  const job = await runJob()
  assert.equal(job.status, 'failed', JSON.stringify(job))
  assert.match(String(job.error), /取数通道受限/)
  assert.equal(job.result.shellChannel.available, false)
  assert.ok(job.result.shellChannel.tools.length === 0)
})

test('专用执行 Agent 通过 setup 加入宿主现行 preset', async () => {
  reset()
  stageOutputs.push('阶段一完成')
  stageOutputs.push('阶段二完成')
  const job = await runJob()
  assert.equal(job.status, 'done', JSON.stringify(job))
  assert.ok(createCalls.length > 0, '应走专用 Agent 路径')
  assert.equal(typeof createCalls[0].setup, 'function', 'agents.create 必须带 setup 挂 preset，否则工具只剩全局层')
  assert.ok(presetMounts.includes('desk-default'), '应加入宿主现行会话的 preset：' + JSON.stringify(presetMounts))
})

test('轻量子代理（报告追问）也用全权限专用 Agent', async () => {
  reset()
  const reportPath = path.join(base, 'reports', 'demo.md')
  fs.mkdirSync(path.dirname(reportPath), { recursive: true })
  fs.writeFileSync(reportPath, '# 报告\n\n这里是正文。\n', 'utf8')
  stageOutputs.push('根据报告，结论是继续观察。')
  const res = await call('POST', '/dsh-invest/api/report-ask', { path: reportPath, question: '结论是什么？' })
  assert.equal(res.status, 200, JSON.stringify(res.json))
  const types = sessionEvents.map((e) => e.type)
  assert.ok(types.includes('permission/preset'), '轻量子代理同样要补 preset：' + JSON.stringify(sessionEvents))
  assert.deepEqual(sessionEvents.find((e) => e.type === 'permission/preset').payload, { preset: 'danger-full-access' })
})
