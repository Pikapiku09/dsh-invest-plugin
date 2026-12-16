// 量化策略页（v0.99.0）：首屏结论/账户/告警前置，三子页共用主题化壳层与可回读折叠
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

function loadRender() {
  let esbuild
  try {
    const viteEntry = require0.resolve('vite', { paths: [webDir] })
    esbuild = createRequire(viteEntry)('esbuild')
  } catch { return null }
  const out = path.join(os.tmpdir(), `dsh-invest-quant-view-${process.pid}.cjs`)
  esbuild.buildSync({ entryPoints: [path.join(webDir, 'src', 'strategy-health.ts')], bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'silent' })
  const mod = createRequire(import.meta.url)(out)
  try { fs.rmSync(out, { force: true }) } catch { /* 临时文件 */ }
  return mod.renderStrategyHealth
}
const renderStrategyHealth = loadRender()
const skip = renderStrategyHealth ? false : 'web 依赖未安装，跳过量化策略页渲染测试'

function makeData(over = {}) {
  return {
    schema_version: 7, source: 'LihuQuantify', account_type: 'paper', generated_at: '2026-12-16 08:05',
    overview: {
      trade_date: '2026-12-16', finished_at: '08:05', market_state: '震荡偏强', entry_scale: 0.8, market_gate: { state: 'open', mode: 'trend', gate_open: true },
      counts: { signals: 9, executed: 2, rejected: 7, sells_today: 1, pending_stops: 0, halted: 0, stale_dropped: 1 },
      account: { cash: 42800, total_asset: 186520, market_value: 143720, init_capital: 150000, total_return: 0.2435, today_pnl: { amount: 1680, ratio: 0.0091, basis: 'equity_history' } },
      positions: [{ code: '600519.SH', name: '贵州茅台', volume: 100, cost: 1420.5, price: 1512.8, market_value: 151280, pnl_ratio: 0.065, stop_price: 1350 }],
      review: { closed_rounds: 12, target: 20, remaining: 8, win_rate: 0.5833, pl_ratio: 1.62, realized_pnl: 12480 }, capital: {},
      alerts: [{ level: 'warn', title: '宁德时代浮亏超过 4%', detail: '请检查止损距离' }, '今日信号拦截 7 笔'], brief: '今日市场高开震荡。', brief_is_ai: true, ai_summary: null, report_name: '20261216.md',
    },
    equity: { n_points: 120, first_date: '2026-07-01', last_date: '2026-12-16', current_drawdown: -0.058, max_drawdown: -0.112, max_drawdown_peak_date: '2026-10-21', max_drawdown_trough_date: '2026-11-04', peak_equity: 198200, latest_equity: 186520, live_days: 78, reconstructed_days: 42, points: [{ d: '2026-11-01', v: 180000 }, { d: '2026-11-10', v: 188000 }, { d: '2026-12-16', v: 186520 }] },
    swing: {
      strategy_status: 'falsified', pool: { exists: true, statements: ['决定暂停实盘，仅纸面跟踪', '候选池只作观察'], holdings: [{ code: '000001.SZ', name: '平安银行', pool: '核心', price: '11.20', target: '13.50', stop: '10.20', state: '观察', next_check: '2026-12-20' }], parse_ok: true, as_of: '2026-12-15', raw_excerpt: '' },
      backtest: { generated_at: '2026-10-20', metrics: { total_return: -0.52, cagr: -0.124, max_drawdown: 0.622, win_rate: 0.38, profit_factor: 0.82, excess_return: -0.31, n_trades: 120, avg_hold_days: 18, win_loss_ratio: 0.9 }, disclaimers: ['训练段口径'] },
      robustness: { windows: [{ window: ['2021-01-01', '2026-06-30'], baseline_total_return: -0.52, controls: { 随机选股: { mean: -0.12, baseline_percentile: 0.08, q5: -0.3, q95: 0.1 } }, matched_headline: true }] },
    },
    backtest: { main: { generated_at: '2026-12-01', config_hash: 'abc', init_capital: 100000, market_filter_mode: 'trend', pool: { type: '主板', strategy: 'IntradayReversal', n_with_data: 50, years: 2, end_date: '2026-10-31' }, metrics: { total_return: -0.04, annual_return: -0.02, max_drawdown: -0.12, calmar: -0.17, sharpe: -0.2, win_rate: 0.45, profit_loss_ratio: 1.1, total_trades: 88, avg_holding_days: 2.5, final_equity: 96000 }, rules_included: { 量能确认: true }, curve: [{ d: '2025-01-01', v: 100000 }, { d: '2026-10-31', v: 96000 }], curve_points_total: 400 }, grid: [{ file: 'grid.json', pool_label: '主板', pool_built_date: '2026-01-01', data_segment: ['2024-01-01', '2026-01-01'], n_robust: 2, n_total: 8, best: { total_return: 0.4628 }, orig_params: [1, 2], orig_total_return: 0.12, orig_robust: false, survivorship_bias: '按当前上市股票回溯' }], survivorship_bias: '按当前上市股票回溯' },
    reports: { total: 32, recent: [{ date: '2026-12-16', title_date: '2026-12-16', date_mismatch: false, report_name: '20261216.md', market_state: '震荡偏强', total_asset: 186520, pnl_ratio: 0.0091, positions: 2, ops: '卖出 300750 200 股', checks_failed: ['现金比例低于 20%'] }] },
    strategy_trials: null, strategy: { main: '趋势主升', market_filter: true, shadow_declared: 3, shadow_found: 3, shadow_drift: 0 },
    risk: { max_single_position: 0.3, min_concurrent_positions: 5, mdd_limit: 0.15, n_positions: 2, max_single_weight: 0.81, current_drawdown: -0.112, status: 'breach', largest_position: '贵州茅台 81%' },
    behavior: { rounds: { n_rounds: 12, win_rate: 0.5833 }, loss_add_ratio: { ratio: 0.068 }, turnover: { turnover_annual: 3.4 }, peak_capture: { median: 0.37 }, position_sizing: { loss_to_win_ratio: 1.18 }, fills: { n_fills: 42, first_date: '2026-07-01', last_date: '2026-12-16' } },
    research: { total: 18, passed: 4, failed: 5, rejected: 2, inconclusive: 1, pending: 6, decisions: [{ id: 'H-017', title: '量能确认后入场能否提高胜率', status: 'passed', decided_at: '2026-12-10' }, { id: 'H-016', title: '小市值因子在震荡市是否有效', status: 'failed', decided_at: '2026-12-08' }] },
    findings: [{ level: 'error', text: '最大单票权重 81.0% 超过上限 30.0%' }, { level: 'warn', text: '当前回撤 -11.2% 接近硬上限 -15.0%' }, { level: 'info', text: '巡检日报有 1 项铁律自检未过' }],
    missing: [], ...over,
  }
}
function makeState(snapOver = {}, stateOver = {}) {
  return { strategyHealth: { ok: true, path: 'C:/LihuQuantify/outputs/strategy_health.json', supported_schema: 7, stale_hours: 3.2, data: makeData(snapOver) }, strategyHealthLoading: false, strategyHealthError: '', quantTab: 'overview', ...stateOver }
}
const at = (html, s) => html.indexOf(s)

test('总览结构：账户概览与待关注前置，主栏含巡检/研究/行为，右轨风控/权益，日报折叠在最后', { skip }, () => {
  const html = renderStrategyHealth(makeState())
  assert.match(html, /^<div class="quant-page">/)
  const order = ['class="quant-tabs"', 'health-banner', 'class="quant-summary"', 'quant-kpis', 'quant-review-line', 'quant-findings', 'class="quant-grid"', 'class="quant-main"', 'quant-overview', '<h2>研究纪律</h2>', '<h2>行为体检</h2>', 'class="quant-aside"', '<h2>风控与集中度</h2>', '<h2>权益与回撤</h2>', 'class="panel quant-reports" data-field="quant-reports"']
  for (const s of order) assert.ok(at(html, s) >= 0, `缺少 ${s}`)
  for (let i = 1; i < order.length; i++) assert.ok(at(html, order[i - 1]) < at(html, order[i]), `${order[i - 1]} 应在 ${order[i]} 前`)
  assert.equal((html.match(/总资产/g) || []).length, 2, '总资产标签只应出现在指标与持仓表头各一次')
  assert.match(html, /<details class="panel quant-reports" data-field="quant-reports">/)
  assert.doesNotMatch(html, /quant-reports[^>]*\bopen\b/)
  assert.match(html, /左右滑动查看完整持仓表/)
})

test('预警归一：真实对象型 alerts 不再变成 [object Object]，去重后按严重度排序，总体状态取最高级', { skip }, () => {
  const html = renderStrategyHealth(makeState({ overview: { ...makeData().overview, alerts: [{ level: 'error', title: '现金不足', detail: '可用现金低于 5%' }, { level: 'warn', title: '宁德时代浮亏超过 4%', detail: '请检查止损距离' }, '今日信号拦截 7 笔', { level: 'warn', title: '宁德时代浮亏超过 4%', detail: '请检查止损距离' }] } }))
  assert.doesNotMatch(html, /\[object Object\]/)
  assert.match(html, /<span>现金不足：可用现金低于 5%<\/span>/)
  assert.match(html, /<span>宁德时代浮亏超过 4%：请检查止损距离<\/span>/)
  assert.equal((html.match(/宁德时代浮亏超过 4%：请检查止损距离/g) || []).length, 1, '重复告警应去重')
  assert.match(html, /class="health-banner health-breach"/)
  assert.match(html, /2 项触线 · 3 项待关注/, '告警计数要含对象/字符串 alerts，重复项只算一次')
  const okRiskError = renderStrategyHealth(makeState({ risk: { ...makeData().risk, status: 'ok' } }))
  assert.match(okRiskError, /class="health-banner health-breach"/, '风控绿色但存在阻断项时总体必须为已触线')
  assert.match(okRiskError, /风控状态：有阻断项/)
  const okRiskOnlyWarn = renderStrategyHealth(makeState({ findings: [{ level: 'warn', text: '回撤接近上限' }], overview: { ...makeData().overview, alerts: [] }, risk: { ...makeData().risk, status: 'ok' } }))
  assert.match(okRiskOnlyWarn, /class="health-banner health-warn"/)
  assert.match(okRiskOnlyWarn, /风控状态：有待关注项/)
  const unknownWarn = renderStrategyHealth(makeState({ findings: [{ level: 'warn', text: '回撤接近上限' }], overview: { ...makeData().overview, alerts: [] }, risk: { ...makeData().risk, status: 'unknown' } }))
  assert.match(unknownWarn, /class="health-banner health-warn"/, '风控未知但有告警时至少显示需关注，不能仍显示未知')
  const dupHighest = renderStrategyHealth(makeState({ findings: [{ level: 'error', text: '重复事项' }], overview: { ...makeData().overview, alerts: [{ level: 'warn', title: '重复事项' }, '重复事项'] }, risk: { ...makeData().risk, status: 'ok' } }))
  assert.match(dupHighest, /class="health-banner health-breach"/, '重复项应按最高等级保留')
  assert.match(dupHighest, /1 项触线 · 0 项待关注/)
  assert.equal((dupHighest.match(/<span>重复事项<\/span>/g) || []).length, 1, '重复文本只保留一条且等级为最高')
})

test('缺失块与刷新失败提示：旧快照保留并带角色为 alert 的失败条，缺失块在总览横幅前', { skip }, () => {
  const html = renderStrategyHealth(makeState({ missing: ['equity', 'reports'] }, { strategyHealthError: '网络连接中断' }))
  assert.match(html, /class="quant-load-error" role="alert"[^>]*>.*本次刷新失败：网络连接中断/s)
  assert.match(html, /下面仍显示上次读取的快照/)
  assert.match(html, /缺失数据块：equity、reports/)
  assert.ok(at(html, 'quant-load-error') < at(html, '缺失数据块') && at(html, '缺失数据块') < at(html, 'class="health-banner'), '提示应在总览内容之前')
  assert.match(html, /quant-kpis/, '失败时仍应显示上次快照')
  const noSnap = renderStrategyHealth({ strategyHealth: null, strategyHealthLoading: false, strategyHealthError: '网络连接中断', quantTab: 'overview' })
  assert.match(noSnap, /^<div class="quant-page">/)
  assert.match(noSnap, /读取失败/)
  assert.doesNotMatch(noSnap, /quant-kpis/)
})

test('评审进度：目标已完成时不再显示「还差 -2」这类负数', { skip }, () => {
  const html = renderStrategyHealth(makeState({ overview: { ...makeData().overview, review: { closed_rounds: 102, target: 100, remaining: -2, win_rate: 0.6, pl_ratio: 1.5, realized_pnl: 5000 } } }))
  assert.match(html, /已平仓 <b>102<\/b> \/ 100 轮\s*（已达标）/)
  assert.doesNotMatch(html, /还差 -2/)
})

test('三子页壳层与折叠：tab 带 role/aria-selected，波段池与回测沿用主题壳层，折叠入口带 data-field 且不写死 open', { skip }, () => {
  const overview = renderStrategyHealth(makeState())
  assert.equal((overview.match(/role="tab"/g) || []).length, 3)
  assert.equal((overview.match(/aria-selected="true"/g) || []).length, 1)
  assert.match(overview, /id="quant-tab-overview" class="quant-tab active" role="tab"\s+aria-controls="quant-panel-overview"\s+aria-selected="true" tabindex="0"\s+data-action="quant-tab" data-tab="overview"/)
  assert.match(overview, /<div class="quant-panel" id="quant-panel-overview" role="tabpanel" aria-labelledby="quant-tab-overview" tabindex="0">/)
  assert.match(overview, /data-tab="swing"[^>]*>[\s\S]*?<span>波段池<\/span><small>已证伪 · 纸面跟踪<\/small>/)
  const swing = renderStrategyHealth(makeState({}, { quantTab: 'swing' }))
  assert.match(swing, /^<div class="quant-page">/)
  assert.match(swing, /data-field="quant-swing-statements"/)
  assert.doesNotMatch(swing, /data-field="quant-swing-statements"[^>]*\bopen\b/)
  assert.match(swing, /本策略暂停实盘，仅纸面跟踪/)
  assert.match(swing, /id="quant-tab-swing" class="quant-tab active" role="tab"\s+aria-controls="quant-panel-swing"\s+aria-selected="true" tabindex="0"\s+data-action="quant-tab" data-tab="swing"/)
  assert.match(swing, /id="quant-panel-swing" role="tabpanel" aria-labelledby="quant-tab-swing"/)
  const backtest = renderStrategyHealth(makeState({}, { quantTab: 'backtest' }))
  assert.match(backtest, /^<div class="quant-page">/)
  assert.match(backtest, /data-field="quant-grid-summary"/)
  assert.doesNotMatch(backtest, /<details class="swing-details"[^>]*\bopen\b/)
  assert.match(backtest, /回测含幸存者偏差/)
  const stale = renderStrategyHealth(makeState({}, { strategyHealth: { ...makeState().strategyHealth, stale_hours: 72 } }))
  assert.match(stale, /快照已 72 小时未更新/)
})

test('样式与刷新接线：量化样式全部走主题变量；刷新失败计入汇总且旧数据不被清空；切 tab 后焦点回到新按钮', () => {
  const css = fs.readFileSync(path.join(root, 'web', 'src', 'page-updates.css'), 'utf8')
  const block = css.slice(css.indexOf('/* ── 量化策略（v0.99.0）'))
  assert.ok(block.length > 2000, '缺少量化策略样式块')
  assert.match(block, /\.quant-page \.quant-kpis \.metric-cell strong\s*\{[^}]*color:\s*var\(--text\)/s)
  assert.match(block, /\.quant-page \.finding-tag\s*\{[^}]*color:\s*var\(--text\)/s)
  assert.match(block, /\.quant-page \.swing-flag\s*\{[^}]*color:\s*var\(--text\)/s, '已证伪徽标不能用白字压红底')
  assert.doesNotMatch(block, /color:\s*#fff\b|#[0-9a-f]{3,6}\b/i, '量化样式块不能写死颜色')
  assert.match(block, /@media \(max-width: 1100px\)\s*\{\s*\.quant-page \.quant-kpis \{ grid-template-columns: repeat\(2/, '窄屏两列指标')
  const main = fs.readFileSync(path.join(root, 'web', 'src', 'main.ts'), 'utf8')
  const load = main.slice(main.indexOf('let strategyHealthSerial'), main.indexOf('let wechatRequestSerial'))
  assert.match(load, /const serial = \+\+strategyHealthSerial;/)
  assert.match(load, /if \(serial !== strategyHealthSerial\) return;[\s\S]*?state\.strategyHealth = res;/)
  assert.doesNotMatch(load, /if \(state\.strategyHealthLoading\) return;/, '刷新不能被加载锁吞掉')
  assert.doesNotMatch(load, /state\.strategyHealth = null/, '刷新失败不能清掉上一份快照')
  assert.match(load, /if \(!res\.ok \|\| !res\.data\) \{[\s\S]*?state\.strategyHealthError = detail \|\| '快照不可用';[\s\S]*?const hadValid = !!state\.strategyHealth\?\.ok && !!state\.strategyHealth\?\.data;[\s\S]*?if \(!hadValid\) state\.strategyHealth = res;/, 'HTTP 200 但 ok:false 也要按失败处理并保留旧快照')
  assert.match(main, /const healthFailure = state\.view === 'strategy-health' \? state\.strategyHealthError : '';/)
  assert.match(main, /const failure = .*healthFailure;/)
  const tabHandler = main.slice(main.indexOf("action === 'quant-tab'"), main.indexOf("action === 'backtest-refresh'"))
  assert.match(tabHandler, /requestAnimationFrame\(\(\) => .*quant-tab.*\.focus\(\{ preventScroll: true \}\)/, '切 tab 后要还焦点')
  const keys = main.slice(main.indexOf("event.key === 'Home' || event.key === 'End'") - 90, main.indexOf("// 报告追问：Ctrl/⌘ + Enter 发送"))
  assert.match(keys, /event\.key === 'ArrowLeft' \|\| event\.key === 'ArrowRight' \|\| event\.key === 'Home' \|\| event\.key === 'End'/, 'tab 要支持方向键与 Home/End')
  assert.match(keys, /state\.quantTab = key;[\s\S]*?querySelector<HTMLElement>\(`\[data-action="quant-tab"\]\[data-tab="\$\{key\}"\]`\)\?\.focus\(\{ preventScroll: true \}\)/, '方向键切页后焦点跟随')
})
