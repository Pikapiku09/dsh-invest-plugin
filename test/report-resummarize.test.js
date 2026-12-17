// 回退态报告手动二次总结：只读已归档阶段原文，成功才回写主报告，失败保留原文
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

import { apply } from '../packages/dsh-invest/lib/index.js'

const FALLBACK = [
  '# 投研流水线报告', '',
  '- 模式：选股',
  '- 时间：2026-12-17（周四）10:14:30',
  '- 问题：全市场海选全流程（四阶段严格串行）：',
  '① 选股：扫全市场，候选池 ≤8 只。',
  '② 消息：只做信息整理。',
  '- 模型：选股=provider/a@low ｜ 总判断=provider/b@high',
  '- ⚠️ 二次总结未生效，已回退各阶段原文：总判断：二次总结子代理失败（stopReason=error）', '',
  '## 选股分析师（provider/a@low ｜ 耗时 12.5s）', '',
  '## 候选股票列表', '', '| 代码 | 名称 |', '|---|---|', '| 603061.SH | 金海通 |', '',
  '## 市场重点消息获取师（provider/a@low ｜ 耗时 8.0s）', '', '消息正文。', '',
  '## 股票深度分析师（provider/b@high ｜ 耗时 20.0s）', '',
  '## 深度分析：金海通(603061.SH)', '### 1 蜡烛图形态', '深度正文。', '![](E:/ws/.dsh-invest/charts/603061_SH_candle.svg)', '',
  '## 总判断师（provider/b@high ｜ 耗时 10.0s）', '',
  '## 投资总判断', '总判断正文。', '',
  '---', '', '仅供参考，不构成投资建议。', '',
].join('\n')

const SUMMARY = [
  '## 一、一句话结论', '',
  '**观望，不追高，等回踩。**金海通只观察。', '',
  '## 二、观点速览', '', '| 标的/事项 | 立场或动作 | 目标价 | 止损价 | 一句话理由 |', '|---|---|---|---|---|',
  '| 金海通 | 观望 | 255.1 | 213 | 回踩买区再看 |', '',
  '<!--stock:603061.SH|金海通-->', '**优先级1｜金海通（603061.SH）｜观望**', '只等回踩 220–223.5。', '<!--/stock-->', '',
  '## 三、动作清单', '1. 不追高。', '',
  '## 四、解释与依据', '### 4.1 关键依据', '- 原文未给出退潮数据，仅按技术位等待。', '',
  '## 五、与上次结论的差异', '首次结论。', '', '## 六、待核实事项', '- 无。',
].join('\n')

function makeHarness(mode = 'ok') {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'invest-resummarize-'))
  const reportsDir = path.join(base, '.dsh-invest', 'reports')
  const rawDir = path.join(reportsDir, '_raw')
  fs.mkdirSync(rawDir, { recursive: true })
  process.env.DSH_INVEST_BASE_DIR = base
  process.env.DSH_INVEST_SKIP_REINDEX = '1'
  process.env.DSH_INVEST_WATCH_DAILY = '0'
  process.env.DSH_INVEST_SKIP_STOCK_NOTES = '1'
  process.env.DSH_INVEST_AUTO_CURATE = '0'

  const fakeFs = {
    resolve: async (p) => p,
    readText: async (p) => fs.readFileSync(p, 'utf8'),
    writeText: async (p, text) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text) },
  }
  const parentAgent = { session: { append() {} }, options: { provider: 'p', model: 'm' } }
  const registered = []
  const prompts = []
  const ctx = {
    get(name) {
      if (name === 'fs') return fakeFs
      if (name === 'sandboxPolicy') return { resolve: () => ({}) }
      if (name === 'agents') return { list: () => [parentAgent], create: async () => ({ agent: parentAgent, dispose: async () => {} }) }
      return undefined
    },
    subagents: {
      startActivation: async (spec) => {
        prompts.push(spec.prompt.map((b) => b.text).join('\n'))
        return {
          result: Promise.resolve(mode === 'ok'
            ? { stopReason: null, output: [{ type: 'text', text: SUMMARY }] }
            : { stopReason: 'error', diagnostic: 'QUOTA; HTTP status: 429' }),
          dispose: async () => {},
        }
      },
    },
    effect(fn) { fn() },
    webServer: { register: (route) => { registered.push(route); return () => {} } },
    tools: { register: () => () => {} },
    systemPrompt: { section: () => {} },
  }
  apply(ctx, {})
  const route = registered.find((item) => item.path === '/dsh-invest/api/report/resummarize')
  assert.ok(route, '手动二次总结路由未注册')

  async function call(body) {
    let status = 0
    let text = ''
    const req = {
      method: 'POST', url: route.path, socket: { remoteAddress: '127.0.0.1' }, headers: { host: 'localhost:3080' },
      [Symbol.asyncIterator]: async function* () { yield Buffer.from(JSON.stringify(body)) },
    }
    const res = {
      setHeader() {}, set statusCode(v) { status = v }, get statusCode() { return status },
      end(v) { text = v === undefined ? '' : String(v) },
    }
    await route.handler(req, res)
    return { status: status || 200, json: text ? JSON.parse(text) : null }
  }
  return {
    base, reportsDir, rawDir, call, prompts,
    cleanup: () => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }),
  }
}

test('回退态报告：手动二次总结后回写总结、保留元信息、归档阶段原文', async () => {
  const h = makeHarness('ok')
  try {
    const reportPath = path.join(h.reportsDir, '20261217_101430_test.md')
    fs.writeFileSync(reportPath, FALLBACK, 'utf8')
    const r = await h.call({ path: reportPath.replace(/\\/g, '/') })
    assert.equal(r.status, 200)
    assert.equal(r.json.ok, true)
    assert.equal(r.json.model, '继承宿主')
    assert.equal(h.prompts.length, 1)
    assert.match(h.prompts[0], /【总判断师 完整输出/)
    assert.match(h.prompts[0], /总判断正文/)
    assert.ok(!h.prompts[0].includes('二次总结子代理失败'), '提示词不把失败告警喂给模型')
    const newReport = fs.readFileSync(reportPath, 'utf8')
    assert.match(newReport, /^## 一、一句话结论/m)
    assert.match(newReport, /\*\*观望，不追高，等回踩。\*\*/)
    assert.doesNotMatch(newReport, /二次总结未生效/)
    assert.match(newReport, /- 模式：选股/)
    assert.match(newReport, /② 消息：只做信息整理。/)
    assert.match(newReport, /- 摘要重试：手动重试成功（继承宿主）/)
    assert.match(newReport, /> \*\*各分析师完整原文\*\*：归档于 `_raw\/20261217_101430_test\.md`/)
    // 技术详版附录来自深度阶段原文，且不把整篇阶段原文塞回主报告
    assert.match(newReport, /## 技术面详版/)
    assert.match(newReport, /## 深度分析：金海通\(603061\.SH\)\n### 1 蜡烛图形态/)
    assert.ok(!newReport.includes('消息正文。'))
    // 原阶段原文另存，供抽屉与后续回溯
    const rawPath = path.join(h.rawDir, '20261217_101430_test.md')
    const raw = fs.readFileSync(rawPath, 'utf8')
    assert.match(raw, /## 选股分析师（provider\/a@low ｜ 耗时 12\.5s）/)
    assert.match(raw, /## 市场重点消息获取师/)
    assert.match(raw, /## 投资总判断/)
    assert.match(raw, /仅供参考，不构成投资建议。/)
    // 再点一次：已有二次总结，拒绝重复执行
    const again = await h.call({ path: reportPath.replace(/\\/g, '/') })
    assert.equal(again.status, 409)
    assert.match(again.json.error, /已有二次总结/)
  } finally { h.cleanup() }
})

test('手动二次总结失败：返回 502，报告与原文归档均不被改动', async () => {
  const h = makeHarness('fail')
  try {
    const reportPath = path.join(h.reportsDir, '20261217_101430_fail.md')
    fs.writeFileSync(reportPath, FALLBACK, 'utf8')
    const before = fs.readFileSync(reportPath, 'utf8')
    const r = await h.call({ path: reportPath.replace(/\\/g, '/') })
    assert.equal(r.status, 502)
    assert.equal(r.json.ok, false)
    assert.match(r.json.error, /二次总结失败，原报告未改动/)
    assert.match(r.json.error, /QUOTA; HTTP status: 429/)
    assert.equal(fs.readFileSync(reportPath, 'utf8'), before)
    assert.equal(fs.existsSync(path.join(h.rawDir, '20261217_101430_fail.md')), false)
  } finally { h.cleanup() }
})

test('路径校验：拒绝目录穿越、非报告路径与 GET', async () => {
  const h = makeHarness('ok')
  try {
    const bad = await h.call({ path: '../secret.md' })
    assert.equal(bad.status, 400)
    const note = await h.call({ path: path.join(h.base, '.dsh-invest', 'store', 'stocks', '603061.md') })
    assert.equal(note.status, 400)
    assert.equal(h.prompts.length, 0)
  } finally { h.cleanup() }
})
