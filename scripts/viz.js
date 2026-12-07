#!/usr/bin/env node
// -*- coding: utf-8 -*-
/**
 * 基本面分位 / 五维 / 资金结构 / 持仓权重 / 多标的对比 → SVG 图表 + 可直接引用的 digest
 *
 * 用法:
 *   node viz.js fundamentals <ts_code>                   行业分位 + 五维雷达 + 资金结构
 *   node viz.js portfolio                                持仓权重环形（含现金）
 *   node viz.js compare <code> <code> [...] [--max=N]    多标的对比柱（转调 compare_pack.js）
 *
 * 输出（stdout，单行 JSON）: { ok, charts:[{type,svg,json}], digest, warnings }
 * digest 里的数字全部由本脚本计算，模型只引用、不重算，也不手写 SVG/JSON。
 *
 * 依赖: 本机 python + scripts/chart.py（SVG 渲染）、.dsh-invest/cache/{fundamentals,pack}、.dsh-invest/持仓.json
 */
'use strict'
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { spawnSync } = require('child_process')

const BASE = process.env.DSH_INVEST_BASE_DIR || path.resolve(__dirname, '..')
const CHARTS_DIR = path.join(BASE, '.dsh-invest', 'charts')
const FUND_DIR = path.join(BASE, '.dsh-invest', 'cache', 'fundamentals')
const PACK_DIR = path.join(BASE, '.dsh-invest', 'cache', 'pack')
const HOLDINGS = path.join(BASE, '.dsh-invest', '持仓.json')
const CHART_PY = path.join(__dirname, 'chart.py')
const MIN_PEERS = 20   // 与 packages/dsh-invest/lib/fundamentals.js:13 同口径：评级打分门槛 +「样本偏小」标注 + 口径钉子
// 展示门槛：<5 只排名几乎无意义，仍标未校验不出图；5–19 只照常出图并标「样本偏小」。
// 图给数字、评级不给分：lib/fundamentals.js 与工作台仍按 MIN_PEERS=20 跳过打分。
const MIN_PEERS_DISPLAY = 5

const warnings = []
const die = (msg) => { warnings.push(String(msg)); console.log(JSON.stringify({ ok: false, error: String(msg).slice(0, 400), charts: [], digest: '', warnings })); process.exit(0) }
const num = (v) => { if (v === null || v === undefined || v === '') return null; const f = Number(v); return isFinite(f) ? f : null }
const round = (v, d = 2) => (v === null || !isFinite(v)) ? null : Math.round(v * 10 ** d) / 10 ** d

// 快照选取：basic/fina 取最新一份；db 取最新且 rows 非空的一份（实测 db_20261206.json 为 {"rows":[]}）
function pickSnapshot(prefix, requireRows) {
  let files = []
  try { files = fs.readdirSync(FUND_DIR).filter((f) => new RegExp('^' + prefix + '_\\d+\\.json$').test(f)).sort().reverse() } catch (e) { return null }
  for (const f of files) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(FUND_DIR, f), 'utf8'))
      if (Array.isArray(j.rows) && (!requireRows || j.rows.length)) return { file: f, date: (f.match(/_(\d+)\.json$/) || [])[1] || '', rows: j.rows }
    } catch (e) { /* 坏文件跳过 */ }
  }
  return null
}

// 分位：与 lib/fundamentals.js:96 percentileRank 同口径（低于自己的样本占比；higherIsBetter=false 时取 100-pct）
// minPeers：样本下限。默认 MIN_PEERS（评级口径）；展示调用传 MIN_PEERS_DISPLAY。
function percentileRank(values, value, higherIsBetter = true, minPeers = MIN_PEERS) {
  const mine = num(value)
  if (mine === null) return null
  const vals = (Array.isArray(values) ? values : []).map(num).filter((v) => v !== null)
  if (vals.length < minPeers) return null
  let below = 0
  for (const v of vals) if (v < mine) below += 1
  const pct = (below / vals.length) * 100
  return round(higherIsBetter ? pct : 100 - pct, 2)
}

const dedupeByCode = (rows) => {   // 同报告期多条按 ann_date 取最新
  const map = new Map()
  for (const r of rows) { const c = String(r.ts_code || '').toUpperCase(); if (!c) continue; const p = map.get(c); if (!p || String(r.ann_date || '0') > String(p.ann_date || '0')) map.set(c, r) }
  return map
}

function render(payload, name) {
  fs.mkdirSync(CHARTS_DIR, { recursive: true })
  const jPath = path.join(CHARTS_DIR, name + '.json'), sPath = path.join(CHARTS_DIR, name + '.svg')
  fs.writeFileSync(jPath, JSON.stringify(payload))
  const py = spawnSync('python', [CHART_PY, jPath, sPath], { encoding: 'utf8', timeout: 60000 })
  const out = String(py.stdout || '').trim()
  // python 缺失/被杀时 stdout 为空且没有 j.error：兜底取 spawn 错误或 stderr，避免 warning 变成「渲染失败: 」空尾巴
  const fallback = String((py.error && (py.error.message || py.error)) || py.stderr || '').slice(0, 160)
  let ok = false, msg = ''
  try { const j = JSON.parse(out.split('\n').filter(Boolean).pop() || '{}'); ok = j.ok === true; msg = ok ? '' : String(j.error || '') } catch (e) { msg = 'chart.py 输出无法解析' }
  if (!ok) {
    warnings.push(name + ' 渲染失败: ' + (msg || fallback || '未知错误').slice(0, 160))
    try { fs.rmSync(jPath) } catch (e) { /* 孤儿 JSON 删不掉不影响结论 */ }
    return null
  }
  return { type: payload.type, svg: sPath.replace(/\\/g, '/'), json: jPath.replace(/\\/g, '/') }
}

// ---------- 通用小工具 ----------
const up = (code) => String(code || '').trim().toUpperCase()
const f2 = (v) => (v === null || v === undefined || !isFinite(v)) ? '—' : Number(v).toFixed(2)
// 图头「样本 N 只」与表内每行「样本」同源：取已出分位项的最小有效样本，不拿同业总数冒充
// （严格 min(全部项) 在 db 缺失时会把图头写成「样本 0 只」，反而误导；未校验项各自在图上与表内标注）
const drawnSample = (metrics) => { const drawn = metrics.filter((m) => m.pct !== null); return drawn.length ? Math.min(...drawn.map((m) => m.sample)) : 0 }
// 反向指标（PE/PB/资产负债率）本股 ≤0 时分位不适用：亏损（PE≤0）/ 净资产为负（PB≤0）若照常算，
// below=0 → 100−0=100，会把亏损股写成「估值行业最优」。与 lib/fundamentals.js:200-210「亏损股不参与估值评分」同向。
const NA_NOTE = '亏损/净资产为负，分位不适用'
const pctCell = (m) => (m.pct !== null ? f2(m.pct) : (m.na ? '未校验（' + m.na + '）' : '未校验'))
const rankCell = (m) => (m.rank === null || m.rank === undefined ? '—' : m.rank + '/' + m.sample)
const SMALL_NOTE = (n) => '同业样本仅 ' + n + ' 只（<' + MIN_PEERS_DISPLAY + '），不给出分位与排名'
// 图头「样本偏小」提示：N = 已出分位项的最小样本（与 sample 字段同源）
const smallNote = (metrics) => { const n = drawnSample(metrics); return (n > 0 && n < MIN_PEERS) ? '同业仅 ' + n + ' 只，样本偏小，仅供参考' : '' }

// ---------- 资金结构（东财四档，缺字段退到净流入占比） ----------
function moneyflow(me, key, name) {
  let rows = null
  try {
    const files = fs.readdirSync(PACK_DIR).filter((f) => f.startsWith('pack_' + key + '_') && f.endsWith('.json')).sort().reverse()
    for (const f of files) {
      const j = JSON.parse(fs.readFileSync(path.join(PACK_DIR, f), 'utf8'))
      if (Array.isArray(j.moneyflow_dc) && j.moneyflow_dc.length) { rows = j.moneyflow_dc; break }
    }
  } catch (e) { /* 无 pack 缓存 */ }
  if (!rows) { warnings.push('资金结构跳过：缺少 ' + key + ' 的 pack 缓存（moneyflow_dc）'); return null }
  const mf = rows.slice().sort((a, b) => String(a.trade_date).localeCompare(String(b.trade_date))).pop() || {}
  const title = (name || me) + ' ' + me + ' 资金结构 ' + String(mf.trade_date || '')
  const tiers = [['超大单', 'buy_elg_amount'], ['大单', 'buy_lg_amount'], ['中单', 'buy_md_amount'], ['小单', 'buy_sm_amount']]
    .map(([label, k]) => ({ label, v: num(mf[k]) }))
  if (tiers.every((t) => t.v !== null)) {
    return {
      title, unit: '万元', note: '按绝对值占比，标签为净额（万元）',
      slices: tiers.map((t) => ({ label: t.label + ' ' + f2(t.v) + '万', value: Math.abs(t.v) })),
      lines: [tiers.map((t) => t.label + ' ' + f2(t.v) + ' 万').join(' ｜ ')],
    }
  }
  const rate = num(mf.net_amount_rate)
  if (rate === null) { warnings.push('资金结构跳过：moneyflow_dc 缺四档金额与 net_amount_rate（' + String(mf.trade_date || '') + '）'); return null }
  const abs = Math.abs(rate)
  return {
    title, unit: '%', note: '缺四档金额，按主力净流入占比口径',
    slices: [{ label: '主力净流入 ' + f2(rate) + '%', value: abs }, { label: '其余', value: round(100 - abs, 2) }],
    lines: ['主力净流入占比 ' + f2(rate) + '% ｜ 其余 ' + f2(100 - abs) + '%（缺四档金额，按净流入占比口径）'],
  }
}

// ---------- 基本面分位 / 五维 / 资金结构 ----------
function fundamentals(code) {
  const basic = pickSnapshot('basic')
  const fina = pickSnapshot('fina')
  const db = pickSnapshot('db', true)
  if (!basic || !fina) die('缺少 cache/fundamentals 快照（basic/fina）：先在工作台打开一次「基本面」页生成快照，或用 scripts/tushare_query.py 取数后存成 .dsh-invest/cache/fundamentals/{basic,fina}_<YYYYMMDD>.json（{"rows":[…]}）；本轮不额外取数')
  const me = up(code)
  const key = me.replace(/\./g, '_')
  const self = new Map(basic.rows.map((r) => [up(r.ts_code), r])).get(me) || null
  const industry = self ? String(self.industry || '') : ''
  const name = self ? String(self.name || '') : ''
  // 同业 = basic 中同 industry 的代码；本股查不到行业就没法定义同业，分位一律未校验
  // （本股缺失的 warning 在下面的降级分支里统一给，避免重复）
  const peerCodes = (self && industry)
    ? [...new Set(basic.rows.filter((r) => String(r.industry || '') === industry).map((r) => up(r.ts_code)))]
    : []
  const peerCount = peerCodes.length
  const finaMap = dedupeByCode(fina.rows)
  const dbMap = db ? new Map(db.rows.map((r) => [up(r.ts_code), r])) : new Map()
  const myFina = finaMap.get(me) || {}
  const myDb = dbMap.get(me) || {}
  const ocfToEps = (f) => { const o = num(f.ocfps), e = num(f.eps); return (o === null || e === null || e === 0) ? null : o / e }

  const metric = (label, get, higherIsBetter, unit, note) => {
    const vals = peerCodes.map((c) => num(get(finaMap.get(c) || {}, dbMap.get(c) || {}))).filter((v) => v !== null)
    const mine = num(get(myFina, myDb))
    const sample = vals.length
    // 展示口径：样本下限用 MIN_PEERS_DISPLAY（评级侧仍是 MIN_PEERS）
    let pct = percentileRank(vals, mine, higherIsBetter, MIN_PEERS_DISPLAY)
    // 同业排名（1 起）：正向 = 1 + 大于自己的个数；反向 = 1 + 小于自己的个数
    let rank = null
    if (mine !== null && sample > 0) {
      let better = 0
      for (const v of vals) if (higherIsBetter ? v > mine : v < mine) better += 1
      rank = 1 + better
    }
    let nt = note || ''
    let na = ''   // 分位为空的原因（写进 digest 单元格与 item note）
    if (!higherIsBetter && mine !== null && mine <= 0) { pct = null; rank = null; nt = NA_NOTE; na = NA_NOTE }
    else if (sample < MIN_PEERS_DISPLAY) { pct = null; rank = null; nt = SMALL_NOTE(sample); na = nt }
    else if (sample < MIN_PEERS) { nt = (nt ? nt + '；' : '') + '样本偏小' }
    return { label, unit: unit || '', note: nt, na, value: mine, pct, rank, sample, small: sample < MIN_PEERS }
  }
  const mPe = metric('PE_TTM', (f, d) => d.pe_ttm, false, '', '越低越好')
  const mPb = metric('PB', (f, d) => d.pb, false, '', '越低越好')
  const mRoe = metric('ROE', (f) => f.roe_yearly, true, '%')
  const mNpy = metric('净利同比', (f) => f.netprofit_yoy, true, '%')
  const mOry = metric('营收同比', (f) => f.or_yoy, true, '%')
  const mGpm = metric('毛利率', (f) => f.grossprofit_margin, true, '%')
  const mOcf = metric('现金流', (f) => ocfToEps(f), true)
  const mDebt = metric('偿债', (f) => f.debt_to_assets, false)
  const disp = (m) => (m.value === null ? '—' : f2(m.value) + m.unit)

  const charts = []
  const lines = ['【基本面分位（脚本计算，直接引用，勿重算）】']
  lines.push(me + ' ' + (name || '') + ' ｜ 行业 ' + (industry || '—') + ' ｜ 同业样本 ' + peerCount + ' 只'
    + ' ｜ 财务期 ' + String(myFina.end_date || fina.date) + ' ｜ 估值日 ' + (db ? db.date : '缺失（PE/PB 未校验）'))

  const six = [mPe, mPb, mRoe, mNpy, mOry, mGpm]
  const axes = [
    { label: '成长', m: mNpy }, { label: '估值', m: mPe }, { label: '盈利质量', m: mRoe },
    { label: '现金流', m: mOcf }, { label: '偿债', m: mDebt },
  ].filter((a) => a.m.pct !== null)
  const canPct = peerCount >= MIN_PEERS_DISPLAY && six.some((m) => m.pct !== null)
  const canRadar = peerCount >= MIN_PEERS_DISPLAY && axes.length >= 3

  if (!canPct && !canRadar) {
    // 降级（保持现有口径）：不出 pct/radar，warnings 与 digest 标未校验。
    // warning 与 digest 用同一个三岔判断，避免「同业样本 10 只（<5）」这种自相矛盾的话回给模型。
    if (!self) warnings.push('本股不在 basic 快照（' + basic.file + '），行业未知，分位未校验')
    else if (peerCount < MIN_PEERS_DISPLAY) warnings.push('同业样本 ' + peerCount + ' 只（<' + MIN_PEERS_DISPLAY + '），分位未校验')
    else warnings.push('各项有效样本均不足 ' + MIN_PEERS_DISPLAY + ' 只（最少 ' + Math.min(...six.map((m) => m.sample)) + ' 只），分位未校验')
    lines.push(!self
      ? '本股不在 basic 快照（' + basic.file + '），行业未知，分位未校验，不出 pct/radar 图'
      : (peerCount < MIN_PEERS_DISPLAY
        ? '同业样本不足 ' + MIN_PEERS_DISPLAY + ' 只，分位未校验，不出 pct/radar 图'
        : '各项有效样本均不足 ' + MIN_PEERS_DISPLAY + ' 只，分位未校验，不出 pct/radar 图'))
  } else {
    // canPct 在此分支恒真（canRadar 要求 ≥3 个非空轴，而 5 轴里只有 mOcf/mDebt 不在 six）
    if (canPct) {
      const head = smallNote(six)
      const c1 = render({
        type: 'pct', title: (name || me) + ' ' + me + ' 行业分位', code: me, name, industry, sample: drawnSample(six),
        ...(head ? { headNote: head } : {}),
        items: six.map((m) => ({ label: m.label, value: disp(m), pct: m.pct, rank: m.rank, small: m.small, note: m.note })),
        width: 1000, height: 460,
      }, key + '_pct')
      if (c1) charts.push(c1)
    }
    if (canRadar) {
      const head = smallNote(axes.map((a) => a.m))
      const c2 = render({
        type: 'radar', title: (name || me) + ' ' + me + ' 基本面五维', code: me, name, industry,
        sample: drawnSample(axes.map((a) => a.m)),
        ...(head ? { headNote: head } : {}),
        axes: axes.map((a) => ({ label: a.label, pct: a.m.pct })), width: 640, height: 560,
      }, key + '_radar')
      if (c2) charts.push(c2)
    } else if (axes.length < 3) {
      warnings.push('五维有效轴不足 3 个（' + axes.length + '），radar 跳过')
    }
  }

  // 六指标表：<5 档也出表（分位未校验、排名 —），本股值与样本仍可引用
  // ⚠ 按档位分开写：<5 档不给分位与排名，5–19 档才是「仅供参考」；N = 该档内的最小有效样本
  // （样本全为 0，即本股不在 basic 快照时两档都不命中，不打印）
  const warnTiers = [
    {
      hit: (m) => m.sample > 0 && m.sample < MIN_PEERS_DISPLAY,
      line: (n) => '⚠ 同业样本不足（有效样本最少 ' + n + ' 只 <' + MIN_PEERS_DISPLAY + '）：相关指标不给出分位与排名；评级打分仍按 ≥' + MIN_PEERS + ' 只门槛跳过',
    },
    {
      hit: (m) => m.sample >= MIN_PEERS_DISPLAY && m.sample < MIN_PEERS,
      line: (n) => '⚠ 同业样本偏小（有效样本最少 ' + n + ' 只 <' + MIN_PEERS + '）：分位与排名仅供参考；评级打分仍按 ≥' + MIN_PEERS + ' 只门槛跳过',
    },
  ]
  for (const t of warnTiers) {
    const inTier = six.filter(t.hit)
    if (inTier.length) lines.push(t.line(Math.min(...inTier.map((m) => m.sample))))
  }
  lines.push('| 指标 | 本股 | 行业分位 | 同业排名 | 样本 |')
  lines.push('|---|---|---|---|---|')
  for (const m of six) lines.push('| ' + m.label + ' | ' + disp(m) + ' | ' + pctCell(m) + ' | ' + rankCell(m) + ' | ' + m.sample + ' |')
  if (axes.length >= 3) {
    lines.push('')
    lines.push('【基本面五维（雷达轴，分位口径，不做加权打分）】')
    lines.push(axes.map((a) => a.label + ' ' + f2(a.m.pct)).join(' ｜ '))
  }

  // 资金结构与同业样本无关，同业不足时照常尝试
  const flow = moneyflow(me, key, name)
  if (flow) {
    const c3 = render({ type: 'pie', title: flow.title, unit: flow.unit, note: flow.note, slices: flow.slices, width: 640, height: 480 }, key + '_pie')
    if (c3) charts.push(c3)
    lines.push('')
    lines.push('【资金结构（脚本计算）】')
    for (const l of flow.lines) lines.push(l)
  }
  return { charts, digest: lines.join('\n') }
}

// ---------- 持仓权重 ----------
function portfolio() {
  const lines = ['【持仓权重（脚本计算）】']
  let positions = []
  try {
    const j = JSON.parse(fs.readFileSync(HOLDINGS, 'utf8'))
    positions = Array.isArray(j.positions) ? j.positions : []
  } catch (e) {
    warnings.push('持仓账本缺失或无法读取：' + HOLDINGS)
    lines.push('持仓账本缺失或无法读取，未出图')
    return { charts: [], digest: lines.join('\n') }
  }
  const pos = positions
    .map((p) => ({ code: String(p.code || ''), name: String(p.name || ''), w: num(p.weight_pct) }))
    .filter((p) => p.w !== null && p.w > 0)
  if (!pos.length) {
    warnings.push('持仓为空')
    lines.push('持仓为空，未出图')
    return { charts: [], digest: lines.join('\n') }
  }
  const total = round(pos.reduce((a, p) => a + p.w, 0), 2)
  const cash = round(100 - total, 2)
  const slices = pos.map((p) => ({ label: p.name || p.code, value: p.w }))
  if (cash > 0.5) slices.push({ label: '现金', value: cash })
  lines.push('| 标的 | 权重 |')
  lines.push('|---|---|')
  for (const p of pos) lines.push('| ' + (p.name || '') + ' ' + p.code + ' | ' + f2(p.w) + '% |')
  lines.push('合计 ' + f2(total) + '%，现金 ' + f2(cash) + '%')
  const c = render({ type: 'pie', title: '持仓权重', unit: '%', note: '', slices, width: 640, height: 480 }, 'portfolio_weight')
  return { charts: c ? [c] : [], digest: lines.join('\n') }
}

// ---------- 多标的对比（数字由 compare_pack.js 算，本脚本只负责出图与排版） ----------
function compare(codes, max) {
  // 沿用 index.js:4914 的约定：测试/集成可用 DSH_INVEST_COMPARE_SCRIPT 指到夹具脚本
  const args = [process.env.DSH_INVEST_COMPARE_SCRIPT || path.join(__dirname, 'compare_pack.js'), ...codes]
  if (max) args.push('--max=' + max)
  const r = spawnSync('node', args, { encoding: 'utf8', timeout: 180000 })
  let j = null
  try { j = JSON.parse(String(r.stdout || '').trim().split('\n').filter(Boolean).pop() || 'null') } catch (e) { j = null }
  if (!j || j.ok !== true) die('compare_pack 失败: ' + String((j && j.error) || r.stderr || '无输出').slice(0, 300))
  const stocks = Array.isArray(j.stocks) ? j.stocks : []
  if (!stocks.length) die('compare_pack 未返回标的')
  for (const w of (Array.isArray(j.warnings) ? j.warnings : [])) warnings.push(String(w))
  const stale = Array.isArray(j.stale_codes) ? j.stale_codes : []
  const asof = String(j.asof || '')

  const GROUPS = [
    ['PE_TTM', '倍', (s) => num(s.pe_ttm)],
    ['PB', '倍', (s) => num(s.pb)],
    ['ROE', '%', (s) => num(s.roe)],
    ['20日超额', '%', (s) => num(s.excess20)],
    ['20日主力净流入', '亿元', (s) => { const v = num(s.mf20_wan); return v === null ? null : round(v / 10000, 2) }],
    ['距250日高回撤', '%', (s) => num(s.drawdown_pct)],
  ]
  const groups = GROUPS.map(([label, unit, get]) => ({
    label, unit, values: stocks.map((s) => ({ name: String(s.name || s.code || ''), value: get(s) })),
  }))
  const rows = groups.reduce((a, g) => a + 1 + g.values.length, 0)
  // 文件名带标的集合的 6 位短哈希：同日两组不同对比不得互相覆盖（否则旧报告内联的图会静默变成另一组标的）
  const hash = crypto.createHash('sha1').update(codes.slice().sort().join(',')).digest('hex').slice(0, 6)
  const c = render({
    type: 'bar', title: '多标的对比', asof, groups,
    width: 1000, height: Math.min(1200, 114 + rows * 22),
  }, 'compare_' + (asof || 'na') + '_' + hash)

  const lines = ['【多标的对比（脚本计算，直接引用，勿重算）】']
  lines.push('数据截至 ' + (asof || '—') + '（同一交易日口径）' + (stale.length ? ' ｜ 停牌/数据滞后：' + stale.join(', ') : ''))
  lines.push('| 指标 | ' + stocks.map((s) => String(s.name || s.code || '')).join(' | ') + ' |')
  lines.push('|' + '---|'.repeat(stocks.length + 1))
  for (const g of groups) lines.push('| ' + g.label + '（' + g.unit + '） | ' + g.values.map((v) => f2(v.value)).join(' | ') + ' |')
  return { charts: c ? [c] : [], digest: lines.join('\n') }
}

function main() {
  const argv = process.argv.slice(2)
  const cmd = String(argv[0] || '')
  let res
  if (cmd === 'fundamentals') {
    const code = up(argv[1])
    if (!/^\d{6}\.(SH|SZ|BJ)$/.test(code)) die('代码格式不对: ' + String(argv[1] || '') + '（应形如 600519.SH）')
    res = fundamentals(code)
  } else if (cmd === 'portfolio') {
    res = portfolio()
  } else if (cmd === 'compare') {
    const maxArg = argv.find((a) => a.startsWith('--max='))
    const max = maxArg ? Math.max(2, Math.min(8, Number(maxArg.slice(6)) || 3)) : 0
    const codes = argv.slice(1).filter((a) => !a.startsWith('--'))
    if (codes.length < 2) die('用法: node viz.js compare <code> <code> [code...] [--max=N]（--max 2–8，默认 3）')
    res = compare(codes, max)
  } else {
    die('用法: node viz.js <fundamentals <ts_code> | portfolio | compare <code> <code> [...] [--max=N]>')
  }
  console.log(JSON.stringify({ ok: res.charts.length > 0, charts: res.charts, digest: res.digest, warnings }))
}

try { main() } catch (e) { die(e && e.stack ? String(e.stack).slice(0, 400) : String(e)) }
