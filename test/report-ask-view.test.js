// 报告级追问（多标的报告的「追问」入口，v0.90.1）
//
// 多标的报告（海选、深度对比、组合复盘）点「追问」不再只跳第一只的知识库，而是打开报告、
// 就整份报告提问。入口分流是纯函数，问答区是纯渲染，两者都在 ask.ts 里，这里直接调。
//
// 前端是 TS + Vite：用 esbuild 把 ask.ts 打成 CJS 在 node 里跑（esbuild 借道 vite 的依赖解析）；
// web 依赖没装时整组跳过，不让纯后端环境因为这个可选的 UI 测试变红。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(here, '..')
const webDir = path.join(root, 'web')
const require0 = createRequire(import.meta.url)

function loadAskModule() {
  let esbuild
  try {
    const viteEntry = require0.resolve('vite', { paths: [webDir] })
    esbuild = createRequire(viteEntry)('esbuild')
  } catch { return null }
  const out = path.join(os.tmpdir(), `dsh-invest-report-ask-${process.pid}.cjs`)
  esbuild.buildSync({
    entryPoints: [path.join(webDir, 'src', 'ask.ts')],
    bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'silent',
  })
  const mod = createRequire(import.meta.url)(out)
  try { fs.rmSync(out, { force: true }) } catch { /* 临时文件，删不掉也不影响 */ }
  return mod
}

const REPORT_PATH = 'E:/ws/.dsh-invest/reports/20261214_135152_5qrr_全市场海选全流程.md'

function makeState(overrides = {}) {
  return {
    reportAskPath: REPORT_PATH,
    reportAskCodes: ['001219.SZ', '003032.SZ', '603166.SH'],
    reportAskDraft: '', reportAskLoading: false, reportAskError: '',
    askSuggestions: ['这份报告的核心结论和主要依据是什么？'],
    askThreads: {},
    askStocks: [
      { code: '001219.SZ', name: '青岛食品', count: 1 },
      { code: '003032.SZ', name: '传智教育', count: 1 },
    ],
    index: { codes: { '603166.SH': { name: '福达股份' } } },
    ...overrides,
  }
}

const ask = loadAskModule()
const skip = ask ? undefined : 'web 依赖未安装（esbuild 不可用），跳过前端渲染测试'

test('追问入口分流：恰好 1 只进知识库；多只 / 无标的进整份报告；显式代码优先', { skip }, () => {
  assert.deepEqual(ask.askEntryForReport(['001219.SZ']), { kind: 'stock', code: '001219.SZ' })
  assert.deepEqual(ask.askEntryForReport(['001219.SZ', '003032.SZ', '603166.SH']), { kind: 'report' })
  assert.deepEqual(ask.askEntryForReport([]), { kind: 'report' })
  assert.deepEqual(ask.askEntryForReport(['001219.SZ', '003032.SZ'], '003032.SZ'), { kind: 'stock', code: '003032.SZ' })
})

test('报告级线程键：按报告路径分组，不与个股线程串台', { skip }, () => {
  assert.equal(ask.reportThreadKey(REPORT_PATH), 'report:' + REPORT_PATH)
  assert.notEqual(ask.reportThreadKey(REPORT_PATH), ask.stockThreadKey('001219.SZ'))
})

test('报告级追问区：列出报告涉及的每只标的，名称取不到时退回代码', { skip }, () => {
  const html = ask.reportAskHtml(makeState())
  const chips = html.match(/data-action="report-ask-open-stock" data-code="[^"]+"/g) || []
  assert.equal(chips.length, 3, '三只标的各一个入口')
  assert.ok(html.includes('>青岛食品</button>') && html.includes('>传智教育</button>') && html.includes('>福达股份</button>'))
  const noName = ask.reportAskHtml(makeState({ reportAskCodes: ['600519.SH'] }))
  assert.ok(noName.includes('>600519.SH</button>'), '索引里没有名称时显示代码')
})

test('报告级追问区：空线程给说明与预设提问；已有线程按问答气泡渲染', { skip }, () => {
  const empty = ask.reportAskHtml(makeState())
  assert.ok(empty.includes('ask-hint'), '没有问答时要有说明')
  assert.ok(empty.includes('data-action="report-ask-preset"'), '预设提问可点')
  const withThread = ask.reportAskHtml(makeState({
    askThreads: {
      [ask.reportThreadKey(REPORT_PATH)]: [
        { role: 'user', text: '这三只哪只先动手？', ts: 1 },
        { role: 'assistant', text: '**先看青岛食品**', ts: 2 },
      ],
    },
  }))
  assert.ok(!withThread.includes('ask-hint'))
  assert.ok(withThread.includes('这三只哪只先动手？'))
  assert.ok(withThread.includes('ask-markdown'), '回答按 Markdown 渲染')
  assert.ok(withThread.includes('<strong>先看青岛食品</strong>'))
})

test('报告级追问区：提问中禁用发送并显示进度；失败时显示原因且不锁死', { skip }, () => {
  const loading = ask.reportAskHtml(makeState({ reportAskLoading: true }))
  assert.match(loading, /data-action="report-ask-send"[^>]*disabled/, '提问中不能重复发送')
  assert.ok(loading.includes('思考中'))
  const failed = ask.reportAskHtml(makeState({ reportAskError: '追问失败：模型超时' }))
  assert.ok(failed.includes('inline-warning') && failed.includes('追问失败：模型超时'))
  assert.doesNotMatch(failed, /data-action="report-ask-send"[^>]*disabled/, '失败后要能重试')
})
