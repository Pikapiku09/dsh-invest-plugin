// 基本面快照预热（invest_run 阶段启动前调一次 loadFundSnapshot()）：失败/超时绝不阻断流水线
// 沿用 test/run-log.test.js 的 harness 风格：临时 BASE + 桩 fs + 桩 subagents
// 预热开关：DSH_INVEST_SKIP_REINDEX=1 时整段跳过（仓库既有调试开关）；需要预热真跑的用例临时清掉它。
// 覆盖范围：① 开关命中 → 整段跳过；② 无 token → 预热失败仍不阻断；③ 超时阈值=1ms → 仍不阻断。
// 未覆盖：「预热真的挂住 → 超时分支」需要黑洞网络，单测里无法稳定构造（见 task-preheat-report.md）。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

import { apply } from '../packages/dsh-invest/lib/index.js'

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'invest-preheat-'))
fs.mkdirSync(path.join(base, '.dsh-invest', 'store'), { recursive: true })
fs.mkdirSync(path.join(base, '.dsh-invest', 'reports'), { recursive: true })
process.env.DSH_INVEST_BASE_DIR = base
process.env.DSH_INVEST_SKIP_REINDEX = '1'
delete process.env.DSH_INVEST_JOB_CONCURRENCY
// 必须走「无 token」分支：临时 BASE 没有 tushare.token，环境变量也要清掉（否则会真打 Tushare）
delete process.env.TUSHARE_TOKEN
delete process.env.DSH_INVEST_PREHEAT_TIMEOUT_MS

const registered = []
const stagePrompts = []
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
    if (name === 'sandboxPolicy') return { resolve: () => ({ mode: 'workspace-write' }) }
    if (name === 'subagents') return {
      start: (kind, spec) => {
        const blocks = spec && spec.prompt
        stagePrompts.push({
          label: String((spec && spec.label) || ''),
          text: Array.isArray(blocks) ? blocks.map((b) => (b && b.text) || '').join('\n') : String(blocks || ''),
        })
        return { result: Promise.resolve({ stopReason: 'stop', output: [{ type: 'text', text: '阶段输出。' }] }) }
      },
    }
    if (name === 'subagent') return undefined
    if (name === 'agents') return { roots: () => [parent], create: async () => ({ agent: parent, dispose: async () => {} }) }
    if (name === 'llm') return { listProviders: () => [], listModels: async () => [], resolveCallConfig: async () => ({}) }
    return undefined
  },
  effect(fn) { fn() },
  webServer: { register: (route) => { registered.push(route); return () => {} } },
  tools: { register: (t) => { tool = t; return () => {} } },
  systemPrompt: { section: () => {} },
}, {})

const run = (args, callId) => tool.execute(args, { callId: callId || 'preheat_' + Date.now(), agent: parent, signal: new AbortController().signal })

// 需要预热真跑的用例：临时清掉调试开关（预热跳过判定在 execute 内读 process.env，调用时生效）
const withPreheat = async (fn) => {
  const prev = process.env.DSH_INVEST_SKIP_REINDEX
  delete process.env.DSH_INVEST_SKIP_REINDEX
  try { return await fn() } finally {
    if (prev === undefined) delete process.env.DSH_INVEST_SKIP_REINDEX
    else process.env.DSH_INVEST_SKIP_REINDEX = prev
  }
}

test.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))

test('DSH_INVEST_SKIP_REINDEX=1：整段跳过预热，routeNotes 与报告头都没有「基本面快照」', async () => {
  const res = await run({ mode: '个股', question: '跳过预热检查', roles: ['深度'] })

  assert.equal(res.error, undefined, 'execute 不应返回 error：' + JSON.stringify(res && res.error))
  assert.ok(res.outputs.every((o) => o.ok === true), '阶段应全部成功：' + JSON.stringify(res.outputs.map((o) => o.error)))
  assert.ok(!(res.routeNotes || []).some((n) => String(n).includes('基本面快照')),
    '开关命中时不应调用预热，routeNotes 不应出现基本面快照：' + JSON.stringify(res.routeNotes))
  assert.ok(res.reports.length >= 1 && fs.existsSync(res.reports[0]), '报告应照常归档')
  const report = fs.readFileSync(res.reports[0], 'utf8')
  assert.ok(!report.includes('基本面快照'), '报告头不应出现基本面快照行')
  assert.match(report, /仅供参考，不构成投资建议。/, '报告正文应完整')
})

test('无 token 的临时 BASE：预热失败不阻断流水线，报告照常归档并如实标注', async () => {
  const res = await withPreheat(() => run({ mode: '个股', question: '预热不阻断检查', roles: ['深度'] }))

  assert.equal(res.error, undefined, 'execute 不应返回 error：' + JSON.stringify(res && res.error))
  assert.ok(Array.isArray(res.outputs) && res.outputs.length > 0, '应有阶段输出')
  assert.ok(res.outputs.every((o) => o.ok === true), '阶段应全部成功：' + JSON.stringify(res.outputs.map((o) => o.error)))
  assert.ok(res.reports.length >= 1, '报告应照常归档')

  const note = (res.routeNotes || []).find((n) => String(n).includes('基本面快照预热失败'))
  assert.ok(note, 'routeNotes 应记录预热失败：' + JSON.stringify(res.routeNotes))
  assert.match(note, /缺少 Tushare token/, '失败原因应是缺 token（临时 BASE 无 token、环境变量也已清空）')

  const archived = res.reports[0]
  assert.ok(archived && fs.existsSync(archived), '归档报告应落盘：' + archived)
  const report = fs.readFileSync(archived, 'utf8')
  assert.match(report, /^- 基本面快照：预热失败/m, '归档报告头应如实标注预热失败')
  assert.match(report, /仅供参考，不构成投资建议。/, '报告正文应完整（未被预热失败截断）')

  // 两处报告（归档报告与 invest-outputs）口径必须一致
  const outReport = (res.reports.find((r) => String(r).includes('/报告.md')) || '').split('（图表')[0]
  assert.ok(outReport && fs.existsSync(outReport), 'invest-outputs 报告应落盘：' + outReport)
  assert.match(fs.readFileSync(outReport, 'utf8'), /^- 基本面快照：预热失败/m, 'invest-outputs 报告头应与归档报告一致')
})

test('DSH_INVEST_PREHEAT_TIMEOUT_MS=1：行为仍是不阻断（无 token 的临时 BASE）', async () => {
  const prev = process.env.DSH_INVEST_PREHEAT_TIMEOUT_MS
  process.env.DSH_INVEST_PREHEAT_TIMEOUT_MS = '1'
  try {
    const res = await withPreheat(() => run({ mode: '个股', question: '预热超时阈值检查', roles: ['深度'] }))

    assert.equal(res.error, undefined, 'execute 不应返回 error：' + JSON.stringify(res && res.error))
    assert.ok(res.outputs.every((o) => o.ok === true), '阶段应全部成功：' + JSON.stringify(res.outputs.map((o) => o.error)))
    assert.ok(res.reports.length >= 1 && fs.existsSync(res.reports[0]), '报告应照常归档')
    // 1ms 阈值下「缺 token 失败」与「超时」谁先到并不确定（两者都不阻断）：
    // 只要求真出现提示时必须是这两种之一，不硬断言走哪条分支（真挂住需要黑洞网络，无法稳定构造）
    const note = (res.routeNotes || []).find((n) => String(n).includes('基本面快照'))
    if (note) assert.match(note, /基本面快照预热(失败|超时)/, '提示只能是失败或超时：' + note)
  } finally {
    if (prev === undefined) delete process.env.DSH_INVEST_PREHEAT_TIMEOUT_MS
    else process.env.DSH_INVEST_PREHEAT_TIMEOUT_MS = prev
  }
})

test('预热不碰持仓账本：海选（mode=选股）阶段提示词仍不注入任何持仓信息', async () => {
  stagePrompts.length = 0
  const res = await withPreheat(() => run({ mode: '选股', question: '做一次全市场海选，找新机会', roles: ['选股'] }))

  assert.equal(res.error, undefined, 'execute 不应返回 error：' + JSON.stringify(res && res.error))
  assert.ok(res.outputs.every((o) => o.ok === true), '阶段应全部成功')
  const stage = stagePrompts.find((p) => p.label.includes('选股'))
  assert.ok(stage, '应有选股阶段提示词')
  assert.match(stage.text, /【本轮为全市场海选·只看新标的】/, '海选声明应保留')
  assert.doesNotMatch(stage.text, /【当前持仓账本/, '预热不应把持仓账本带进海选')
  assert.doesNotMatch(stage.text, /【账本使用规则】/, '预热不应把账本使用规则带进海选')
})
