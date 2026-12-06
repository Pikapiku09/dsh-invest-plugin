// test/chart-types.test.js
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const CHART_PY = path.join(here, '..', 'scripts', 'chart.py')
const py = spawnSync('python', ['-c', 'pass'])
const skip = py.error ? '本机无 python，跳过 SVG 渲染测试' : false

const dates = Array.from({ length: 30 }, (_, i) => '202611' + String(i + 1).padStart(2, '0'))
const series = (fn) => dates.map((_, i) => fn(i))

function render(payload) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chart-types-'))
  const j = path.join(dir, 'd.json'), s = path.join(dir, 'o.svg')
  fs.writeFileSync(j, JSON.stringify(payload))
  const r = spawnSync('python', [CHART_PY, j, s], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stdout + r.stderr)
  const svg = fs.readFileSync(s, 'utf8')
  fs.rmSync(dir, { recursive: true, force: true })
  return svg
}

const candle = {
  type: 'candle', title: '测试 600519.SH 蜡烛图', code: '600519.SH', name: '测试', dates,
  open: series((i) => 10 + i * 0.1), high: series((i) => 10.5 + i * 0.1), low: series((i) => 9.5 + i * 0.1),
  close: series((i) => 10.2 + i * 0.1), vol: series((i) => 1000 + i * 10),
  ma5: series((i) => 10 + i * 0.1), ma10: series((i) => 10 + i * 0.1), ma20: series((i) => 10 + i * 0.1), ma60: series((i) => 10 + i * 0.1),
  boll: { upper: series((i) => 11 + i * 0.1), mid: series((i) => 10 + i * 0.1), lower: series((i) => 9 + i * 0.1) },
  levels: [{ value: 11.2, label: '60日高' }], nine: [{ index: 5, dir: 'sell', count: 5 }],
  width: 1000, height: 620,
}

test('candle：蜡烛实体/影线/均线/BOLL/关键价位/成交量副图', { skip }, () => {
  const svg = render(candle)
  assert.ok((svg.match(/<rect /g) || []).length >= 30 + 30, '应含 30 根蜡烛实体 + 30 根成交量柱')
  assert.ok((svg.match(/<line /g) || []).length >= 30, '应含影线')
  assert.match(svg, /MA20/)
  assert.match(svg, /60日高/)
  assert.match(svg, /stroke-dasharray/)
})

test('osc：三联面板 + 阈值线', { skip }, () => {
  const svg = render({
    type: 'osc', title: '测试 振荡指标', code: '600519.SH', name: '测试', dates,
    rsi: series((i) => 40 + i), k: series((i) => 50 + i), d: series((i) => 45 + i), j: series((i) => 60 + i),
    adx: series((i) => 20 + i * 0.5), plusDi: series((i) => 30), minusDi: series((i) => 20),
    width: 1000, height: 720,
  })
  for (const t of ['RSI', 'KDJ', 'ADX', '70', '30', '80', '20', '25']) assert.ok(svg.includes(t), '缺 ' + t)
})

test('flow：净流入柱 + 累计折线 + 单位', { skip }, () => {
  const svg = render({
    type: 'flow', title: '测试 主力资金', code: '600519.SH', name: '测试', dates,
    net: series((i) => (i % 2 ? 500 : -300)), cum: series((i) => i * 100), unit: '万元', width: 1000, height: 520,
  })
  assert.ok((svg.match(/<rect /g) || []).length >= 30)
  assert.match(svg, /<path /)
  assert.match(svg, /万元/)
})

test('pct：分位横条 + 未校验项 + 样本数', { skip }, () => {
  const svg = render({
    type: 'pct', title: '测试 行业分位', code: '600519.SH', name: '测试', industry: '白酒', sample: 42,
    items: [
      { label: 'PE_TTM', value: '12.3', pct: 35.2, note: '越低越好' },
      { label: 'ROE', value: '18.1%', pct: 72.5 },
      { label: '净利同比', value: '—', pct: null },
    ],
    width: 1000, height: 420,
  })
  assert.match(svg, /PE_TTM/)
  assert.match(svg, /未校验/)
  assert.match(svg, /样本 42 只/)
  assert.match(svg, /25/)
})

test('radar：polygon + 轴标签百分位', { skip }, () => {
  const svg = render({
    type: 'radar', title: '测试 五维', code: '600519.SH', name: '测试', industry: '白酒', sample: 42,
    axes: [{ label: '成长', pct: 72.5 }, { label: '估值', pct: 40.1 }, { label: '盈利质量', pct: 55 }, { label: '现金流', pct: 60.2 }, { label: '偿债', pct: 80.4 }],
    width: 640, height: 560,
  })
  assert.match(svg, /<polygon/)
  assert.match(svg, /成长/)
  assert.match(svg, /72\.5/)
})

test('bar：分组横向条 + 负值 + 空值', { skip }, () => {
  const svg = render({
    type: 'bar', title: '测试 对比', asof: '20261203',
    groups: [
      { label: 'PE_TTM', unit: '倍', values: [{ name: '甲', value: 12.3 }, { name: '乙', value: -4.5 }, { name: '丙', value: null }] },
      { label: 'ROE', unit: '%', values: [{ name: '甲', value: 18.1 }, { name: '乙', value: 9.2 }, { name: '丙', value: 15 }] },
    ],
    width: 1000, height: 560,
  })
  assert.match(svg, /PE_TTM/)
  assert.match(svg, /甲/)
  assert.match(svg, /—/)
})

test('pie：环形扇区 + 图例占比', { skip }, () => {
  const svg = render({
    type: 'pie', title: '测试 持仓权重', unit: '%', note: '',
    slices: [{ label: '中电鑫龙', value: 15.61 }, { label: '崇达技术', value: 20.4 }, { label: '现金', value: 8.2 }],
    width: 640, height: 480,
  })
  assert.ok((svg.match(/<path /g) || []).length >= 3)
  assert.match(svg, /中电鑫龙/)
  assert.match(svg, /现金/)
})

test('空数据报错而不是画空图', { skip }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chart-empty-'))
  const j = path.join(dir, 'd.json')
  fs.writeFileSync(j, JSON.stringify({ type: 'pie', title: 'x', slices: [] }))
  const r = spawnSync('python', [CHART_PY, j, path.join(dir, 'o.svg')], { encoding: 'utf8' })
  assert.match(r.stdout, /"ok":\s*false/)
  fs.rmSync(dir, { recursive: true, force: true })
})

// —— 图头可选提示 headNote（pct / radar 副标题）——
const headPct = {
  type: 'pct', title: '测试 行业分位', code: '600519.SH', name: '测试', industry: '白酒', sample: 42,
  items: [
    { label: 'PE_TTM', value: '12.3', pct: 35.2, note: '越低越好' },
    { label: 'ROE', value: '18.1%', pct: 72.5 },
    { label: '净利同比', value: '—', pct: null },
  ],
  width: 1000, height: 420,
}
const headRadar = {
  type: 'radar', title: '测试 五维', code: '600519.SH', name: '测试', industry: '白酒', sample: 42,
  axes: [{ label: '成长', pct: 72.5 }, { label: '估值', pct: 40.1 }, { label: '盈利质量', pct: 55 }, { label: '现金流', pct: 60.2 }, { label: '偿债', pct: 80.4 }],
  width: 640, height: 560,
}
// 与 chart.py 的 text_w 同口径：ASCII 8px、CJK 13px（按 font-size/12 缩放）
const textW = (s, size = 12) => [...String(s)].reduce((n, ch) => n + (ch.codePointAt(0) > 0x2E7F ? 13 : 8), 0) * size / 12
const subtitleOf = (svg) => (svg.match(/<text x="24" y="50"[^>]*>([^<]*)<\/text>/) || [])[1] || ''

test('pct/radar：headNote 追加到副标题，缺省时副标题完全不变', { skip }, () => {
  const note = '同业仅 12 只，样本偏小，仅供参考'
  for (const [type, payload] of [['pct', headPct], ['radar', headRadar]]) {
    const withNote = subtitleOf(render({ ...payload, headNote: note }))
    assert.ok(withNote.includes('样本偏小'), type + '：缺 headNote 原文')
    assert.ok(withNote.includes('行业 白酒 ｜ 样本 42 只'), type + '：副标题前缀被破坏')
    assert.ok(withNote.endsWith('｜ ' + note), type + '：headNote 未追加在末尾')
    assert.equal(subtitleOf(render(payload)), '行业 白酒 ｜ 样本 42 只', type + '：缺省副标题应与原来完全一致')
    assert.equal(subtitleOf(render({ ...payload, headNote: '' })), '行业 白酒 ｜ 样本 42 只', type + '：空串 headNote 应等同缺省')
  }
})

test('pct/radar：headNote 超长时截断加省略号且不出画布', { skip }, () => {
  const note = '同业仅 5 只，样本偏小，仅供参考，估值与盈利分位不可与全行业横向比较。'.repeat(6)
  for (const [type, payload] of [['pct', headPct], ['radar', headRadar]]) {
    const sub = subtitleOf(render({ ...payload, headNote: note }))
    assert.ok(sub.endsWith('…'), type + '：超长未截断')
    assert.ok(sub.startsWith('行业 白酒 ｜ 样本 42 只'), type + '：截断丢了行业/样本前缀')
    const left = 24, right = left + textW(sub, 12)
    assert.ok(left >= 0 && right <= payload.width, type + '：副标题出画布，右缘 ' + right + ' > ' + payload.width)
  }
})

test('pct/radar：headNote 非字符串（123 / null / true）等同缺省', { skip }, () => {
  for (const [type, payload] of [['pct', headPct], ['radar', headRadar]]) {
    for (const bad of [123, null, true]) {
      assert.equal(subtitleOf(render({ ...payload, headNote: bad })), '行业 白酒 ｜ 样本 42 只',
        type + '：headNote=' + String(bad) + ' 应等同缺省')
    }
  }
})
