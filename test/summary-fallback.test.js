// 二次总结路由回退测试：总判断路由配额/限流时，改继承宿主模型再总结，不能直接回退原文堆砌
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'

import { apply } from '../packages/dsh-invest/lib/index.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'invest-summary-fallback-'))
fs.mkdirSync(path.join(base, '.dsh-invest', 'reports'), { recursive: true })
fs.writeFileSync(path.join(base, '.dsh-invest', 'routes.json'), JSON.stringify({ 总判断: 'test-provider/primary@high' }))
process.env.DSH_INVEST_BASE_DIR = base
process.env.DSH_INVEST_SKIP_REINDEX = '1'
process.env.DSH_INVEST_WATCH_DAILY = '0'
process.env.DSH_INVEST_SKIP_STOCK_NOTES = '1'
process.env.DSH_INVEST_AUTO_CURATE = '0'

const parent = { session: { append() {} }, options: { provider: 'p', model: 'm' } }
let summaryCalls = []
let summaryHandler = () => ({ stopReason: 'stop', output: [{ type: 'text', text: '## 一、一句话结论\n\n' + '宿主模型完成的二次总结正文。'.repeat(12) }] })
let stageCalls = []
let stageHandler = null
let tool = null

const stageText = (tag) => '## ' + tag + '\n\n' + ('这是阶段完整输出，包含观点、数据表与风险条件。'.repeat(8))

const fakeFs = {
  resolve: async (p) => p,
  readText: async (p) => fs.readFileSync(p, 'utf8'),
  writeText: async (p, text) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text, 'utf8') },
}
apply({
  get(name) {
    if (name === 'fs') return fakeFs
    if (name === 'sandboxPolicy') return { resolve: () => ({}) }
    if (name === 'subagents') return {
      start: (kind, spec) => {
        if (spec.label === '报告二次总结') {
          summaryCalls.push(spec)
          return { result: Promise.resolve(summaryHandler(spec)), dispose: () => {} }
        }
        stageCalls.push(spec)
        if (stageHandler) {
          const custom = stageHandler(spec)
          if (custom) return { result: Promise.resolve(custom), dispose: () => {} }
        }
        return { result: Promise.resolve({ stopReason: 'stop', output: [{ type: 'text', text: stageText(spec.label) }] }), dispose: () => {} }
      },
    }
    if (name === 'agents') return { roots: () => [parent], create: async () => ({ agent: parent, dispose: async () => {} }) }
    if (name === 'llm') return { listProviders: () => [], listModels: async () => [], resolveCallConfig: async () => ({}) }
    return undefined
  },
  effect(fn) { fn() },
  webServer: { register: () => () => {} },
  tools: { register: (t) => { tool = t; return () => {} }, view: () => ({ visible: ['pwsh'] }) },
  systemPrompt: { section: () => {} },
}, {})

const run = () => tool.execute({ mode: '个股', question: '测试摘要回退 600519.SH', roles: ['深度', '总判断'], preset: 'inherit' }, { callId: 'summary_fallback_test', agent: parent, signal: new AbortController().signal })

test.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))

test('总判断路由二次总结遇到 QUOTA：回退宿主模型完成总结，报告不再回退原文', async () => {
  summaryCalls = []
  let n = 0
  summaryHandler = (spec) => {
    n += 1
    if (n === 1) return { stopReason: 'error', diagnostic: 'Subagent failure (code: QUOTA; HTTP status: 429)' }
    return { stopReason: 'stop', output: [{ type: 'text', text: '## 一、一句话结论\n\n**宿主模型完成的二次总结正文。**\n\n' + '结论先行，给出关键价位与风险条件。'.repeat(10) }] }
  }
  const r = await run()
  assert.ok(!r.error, String(r.error))
  assert.equal(summaryCalls.length, 2, '首选路由失败后应再用宿主模型总结一次')
  assert.ok(summaryCalls[0].agentOptions && summaryCalls[0].agentOptions.model === 'primary', '第一次应走总判断路由')
  assert.equal(summaryCalls[1].agentOptions, undefined, '第二次应继承宿主模型')
  const reportPath = (r.reports || [])[0].split('（')[0]
  const report = fs.readFileSync(reportPath, 'utf8')
  assert.match(report, /宿主模型完成的二次总结正文/, '主报告应是二次总结而不是阶段原文')
  assert.doesNotMatch(report, /二次总结未生效/, '回退成功后不应标二次总结失败')
  assert.doesNotMatch(report, /## 选股分析师|## 股票深度分析师/, '主报告不应退回各阶段原文拼接')
})

test('首选路由与宿主模型都失败：报告头保留真实诊断（含 QUOTA 429）', async () => {
  summaryCalls = []
  summaryHandler = () => ({ stopReason: 'error', diagnostic: 'Subagent failure (code: QUOTA; HTTP status: 429)' })
  const r = await run()
  assert.ok(!r.error, String(r.error))
  assert.equal(summaryCalls.length, 2, '两条路由都应尝试')
  const reportPath = (r.reports || [])[0].split('（')[0]
  const report = fs.readFileSync(reportPath, 'utf8')
  assert.match(report, /二次总结未生效，已回退各阶段原文/)
  assert.match(report, /QUOTA; HTTP status: 429/, '失败原因必须带出上游诊断，不能只写 stopReason=error')
  assert.match(report, /## 股票深度分析师/, '两条路由都失败时才回退原文')
})

test('个股快诊模板：持有标的约束 stance 与监控字段，避免「观察」结论无法写入持仓框架', () => {
  const src = fs.readFileSync(path.join(here, '..', 'packages', 'dsh-invest', 'lib', 'index.js'), 'utf8')
  assert.match(src, /若该标的已持有（持仓账本或档案 state=持有）：stance 只能取 持有\/减仓\/离场/)
  assert.match(src, /不追高、不加仓一律写 持有/)
  assert.match(src, /target\/stop\/target_basis\/stop_basis\/buy_low\/buy_high\/invalidate_if/)
})

test('阶段路由运行时遇到 QUOTA 429：改用宿主模型重试成功并留降级痕迹', async () => {
  stageCalls = []
  summaryCalls = []
  stageHandler = (spec) => {
    if (spec.label === '总判断师' && spec.agentOptions) {
      return { stopReason: 'error', diagnostic: 'Subagent failure (code: QUOTA; HTTP status: 429)' }
    }
    return null
  }
  summaryHandler = () => ({ stopReason: 'stop', output: [{ type: 'text', text: '## 一、一句话结论\n\n**宿主模型完成的二次总结正文。**\n\n' + '结论先行，给出关键价位与风险条件。'.repeat(10) }] })
  try {
    const r = await run()
    assert.ok(!r.error, String(r.error))
    const judgeCalls = stageCalls.filter((s) => String(s.label).startsWith('总判断师'))
    assert.equal(judgeCalls.length, 2, '总判断路由失败后应换宿主模型重试一次')
    assert.ok(judgeCalls[0].agentOptions, '第一次走配置路由')
    assert.equal(judgeCalls[1].agentOptions, undefined, '第二次继承宿主模型')
    assert.ok((r.routeNotes || []).some((n) => /总判断师.*已降级继承宿主模型重试/.test(n)), JSON.stringify(r.routeNotes))
    assert.ok(r.outputs.every((o) => o.ok), '重试后各阶段应全部成功')
  } finally {
    stageHandler = null
  }
})
