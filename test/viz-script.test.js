// test/viz-script.test.js
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const VIZ = path.join(here, '..', 'scripts', 'viz.js')
const py = spawnSync('python', ['-c', 'pass'])
const skip = py.error ? '本机无 python，跳过 viz 渲染测试' : false

function makeBase({ peers = 25, withDb = true, emptyLatestDb = false } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'viz-'))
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

function run(base, args) {
  const r = spawnSync('node', [VIZ, ...args], { encoding: 'utf8', env: { ...process.env, DSH_INVEST_BASE_DIR: base } })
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

test('fundamentals：同业 <20 → 不出图并标未校验', { skip }, () => {
  const base = makeBase({ peers: 10 })
  const out = run(base, ['fundamentals', '600519.SH'])
  assert.deepEqual(out.charts, [])
  assert.match(out.warnings.join('|'), /未校验/)
  assert.match(out.digest, /未校验/)
  fs.rmSync(base, { recursive: true, force: true })
})

test('fundamentals：最新 db 为空 rows → 回退到上一份非空快照', { skip }, () => {
  const base = makeBase({ emptyLatestDb: true })
  const out = run(base, ['fundamentals', '600519.SH'])
  assert.match(out.digest, /估值日 20261203/)
  fs.rmSync(base, { recursive: true, force: true })
})

test('fundamentals：快照全缺 → 不炸、无图、warnings 说明', { skip }, () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'viz-empty-'))
  const out = run(base, ['fundamentals', '600519.SH'])
  assert.equal(out.ok, false)
  assert.deepEqual(out.charts, [])
  assert.match(out.warnings.join('|'), /快照/)
  fs.rmSync(base, { recursive: true, force: true })
})

test('portfolio：持仓权重环形 + 现金', { skip }, () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'viz-pf-'))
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
