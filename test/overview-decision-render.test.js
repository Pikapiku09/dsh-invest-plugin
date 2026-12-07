// 今日行动卡分层渲染：红框只给真风险阻断、计划缺口用中性文案、已处理不进主视图。
// 与 holdings-view.test.js 同一套路：esbuild 把 overview.ts 打成 CJS，在 node 里直接调渲染函数。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const webDir = path.join(here, '..', 'web')
const require0 = createRequire(import.meta.url)

function loadModule(entry = 'overview.ts', tag = 'overview') {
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
  try { fs.rmSync(out, { force: true }) } catch { /* 临时文件，删不掉不影响 */ }
  return mod
}

const overviewMod = loadModule()
const renderDecisionPanel = overviewMod ? overviewMod.renderDecisionPanel : null
const skip = renderDecisionPanel ? undefined : 'web 依赖未安装（esbuild 不可用），跳过前端渲染测试'
const componentsMod = loadModule('components.ts', 'components')
const stanceBadge = componentsMod ? componentsMod.stanceBadge : null
const skipBadge = stanceBadge ? undefined : 'web 依赖未安装（esbuild 不可用），跳过前端渲染测试'

function makeState(items, over = {}) {
  return {
    decisions: { items, generatedAt: '2026-12-02T07:10:44.509Z', market: null },
    decisionsLoading: false,
    decisionsError: '',
    decisionSaving: '',
    decisionReasons: {},
    decisionsExpanded: false,
    decisionsHandledOpen: false,
    ...over,
  }
}

const base = {
  code: '002815.SZ', name: '崇达技术', signature: 'sig-gap', conclusionTs: '2026-12-02T06:52:36.366Z',
  action: '未形成买入计划', planQty: null, planAmount: null, price: 18.81,
  trigger: null, watch_until: null, stop: 17.4, target: 21.5,
  thesis: '研究逻辑', counter_case: '若跌破 17.4 则失效', invalidate_if: '收盘跌破 17.40→清仓',
  blockers: ['buy_zone_missing', 'trigger_missing', 'watch_until_missing'],
  reasons: ['缺少买入区间', '缺少触发条件', '缺少有效期'],
  blockerDetails: [
    { code: 'buy_zone_missing', text: '缺少买入区间', kind: 'plan' },
    { code: 'trigger_missing', text: '缺少触发条件', kind: 'plan' },
    { code: 'watch_until_missing', text: '缺少有效期', kind: 'plan' },
  ],
  planGap: { kind: 'incomplete', missing: ['触发条件', '有效期'], text: '买入计划待补：缺少触发条件、有效期' },
  researchStance: {
    stance: '持有', raw: null, bearish: false, ts: '2026-12-02T06:52:36.366Z',
    source: { kind: 'conclusion', stage: '总判断师', report: null, callId: null }, note: '',
  },
  holdingRisk: null,
  handled: false,
  userDecision: null, userDecisionAt: null, userDecisionReason: '',
}

test('未形成买入计划：中性说明、不用红框、不露出机器代号', { skip }, () => {
  const html = renderDecisionPanel(makeState([base]))
  assert.match(html, /未形成买入计划/)
  assert.match(html, /买入计划待补/)
  assert.match(html, /decision-plan-gap/)
  assert.doesNotMatch(html, /decision-blockers/)
  assert.doesNotMatch(html, /buy_zone_missing/)
  assert.doesNotMatch(html, /trigger_missing/)
  assert.doesNotMatch(html, /watch_until_missing/)
  // 接受不可点，并给出原因
  assert.match(html, /data-decision="接受"[^>]*disabled/)
  assert.match(html, /买入计划|触发条件/)
})

test('真风险阻断才用红框，并渲染中文字句；看空立场用琥珀警示且不生成卖出股数', { skip }, () => {
  const risk = {
    ...base, code: '600519.SH', name: '贵州茅台', signature: 'sig-risk', action: '禁止执行',
    blockers: ['cash_insufficient'], reasons: ['可用资金不足'], planGap: { kind: null, missing: [], text: '' },
    blockerDetails: [{ code: 'cash_insufficient', text: '可用资金不足', kind: 'risk' }],
    researchStance: {
      stance: '减持', raw: '减仓/回避', bearish: true, ts: '2026-12-02T06:52:36.366Z',
      source: { kind: 'conclusion', stage: '股票深度分析师', report: null, callId: null },
      note: '研究立场「减仓」：不新增仓位；这是带时间的研究观点，不是当日卖出指令，也不生成卖出股数',
    },
    holdingRisk: null,
  }
  const html = renderDecisionPanel(makeState([risk]))
  assert.match(html, /decision-blockers/)
  assert.match(html, /可用资金不足/)
  assert.match(html, /decision-research-bearish/)
  assert.match(html, /不生成卖出股数/)
  assert.match(html, /立场无效：减仓\/回避/)
})

test('持仓风险：明示档案执行规则，执行价与研究价并列，冲突只提示', { skip }, () => {
  const holding = {
    ...base, action: '等待触发', planGap: { kind: null, missing: [], text: '' }, blockerDetails: [], blockers: [], reasons: [],
    researchStance: { ...base.researchStance, stance: '持有' },
    holdingRisk: {
      rule: '档案执行规则',
      exec: { stop: 14.19, target: 17.06, stop_basis: '成本线下', target_basis: 'MA20', trim_line: null, trailing_stop: null, shares: 1500 },
      research: { stop: 17.4, target: 21.5 },
      conflict: { stop: true, target: true },
      todaySignal: { kind: 'target', at: '2026-12-02T07:10:44.509Z' },
      active: true,
    },
  }
  const html = renderDecisionPanel(makeState([holding]))
  assert.match(html, /使用档案执行规则/)
  assert.match(html, /执行价/)
  assert.match(html, /研究价/)
  assert.match(html, /执行以档案为准/)
  assert.match(html, /不生成卖出股数/)
})

test('已处理移出主视图；超过 3 条有「还有 N 条」，展开状态由调用方控制', { skip }, () => {
  const active = [0, 1, 2, 3].map((i) => ({
    ...base, code: '00000' + i + '.SZ', name: '标的' + i, signature: 'sig-' + i,
    action: '等待触发', planGap: { kind: null, missing: [], text: '' }, blockerDetails: [], blockers: [], reasons: [],
  }))
  const handled = {
    ...base, code: '510500.SH', name: '中证500ETF南方', signature: 'sig-old', action: '禁止执行',
    planGap: { kind: null, missing: [], text: '' }, blockerDetails: [], blockers: [], reasons: [],
    userDecision: '放弃', userDecisionAt: '2026-12-02T06:11:50.000Z', userDecisionReason: '位置太高', handled: true,
  }
  const collapsed = renderDecisionPanel(makeState([...active, handled]))
  assert.match(collapsed, /还有 1 条/)
  assert.match(collapsed, /已处理（1）/)
  // 收起时只留入口，不占主视图；展开后才列名称/意向/理由/时间
  assert.doesNotMatch(collapsed, /中证500ETF南方/)
  assert.doesNotMatch(collapsed, /位置太高/)
  const handledOpen = renderDecisionPanel(makeState([...active, handled], { decisionsHandledOpen: true }))
  assert.match(handledOpen, /中证500ETF南方/)
  assert.match(handledOpen, /放弃/)
  assert.match(handledOpen, /位置太高/)
  const expanded = renderDecisionPanel(makeState([...active, handled], { decisionsExpanded: true, decisionsHandledOpen: true }))
  assert.doesNotMatch(expanded, /还有 1 条/)
  assert.match(expanded, /收起/)
})

test('卡片里的动态文本全部转义', { skip }, () => {
  const item = { ...base, name: '<img src=x onerror=alert(1)>', thesis: '<script>alert(1)</script>' }
  const html = renderDecisionPanel(makeState([item]))
  assert.doesNotMatch(html, /<img src=x/)
  assert.doesNotMatch(html, /<script>alert/)
  assert.match(html, /&lt;img src=x/)
  assert.match(html, /&lt;script&gt;/)
})

test('页头立场徽标：未明 + stance_raw 显示「立场无效：原文」，正常立场保持原配色', { skip: skipBadge }, () => {
  const invalid = stanceBadge('未明', '持有/部分减仓')
  assert.match(invalid, /立场无效：持有\/部分减仓/)
  assert.match(invalid, /stance-neutral/)
  assert.doesNotMatch(invalid, />未明</)
  const reduce = stanceBadge('减仓')
  assert.match(reduce, /stance-reduce/)
  assert.match(reduce, /减仓/)
})

test('人工处理：延后复核显示为「暂不处理」，请求值仍是延后复核', { skip }, () => {
  const item = { ...base, userDecision: '延后复核', userDecisionAt: '2026-12-02T06:05:07.000Z', userDecisionReason: '等回踩' }
  const html = renderDecisionPanel(makeState([item]))
  assert.match(html, /暂不处理/)
  // 可见文案不再出现「延后复核」，但提交值仍是存储用的「延后复核」
  assert.ok(!html.includes('>延后复核<'))
  assert.match(html, /data-decision="延后复核"/)
  assert.match(html, /暂不处理只记录意向，不保存复核日期，也不会到期提醒/)
})
