// 跟踪复盘视图（v1.0.0）：判断质量页主视图的静态渲染守卫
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

function loadModule(entry, name) {
  let esbuild
  try {
    const viteEntry = require0.resolve('vite', { paths: [webDir] })
    esbuild = createRequire(viteEntry)('esbuild')
  } catch { return null }
  const out = path.join(os.tmpdir(), `dsh-invest-${name}-${process.pid}.cjs`)
  esbuild.buildSync({ entryPoints: [path.join(webDir, 'src', entry)], bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'silent' })
  const mod = createRequire(import.meta.url)(out)
  try { fs.rmSync(out, { force: true }) } catch { /* 临时文件 */ }
  return mod
}
const mod = loadModule('tracking-review.ts', 'tracking-review-view')
const backtestMod = loadModule('backtest.ts', 'backtest-view-v100')
const renderTrackingView = mod?.renderTrackingView
const renderQualityTabs = mod?.renderQualityTabs
const renderBacktest = backtestMod?.renderBacktest
const skip = renderTrackingView ? false : 'web 依赖未安装，跳过跟踪复盘视图测试'

function makeTracking(over = {}) {
  return {
    ok: true, generatedAt: '2026-12-16T07:50:00.000Z', latestConclusionAt: '2026-12-16T04:00:00.000Z',
    market: { label: '上证指数', date: '2026-12-14', close: 3632.59, ma20: 3599.94, ma60: 3700.67, ret20Pct: 0.83, ret60Pct: -10.79, regime: '上行', enough: true },
    pool: {
      total: 2, boughtCount: 1, holdingCount: 1, watchingCount: 1, soldCount: 0, staleCount: 0, noDataCount: 0,
      items: [
        {
          code: '600118.SH', name: '中国卫星<b>', bought: true, held: true, sold: false, status: '持有中', coverage: 'covered',
          firstTs: '2026-11-12T02:00:00.000Z', lastTs: '2026-12-14T02:23:23.000Z', firstDate: '2026-11-12', latestDate: '2026-12-14', signalCount: 19,
          latest: { ts: '2026-12-14T02:23:23.000Z', date: '2026-12-14', stage: '市场重点消息获取师', stance: '减仓', actionNote: '反弹49.9-50.3减250股', thesis: '论据<script>alert(1)</script>', stop: 49.18, target: 53.31, buyLow: null, buyHigh: null, confidence: 0.62, invalidateIf: '跌破47.02', watchUntil: null, report: '' },
          price: { lastDate: '2026-12-15', last: 48.91, sinceFirstDate: '2026-11-12', retSinceFirstPct: -14.3, maxHighPct: 12.1, minLowPct: -16.5, indexRetPct: 1.8 },
          path: { entryKind: 'afterClose', entryDate: '2026-12-15', entryPrice: 49.32, stop: 49.18, target: 53.31, levels: true, ret5Pct: 1.2, ret10Pct: null, ret20Pct: null, mfePct: 3.1, maePct: -1.4, firstHit: 'stop', daysToFirst: 2, whipsaw: true, sellEarlyPct: null, mature: false },
          holding: { shares: 700, cost: 52.885, pnlPct: -7.52, weightPct: 27.62, marketValue: 34237, stop: 49.18, target: 54.42, costSource: 'screenshot' },
          timeline: [{ ts: '2026-12-14T02:23:23.000Z', date: '2026-12-14', stage: '市场重点消息获取师', stance: '减仓', actionNote: '反弹减仓', thesis: '论据', stop: 49.18, target: 53.31, buyLow: null, buyHigh: null, confidence: 0.62, report: '', ret5Pct: -2.1, ret20Pct: null, status: 'ok', firstHit: 'stop', daysToFirst: 2, entryKind: 'afterClose' }],
        },
        {
          code: '588710.SH', name: '科创半导体设备ETF', bought: true, held: true, sold: false, status: '持有中', coverage: 'uncovered',
          firstTs: null, lastTs: null, firstDate: '', latestDate: '', signalCount: 0, latest: null,
          price: { lastDate: '2026-12-15', last: 0.843, sinceFirstDate: '', retSinceFirstPct: null, maxHighPct: null, minLowPct: null, indexRetPct: null },
          path: null, holding: { shares: 26800, cost: 0.835, pnlPct: 0.96, weightPct: 18.23, marketValue: 22592.4, stop: null, target: null, costSource: 'screenshot' }, timeline: [],
        },
      ],
    },
    exitReview: {
      evaluated: 43, levelEvaluated: 41, skipped: { noData: 0, pendingBase: 82, notTriggered: 36, shortWindow: 50, notLong: 62, noDaily: 0 },
      outcome: { n: 41, firstStop: 30, firstTarget: 5, sameDay: 0, neither: 6, whipsaw: 13, whipsawRate: 43.3, sellEarlyAvg: 4.71, sellEarlyN: 5, sellEarlyMax: 20.2, avgMfe: 7.94, avgMae: -11.04, avgRet20: -1.91, targetRate: 12.2, stopRate: 73.2, thin: false },
      byRegime: [
        { regime: '上行', n: 0, firstStop: 0, firstTarget: 0, sameDay: 0, neither: 0, whipsaw: 0, whipsawRate: null, sellEarlyAvg: null, sellEarlyN: 0, sellEarlyMax: null, avgMfe: null, avgMae: null, avgRet20: null, targetRate: null, stopRate: null, thin: true },
        { regime: '下行', n: 38, firstStop: 28, firstTarget: 4, sameDay: 0, neither: 6, whipsaw: 12, whipsawRate: 42.9, sellEarlyAvg: 0.83, sellEarlyN: 4, sellEarlyMax: 3.33, avgMfe: 6.44, avgMae: -10.92, avgRet20: -2.27, targetRate: 10.5, stopRate: 73.7, thin: false },
      ],
      byStopWidth: [{ label: '<5%（偏窄）', n: 19, firstStop: 13, firstTarget: 3, whipsawRate: 38.5, avgRet20: -0.18, avgMfe: 7.99, avgMae: -9.2 }],
      rules: [
        { key: 'fixed8', label: '固定止损 -8%', overall: { n: 43, avgReturn: -3.71, winRate: 27.9, winRateCI: null, stopRate: 58.1, whipRate: 44, earlyN: 25, whipCount: 11, furtherUpsideAvg: null, wins: 12, rets: 43 }, byRegime: [] },
        { key: 'target', label: '到目标价止盈，否则 20 日到期', overall: { n: 41, avgReturn: -1.08, winRate: 41.5, winRateCI: null, stopRate: 0, whipRate: null, earlyN: 0, whipCount: 0, furtherUpsideAvg: 8.24, wins: 17, rets: 41 }, byRegime: [] },
      ],
      evidence: ['下行市 38 条带止损止盈的信号（≥30 条）：先触止损 28 次、先到止盈 4 次。', '震荡市 3 条…不足 30 条，仅作记录。'],
      regimeLabels: ['上行', '震荡', '下行'],
    },
    real: {
      positions: [
        { code: '600118.SH', name: '中国卫星', shares: 700, cost: 52.885, price: 48.91, priceSource: '账本现价', pnlPct: -7.516, marketValue: 34237, weightPct: 27.62, stop: 49.18, target: 54.42, stopSource: '标的档案', targetSource: '标的档案', aiStop: 49.18, aiTarget: 53.31, aiStance: '减仓', aiStage: '市场重点消息获取师', aiDate: '2026-12-14', aiAction: '反弹减仓', stopDistancePct: -0.5, targetDistancePct: 11.3,
          flags: [{ tone: 'bad', text: '现价 48.91 已跌破止损线 49.18（低 0.5%）' }, { tone: 'warn', text: '单票权重 27.62% 超过 20% 上限' }, { tone: 'warn', text: 'AI 最新（2026-12-14 市场重点消息获取师）：减仓 — 反弹减仓' }] },
      ],
      sells: [{ ts: '2026-12-07T06:08:04.000Z', date: '2026-12-07', code: '002815.SZ', name: '崇达技术', action: 'watch-sync', watchAction: '清仓', hasSettlement: true, price: 17.11, priceSource: 'current', estimated: true, shares: 700, cost: 10.329, realized: 4746.7, realizedPct: 65.65, amount: 11977, afterAvailable: true, afterPct: -7.07, afterDate: '2026-12-15', aiDate: '2026-12-07', aiStage: '股票深度分析师', aiStance: '减仓', aiAction: '先兑现一部分' }],
      removals: [{ ts: '2026-12-07T06:08:04.000Z', date: '2026-12-07', code: '002815.SZ', name: '崇达技术', action: 'watch-sync', watchAction: '', hasSettlement: true, price: 17.11, priceSource: 'current', estimated: true, shares: 700, cost: 10.329, realized: 4746.7, realizedPct: 65.65, amount: 11977, afterAvailable: true, afterPct: -7.07, afterDate: '2026-12-15', aiDate: null, aiStage: null, aiStance: null, aiAction: null }],
      totals: { sellCount: 1, userPriceCount: 0, estimatedCount: 1, realizedEstimated: 4746.7, realizedKnownCount: 1, removalCount: 1 },
      caveats: ['账本卖出只有按现价估算的记录，不是券商成交价。'],
    },
    plans: [
      { code: '600118.SH', name: '中国卫星', status: '持有中', regime: '上行', evidenceRegime: '全部市况', latestDate: '2026-12-14', latestStage: '市场重点消息获取师', stance: '减仓', actionNote: '反弹减仓', thesis: '', stop: 49.18, target: 53.31, buyLow: null, buyHigh: null, horizonDays: 20, sampleN: 41, thin: false, targetHitRate: 41.5, stopWhipRate: 44, basis: '当前「上行」市况暂无到期样本，改用全部市况；固定 -8% 止损平均 -3.71%', invalidateIf: '跌破 47.02' },
    ],
    noteDraft: { title: '跟踪复盘 2026-12-14（上行）', kind: '复盘', tags: [], body: '市场：上证 3632.59。' },
    caveats: ['口径：以结论日之后第一个交易日的收盘为基准。'],
    ...over,
  }
}
function makeState(over = {}) {
  return {
    qualityTab: 'tracking', trackingFilter: 'all', tracking: makeTracking(), trackingLoading: false, trackingError: '', trackingSaving: false,
    backtest: null, backtestLoading: false, backtestError: '', audit: null, auditLoading: false, auditError: '',
    strategyTrials: null, strategyTrialsLoading: false, strategyTrialsError: '', opportunity: null, opportunityLoading: false, opportunityError: '',
    backfillRunning: false, importRunning: false, qualityDim: 'stage', ...over,
  }
}

test('页签：跟踪复盘默认选中，命中统计未选且 tabindex=-1', { skip }, () => {
  const html = renderQualityTabs(makeState())
  assert.match(html, /role="tablist"/)
  assert.match(html, /id="quality-tab-tracking"[^>]*aria-selected="true"[^>]*aria-controls="quality-panel-tracking"[^>]*data-action="quality-tab" data-tab="tracking"/)
  assert.match(html, /id="quality-tab-stats"[^>]*aria-selected="false"[^>]*aria-controls="quality-panel-stats"[^>]*tabindex="-1"/)
})

test('跟踪复盘：市场状态、筛选计数、跟踪池与未覆盖标的、转义与时间线', { skip }, () => {
  const html = renderTrackingView(makeState())
  assert.match(html, /市场状态 · 上证指数/)
  assert.match(html, /tr-market-regime">上行</)
  assert.match(html, /20 日涨跌 <b class="value-up">\+0\.83%<\/b>/)
  assert.match(html, /买过<span>1<\/span>/)
  assert.match(html, /未买<span>1<\/span>/)
  assert.match(html, /data-field="tracking-stock-600118\.SH"/)
  assert.match(html, /data-field="tracking-stock-588710\.SH"/)
  assert.ok(!html.includes('<script>alert(1)</script>'), '结论论据必须转义')
  assert.ok(!html.includes('中国卫星<b>'), '股票名必须转义')
  assert.match(html, /结论库无此标的记录/)
  assert.match(html, /结论时间线（最近 1 条）/)
  assert.match(html, /入选以来/)
})

test('退出复盘：KPI、市况分组、规则对比、小样本提示与存入悟道按钮', { skip }, () => {
  const html = renderTrackingView(makeState())
  assert.match(html, /已到期多头信号<\/span><strong>43<\/strong>/)
  assert.match(html, /先触止损<\/span><strong>30<\/strong>/)
  assert.match(html, /止损后收回<\/span><strong>13\/30<\/strong>/)
  assert.match(html, /固定止损 -8%/)
  assert.match(html, /11\/25（44%）/)
  assert.match(html, /到目标价止盈，否则 20 日到期/)
  assert.match(html, /不足 30 条，仅作记录/)
  assert.match(html, /<strong>上行<\/strong> <em class="tr-thin">仅记录<\/em>/)
  assert.match(html, /data-action="save-review-note"/)
  assert.match(html, /保存复盘至悟道/)
})

test('我的实盘：持仓事实提示 + 卖出标「按现价估算」与卖出后走势', { skip }, () => {
  const html = renderTrackingView(makeState())
  assert.match(html, /现价 48\.91 已跌破止损线 49\.18/)
  assert.match(html, /单票权重 27\.62% 超过 20% 上限/)
  assert.match(html, /按现价估算/)
  assert.match(html, /成交价录入|估算已实现/)
  assert.match(html, /-7\.07%/)
  assert.match(html, /全部移除记录（1 次）/)
})

test('下次计划、口径限制与保存中禁用态', { skip }, () => {
  const html = renderTrackingView(makeState())
  assert.match(html, /下次参考计划/)
  assert.match(html, /参考止损 <b>49\.18<\/b>/)
  assert.match(html, /当前「上行」市况暂无到期样本，改用全部市况/)
  assert.match(html, /口径与限制/)
  const saving = renderTrackingView(makeState({ trackingSaving: true }))
  assert.match(saving, /data-action="save-review-note" disabled/)
})

test('错误态：无数据提示重试；刷新失败保留旧数据并显示错误条', { skip }, () => {
  const noData = renderTrackingView(makeState({ tracking: null, trackingError: 'boom' }))
  assert.match(noData, /跟踪复盘读取失败/)
  assert.match(noData, /data-action="tracking-refresh">[^<]*<svg/)
  const stale = renderTrackingView(makeState({ trackingError: '请求超时' }))
  assert.match(stale, /刷新失败：请求超时；以下为上次成功读取的数据/)
  assert.match(stale, /data-field="tracking-stock-600118\.SH"/)
})

test('判断质量分发：qualityTab=tracking 渲染跟踪复盘；未设或 stats 渲染原命中统计', { skip: skip || !renderBacktest ? 'web 依赖未安装' : false }, () => {
  const tracking = renderBacktest(makeState({ qualityTab: 'tracking' }))
  assert.match(tracking, /跟踪复盘/)
  assert.match(tracking, /tr-market/)
  const stats = renderBacktest(makeState({ qualityTab: undefined }))
  assert.match(stats, /尚无回测数据/)
  assert.match(stats, /role="tabpanel" id="quality-panel-stats"/)
})

test('跟踪复盘：现价显示实时行情时间与来源，取不到实时行情时标明日线收盘', { skip }, () => {
  const t = makeTracking()
  t.pool.items[0].price = { ...t.pool.items[0].price, last: 49.78, lastDate: '2026-12-16', lastTime: '16:02', priceSource: '实时行情' }
  const html = renderTrackingView(makeState({ tracking: t }))
  assert.match(html, /现价 <b>49\.78<\/b><small>2026-12-16 16:02 · 实时<\/small>/)
  const fallback = makeTracking()
  fallback.pool.items[0].price = { ...fallback.pool.items[0].price, priceSource: '日线收盘' }
  const html2 = renderTrackingView(makeState({ tracking: fallback }))
  assert.match(html2, /现价 <b>48\.91<\/b><small>2026-12-15 · 收盘<\/small>/)
})

test('跟踪池为卡片栏、默认收起并可展开：概览指标给数量与状态，页内导航可直达退出复盘/实盘/计划', { skip }, () => {
  const html = renderTrackingView(makeState())
  assert.match(html, /<section class="panel tr-section tr-pool-section">/)
  assert.match(html, /<details class="tr-pool-fold" data-field="tracking-pool">/)
  assert.ok(!/data-field="tracking-pool"[^>]*open/.test(html), '跟踪池默认收起，不再把后面的内容顶到很下面')
  assert.match(html, /<div class="tr-pool-stats" aria-label="跟踪池概览"><span class="tr-stat"><b>2<\/b><small>全部<\/small><\/span><span class="tr-stat"><b>1<\/b><small>买过<\/small><\/span><span class="tr-stat"><b>1<\/b><small>持有中<\/small><\/span><span class="tr-stat"><b>1<\/b><small>观察中<\/small><\/span><span class="tr-stat"><b>0<\/b><small>已卖出<\/small><\/span><span class="tr-stat"><b>0<\/b><small>已过期<\/small><\/span><\/div>/)
  assert.match(html, /展开名单（2）/)
  assert.match(html, /收起名单/)
  assert.match(html, /id="tr-pool-body"/)
  assert.match(html, /data-action="scroll-to" data-target="tr-pool-body">跟踪池<b>2<\/b>/)
  assert.match(html, /data-action="scroll-to" data-target="tr-exit">退出复盘/)
  assert.match(html, /data-action="scroll-to" data-target="tr-real">我的实盘<b>1<\/b>/)
  assert.match(html, /data-action="scroll-to" data-target="tr-plans">下次参考计划<b>1<\/b>/)
  assert.match(html, /id="tr-exit"/); assert.match(html, /id="tr-real"/); assert.match(html, /id="tr-plans"/)
  assert.match(html, /data-field="tracking-stock-600118\.SH"/, '收起时名单仍在 DOM 里，展开即可见')
  assert.match(html, /data-field="tracking-stock-588710\.SH"/)
})
