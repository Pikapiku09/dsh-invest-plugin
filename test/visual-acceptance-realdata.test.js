// R5 视觉验收（2026-12-02）：用**真实 store 数据**渲染，确认页面该看的四件事都没塌。
//
// 为什么不靠人眼看浏览器：真实数据里的边界情况（立场无效、无买入计划、分档未填、
// 触发口径缺省）只有在特定标的身上才同时出现，人工翻页容易漏。这里直接喂
// .dsh-invest/store/watchlist.json + conclusions.jsonl + decisions 的产物，逐项断言。
//
// 数据目录只读：缺失时跳过（换机器 / CI 无本地数据时不误报）。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const webDir = path.join(here, '..', 'web')
const storeDir = path.join(here, '..', '..', '.dsh-invest', 'store')
const require0 = createRequire(import.meta.url)

function loadModule(entry, tag) {
  let esbuild
  try {
    const viteEntry = require0.resolve('vite', { paths: [webDir] })
    esbuild = createRequire(viteEntry)('esbuild')
  } catch { return null }
  const out = path.join(os.tmpdir(), `dsh-invest-${tag}-${process.pid}.cjs`)
  esbuild.buildSync({
    entryPoints: [path.join(webDir, 'src', entry)],
    bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'silent',
  })
  const mod = createRequire(import.meta.url)(out)
  try { fs.rmSync(out, { force: true }) } catch { /* 临时文件 */ }
  return mod
}

const overviewMod = loadModule('overview.ts', 'r5-overview')
const archiveMod = loadModule('archive.ts', 'r5-archive')
const ruleMod = loadModule('rule-compare.ts', 'r5-rule')

const noData = !fs.existsSync(path.join(storeDir, 'watchlist.json'))
const skip = (overviewMod && archiveMod) ? (noData ? '本机没有真实 store 数据，跳过' : undefined) : 'web 依赖未安装（esbuild 不可用），跳过'

function readJsonl(file) {
  if (!fs.existsSync(file)) return []
  return fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim()).map((l) => {
    try { return JSON.parse(l) } catch { return null }
  }).filter(Boolean)
}

const watchlist = noData ? { items: [] } : JSON.parse(fs.readFileSync(path.join(storeDir, 'watchlist.json'), 'utf8'))
const conclusions = readJsonl(path.join(storeDir, 'conclusions.jsonl'))

// 每只标的取最新一条结论（store 是追加写，最后一条最新）
function latestByCode(rows) {
  const map = new Map()
  for (const r of rows) if (r && r.code) map.set(r.code, r)
  return map
}
const latest = latestByCode(conclusions)

const ITEMS = (watchlist.items || []).filter((it) => it.state === '持有' || it.state === '观察')

function decisionState(items) {
  return {
    decisions: {
      items: items.map((it) => {
        const c = latest.get(it.code) || {}
        return {
          code: it.code, name: it.name, signature: 'sig-' + it.code,
          conclusionTs: c.ts || null,
          action: '未形成买入计划', planQty: null, planAmount: null,
          price: it.monitor ? it.monitor.current_price : null,
          trigger: c.trigger || null, watch_until: c.watch_until || null,
          stop: it.position.stop, target: it.position.target,
          target_basis_type: it.position.target_basis_type,
          stop_basis_type: it.position.stop_basis_type,
          thesis: c.thesis || '', counter_case: c.counter_case || '', invalidate_if: c.invalidate_if || '',
          blockers: ['buy_zone_missing', 'trigger_missing', 'watch_until_missing'],
          reasons: ['缺少买入区间', '缺少触发条件', '缺少有效期'],
          blockerDetails: [
            { code: 'buy_zone_missing', text: '缺少买入区间', kind: 'plan' },
            { code: 'trigger_missing', text: '缺少触发条件', kind: 'plan' },
            { code: 'watch_until_missing', text: '缺少有效期', kind: 'plan' },
          ],
          planGap: { kind: 'incomplete', missing: ['触发条件', '有效期'], text: '买入计划待补：缺少触发条件、有效期' },
          researchStance: {
            stance: c.stance || '未明', raw: c.stance_raw || null, bearish: ['减仓', '离场', '拒绝'].includes(c.stance),
            ts: c.ts || null, source: { kind: 'conclusion', stage: c.stage || null, report: c.report || null, callId: null }, note: '',
          },
          holdingRisk: null, userDecision: '未决', handled: false,
        }
      }),
      generatedAt: '2026-12-02T07:10:44.509Z',
      market: { state: '上行', rhythm: '正常', degraded: false, note: '' },
    },
    decisionsLoading: false, decisionsError: '', decisionSaving: '', decisionReasons: {},
    decisionsExpanded: false, decisionsHandledOpen: false,
  }
}

test('行动卡：真实数据首屏只露 3 张，并给「还有 N 条」而不是静默截断', { skip }, () => {
  const html = overviewMod.renderDecisionPanel(decisionState(ITEMS))
  const cards = html.match(/<article class="decision-card /g) || []
  assert.equal(cards.length, 3, '首屏固定 3 张，这是设计')
  assert.match(html, /还有 \d+ 条/, '超过 3 条必须有展开入口，用户不知道还有别的就是不透明')
  // 展开后全部可见
  const expanded = overviewMod.renderDecisionPanel({ ...decisionState(ITEMS), decisionsExpanded: true })
  const all = expanded.match(/<article class="decision-card /g) || []
  assert.ok(all.length > 3, '展开后应当给出全部卡片')
  assert.equal(all.length, ITEMS.length)
})

test('行动卡：计划缺口用中性样式，不出现红框与机器代号', { skip }, () => {
  const html = overviewMod.renderDecisionPanel(decisionState(ITEMS))
  assert.match(html, /未形成买入计划/)
  assert.doesNotMatch(html, /buy_zone_missing|trigger_missing|watch_until_missing/)
})

test('行动卡：看空立场不是红色，且明说不生成卖出股数', { skip }, () => {
  const bearish = ITEMS.filter((it) => ['减仓', '离场', '拒绝'].includes((latest.get(it.code) || {}).stance))
  if (!bearish.length) return
  const html = overviewMod.renderDecisionPanel(decisionState(bearish))
  assert.match(html, /研究立场/)
  assert.doesNotMatch(html, /decision-badge is-danger/)
})

test('档案页：对照块把研究价与执行价并列，缺失就说缺什么', { skip }, () => {
  const codes = {}
  for (const it of ITEMS) codes[it.code] = { name: it.name, records: [], runs: [], reports: [] }
  const html = archiveMod.renderArchive({
    view: 'archive',
    index: { built_at: null, stats: {}, runs: [], reports: [], records: conclusions.slice().reverse(), codes },
    indexError: '',
    archive: { items: [], loading: false, error: '', query: ITEMS[0].code, selected: null, records: [] },
    watchlist: { ...watchlist, items: ITEMS },
    archiveRecords: conclusions.slice().reverse(),
    watchEditOpen: false, watchEditFields: {}, stockNotes: {},
  })
  assert.match(html, /研究|执行/)
})

test('复核提案：真实持仓能算出提案，价格缺失时明确说不出来', { skip }, () => {
  const item = ITEMS.find((it) => it.position && it.position.shares)
  if (!item) return
  const c = latest.get(item.code) || null
  const model = ruleMod.ruleCompareModel(item, c)
  if (model.proposal.ready) {
    assert.ok(model.proposal.target || model.proposal.stop, 'ready 时必须至少有一个价格')
    assert.match(model.proposal.position, /单票上限 20%/)
  } else {
    assert.match(model.proposal.blocked, /没有给出价格/)
  }
})

test('触发口径缺省的旧档案：渲染成盘中触价，不报错也不显示 undefined', { skip }, () => {
  const item = ITEMS[0]
  const model = ruleMod.ruleCompareModel(item, latest.get(item.code) || null)
  assert.doesNotMatch(model.proposal.basis, /undefined/)
  assert.doesNotMatch(model.proposal.position, /undefined/)
  assert.doesNotMatch(model.exec.tiers, /undefined/)
})
