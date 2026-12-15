// 标的档案重排（v0.94.0）：以标的为中心的尽调工作台
// 与 overview-holdings-page.test.js 同一套路：esbuild 把 TS 打成 CJS，在 node 里直接调 renderArchive。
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

const archiveMod = loadModule('archive.ts', 'page-archive')
const renderArchive = archiveMod ? archiveMod.renderArchive : null
const skip = renderArchive ? undefined : 'web 依赖未安装（esbuild 不可用），跳过前端渲染测试'

const NOW = Date.now()
const iso = (ms) => new Date(ms).toISOString()
const ymd = (ms) => {
  const d = new Date(ms)
  return '' + d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0')
}

function emptyPosition(over = {}) {
  return { cost: null, shares: null, stop: null, target: null, target_qty: null, stop_qty: null, target_2: null, target_2_qty: null, target_3: null, target_3_qty: null, target_basis: null, stop_basis: null, target_basis_type: null, stop_basis_type: null, add_low: null, add_high: null, trim_line: null, trailing_stop: null, ...over }
}

function makeWatchItem(over = {}) {
  const base = {
    code: '600519.SH', name: '贵州茅台', state: '持有',
    monitor: { current_price: 1488.2, refreshed_at: iso(NOW - 15 * 60_000), dist_buy_pct: null, dist_stop_pct: 7.9, notify: true, last_signal_key: '', last_signal_at: null },
    position: emptyPosition({
      cost: 1520.5, shares: 100, stop: 1380, target: 1680, target_qty: 40, target_2: 1750, target_2_qty: 30, target_3: 1820, target_3_qty: 30,
      target_basis: '前高压力位与 120 日均线密集区', stop_basis: '120 日线下方 2%，收盘确认', target_basis_type: 'close', stop_basis_type: 'close',
      add_low: 1400, add_high: 1440, trim_line: 1720, trailing_stop: 1560,
    }),
    watch: {
      buy_low: 1400, buy_high: 1440, ideal_buy: 1410, buy_qty: 100, stop: 1380, target: 1680,
      thesis: '高端白酒批价企稳，现金流质量稳定；估值回到中枢下沿，分批布局。', invalidate_if: '收盘跌破 1380，或飞天批价连续 4 周下跌',
      stance: '买入', watch_until: '2026-12-31', trigger: { kind: 'zone', low: 1400, high: 1440, reference: null },
      created_at: iso(NOW - 47 * 86400_000), last_conclusion_ts: iso(NOW - 36 * 3600_000),
      last_sync: { adoption: 'full', ts: iso(NOW - 36 * 3600_000), stage: '总判断', reasons: ['止盈/止损通过语义校验'], fields: { target: 'adopted', stop: 'adopted', add_zone: 'skipped', invalidate_if: 'adopted', plan: 'adopted' } },
    },
  }
  return { ...base, ...over }
}

function makeObserveItem(over = {}) {
  const base = {
    code: '601318.SH', name: '中国平安', state: '观察',
    monitor: { current_price: 52.36, refreshed_at: iso(NOW - 15 * 60_000), dist_buy_pct: -0.33, dist_stop_pct: null, notify: true, last_signal_key: '', last_signal_at: null, stale: [{ kind: 'far', dist_pct: 8.2, days: 5 }], stale_days: 5, stale_since: iso(NOW - 5 * 86400_000) },
    position: emptyPosition(),
    watch: {
      buy_low: 51.5, buy_high: 54.5, ideal_buy: 52, buy_qty: 600, stop: 49.8, target: 62,
      thesis: '寿险 NBV 增速回升但地产敞口仍需观察；估值处于历史低位。', invalidate_if: '收盘跌破 49.8 或十年期国债收益率继续快速下行',
      stance: '观察', watch_until: '2026-12-20', trigger: { kind: 'pullback_confirm', low: 52, high: 53.5, reference: 55.8 },
      created_at: iso(NOW - 9 * 86400_000), last_conclusion_ts: iso(NOW - 2 * 86400_000), last_sync: null,
    },
  }
  return { ...base, ...over }
}

function makeState(over = {}) {
  const at = NOW - 36 * 3600_000
  const runs = [
    { id: 1, ts_local: '2026-12-15 11:20:00', created_at: iso(NOW - 3600_000), mode: '个股体检', question: '对 600519.SH 做深度体检：消息面 → 估值财务 → 综合决策', codes: ['600519.SH'], ok: true, elapsed_ms: 782000, reports: ['C:/reports/r1.md'] },
    { id: 2, ts_local: '2026-12-14 10:20:00', created_at: iso(NOW - 26 * 3600_000), mode: '个股快诊', question: '对 600519.SH 做快速复诊', codes: ['600519.SH'], ok: true, elapsed_ms: 96000, reports: ['C:/reports/r2.md'] },
    { id: 3, ts_local: '2026-12-10 09:20:00', created_at: iso(NOW - 5 * 86400_000), mode: '个股体检', question: '对 600519.SH 做深度体检', codes: ['600519.SH'], ok: false, elapsed_ms: 342000, reports: [], error: '超时' },
  ]
  const reports = runs.filter((r) => r.ok).map((r) => ({ id: 'rep-' + r.id, run_id: r.id, path: r.reports[0], title: '报告 ' + r.id, codes: r.codes }))
  const records = [
    { id: 101, run_id: 1, report_id: 'rep-1', report: 'C:/reports/r1.md', code: '600519.SH', name: '贵州茅台', ts: iso(at), asof: iso(at), stance: '买入', target: 1680, stop: 1380, thesis: '高端白酒需求边际企稳，现金流质量仍是核心支撑。', invalidate_if: '跌破关键支撑且收盘无法收回', diff_from_previous: '立场由持有上调为买入；止盈 1620 → 1680。', source: '总判断' },
    { id: 102, run_id: 2, report_id: 'rep-2', report: 'C:/reports/r2.md', code: '600519.SH', name: '贵州茅台', ts: iso(at - 8 * 86400_000), asof: iso(at - 8 * 86400_000), stance: '持有', target: 1620, stop: 1340, thesis: '批价仍在磨底，直营占比提升支撑吨价。', source: '总判断' },
    { id: 103, run_id: 3, report_id: 'rep-3', report: 'C:/reports/r3.md', code: '600519.SH', name: '贵州茅台', ts: iso(at - 21 * 86400_000), asof: iso(at - 21 * 86400_000), stance: '观察', target: 1580, stop: 1310, thesis: '渠道反馈分化，库存去化慢于预期。', source: '总判断' },
    { id: 104, run_id: 1, report_id: 'rep-1', report: 'C:/reports/r1.md', code: '300750.SZ', name: '宁德时代', ts: iso(at), asof: iso(at), stance: '持有', target: 215, stop: 176, thesis: '储能出货超预期，海外产能利用率回升。', source: '总判断' },
  ]
  const codes = {
    '600519.SH': { name: '贵州茅台', records: [101, 102, 103], runs: [1, 2, 3], reports: ['rep-1', 'rep-2'] },
    '300750.SZ': { name: '宁德时代', records: [104], runs: [1], reports: ['rep-1'] },
    '601318.SH': { name: '中国平安', records: [], runs: [], reports: [] },
  }
  return {
    view: 'archive', indexLoading: false, indexError: '',
    index: { built_at: iso(NOW), stats: {}, runs, reports, records, codes, storage: { sqlite: 'C:/mock/db.sqlite', projection: '逐日投影' } },
    archiveQuery: '', selectedCode: '600519.SH', archiveRecords: records.filter((r) => r.code === '600519.SH'), archiveLoading: false, archiveError: '', archiveNotice: '',
    holdings: { positions: [{ code: '600519.SH', name: '贵州茅台', shares: 100, cost: 1520.5, status: '持有', current_price: 1488.2 }], account: { total_asset: 369113 }, updated_at: iso(NOW - 2 * 3600_000) },
    watchlist: { updated_at: iso(NOW), items: [makeWatchItem(), makeObserveItem()], alerts: [
      { ts: iso(NOW - 8 * 60_000), code: '600519.SH', name: '贵州茅台', state: '持有', kind: 'target', level: 'good', qty: 300, message: '贵州茅台接近止盈目标', key: 'k1', read: false },
    ], unread: 1 },
    watchlistLoading: false, watchlistError: '', watchlistRefreshing: false, watchlistSaving: false, watchEditOpen: false, watchDistMode: 'target',
    stopReviews: { ok: true, generatedAt: iso(NOW), items: [{ code: '600519.SH', plan_signature: 'sig-600519-v1', reason: '趋势未破，缩量回踩属于正常波动。', new_invalid_condition: '收盘跌破 1380', review_until: ymd(NOW + 5 * 86400_000), status: { status: '待复核', days_left: 5, overdue: false } }], due: [] },
    stopReviewDrafts: {}, stopReviewSaving: false, stopReviewError: '', stopReviewNotice: '',
    decisions: { items: [{ code: '600519.SH', signature: 'sig-600519-v1' }] },
    fundamentals: { ok: true, code: '600519.SH', name: '贵州茅台', industry: '白酒', peerCount: 19, period: '20260930', periodLabel: '2026Q3', announceDate: '20261028', priceDate: '20261214', total: 72.4, grade: 'B', gradeLabel: '质地良好 · 估值合理', coverage: '5/5 维有数据', dims: [{ key: 'growth', label: '成长', score: 78, weight: 0.2, detail: '营收同比 +9.8%', metrics: [] }], flags: [{ level: 'warn', label: '合同负债环比下降', note: '预收款较上季末减少 6.8%。' }], warnings: [], history: [], delta: { periodLabel: '2026Q2', total: 70.1, change: 2.3 }, caveat: '基本面评级用于排雷与理解质地，不构成买卖信号。', cachedAt: iso(NOW) },
    fundamentalsLoading: false, fundamentalsError: '',
    ...over,
  }
}

const startOf = (html, marker) => html.indexOf(marker)
const blockOf = (html, marker, endMarker) => {
  const start = html.indexOf(marker)
  const end = endMarker ? html.indexOf(endMarker, start) : -1
  return start < 0 ? '' : html.slice(start, end < 0 ? undefined : end)
}

test('档案：页面带独立作用域、左浏览右详情，并带移动端切换器', { skip }, () => {
  const html = renderArchive(makeState())
  assert.ok(html.startsWith('<div class="archive-page">'), '应带独立页面作用域，样式不污染他页')
  assert.ok(html.includes('<div class="archive-layout"><aside class="panel archive-browser">'), '左浏览右详情双栏')
  assert.ok(html.includes('class="archive-detail"'), '详情区独立容器')
  assert.ok(html.includes('data-field="archive-query"'), '搜索框保留 data-field')
  assert.ok(html.includes('data-archive-picker'), '移动端下拉切换器')
  const picker = blockOf(html, '<label class="archive-mobile-picker">', '</label>')
  assert.ok(picker.includes('贵州茅台 · 600519.SH · 账本持仓'), '持仓标的在前并带分组标签')
  assert.ok(picker.includes('value="600519.SH" selected'), '默认选中当前标的')
  assert.ok(!picker.includes('value=""'), '已选中标的后不再保留可选的空占位项')
  const browser = blockOf(html, '<aside class="panel archive-browser">', '<div class="archive-detail">')
  assert.ok(browser.includes('实时持仓') && browser.includes('观察') && browser.includes('标的索引'), '左栏三段齐全')
  assert.ok(browser.includes('data-action="quick-check" data-code="600519.SH"'), '逐行快检入口保留')
  assert.ok(browser.includes('data-action="watch-remove-stale"'), '观察待清理批量入口保留')
})

test('档案：页头呈现名称、状态、最新结论与关键指标，操作入口保留', { skip }, () => {
  const html = renderArchive(makeState())
  const hero = blockOf(html, '<section class="panel symbol-summary">', '<div class="archive-workspace">')
  assert.ok(hero.includes('<h2 class="symbol-code">贵州茅台</h2>'), '标的名称为视觉主标题')
  assert.ok(hero.includes('<span class="symbol-ticker">600519.SH</span>'), '代码作为次级标签')
  assert.ok(hero.includes('symbol-verdict-label">最新结论') && hero.includes('stance-bullish'), '最新研究立场前置')
  assert.ok(hero.includes('<span>结论目标</span><b>1680</b>') && hero.includes('<span>结论止损</span><b>1380</b>'), '结论目标 / 止损保留')
  assert.ok(hero.includes('<b>3</b>条结论') && hero.includes('<b>3</b>次相关运行'), '结论数与相关运行数保留')
  assert.ok(hero.includes('持仓 100 股') && hero.includes('成本 1520.5'), '持仓与成本文案保留')
  assert.ok(hero.includes('data-action="ask-latest-report" data-code="600519.SH"'), '个股知识库入口保留')
  assert.ok(hero.includes('data-action="compare-add" data-code="600519.SH"'), '加入对比入口保留')
  assert.ok(!html.includes('fund-page-actions'), '不再重复渲染独立「刷新基本面」按钮（卡片内已有）')
})

test('档案：监控规则把执行价位提为核心，九项规则明细一个不少，命中态仍高亮', { skip }, () => {
  const html = renderArchive(makeState())
  const monitor = blockOf(html, '<section class="panel watch-monitor archive-monitor">', '<div class="archive-fund-slot">')
  assert.equal((monitor.match(/<div class="watch-fact(?: |")/g) || []).length, 3, '三格核心执行价位')
  assert.equal((monitor.match(/<div class="watch-fact-row(?: |")/g) || []).length, 6, '六行规则明细')
  for (const label of ['止盈目标 / 卖出', '止损价 / 止损量', '成本 / 股数', '建仓线 / 理想买点', '止盈依据', '止损依据', '加仓区间', '减仓线 / 移动止盈', '失效条件']) {
    assert.ok(monitor.includes(label), '原有关键字段保留：' + label)
  }
  assert.ok(monitor.includes('1680 · 40 股（40%）（收盘确认）') || (monitor.includes('1680 · 40 股（40%）') && monitor.includes('（收盘确认）')), '止盈口径保留')
  assert.ok(monitor.includes('（全清约亏') && monitor.includes('14,050') && monitor.includes('元）'), '全清亏损估算保留')
  assert.ok(monitor.includes('data-action="quick-check" data-code="600519.SH"'), '底部快检入口不丢')
  assert.ok(monitor.includes('data-action="watch-toggle-edit"') && monitor.includes('编辑规则'), '编辑规则入口保留')
  assert.ok(monitor.includes('data-watch-state') && monitor.includes('aria-label="档案状态"'), '状态机下拉保留')
  assert.ok(monitor.includes('data-action="watch-dist-mode" data-mode="target"') && monitor.includes('data-mode="stop"'), '距离口径切换保留')
  assert.ok(monitor.includes('class="watch-plan"') && monitor.includes('合计卖出 100 股') && monitor.includes('第 3 档'), '分批止盈计划保留')
  assert.ok(monitor.includes('class="watch-alert watch-sig-good') && monitor.includes('贵州茅台接近止盈目标'), '最近信号保留')
  const base = makeState()
  const hitRecord = { ...base.archiveRecords[0], id: 201, code: '000823.SZ', name: '超声电子', target: 21.5, stop: 18.6, thesis: 'PCB 订单环比改善但原材料成本压力上升，股价已跌破执行止损。' }
  const hitState = makeState({
    selectedCode: '000823.SZ', archiveRecords: [hitRecord],
    index: { ...base.index, records: [...base.index.records, hitRecord], codes: { ...base.index.codes, '000823.SZ': { name: '超声电子', records: [201], runs: [], reports: [] } } },
  })
  hitState.watchlist.items.push({ ...makeWatchItem(), code: '000823.SZ', name: '超声电子', monitor: { ...makeWatchItem().monitor, current_price: 17.43 }, position: emptyPosition({ cost: 18.855, shares: 5000, stop: 17.8, target: 21.5, stop_qty: 5000 }), watch: { ...makeWatchItem().watch, buy_low: 17.5, buy_high: 18.2, stop: 17.8, target: 21.5 } })
  const hitHtml = renderArchive(hitState)
  assert.ok(hitHtml.includes('class="watch-fact watch-hit-stop"'), '跌破止损时整格高亮')
  assert.ok(hitHtml.includes('watch-hit-bar is-stop') && hitHtml.includes('按规则离场 5000 股（整仓）'), '触发说明条给出动作')
  assert.ok(hitHtml.includes('data-action="watch-apply-proposal"'), '复核提案动作仍在 DOM（折叠不丢操作）')
})

test('档案：研究对照与止损复核默认收起，但折叠摘要和原有入口仍完整渲染', { skip }, () => {
  const html = renderArchive(makeState())
  const ruleFold = blockOf(html, '<details class="archive-fold rule-compare-fold"', '</details>')
  assert.ok(ruleFold.startsWith('<details class="archive-fold rule-compare-fold"'), '研究对照是可保持展开态的 details')
  assert.ok(!ruleFold.slice(0, ruleFold.indexOf('>') + 1).includes(' open'), '默认收起')
  assert.ok(ruleFold.includes('data-field="archive-rule-compare-600519.SH"'), 'data-field 带标的，切换标的不串展开态')
  assert.ok(ruleFold.includes('采用状态：已采用'), '摘要直接给出采用状态')
  assert.ok(ruleFold.includes('rule-compare-grid') && ruleFold.includes('最新研究结论') && ruleFold.includes('当前执行规则'), '展开后仍有完整对照')
  assert.ok(ruleFold.includes('data-action="watch-apply-proposal"') && ruleFold.includes('data-action="watch-open-edit"'), '提案与复核入口仍在 DOM')
  const stopFold = blockOf(html, '<details class="panel archive-fold-panel stop-review-fold"', '</details>')
  assert.ok(stopFold.includes('data-field="archive-stop-review-600519.SH"'), '止损复核折叠可跨重绘保持')
  assert.ok(!stopFold.slice(0, stopFold.indexOf('>') + 1).includes(' open'), '止损复核默认收起')
  assert.ok(stopFold.includes('1 条记录') && stopFold.includes('趋势未破'), '摘要数量与记录正文保留')
  assert.ok(stopFold.includes('data-stop-review-field="reason"') && stopFold.includes('data-stop-review-field="newInvalidCondition"') && stopFold.includes('data-stop-review-field="reviewUntil"') && stopFold.includes('记录人工复核'), '复核表单仍在 DOM')
})

test('档案：结论链最新一条完整展开，更早结论折叠但全部记录、差异与报告入口不丢', { skip }, () => {
  const html = renderArchive(makeState())
  const timeline = blockOf(html, '<div class="timeline">', '<section class="panel archive-runs-panel">')
  assert.ok(timeline.includes('<article class="timeline-card is-current">'), '最新一条直接可读')
  assert.ok(timeline.includes('立场由持有上调为买入') && timeline.includes('跌破关键支撑且收盘无法收回'), '最新结论的差异与失效条件保留')
  assert.equal((timeline.match(/<details class="timeline-history"/g) || []).length, 2, '其余两条历史结论折叠')
  assert.equal((timeline.match(/<article class="timeline-card/g) || []).length, 3, '三条记录仍在 DOM，展开即可看')
  assert.ok(timeline.includes('data-field="archive-history-600519.SH-102"') && timeline.includes('data-field="archive-history-600519.SH-103"'), '折叠 data-field 带标的与记录 id')
  assert.ok(timeline.includes('目标 <b>1620</b>') && timeline.includes('止损 <b>1340</b>'), '历史摘要露目标 / 止损')
  assert.ok(timeline.includes('data-action="open-report-id" data-id="rep-2"'), '历史报告阅读入口仍在')
  assert.ok(!timeline.includes('undefined'), '不渲染 undefined')
  const empty = renderArchive(makeState({ selectedCode: '601318.SH', archiveRecords: [] }))
  assert.ok(empty.includes('暂无结构化结论'), '无结论给出空态')
  assert.ok(!empty.includes('timeline-card'), '无结论时不伪造时间线卡片')
})

test('档案：相关运行默认收起成摘要，展开后仍有表格、知识库与报告入口', { skip }, () => {
  const html = renderArchive(makeState())
  const runs = blockOf(html, '<section class="panel archive-runs-panel">')
  assert.ok(runs.includes('data-field="archive-runs-600519.SH"'), '运行记录折叠带 data-field')
  assert.ok(!runs.slice(0, runs.indexOf('>', runs.indexOf('<details')) + 1).includes(' open'), '默认收起，不把首屏拉长')
  assert.ok(runs.includes('3 次 · 最近'), '摘要给出次数与最近时间')
  assert.ok(runs.includes('<tbody>') && (runs.match(/class="clickable-row"/g) || []).length === 3, '三条运行记录仍在 DOM')
  assert.ok(runs.includes('data-action="ask-report" data-path="C:/reports/r1.md" data-code="600519.SH"'), '个股知识库入口保留')
  assert.ok(runs.includes('data-action="open-run" data-id="1"'), '运行报告入口保留')
  assert.ok(runs.includes('失败') && runs.includes('成功'), '失败与成功状态保留')
})

test('档案：观察标的展示观察期事实，未建档标的保留建立观察档案入口', { skip }, () => {
  const observe = renderArchive(makeState({ selectedCode: '601318.SH', archiveRecords: [] }))
  const monitor = blockOf(observe, '<section class="panel watch-monitor archive-monitor">', '<div class="archive-fund-slot">')
  for (const label of ['买入区间', '触发条件', '有效期', '理想买点 / 购买仓位数', '失效价', '结论目标 / 止损', '失效条件', '核心逻辑']) {
    assert.ok(monitor.includes(label), '观察期字段保留：' + label)
  }
  assert.ok(monitor.includes('51.5 ~ 54.5') && monitor.includes('突破后回到确认区') && monitor.includes('2026-12-20'), '观察期核心值保留')
  assert.ok(monitor.includes('52 / 600 股') && monitor.includes('49.8'), '理想买点 / 计划股数与失效价保留')
  assert.ok(!monitor.includes('class="watch-plan"'), '观察期不渲染分批止盈计划')
  assert.ok(observe.includes('采用状态：暂无同步记录'), '观察标的没有同步记录时如实显示')
  const observeHero = blockOf(observe, '<section class="panel symbol-summary">', '</section>')
  assert.ok(observeHero.includes('class="symbol-verdict is-empty"') && observeHero.includes('暂无结构化结论'), '无结论时头部如实显示，不靠时间线空态兜底')
  const unbuilt = renderArchive(makeState({ selectedCode: '300750.SZ', archiveRecords: [], watchlist: { updated_at: iso(NOW), items: [], alerts: [], unread: 0 } }))
  assert.ok(unbuilt.includes('尚未进入标的档案') && unbuilt.includes('data-action="watch-create" data-code="300750.SZ"') && unbuilt.includes('建立观察档案'), '未建档分支保留建立入口')
  assert.ok(unbuilt.includes('300750.SZ') || unbuilt.includes('宁德时代'), '名称仍展示')
})

test('档案：加载 / 错误 / 未选择状态与特殊字符都按既有边界渲染', { skip }, () => {
  const loading = renderArchive(makeState({ index: null, indexLoading: true }))
  assert.ok(loading.includes('page-skeleton'), '索引加载中显示骨架屏')
  const failed = renderArchive(makeState({ index: null, indexLoading: false, indexError: '连接失败' }))
  assert.ok(failed.includes('暂时无法读取标的索引') && failed.includes('连接失败'), '索引失败保留错误说明')
  const none = renderArchive(makeState({ selectedCode: null, archiveRecords: [] }))
  assert.ok(none.includes('archive-mobile-picker') && none.includes('选择一个标的'), '未选择时仍能通过移动端下拉进入')
  assert.ok(none.includes('<option value="" selected>选择一个标的…</option>'), '未选择时下拉以占位项开头')
  assert.ok(none.includes('class="panel archive-placeholder"'), '未选择时保留占位空态')
  const xss = makeState({
    holdings: { positions: [], account: { total_asset: 1 }, updated_at: iso(NOW) },
    archiveRecords: [{ ...makeState().archiveRecords[0], thesis: '<img src=x onerror=alert(1)> 核心论据' }],
    index: {
      ...makeState().index,
      codes: { ...makeState().index.codes, '600519.SH': { name: '<script>bad</script>', records: [101, 102, 103], runs: [1, 2, 3], reports: ['rep-1', 'rep-2'] } },
    },
    watchlist: { updated_at: iso(NOW), items: [makeWatchItem()], alerts: [], unread: 0 },
  })
  const escaped = renderArchive(xss)
  assert.ok(!escaped.includes('<script>bad</script>') && !escaped.includes('<img src=x'), '名称与论据转义，不注入 HTML')
  assert.ok(escaped.includes('&lt;script&gt;bad&lt;/script&gt;') && escaped.includes('&lt;img src=x'), '原文本以转义形式保留')
})

test('档案：编辑规则展开时保留全部字段与 data-field，保存 / 取消动作不变', { skip }, () => {
  const html = renderArchive(makeState({ watchEditOpen: true }))
  const monitor = blockOf(html, '<section class="panel watch-monitor archive-monitor">', '<div class="archive-fund-slot">')
  assert.ok(monitor.includes('<div class="watch-edit">') && monitor.includes('编辑监控规则'), '展开编辑表单')
  for (const field of ['name', 'buy_low', 'buy_high', 'watch_until', 'trigger.kind', 'trigger.low', 'trigger.high', 'trigger.reference', 'ideal_buy', 'buy_qty', 'stop', 'invalidate_if', 'pos.cost', 'pos.shares', 'pos.target', 'pos.target_basis_type', 'pos.target_qty', 'pos.target_2', 'pos.target_2_qty', 'pos.target_3', 'pos.target_3_qty', 'pos.stop_qty', 'pos.stop', 'pos.stop_basis_type', 'pos.add_low', 'pos.add_high', 'pos.trim_line', 'pos.trailing_stop']) {
    assert.ok(monitor.includes(`data-watch-field="${field}"`) || (field === 'trigger.kind' && monitor.includes('data-watch-field="trigger.kind"')), '编辑字段不丢：' + field)
  }
  assert.ok(monitor.includes('data-action="watch-save" data-code="600519.SH"') && monitor.includes('保存监控规则'), '保存按钮保留')
  assert.ok(monitor.includes('data-action="watch-toggle-edit"') && monitor.includes('收起编辑'), '收起按钮保留')
  assert.ok(monitor.includes('data-watch-notify'), '通知勾选保留')
})
