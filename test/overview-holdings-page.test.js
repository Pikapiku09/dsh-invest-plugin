// 概览页与持仓工作区重排（v0.93.0）
// 与 holdings-view.test.js 同一套路：esbuild 把 TS 打成 CJS，在 node 里直接调渲染函数。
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

function loadModule(entry, tag) {
  let esbuild
  try {
    const viteEntry = require0.resolve('vite', { paths: [webDir] })
    esbuild = createRequire(viteEntry)('esbuild')
  } catch { return null }
  const out = path.join(os.tmpdir(), `dsh-invest-${tag}-${process.pid}.cjs`)
  esbuild.buildSync({ entryPoints: [path.join(webDir, 'src', entry)], bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'silent' })
  const mod = createRequire(import.meta.url)(out)
  try { fs.rmSync(out, { force: true }) } catch { /* 临时文件 */ }
  return mod
}

const overviewMod = loadModule('overview.ts', 'page-overview')
const holdingsMod = loadModule('holdings.ts', 'page-holdings')
const renderOverview = overviewMod ? overviewMod.renderOverview : null
const renderHoldings = holdingsMod ? holdingsMod.renderHoldings : null
const skip = (renderOverview && renderHoldings) ? undefined : 'web 依赖未安装（esbuild 不可用），跳过前端渲染测试'

const NOW = Date.now()
const iso = (ms) => new Date(ms).toISOString()
const ymd = (ms) => {
  const d = new Date(ms)
  return '' + d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0')
}

function makeOverview(over = {}) {
  const at = NOW - 2 * 3600_000
  const runs = [
    { id: 1, ts_local: '2026-12-15 11:20:00', created_at: iso(at), mode: '个股体检', question: '对 600519.SH 做深度体检', codes: ['600519.SH'], ok: true, elapsed_ms: 782000, reports: ['C:/reports/r1.md'] },
    { id: 2, ts_local: '2026-12-15 10:20:00', created_at: iso(at - 3600_000), mode: '个股快诊', question: '对 300750.SZ 做快速诊断', codes: ['300750.SZ'], ok: true, elapsed_ms: 96000, reports: ['C:/reports/r2.md'] },
    { id: 3, ts_local: '2026-12-14 14:20:00', created_at: iso(at - 86400_000), mode: '组合体检', question: '复盘当前持仓', codes: [], ok: true, elapsed_ms: 512000, reports: ['C:/reports/r3.md'] },
  ]
  const reports = runs.map((run) => ({ id: 'rep-' + run.id, run_id: run.id, path: run.reports[0], title: '报告 ' + run.id, codes: run.codes }))
  const records = [{
    id: 'c1', run_id: 1, report_id: 'rep-1', report: 'C:/reports/r1.md', code: '600519.SH', name: '贵州茅台',
    ts: iso(at), stance: '买入', target: 1680, stop: 1380, thesis: '高端白酒需求边际企稳，现金流质量仍是核心支撑；等待批价确认后分批布局。',
  }]
  const index = {
    built_at: iso(NOW), stats: {}, runs, reports, records,
    codes: { '600519.SH': { name: '贵州茅台', records: ['c1'], runs: [1], reports: ['rep-1'] }, '300750.SZ': { name: '宁德时代', records: [], runs: [2], reports: ['rep-2'] } },
    storage: { sqlite: 'C:/mock/db.sqlite', projection: '逐日投影' },
  }
  const baseLog = [
    { ts: iso(NOW - 5 * 60_000), ymd: ymd(NOW), kind: 'event', level: 'bad', code: '000823.SZ', text: '超声电子跌破止损' },
    { ts: iso(NOW - 15 * 60_000), ymd: ymd(NOW), kind: 'event', level: 'good', code: '300750.SZ', text: '宁德时代到达止盈区间' },
    { ts: iso(NOW - 25 * 60_000), ymd: ymd(NOW), kind: 'event', level: 'good', code: '601318.SH', text: '中国平安进入买入区间' },
    { ts: iso(NOW - 35 * 60_000), ymd: ymd(NOW), kind: 'broadcast', level: 'info', text: '盘中播报 1：持仓 4 只' },
    { ts: iso(NOW - 45 * 60_000), ymd: ymd(NOW), kind: 'broadcast', level: 'info', text: '盘中播报 2：指数震荡' },
    { ts: iso(NOW - 55 * 60_000), ymd: ymd(NOW), kind: 'broadcast', level: 'info', text: '盘中播报 3：板块轮动' },
    { ts: iso(NOW - 65 * 60_000), ymd: ymd(NOW), kind: 'ask', level: 'info', code: '600519.SH', question: '量能如何', answer: '较昨日同期放量' },
    { ts: iso(NOW - 26 * 3600_000), ymd: ymd(NOW - 26 * 3600_000), kind: 'broadcast', level: 'info', text: '上一交易日收盘播报 1' },
    { ts: iso(NOW - 27 * 3600_000), ymd: ymd(NOW - 27 * 3600_000), kind: 'broadcast', level: 'info', text: '上一交易日收盘播报 2' },
  ]
  return {
    view: 'overview', index, indexLoading: false, indexError: '',
    holdings: null, holdingsThemes: null, templates: [], jobs: [], jobsMeta: { concurrency: 0, running: 0, queued: 0 },
    decisions: { items: [], generatedAt: iso(NOW), market: { state: '上行', rhythm: { frequency: '正常', allowAdd: true }, degraded: false, lastDate: '2026-12-14' } },
    decisionsLoading: false, decisionsError: '', stopReviews: { ok: true, items: [], due: [] },
    watchlist: { updated_at: iso(NOW), items: [], alerts: [], unread: 0 }, watchlistLoading: false, watchlistError: '', watchlistRefreshing: false, watchDistMode: 'target',
    liveWatchLoading: false, liveWatchSaving: false, liveWatchTicking: false, liveWatchError: '', liveAsking: '', liveAnswer: null,
    liveWatch: {
      ok: true,
      settings: { version: 3, enabled: true, preset: '标准', intervalSec: 60, broadcastEveryMin: 15, confirmTicks: 2, confirmBandPct: 0.3, llmExplain: true, llmMinLevel: 'warn', llmDailyCap: 20, notifyLevel: 'warn', sessionOnly: true, ymd: ymd(NOW), tickCount: 87, eventCount: 3, llmCount: 4, lastTickAt: iso(NOW - 15000), lastTickStatus: 'ok', lastError: '', lastBroadcastAt: iso(NOW - 3600_000), lastBroadcastNote: '', backoffUntil: '' },
      session: { inSession: true, label: '盘中', hm: '14:32', weekday: true, minute: 872 },
      snapshot: {
        asof: iso(NOW - 15000), session: { inSession: true, label: '盘中', hm: '14:32', weekday: true, minute: 872 },
        account: { cash: 31485, market_value: 337628, total_asset: 369113, position_pct: 91.47, float_pnl: -4587, float_pnl_pct: -1.34 },
        holdings: [{ code: '000823.SZ', name: '超声电子', state: '持有', price: 17.43, prev_close: 17.62, change_pct: -1.08, cost: 18.855, shares: 5000, pnl: -7125, pnl_pct: -7.56, market_value: 87150, weight_pct: 23.6, eff_stop: 17.8, eff_stop_src: '档案', dist_stop_pct: -2.1, stop_state: '已破 2.1%', concl_stop: 17.8, concl_ts: iso(NOW), concl_stance: '观察', stop_conflict: false, signal: { kind: 'stop', at: iso(NOW - 8 * 60_000) } }],
        watch: [{ code: '601318.SH', name: '中国平安', state: '观察', price: 52.36, prev_close: 52.9, change_pct: -1.02, buy_low: 51.5, buy_high: 54.5, ideal_buy: 52, buy_qty: 600, dist_buy_pct: -0.33, in_buy_zone: true, signal: { kind: 'buy', at: iso(NOW - 35 * 60_000) } }],
        conflicts: ['宁德时代：档案/执行止损 176 与最新结论止损 190 相差 7.4%，请决定以哪个为准。'], events: [], missing_prices: 0,
      },
      log: baseLog,
    },
    ...over,
  }
}

test('概览：页面重排为左侧盘中主区 + 右侧上次分析与最近运行', { skip }, () => {
  const html = renderOverview(makeOverview())
  assert.ok(html.startsWith('<div class="overview-page">'), '概览应带独立页面作用域，样式不污染其他页')
  assert.ok(html.includes('<div class="overview-layout"><div class="overview-main">'), '主区/轨道双栏结构')
  const rail = html.slice(html.indexOf('<aside class="overview-rail">'))
  assert.ok(rail.includes('class="panel last-analysis"'), '右轨应包含上次分析')
  assert.ok(rail.includes('class="panel overview-runs"'), '右轨应包含最近运行')
  assert.ok(rail.indexOf('last-analysis') < rail.indexOf('overview-runs'), '上次分析排在最近运行之前')
  assert.ok(html.indexOf('overview-main') < html.indexOf('last-analysis'), '上次分析在右轨，不在主区内')
  assert.ok(html.includes('data-action="navigate" data-view="tasks"'), '发起新分析入口保留')
  assert.ok((html.match(/class="recent-run"/g) || []).length === 3, '最近运行仍展示 3 条')
  assert.ok(html.includes('data-action="open-run" data-id="1"'), '最近运行报告入口保留')
  assert.ok(html.includes('data-action="ask-report" data-path="C:/reports/r1.md"'), '追问上次报告入口保留')
})

test('概览：账户指标做成四格 KPI，动作与口径保持', { skip }, () => {
  const html = renderOverview(makeOverview())
  const account = html.slice(html.indexOf('<div class="live-account">'), html.indexOf('<p class="live-meta">'))
  assert.equal((account.match(/class="live-metric"/g) || []).length, 4, '总资产/现金/仓位/浮盈四格')
  assert.ok(account.includes('总资产') && account.includes('36.91 万'), '总资产展示万元口径')
  assert.ok(account.includes('可用现金') && account.includes('3.15 万'))
  assert.ok(account.includes('91.5%'))
  assert.ok(account.includes('浮动盈亏') && account.includes('-4,587'))
  assert.ok(html.includes('class="live-presets"'), '盯盘档位收纳为分段控件')
  for (const p of ['极简', '标准', '盯盘']) assert.ok(html.includes(`data-action="live-preset" data-preset="${p}"`), `保留档位 ${p}`)
  assert.ok(html.includes('data-preset="标准" aria-pressed="true"') && html.includes('data-preset="极简" aria-pressed="false"'), '分段控件标出当前档位')
  assert.ok(html.includes('data-action="live-toggle"') && html.includes('暂停盯盘'), '保留开关盯盘')
  assert.ok(html.includes('data-action="live-tick"') && html.includes('立即刷新'), '保留手动刷新')
  assert.ok(html.includes('data-action="live-ask" data-code="000823.SZ"'), '保留逐只为什么')
  assert.ok(html.includes('class="clickable-row is-risk" data-action="select-code" data-code="000823.SZ"'), '跌破止损的行有风险标记且仍可点')
  assert.ok(html.includes('1 项止损建议偏离执行口径'), '止损口径冲突提示保留')
  assert.ok(html.includes('data-field="live-watch-pool"') && html.includes('观察池 1 只 · 1 只已到价'), '观察池折叠条保留且可跨轮询保持展开')
})

test('概览：今日时间线前 4 条常驻，其余折叠；更早记录保持折叠', { skip }, () => {
  const html = renderOverview(makeOverview())
  const wrap = html.slice(html.indexOf('<div class="live-log-wrap">'), html.indexOf('<div class="live-answer">'))
  const moreAt = wrap.indexOf('data-field="live-log-today-more"')
  assert.ok(moreAt > 0, '超过 4 条今日记录要有折叠块')
  assert.equal((wrap.slice(0, moreAt).match(/class="live-log-item"/g) || []).length, 4, '折叠前只露出最新 4 条')
  assert.ok(wrap.includes('今天还有 3 条记录'), '折叠摘要写明剩余条数')
  assert.ok(wrap.includes('data-field="live-log-older"') && wrap.includes('更早的记录 2 条'), '更早记录仍按天折叠')
  assert.equal((wrap.match(/class="live-log-item"/g) || []).length, 9, '折叠项仍保留在 DOM，展开即可看')
  assert.ok(wrap.indexOf('今天还有 3 条记录') < wrap.indexOf('更早的记录 2 条'), '先今日补充、再更早记录')
})

test('概览：盘中接口未就绪时退回标的档案监控，不空白', { skip }, () => {
  const html = renderOverview(makeOverview({ liveWatch: null, liveWatchLoading: false, watchlist: null }))
  assert.ok(html.includes('盘中盯盘未就绪'), '给出就绪提示')
  assert.ok(html.includes('标的档案监控'), '退回旧档案监控面板')
  assert.ok(html.includes('overview-rail'), '右轨仍正常渲染')
})

function makeHoldings(over = {}) {
  const positions = [
    { code: '600519.SH', name: '贵州茅台', pool: '核心', shares: 100, available_shares: 100, cost: 1520.5, current_price: 1488.2, status: '持有', note: '长线底仓' },
    { code: '300750.SZ', name: '宁德时代', pool: '核心', shares: 300, available_shares: 300, cost: 182.3, current_price: 195.86, status: '持有', note: '' },
  ]
  return {
    view: 'holdings',
    holdings: { positions, account: { total_asset: 1000000, available_cash: 31485 }, updated_at: iso(NOW - 3600_000) },
    holdingsThemes: {
      checked: true, cap_pct: 30, total_asset: 100000, market_value: 90000, over: ['高端消费'], unclassified: ['510300.SH'],
      themes: [
        { name: '高端消费', mv: 60000, weight_pct: 60, cap_pct: 30, over_pct: 30, level: 'bad', codes: ['600519.SH'] },
        { name: '新能源', mv: 30000, weight_pct: 30, cap_pct: 30, over_pct: 0, level: 'ok', codes: ['300750.SZ'] },
      ],
    },
    realPerformance: {
      ok: true, path: 'C:/mock/monthly_perf.json', totals: { equity_end: 132000, total_return_pct: 20, annualized_pct: 12.5, years: 1.5, monthly_win_rate_pct: 58.3, n_months: 12 },
      max_drawdown: { pct: -18.63, peak_date: '2026-07-08', peak_equity: 204300, trough_date: '2026-09-22', trough_equity: 166230, calendar_days: 76, recovered_date: null, pct_ex_valuation_jumps: -15.2 },
      benchmark: { code: '000001.SH', spearman: 0.42, account_mean_pct: 1.35, index_mean_pct: 0.42, account_std_pct: 5.8, index_std_pct: 1.7 },
      monthly: [{ month: '2026-11', return_pct: 2.1, win_rate_pct: 60, n_trades: 5, realized_pnl: 1200 }],
      equity_curve: [{ date: '2026-01-02', equity: 110000 }, { date: '2026-12-01', equity: 132000 }],
      limitations: ['初始资金 11 万为假设值。'], valuation_jumps: [], current: { source: 'holdings', updated_at: iso(NOW), total_asset: 100000, market_value: 90000, available_cash: 10000, holding_pnl: 1200, position_pct: 90 },
    },
    holdingsLoading: false, holdingsError: '', holdingsDraft: null, holdingsDraftLoading: false,
    holdingsQuotesLoading: false, holdingsImporting: '', holdingsConfirming: false, holdingsQuotesInfo: '', holdingsActionError: '',
    ledgerColumns: ['code', 'name', 'pool', 'shares', 'available_shares', 'cost', 'current_price', 'market_value', 'pnl', 'pnl_pct', 'weight_pct', 'status', 'note'],
    ledgerSort: null, jobs: [], watchlist: null, watchlistLoading: false, watchlistError: '', watchlistRefreshing: false, watchDistMode: 'target',
    manualPosition: { code: '', name: '', shares: '', available_shares: '', cost: '', current_price: '', status: '持有', note: '' },
    realPerformanceLoading: false, realPerformanceError: '',
    ...over,
  }
}

test('持仓：账户总览合并成一张面板，实时口径与账本记录差异仍明示', { skip }, () => {
  const html = renderHoldings(makeHoldings())
  assert.ok(html.startsWith('<div class="holdings-page">'), '持仓页应带独立页面作用域')
  const summary = html.slice(html.indexOf('<section class="holdings-summary"'), html.indexOf('<section class="panel current-ledger">'))
  assert.ok(summary.includes('class="summary-total"'), '总资产为主指标块')
  const metrics = summary.slice(summary.indexOf('<div class="summary-metrics">'))
  assert.equal((metrics.match(/<article/g) || []).length, 4, '副指标四格：可用资金/持仓市值/累计盈亏/当前持仓')
  assert.ok(summary.includes('实时口径') && summary.includes('账本记录') && summary.includes('1,000,000'), '快照差异仍写明')
  assert.ok(summary.includes('239,063'), '实时总资产＝现金＋市值')
  assert.ok(summary.includes('更新时间见「当前账本」'), '旧测试依赖的指引保留')
  assert.equal((summary.match(/<section/g) || []).length, 1, '不再是一排五张同权重卡片')
})

test('持仓：账本主表带列排序、更新时间徽标与滑动提示', { skip }, () => {
  const html = renderHoldings(makeHoldings())
  const ledger = html.slice(html.indexOf('<section class="panel current-ledger">'), html.indexOf('<div class="holdings-lower">'))
  assert.ok(ledger.includes('class="table-scroll"'), '账本仍是可横向滚动的表格')
  assert.ok(ledger.includes('table-scroll-hint'), '窄屏有左右滑动提示')
  assert.equal((ledger.match(/data-action="ledger-sort"/g) || []).length, 13, '13 列均可排序')
  assert.ok(ledger.includes('data-action="ledger-col-move"'), '列顺序设置保留')
  assert.ok(ledger.includes('data-action="refresh-holdings-quotes"'), '一键刷新现价保留')
  assert.ok(ledger.includes('data-action="edit-holdings"'), '编辑现有表格保留')
  assert.ok(ledger.includes('ledger-updated') && ledger.includes('更新于'), '更新时间徽标仍贴着账本标题')
  assert.ok(ledger.includes('holding-name">贵州茅台'), '名称用强调样式')
  assert.ok(ledger.includes('aria-label="编辑 贵州茅台"'), '逐行编辑保留')
})

test('持仓：下方左右分栏，主题集中度用卡片展示超限风险', { skip }, () => {
  const html = renderHoldings(makeHoldings())
  const lower = html.slice(html.indexOf('<div class="holdings-lower">'))
  const main = lower.slice(lower.indexOf('holdings-lower-main'), lower.indexOf('holdings-lower-side'))
  const side = lower.slice(lower.indexOf('holdings-lower-side'))
  assert.ok(main.includes('holdings-sources'), '左栏是生成持仓草稿')
  assert.ok(main.includes('real-performance'), '实盘绩效也放左栏，平衡高度')
  assert.ok(!side.includes('real-performance'), '右栏只留主题集中度')
  assert.ok(side.includes('theme-exposure'), '右栏是主题集中度')
  assert.ok(side.includes('theme-card theme-bad'), '超限主题有风险样式')
  assert.ok(side.includes('⚠ 超上限') && side.includes('60%') && side.includes('上限 30%') && side.includes('市值 60,000'), '超限卡片保留权重、上限、市值')
  assert.ok(side.includes('style="width:60%"') && side.includes('style="left:30%"'), '权重条与上限刻度按数值绘制')
  assert.ok(side.includes('未归入主题表 1 只：510300.SH'), '未分类提示保留')
  assert.ok(side.includes('仅作展示：不参与选股、深度、总判断与任何买入闸门'), '免责口径保留')
})

test('持仓：手动新增默认收起，生成中自动展开，字段与动作不丢', { skip }, () => {
  const closed = renderHoldings(makeHoldings())
  assert.match(closed, /<details class="source-card manual-add-card" data-field="manual-add-fold">/, '默认收起')
  assert.ok(closed.includes('data-field="manual-code"') && closed.includes('data-action="add-manual-position"'), '收起时表单仍在 DOM')
  assert.ok(closed.includes('data-action="edit-holdings"') && closed.includes('data-action="add-manual-position"'), '其他入口保留')
  const busy = renderHoldings(makeHoldings({ holdingsImporting: 'manual' }))
  assert.match(busy, /data-field="manual-add-fold" open>/, '生成草稿时自动展开')
  assert.ok(busy.includes('正在生成草稿'), '生成中文案保留')
})

test('持仓：实盘绩效默认折叠并可跨重绘记住展开状态', { skip }, () => {
  const html = renderHoldings(makeHoldings())
  assert.match(html, /<details class="real-perf-fold" data-field="holdings-real-performance">/, '默认无 open 且带 data-field')
  const summaryAt = html.indexOf('<summary class="real-perf-summary">')
  const summary = html.slice(summaryAt, html.indexOf('</summary>', summaryAt))
  assert.ok(summary.includes('实盘绩效') && summary.includes('当前总资产') && summary.includes('最大回撤'), '折叠摘要保留关键数字')
  assert.ok(summary.includes('-18.63% · 未修复'), '未修复回撤在摘要即标明')
  assert.ok(html.includes('初始资金 11 万为假设值'), '展开区口径限制仍在')
  assert.ok(html.includes('data-field="holdings-real-perf-limits"'), '内层口径限制也带 data-field，重绘不被收起')
  assert.ok(html.includes('最近 12 个月'), '月度分布仍在展开区')
  const recovered = makeHoldings({ realPerformance: { ...makeHoldings().realPerformance, max_drawdown: { ...makeHoldings().realPerformance.max_drawdown, recovered_date: '2026-10-15' } } })
  assert.ok(!renderHoldings(recovered).includes('· 未修复'), '已修复的回撤不标未修复')
})

test('持仓：草稿确认页沿用主题化样式并保留全部编辑与确认入口', { skip }, () => {
  const draft = {
    draftId: 'd-1', source: 'manual', engine: 'manual', created_at: iso(NOW), updated_at: iso(NOW),
    account: { total_asset: 1000000, available_cash: 31485 },
    positions: [{ code: '600519.SH', name: '贵州茅台', shares: 100, available_shares: 100, cost: 1520.5, current_price: 1488.2, status: '持有', note: '长线底仓' }],
    warnings: ['手动编辑不会自动补全代码与名称。'], diff: { added: [], modified: [], removed: [], confirmed: [] },
  }
  const html = renderHoldings(makeHoldings({ holdingsDraft: draft }))
  assert.ok(html.includes('class="holdings-page"><div class="page-header">') && html.includes('class="panel draft-panel"'))
  assert.ok(html.includes('差异预览与人工确认') && html.includes('holdings-steps') && html.includes('diff-summary'), '确认页结构保留')
  assert.ok(html.includes('表格较宽，可左右滑动编辑全部字段'), '确认页也提示横向滑动')
  assert.ok(html.includes('data-field="draft-0-code"') && html.includes('data-field="draft-0-cost"'), '草稿输入框保留')
  assert.ok(html.includes('data-field="draft-account-total"') && html.includes('data-field="draft-account-cash"'), '账户编辑保留')
  assert.ok(html.includes('data-action="confirm-holdings"') && html.includes('data-action="discard-holdings-draft"') && html.includes('data-action="reload-holdings-draft"'), '确认/放弃/恢复入口保留')
  assert.ok(html.includes('data-action="add-draft-row"') && html.includes('data-action="delete-draft-position"'), '增删行入口保留')
  assert.ok(!html.includes('class="panel current-ledger"'), '草稿态仍不混入当前账本')
})
