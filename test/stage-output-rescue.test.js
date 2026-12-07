// 阶段只回「交接语」时的读回兜底（v0.88.8）
// 背景：选股/总判断把完整报告写进文件后，最后一条消息只留「已交付给 lead，报告落在 xxx.md」，
// 流水线只拿到交接语，正式报告就成了没有分析、没有表格的空壳。
// 这里钉住兜底行为：命中交接语且正文过短时，读回它引用的 .md 原文拼进阶段文本。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

import { apply } from '../packages/dsh-invest/lib/index.js'

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'invest-stage-rescue-'))
const reportsDir = path.join(base, '.dsh-invest', 'reports')
fs.mkdirSync(reportsDir, { recursive: true })
process.env.DSH_INVEST_BASE_DIR = base
process.env.DSH_INVEST_SKIP_REINDEX = '1'
process.env.DSH_INVEST_WATCH_DAILY = '0'
process.env.DSH_INVEST_SKIP_STOCK_NOTES = '1'
process.env.DSH_INVEST_AUTO_CURATE = '0'

const stageOutputs = []
const routes = new Map()
let tool = null

const fakeFs = {
  resolve: async (p) => p,
  readText: async (p) => fs.readFileSync(p, 'utf8'),
  writeText: async (p, text) => {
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
  tools: { register: (t) => { tool = t; return () => {} }, view: () => ({ visible: ['pwsh'] }) },
  systemPrompt: { section: () => {} },
}, {})

const run = (args) => tool.execute(args, { callId: 'stage_rescue_' + Math.random().toString(36).slice(2), agent: parent, signal: new AbortController().signal })

test.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))

const longBody = (tag) => ('## 候选池\n\n| 代码 | 名称 | 评分 | 买入区间 | 止损 | 目标 |\n|---|---|---|---|---|---|\n| 603486.SH | 科沃斯 | 82 | 48.30-48.80 | 47.40 | 53.00 |\n\n' + tag + '。').repeat(8)

test('阶段只回交接语并引用了报告文件：读回原文，阶段文本不再是空壳', async () => {
  const file = path.join(reportsDir, '选股_test_候选池.md')
  fs.writeFileSync(file, longBody('读回标记'), 'utf8')
  stageOutputs.length = 0
  stageOutputs.push('选股阶段完成，已交付给 lead。完整报告见 [' + path.basename(file) + '](' + file.replace(/\\/g, '/') + ')', '（二次总结占位）')

  const r = await run({ mode: '选股', question: '下周可买候选池', roles: ['选股'] })
  assert.ok(!r.error, String(r.error))
  const stage = r.outputs[0]
  assert.match(stage.text, /读回标记/, '引用的报告原文应被读回')
  assert.match(stage.text, /流水线自动读回/, '应标明读回来源')
  assert.ok(!/输出不完整/.test(stage.note || ''), '读回成功不应标输出不完整')
})

test('阶段只回交接语且无文件可读：明确标「输出不完整」，不静默当成正常报告', async () => {
  stageOutputs.length = 0
  stageOutputs.push('总判断已完成，已回报给 lead，详见上一条输出。', '（二次总结占位）')

  const r = await run({ mode: '选股', question: '下周可买候选池', roles: ['选股'] })
  assert.ok(!r.error, String(r.error))
  const stage = r.outputs[0]
  assert.match(stage.text, /阶段输出不完整/, '应提示输出不完整')
  assert.equal(stage.note, '输出不完整')
})

test('正常长报告不受影响：不读文件、不加提示', async () => {
  stageOutputs.length = 0
  stageOutputs.push(longBody('正常正文') + '（已交付给 lead 这句出现在长报告里也不该触发读回）', '（二次总结占位）')

  const r = await run({ mode: '选股', question: '下周可买候选池', roles: ['选股'] })
  assert.ok(!r.error, String(r.error))
  const stage = r.outputs[0]
  assert.ok(!/流水线自动读回/.test(stage.text), '长报告不该触发读回')
  assert.equal(stage.note || '', '')
})
