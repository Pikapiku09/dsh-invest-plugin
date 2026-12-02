// 崇达技术回放：用报告里两条真实【结论结构化】原文，走真实流水线（persistConclusions → 档案同步）
// 只读写临时副本；真实数据目录只做读取源。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const REPO = 'E:/Dsh_WorkSapce/Dify_Agents/dsh-invest-plugin'
const LIVE = 'E:/Dsh_WorkSapce/Dify_Agents/.dsh-invest'
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'replay-zh-'))
fs.cpSync(path.join(LIVE, 'store'), path.join(base, '.dsh-invest', 'store'), { recursive: true })
for (const f of ['持仓.json']) { try { fs.cpSync(path.join(LIVE, f), path.join(base, '.dsh-invest', f)) } catch { /* ignore */ } }
process.env.DSH_INVEST_BASE_DIR = base
process.env.DSH_INVEST_SKIP_REINDEX = '1'
process.env.DSH_INVEST_WATCH_DAILY = '0'
process.env.DSH_INVEST_SKIP_STOCK_NOTES = '1'
process.env.DSH_INVEST_AUTO_CURATE = '0'

const DEEP = '【结论结构化】{"code":"002815.SZ","stance":"减仓","confidence":0.62,"target":21.50,"stop":17.40,"target_basis":"10-21/10-22密集区上沿21.50，第一压力20.00/涨停20.24","stop_basis":"MA5=17.40（今日收盘口径），次防11-27收盘16.79与跳空缺口15.58-16.59","buy_low":null,"buy_high":null,"thesis":"MA60转支撑+5日主力净流入8.6亿+MACD上穿0轴，趋势升级；但20%换手长上影+九转5+泛电子超配，先兑现部分","invalidate_if":"收盘站稳18.40且主力当日净流入凑满连续2日→减仓改持有；收盘跌破17.40→清仓","counter_case":"若尾盘主力净流入转正并收在19.50以上，则20.00上影属换手洗盘，我减仓过早、错失21.5一段","watch_until":"2026-12-09","trigger":null}'
const FINAL = '**【结论结构化】** {"code":"002815.SZ","stance":"持有/部分减仓","confidence":0.62,"target":21.50,"stop":17.40,"add":"拒绝（单票22.34%+泛电子49.86%+乖离20.5%）","invalidate_if":"收盘站稳18.40且主力连续2日净流入→减仓改持有；收盘跌破17.40→清仓；破16.79→波段结束","watch_until":"2026-12-09"}'

const onlyInvalid = process.argv[2] === 'none'
const stageOutputs = onlyInvalid ? [FINAL] : [DEEP, FINAL]
let tool = null
const fakeFs = {
  resolve: async (p) => p,
  readText: async (p) => fs.readFileSync(p, 'utf8'),
  writeText: async (p, t) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, t) },
}
const parent = { session: { append() {} }, options: { provider: 'p', model: 'm' } }
const { apply } = await import('file://' + REPO + '/packages/dsh-invest/lib/index.js')
apply({
  get(n) {
    if (n === 'fs') return fakeFs
    if (n === 'sandboxPolicy') return { resolve: () => ({}) }
    if (n === 'subagents') return { start: () => ({ result: Promise.resolve({ stopReason: 'stop', output: [{ type: 'text', text: stageOutputs.shift() || '（无内容）' }] }) }) }
    if (n === 'agents') return { roots: () => [parent], create: async () => ({ agent: parent, dispose: async () => {} }) }
    if (n === 'llm') return { listProviders: () => [], listModels: async () => [], resolveCallConfig: async () => ({}) }
    return undefined
  },
  effect(fn) { fn() },
  webServer: { register: () => () => {} },
  tools: { register: (t) => { tool = t; return () => {} } },
  systemPrompt: { section: () => {} },
}, {})

const wlPath = path.join(base, '.dsh-invest', 'store', 'watchlist.json')
const conclPath = path.join(base, '.dsh-invest', 'store', 'conclusions.jsonl')
const readItem = () => JSON.parse(fs.readFileSync(wlPath, 'utf8')).items.find((x) => x.code === '002815.SZ')
const before = readItem()
const beforeConcl = fs.existsSync(conclPath) ? fs.readFileSync(conclPath, 'utf8').trim().split('\n').length : 0

const r = await tool.execute({ mode: '个股', question: '对 002815.SZ 做快速诊断', roles: onlyInvalid ? ['总判断'] : ['深度', '总判断'] }, { callId: 'replay_zhuhai', agent: parent, signal: new AbortController().signal })
const after = readItem()
const lines = fs.readFileSync(conclPath, 'utf8').trim().split('\n').filter(Boolean)
const last = JSON.parse(lines[lines.length - 1])

console.log('run error:', r.error || '(none)')
const d = r.conclusionsPersist || {}
console.log('diag written/failed/syncError:', d.written, d.failed, JSON.stringify(d.syncError))
console.log('diag issues:', JSON.stringify(d.issues, null, 1))
console.log('diag syncOutcomes:', JSON.stringify(d.syncOutcomes, null, 1))
console.log('conclusion lines: before=' + beforeConcl + ' after=' + lines.length)
console.log('new line:', JSON.stringify({ code: last.code, stance: last.stance, stance_raw: last.stance_raw, stance_composite: last.stance_composite, action_note: last.action_note, stance_conflict: last.stance_conflict, stage: last.stage, watch_until: last.watch_until, target: last.target, stop: last.stop }, null, 1))
console.log('position before:', JSON.stringify({ target: before.position.target, stop: before.position.stop, shares: before.position.shares, cost: before.position.cost }))
console.log('position after :', JSON.stringify({ target: after.position.target, stop: after.position.stop, shares: after.position.shares, cost: after.position.cost }))
console.log('last_conclusion_ts before/after:', before.watch.last_conclusion_ts, '/', after.watch.last_conclusion_ts)
console.log('invalidate_if before/after:', JSON.stringify(before.watch.invalidate_if), '/', JSON.stringify(after.watch.invalidate_if))
console.log('last_sync:', JSON.stringify(after.watch.last_sync, null, 1))
console.log('base=' + base)
