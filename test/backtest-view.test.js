// 判断质量页（v0.97.0）：先给命中率与样本门槛，审计 / 明细 / 执行验证按需展开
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

function loadRenderBacktest() {
  let esbuild
  try {
    const viteEntry = require0.resolve('vite', { paths: [webDir] })
    esbuild = createRequire(viteEntry)('esbuild')
  } catch { return null }
  const out = path.join(os.tmpdir(), `dsh-invest-backtest-view-${process.pid}.cjs`)
  esbuild.buildSync({
    entryPoints: [path.join(webDir, 'src', 'backtest.ts')],
    bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'silent',
  })
  const mod = createRequire(import.meta.url)(out)
  try { fs.rmSync(out, { force: true }) } catch { /* 临时文件，删不掉也不影响 */ }
  return mod.renderBacktest
}
const renderBacktest = loadRenderBacktest()
const skip = renderBacktest ? false : 'web 依赖未安装，跳过判断质量页渲染测试'

const NOW = '2026-12-16T01:00:00.000Z'
function summary(over = {}) {
  return {
    samples: 48, hits5: 41, rate5: 48.8, hits20: 26, rate20: 53.8, avgRet5: 0.82, avgRet20: 1.7, avgEx5: 0.35, avgEx20: 0.9,
    rate5CI: { low: 34, high: 64 }, rate20CI: { low: 35, high: 72 }, dirSamples: 41, winRate: 48.8,
    avgWin: 3.42, avgLoss: 2.78, plRatio: 1.23, expectancy: 0.24, ...over,
  }
}
function makeData(over = {}) {
  return {
    generatedAt: NOW, total: 48, matched: 41, overall: summary(),
    byStage: [
      { name: '选股', ...summary({ samples: 10, hits5: 10, rate5: 60, hits20: 6, rate20: 50, plRatio: 1.46, avgEx5: 0.82 }) },
      { name: '深度', ...summary({ samples: 32, hits5: 25, rate5: 48, hits20: 17, rate20: 52.9, plRatio: 1.12, avgEx5: 0.21 }) },
    ],
    byRegime: [{ name: '上行', ...summary({ samples: 19, hits5: 17, rate5: 58.8, plRatio: 1.34 }) }],
    byStance: [{ name: '买入', ...summary() }],
    byMonth: [{ name: '2026-11', ...summary() }],
    byInstance: [{ name: '本机研究台', ...summary() }],
    byConfidence: [{ name: '< 0.65', ...summary({ samples: 14, hits5: 11, rate5: 45.5 }) }],
    confidenceCoverage: 35, adjCoverage: 28, adjUniverse: 30,
    localInstance: { id: 'a1b2c3d4e5f6', name: '本机研究台' },
    warnings: ['有 4 条结论尚无对应日线，未计入可回测样本'],
    rows: [{ ts: NOW, code: '600519.SH', stance: '买入', stage: '总判断', mode: '个股体检', base: 1450, target: null, ret5: 1.2, ret20: 2.1, ex5: 0.8, ex20: 1.1, hit5: true, hit20: true, thesis: '测试', runId: 'run-1', source: 'structured' }],
    lastTradeDate: '2026-12-15', ...over,
  }
}
const AUDIT = {
  generatedAt: NOW,
  runs: { total: 125, withConclusions: 118, without: 7, failed: 3, recovered: 4, realTotal: 121, realWith: 118, realCoverage: 97.5, recentReal: 40, recentWith: 39, recentCoverage: 97.5, recentWindowDays: 30 },
  conclusions: { total: 186, distinctCodes: 62, orphans: 1, withConfidence: 124 },
  byMode: [{ mode: '个股体检', runs: 45, withConclusions: 44, conclusions: 67, failed: 1 }],
  missing: [{ ts: NOW, mode: '深度分析', question: '对 300750.SZ 做深度体检', reason: '运行失败：模型超时' }],
  dateDist: [], reports: { total: 140, parseable: 132 },
  execution: { available: true, positions: 4, matched: 3, notExecuted: [{ code: '300750.SZ', stance: '减仓', ts: NOW, kind: '仍持有' }], note: '只提示差异' },
  lineage: { source: '结构化行追加写入', window: '5 / 20 个交易日', note: '不足 30 条仅作记录' },
}
function makeState(over = {}) {
  return {
    backtest: makeData(), backtestLoading: false, backtestError: '', audit: AUDIT, auditLoading: false, auditError: '',
    strategyTrials: { ok: true, path: '', rules: null, summary: { total: 3, long_trials: { n: 3, open: 1, closed: 2, pnl_total: 120, wins: 1 }, skipped: {} }, trials: [] },
    strategyTrialsLoading: false, strategyTrialsError: '', opportunity: null, opportunityLoading: false, opportunityError: '',
    backfillRunning: false, importRunning: false, qualityDim: 'stage', ...over,
  }
}

test('首屏先给四张指标卡，带单位的命中率/期望不再被格式化成破折号', { skip }, () => {
  const html = renderBacktest(makeState())
  assert.match(html, /5 日命中率<\/span>.*?<strong class="stat-value">48\.8%<\/strong>/s)
  assert.match(html, /<strong class="stat-value">1\.23<\/strong>/)
  assert.match(html, /单笔期望<\/span>.*?<strong class="stat-value">\+0\.24%<\/strong>/s)
  assert.match(html, /<strong class="stat-value">41<\/strong><div class="stat-hint">共 48 条结论有日线覆盖<\/div>/)
  assert.match(html, /41 条样本 · 95% 区间 34–64%/)
  assert.doesNotMatch(html, /<strong class="stat-value">—<\/strong>/, '有完整样本时指标卡不得显示破折号')
})

test('样本不足 30 条：门槛同时出现在顶部徽标、命中率卡与小样本行上', { skip }, () => {
  const thin = summary({ samples: 18, hits5: 12, rate5: 58.3, rate5CI: { low: 32, high: 80 } })
  const html = renderBacktest(makeState({ backtest: makeData({ total: 18, matched: 12, overall: thin }) }))
  assert.match(html, /class="quality-pill is-warn">样本 12 条 · 不足 30 条，仅作记录/)
  assert.match(html, /12 条样本 · 95% 区间 32–80% · 不足 30 条，仅作记录/)
  assert.match(html, /先看样本数：<\/strong>单桶少于 30 条只算记录、不算结论/)
  assert.match(html, /25 条 · 仅记录/, '分组表的小样本行也要直接标明仅记录')
})

test('页面顺序：核心指标在前，口径 / 分组 / 执行验证 / 明细 / 审计依次在后且后三者默认折叠', { skip }, () => {
  const html = renderBacktest(makeState())
  const at = (needle) => html.indexOf(needle)
  const order = ['最近一次回测', '5 日命中率', '口径与限制', '分组切面', 'class="quality-fold quality-secondary"', 'class="quality-fold quality-details"', 'class="panel quality-fold quality-audit"']
  for (const needle of order) assert.ok(at(needle) >= 0, `缺少 ${needle}`)
  for (let i = 1; i < order.length; i++) assert.ok(at(order[i - 1]) < at(order[i]), `${order[i - 1]} 应在 ${order[i]} 之前`)
  assert.match(html, /<details class="panel quality-fold quality-audit" data-field="quality-audit" data-quality-fold="audit">/, '审计默认不展开（无 open 属性），且带稳定 data-field 供重绘保留')
  assert.match(html, /<details class="quality-fold quality-details" data-field="quality-details" data-quality-fold="rows">/)
  assert.match(html, /<details class="quality-fold quality-secondary" data-field="quality-secondary" data-quality-fold="execution">/)
  assert.match(html, /<details class="quality-method" data-field="quality-method">/)
  assert.match(html, /有 4 条结论尚无对应日线/, '数据告警要常驻在首屏附近')
})

test('分组切面一次只渲染一个维度，并响应 qualityDim 选择', { skip }, () => {
  const html = renderBacktest(makeState({ qualityDim: 'regime' }))
  assert.match(html, /data-action="backtest-dim" data-dim="regime">市场状态<\/button>/)
  assert.match(html, /data-dim="regime"[^>]*aria-selected="true"|aria-selected="true"[^>]*data-dim="regime"/, '当前维度要有选中态')
  assert.match(html, /<h3>按市场状态<\/h3>/)
  assert.match(html, /<td>上行<\/td>/)
  assert.doesNotMatch(html, /<h3>按角色<\/h3>/, '未选中的分组表不渲染')
  assert.match(html, /data-dim="stage">角色<\/button>/)
})

test('审计折叠内：覆盖率显示真实百分比、保留导出/导入/扫描与执行率对账', { skip }, () => {
  const html = renderBacktest(makeState())
  const auditStart = html.indexOf('class="panel quality-fold quality-audit"')
  const audit = html.slice(auditStart)
  assert.match(audit, /近 30 天覆盖率<\/span>.*?<strong class="stat-value">97\.5%<\/strong>/s)
  assert.match(audit, /<strong class="stat-value">186<\/strong><div class="stat-hint">覆盖 62 只标的<\/div>/)
  for (const action of ['conclusions-export', 'conclusions-import', 'conclusions-backfill']) assert.match(audit, new RegExp(`data-action="${action}"`))
  assert.match(audit, /data-instance-name value="本机研究台"/)
  assert.match(audit, /class="quality-execution"/)
  assert.match(audit, /执行率对账/)
  assert.match(audit, /最近未进库的运行（1 条，点开查看原因）/)
  assert.match(audit, /<details class="ask-raw quality-missing" data-field="quality-missing">/)
})

test('分组样本门槛按 5 日 / 20 日各自判断：20 日样本不足时也标仅记录', { skip }, () => {
  const data = makeData({
    byStage: [{ name: '深度', ...summary({ samples: 35, hits5: 32, rate5: 55, hits20: 21, rate20: 50 }) }],
  })
  const html = renderBacktest(makeState({ backtest: data }))
  assert.match(html, /21 条 · 仅记录/, '20 日窗口样本不足 30 条时也要标明仅记录')
  assert.match(html, /32 条(?! · 仅记录)/, '5 日样本达到 30 条时不应误标仅记录')
})

test('审计已有旧数据但刷新失败时，折叠摘要直接标出刷新失败与显示上次结果', { skip }, () => {
  const html = renderBacktest(makeState({ auditError: '请求超时' }))
  assert.match(html, /class="quality-fold-meta is-error">[^<]*刷新失败，显示上次结果/)
  assert.match(html, /审计刷新失败：请求超时（当前展示上一次结果）/)
})

test('无回测数据也先给行动提示与审计入口，不渲染空 KPI', { skip }, () => {
  const html = renderBacktest(makeState({ backtest: null }))
  assert.match(html, /尚无回测数据/)
  assert.match(html, /class="panel quality-fold quality-audit"/)
  assert.doesNotMatch(html, /5 日命中率/, '无回测数据时不渲染空的命中率指标卡')
  assert.match(html, /近 30 天覆盖率<\/span>.*?<strong class="stat-value">97\.5%<\/strong>/s, '审计折叠里仍可查看覆盖率')
  const loading = renderBacktest(makeState({ backtest: null, backtestLoading: true }))
  assert.doesNotMatch(loading, /尚无回测数据/)
})

test('刷新入口与首屏恢复：命中统计页签拉齐四个数据源，跟踪复盘页签只刷跟踪数据', () => {
  const main = fs.readFileSync(path.join(root, 'web', 'src', 'main.ts'), 'utf8')
  assert.match(main, /if \(state\.view === 'backtest'\) \{\s*if \(state\.qualityTab === 'stats'\) jobs\.push\(loadBacktest\(true\), loadStrategyTrials\(true\), loadOpportunity\(true\)\);\s*else jobs\.push\(loadTracking\(true\)\);/, '顶栏刷新按当前页签拉数据：命中统计拉回测/影子交易/机会成本（loadBacktest 内带审计），跟踪复盘只刷跟踪接口')
  assert.match(main, /action === 'backtest-refresh'\) \{ void loadBacktest\(true\); void loadStrategyTrials\(true\); void loadOpportunity\(true\); \}/, '重新回测不能再漏掉影子交易')
  assert.match(main, /if \(state\.view === 'backtest'\) \{\s*if \(state\.qualityTab === 'stats'\) \{ void loadBacktest\(false\); void loadStrategyTrials\(false\); void loadOpportunity\(false\); \}\s*else if \(!state\.tracking && !state\.trackingLoading\) void loadTracking\(false\);/, '直接刷新停在判断质量页时按页签补拉数据')
  assert.match(main, /state\.view === 'backtest' \? \(state\.backtestError \|\| state\.auditError \|\| state\.strategyTrialsError \|\| state\.opportunityError \|\| state\.trackingError\)/, '部分数据源失败时不能提示刷新成功')
  assert.match(main, /action === 'tracking-refresh'\) void loadTracking\(true\)/, '跟踪复盘页签有独立刷新入口')
})
