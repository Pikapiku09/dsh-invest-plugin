import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const REPO = 'E:/Dsh_WorkSapce/Dify_Agents/dsh-invest-plugin'
const LIVE = 'E:/Dsh_WorkSapce/Dify_Agents/.dsh-invest'
const patch = process.argv[2] === '1'
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-dec-'))
fs.cpSync(path.join(LIVE, 'store'), path.join(base, '.dsh-invest', 'store'), { recursive: true })
for (const f of ['持仓.json', 'recommendations.json', '波段池_持仓.md']) {
  try { fs.cpSync(path.join(LIVE, f), path.join(base, '.dsh-invest', f)) } catch { /* 缺就缺，如实暴露 */ }
}
if (patch) {
  const f = path.join(base, '.dsh-invest', 'store', 'watchlist.json')
  const doc = JSON.parse(fs.readFileSync(f, 'utf8'))
  for (const it of doc.items || []) { if (it.monitor) it.monitor.refreshed_at = new Date().toISOString() }
  fs.writeFileSync(f, JSON.stringify(doc, null, 2))
}
process.env.DSH_INVEST_BASE_DIR = base
process.env.DSH_INVEST_SKIP_REINDEX = '1'
process.env.DSH_INVEST_WATCH_DAILY = '0'
process.env.DSH_INVEST_SKIP_STOCK_NOTES = '1'
process.env.DSH_INVEST_AUTO_CURATE = '0'

const registered = []
const stageOutputs = []
const fakeFs = {
  resolve: async (p) => p,
  readText: async (p) => fs.readFileSync(p, 'utf8'),
  writeText: async (p, t) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, t) },
}
const { apply } = await import('file://' + REPO + '/packages/dsh-invest/lib/index.js')
apply({
  get(n) {
    if (n === 'fs') return fakeFs
    if (n === 'sandboxPolicy') return { resolve: () => ({}) }
    if (n === 'subagents') return { start: () => ({ result: Promise.resolve({ stopReason: 'stop', output: [{ type: 'text', text: stageOutputs.shift() || '（无内容）' }] }) }) }
    if (n === 'agents') return { roots: () => [], create: async () => { throw new Error('unused') } }
    if (n === 'llm') return { listProviders: () => [], listModels: async () => [], resolveCallConfig: async () => ({}) }
    return undefined
  },
  effect(fn) { fn() },
  webServer: { register: (r) => { registered.push(r); return () => {} } },
  tools: { register: () => () => {} },
  systemPrompt: { section: () => {} },
}, {})

async function call(method, url) {
  const route = registered.find((r) => r.path === url.split('?')[0])
  const req = { method, url, socket: { remoteAddress: '127.0.0.1' }, headers: { host: 'localhost:3080' }, async *[Symbol.asyncIterator]() {} }
  let status = 0
  let text = ''
  const res = { setHeader() {}, set statusCode(v) { status = v }, get statusCode() { return status }, end(v) { text = v === undefined ? '' : String(v) } }
  await route.handler(req, res)
  return { status: status || 200, json: text ? JSON.parse(text) : null }
}

const r = await call('GET', '/dsh-invest/api/decisions')
if (r.status !== 200) { console.log('HTTP', r.status, JSON.stringify(r.json).slice(0, 300)); process.exit(1) }
const doc = r.json
const counts = {}
for (const it of doc.items) counts[it.action] = (counts[it.action] || 0) + 1
console.log('patchSnapshot=' + patch, 'items=' + doc.items.length, JSON.stringify(counts))
console.log('account', JSON.stringify(doc.account))
const reasons = {}
for (const it of doc.items) for (const b of it.blockers || []) reasons[b] = (reasons[b] || 0) + 1
console.log('blockers', JSON.stringify(reasons))
for (const it of doc.items) {
  console.log([it.code, it.name, it.action, 'gap=' + (it.planGap ? it.planGap.kind : '-'), 'stance=' + (it.researchStance ? it.researchStance.stance : '-'), it.researchStance && it.researchStance.bearish ? 'BEARISH' : '', 'handled=' + it.handled].join(' | '))
}
const focusCodes = ['510500.SH', '600118.SH', '159813.SZ', '002815.SZ']
for (const it of doc.items.filter((x) => focusCodes.includes(x.code))) {
  console.log('FOCUS', it.code, it.name, 'action=' + it.action, 'gap=' + JSON.stringify(it.planGap))
  console.log('  planGapText', it.planGap ? it.planGap.text : '-')
  console.log('  stance', JSON.stringify(it.researchStance && { s: it.researchStance.stance, raw: it.researchStance.raw, ts: it.researchStance.ts, stage: it.researchStance.source.stage, bearish: it.researchStance.bearish }))
  console.log('  blockerDetails', (it.blockerDetails || []).map((b) => b.kind + ':' + b.text).join(' / '))
  console.log('  holdingRisk', JSON.stringify(it.holdingRisk))
  console.log('  handled', it.handled, 'userDecision', it.userDecision, JSON.stringify(it.userDecisionReason))
}
fs.writeFileSync(path.join(os.tmpdir(), 'replay-dec-out-' + (patch ? 1 : 0) + '.json'), JSON.stringify(doc, null, 1))
console.log('base=' + base)
