// test/viz-script.test.js
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
// 口径钉子：viz.js 的分位必须与 lib/fundamentals.js 的 percentileRank 逐值相等，
// 否则改 fundamentals.js 后 viz 的 digest 会静默漂移而测试全绿。
import { percentileRank } from '../packages/dsh-invest/lib/fundamentals.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const VIZ = path.join(here, '..', 'scripts', 'viz.js')
const py = spawnSync('python', ['-c', 'pass'])
const skip = py.error ? '本机无 python，跳过 viz 渲染测试' : false

// 临时目录登记：断言中途失败时也能在 after 里清干净
const TEMPS = []
const mkTemp = (prefix) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); TEMPS.push(dir); return dir }
test.after(() => { for (const dir of TEMPS) fs.rmSync(dir, { recursive: true, force: true }) })

function makeBase({ peers = 25, withDb = true, emptyLatestDb = false } = {}) {
  const base = mkTemp('viz-')
  const fdir = path.join(base, '.dsh-invest', 'cache', 'fundamentals')
  fs.mkdirSync(fdir, { recursive: true })
  const codes = ['600519.SH']
  for (let i = 0; i < peers; i++) codes.push('0000' + String(i).padStart(2, '0') + '.SZ')
  fs.writeFileSync(path.join(fdir, 'basic_20261203.json'), JSON.stringify({
    rows: codes.map((c, i) => ({ ts_code: c, name: i === 0 ? '测试' : '同业' + i, industry: '白酒', market: '主板' })),
  }))
  fs.writeFileSync(path.join(fdir, 'fina_20260930.json'), JSON.stringify({
    rows: codes.map((c, i) => ({
      ts_code: c, ann_date: '20261010', end_date: '20260930',
      roe: 10 + i * 0.1, roe_yearly: 12 + i * 0.2, grossprofit_margin: 40 + i * 0.3, netprofit_margin: 20,
      netprofit_yoy: 5 + i, dt_netprofit_yoy: 4 + i, or_yoy: 3 + i, debt_to_assets: 60 - i * 0.5,
      current_ratio: 1.5, ocfps: 0.5 + i * 0.01, eps: 1, profit_dedt: 1, bps: 5,
    })),
  }))
  if (withDb) {
    const db = (d) => JSON.stringify({ rows: codes.map((c, i) => ({ ts_code: c, pe_ttm: 30 - i * 0.5, pb: 5 - i * 0.05, total_mv: 1000, dv_ttm: 2 })) })
    fs.writeFileSync(path.join(fdir, 'db_20261203.json'), db())
    if (emptyLatestDb) fs.writeFileSync(path.join(fdir, 'db_20261206.json'), JSON.stringify({ rows: [] }))
  }
  return base
}

function run(base, args, env = {}) {
  const r = spawnSync('node', [VIZ, ...args], { encoding: 'utf8', env: { ...process.env, DSH_INVEST_BASE_DIR: base, ...env } })
  assert.equal(r.status, 0, r.stdout + r.stderr)
  return JSON.parse(String(r.stdout).trim().split('\n').filter(Boolean).pop())
}

test('fundamentals：正常快照 → pct + radar 出图，digest 含分位与样本数', { skip }, () => {
  const base = makeBase()
  const out = run(base, ['fundamentals', '600519.SH'])
  const types = out.charts.map((c) => c.type).sort()
  assert.deepEqual(types, ['pct', 'radar'])
  assert.match(out.digest, /行业分位/)
  assert.match(out.digest, /样本 26 只/)
  for (const c of out.charts) assert.ok(fs.existsSync(c.svg), '缺文件 ' + c.svg)
  fs.rmSync(base, { recursive: true, force: true })
})

test('fundamentals：同业 5–19 只 → 照常出 pct+radar，标样本偏小并给同业排名', { skip }, () => {
  const base = makeBase({ peers: 10 })
  const out = run(base, ['fundamentals', '600519.SH'])
  assert.deepEqual(out.charts.map((c) => c.type).sort(), ['pct', 'radar'])
  assert.match(out.digest, /样本偏小/)
  assert.match(out.digest, /同业排名/)
  assert.match(out.digest, /仅供参考/)
  assert.match(out.digest, /⚠ 同业样本偏小（有效样本最少 11 只 <20）：分位与排名仅供参考；评级打分仍按 ≥20 只门槛跳过/)
  // PE_TTM 反向：10/11 低于自己 → 分位 9.09；排名 = 1 + 10 = 11
  assert.match(out.digest, /\| PE_TTM \| 30\.00 \| 9\.09 \| 11\/11 \| 11 \|/)
  const pct = JSON.parse(fs.readFileSync(path.join(base, '.dsh-invest', 'charts', '600519_SH_pct.json'), 'utf8'))
  const radar = JSON.parse(fs.readFileSync(path.join(base, '.dsh-invest', 'charts', '600519_SH_radar.json'), 'utf8'))
  assert.match(pct.headNote, /样本偏小/)
  assert.match(radar.headNote, /样本偏小/)
  const pe = pct.items.find((i) => i.label === 'PE_TTM')
  assert.equal(pe.rank, 11)
  assert.equal(pe.small, true)
  assert.match(pe.note, /样本偏小/)
  fs.rmSync(base, { recursive: true, force: true })
})

test('fundamentals：同业 <5 → 不出图、标未校验、排名列为 —', { skip }, () => {
  const base = makeBase({ peers: 3 })
  const out = run(base, ['fundamentals', '600519.SH'])
  assert.deepEqual(out.charts, [])
  assert.match(out.warnings.join('|'), /未校验/)
  assert.match(out.digest, /未校验/)
  assert.match(out.digest, /同业样本仅 4 只（<5），不给出分位与排名/)
  assert.match(out.digest, /⚠ 同业样本不足（有效样本最少 4 只 <5）：相关指标不给出分位与排名；评级打分仍按 ≥20 只门槛跳过/)
  assert.ok(!out.digest.includes('仅供参考'), '<5 档不得出现「仅供参考」')
  assert.match(out.digest, /\| PE_TTM \|[^|]*\|[^|]*\| — \| 4 \|/)
  fs.rmSync(base, { recursive: true, force: true })
})

test('fundamentals：混合档（部分指标 <5、其余 5–19）→ 两行 ⚠ 都在', { skip }, () => {
  const base = makeBase({ peers: 10 })
  const fdir = path.join(base, '.dsh-invest', 'cache', 'fundamentals')
  const db = JSON.parse(fs.readFileSync(path.join(fdir, 'db_20261203.json'), 'utf8'))
  fs.writeFileSync(path.join(fdir, 'db_20261203.json'), JSON.stringify({ rows: db.rows.slice(0, 3) }))   // PE/PB 只剩 3 个有效样本
  const out = run(base, ['fundamentals', '600519.SH'])
  assert.match(out.digest, /⚠ 同业样本不足（有效样本最少 3 只 <5）：相关指标不给出分位与排名；评级打分仍按 ≥20 只门槛跳过/)
  assert.match(out.digest, /⚠ 同业样本偏小（有效样本最少 11 只 <20）：分位与排名仅供参考；评级打分仍按 ≥20 只门槛跳过/)
  assert.deepEqual(out.charts.map((c) => c.type).sort(), ['pct', 'radar'])
  assert.match(out.digest, /\| PE_TTM \|[^|]*\| 未校验（同业样本仅 3 只（<5），不给出分位与排名） \| — \| 3 \|/)
  assert.match(out.digest, /\| ROE \|[^|]*\| 0\.00 \| 11\/11 \| 11 \|/)
  fs.rmSync(base, { recursive: true, force: true })
})

test('fundamentals：最新 db 为空 rows → 回退到上一份非空快照', { skip }, () => {
  const base = makeBase({ emptyLatestDb: true })
  const out = run(base, ['fundamentals', '600519.SH'])
  assert.match(out.digest, /估值日 20261203/)
  fs.rmSync(base, { recursive: true, force: true })
})

test('fundamentals：快照全缺 → 不炸、无图、warnings 说明', { skip }, () => {
  const base = mkTemp('viz-empty-')
  const out = run(base, ['fundamentals', '600519.SH'])
  assert.equal(out.ok, false)
  assert.deepEqual(out.charts, [])
  assert.match(out.warnings.join('|'), /快照/)
  fs.rmSync(base, { recursive: true, force: true })
})

test('portfolio：持仓权重环形 + 现金', { skip }, () => {
  const base = mkTemp('viz-pf-')
  fs.mkdirSync(path.join(base, '.dsh-invest'), { recursive: true })
  fs.writeFileSync(path.join(base, '.dsh-invest', '持仓.json'), JSON.stringify({
    version: 1, positions: [
      { code: '002298.SZ', name: '中电鑫龙', weight_pct: 15.61, status: '持有' },
      { code: '002815.SZ', name: '崇达技术', weight_pct: 20.4, status: '持有' },
    ],
  }))
  const out = run(base, ['portfolio'])
  assert.deepEqual(out.charts.map((c) => c.type), ['pie'])
  assert.match(out.digest, /中电鑫龙/)
  assert.match(out.digest, /现金/)
  fs.rmSync(base, { recursive: true, force: true })
})

test('package-scripts：七个脚本在仓库与包内都在，build.js 清单覆盖', () => {
  const names = ['tushare_query.py', 'realtime_quote.py', 'holdings.py', 'chart.py', 'stockchart.js', 'fetch_pack.js', 'viz.js']
  for (const dir of ['scripts', path.join('packages', 'dsh-invest', 'scripts')]) {
    for (const n of names) assert.ok(fs.existsSync(path.join(here, '..', dir, n)), '缺 ' + dir + '/' + n)
  }
  const build = fs.readFileSync(path.join(here, '..', 'tools', 'build.js'), 'utf8')
  for (const n of names) assert.ok(build.includes("'" + n + "'"), 'build.js DEPLOY_SCRIPTS 缺 ' + n)
})

test('分位口径与 lib/fundamentals.js percentileRank 逐值等价（反向 / 正向 / 样本不足）', { skip }, () => {
  const base = makeBase()
  const fdir = path.join(base, '.dsh-invest', 'cache', 'fundamentals')
  const dbRows = JSON.parse(fs.readFileSync(path.join(fdir, 'db_20261203.json'), 'utf8')).rows
  const finaRows = JSON.parse(fs.readFileSync(path.join(fdir, 'fina_20260930.json'), 'utf8')).rows
  const cell = (digest, label) => (digest.match(new RegExp('\\| ' + label + ' \\| [^|]+ \\| ([^|]+) \\|')) || [])[1]
  const out = run(base, ['fundamentals', '600519.SH'])
  // 反向（越低越好）：PE_TTM 分位 = percentileRank(同业含自己, 本股, false)
  assert.equal(Number(cell(out.digest, 'PE_TTM')), percentileRank(dbRows.map((r) => r.pe_ttm), 30, false))
  // 正向（越高越好）：ROE 分位 = percentileRank(..., true)
  assert.equal(Number(cell(out.digest, 'ROE')), percentileRank(finaRows.map((r) => r.roe_yearly), 12, true))
  // 样本 10（<20）：评级侧仍为 null（图给数字、评级不给分）；展示侧按 <5 门槛照常给分位
  // 9/10 低于自己 → 90 → 反向 10
  const thin = dbRows.slice(0, 10)
  assert.equal(percentileRank(thin.map((r) => r.pe_ttm), 30, false), null)
  fs.writeFileSync(path.join(fdir, 'db_20261203.json'), JSON.stringify({ rows: thin }))
  const out2 = run(base, ['fundamentals', '600519.SH'])
  assert.equal(Number(cell(out2.digest, 'PE_TTM')), 10)
  assert.match(out2.digest, /⚠ 同业样本偏小（有效样本最少 10 只 <20）/)
  fs.rmSync(base, { recursive: true, force: true })
})

test('compare：DSH_INVEST_COMPARE_SCRIPT 夹具 → bar 落盘 + digest 表头与 6 行指标', { skip }, () => {
  const base = mkTemp('viz-cmp-')
  const stub = path.join(base, 'compare_stub.js')
  fs.writeFileSync(stub, 'console.log(' + JSON.stringify(JSON.stringify({
    ok: true, asof: '20261203', stale_codes: [], warnings: [],
    stocks: [
      { code: '600519.SH', name: '贵州茅台', pe_ttm: 28.68, pb: 8.1, roe: 12.3, excess20: 3.2, mf20_wan: 64212.9, drawdown_pct: -12.5 },
      { code: '000823.SZ', name: '超声电子', pe_ttm: 26.94, pb: 1.92, roe: 6.57, excess20: -10.06, mf20_wan: -94818.71, drawdown_pct: -45.24 },
    ],
  })) + ')\n')
  const out = run(base, ['compare', '600519.SH', '000823.SZ'], { DSH_INVEST_COMPARE_SCRIPT: stub })
  assert.equal(out.ok, true)
  assert.deepEqual(out.charts.map((c) => c.type), ['bar'])
  const hash = createHash('sha1').update(['600519.SH', '000823.SZ'].slice().sort().join(',')).digest('hex').slice(0, 6)
  assert.ok(out.charts[0].svg.endsWith('compare_20261203_' + hash + '.svg'), out.charts[0].svg)
  assert.ok(fs.existsSync(out.charts[0].svg), '缺 ' + out.charts[0].svg)
  // 同日另一组标的必须落到另一个文件，否则会覆盖先前报告里内联的图
  const out2 = run(base, ['compare', '600519.SH', '000002.SZ'], { DSH_INVEST_COMPARE_SCRIPT: stub })
  assert.notEqual(out2.charts[0].svg, out.charts[0].svg, '同日不同标的组不得互相覆盖')
  assert.ok(fs.existsSync(out2.charts[0].svg), '缺 ' + out2.charts[0].svg)
  assert.match(out.digest, /\| 指标 \| 贵州茅台 \| 超声电子 \|/)
  assert.equal(out.digest.split('\n').filter((l) => /^\| .+（.+） \|/.test(l)).length, 6)
  assert.match(out.digest, /20日主力净流入（亿元） \| 6\.42 \| -9\.48 \|/)   // mf20_wan ÷ 10000
  fs.rmSync(base, { recursive: true, force: true })
})

test('亏损股（PE≤0）：反向分位不得算成 100，置未校验并写明不适用', { skip }, () => {
  const base = makeBase()
  const dbPath = path.join(base, '.dsh-invest', 'cache', 'fundamentals', 'db_20261203.json')
  const db = JSON.parse(fs.readFileSync(dbPath, 'utf8'))
  db.rows[0].pe_ttm = -15.2   // 本股 600519.SH 亏损；同业 PE 仍为正
  fs.writeFileSync(dbPath, JSON.stringify(db))
  const out = run(base, ['fundamentals', '600519.SH'])
  assert.match(out.digest, /\| PE_TTM \| -15\.20 \| 未校验（亏损\/净资产为负，分位不适用） \| — \| 26 \|/)
  assert.ok(!/\| PE_TTM \| -15\.20 \| 100/.test(out.digest), '亏损股 PE 分位不得为 100')
  const pct = JSON.parse(fs.readFileSync(path.join(base, '.dsh-invest', 'charts', '600519_SH_pct.json'), 'utf8'))
  const pe = pct.items.find((i) => i.label === 'PE_TTM')
  assert.equal(pe.pct, null)
  assert.equal(pe.rank, null)   // 亏损时排名列也应为 —
  assert.equal(pe.note, '亏损/净资产为负，分位不适用')
  const radar = JSON.parse(fs.readFileSync(path.join(base, '.dsh-invest', 'charts', '600519_SH_radar.json'), 'utf8'))
  assert.ok(!radar.axes.some((a) => a.label === '估值'), '亏损股的估值轴按 null 轴丢弃')
  fs.rmSync(base, { recursive: true, force: true })
})

test('fundamentals：peerCount ≥5 但各项有效样本 <5 → warning 不得出现「同业样本 N 只（<5）」', { skip }, () => {
  const base = makeBase({ peers: 10 })
  const fdir = path.join(base, '.dsh-invest', 'cache', 'fundamentals')
  const db = JSON.parse(fs.readFileSync(path.join(fdir, 'db_20261203.json'), 'utf8'))
  fs.writeFileSync(path.join(fdir, 'db_20261203.json'), JSON.stringify({ rows: db.rows.slice(0, 3) }))
  const fina = JSON.parse(fs.readFileSync(path.join(fdir, 'fina_20260930.json'), 'utf8'))
  fs.writeFileSync(path.join(fdir, 'fina_20260930.json'), JSON.stringify({ rows: fina.rows.slice(0, 3) }))
  const out = run(base, ['fundamentals', '600519.SH'])
  assert.deepEqual(out.charts.filter((c) => c.type !== 'pie'), [], 'pct/radar 都不应出图')
  const w = out.warnings.join('|')
  assert.ok(!w.includes('同业样本 11 只（<5）') && !w.includes('同业样本 10 只（<5）'), '不得出现自相矛盾的 warning：' + w)
  assert.match(w, /各项有效样本均不足 5 只（最少 3 只），分位未校验/)
  assert.match(out.digest, /各项有效样本均不足 5 只，分位未校验，不出 pct\/radar 图/)
  fs.rmSync(base, { recursive: true, force: true })
})
