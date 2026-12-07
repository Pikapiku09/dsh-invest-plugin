// computeThemeExposure 单元测试（node:test，零依赖）
// 运行：node --test test/theme-exposure.test.js
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { computeThemeExposure } = require('../src/lib/pure.js')

// 与真实账本同一口径（2026-11-27 11:20 的 持仓.json）
const TOTAL = 110958.27
const LEDGER = [
  { code: '600118.SH', name: '中国卫星', shares: 500, current_price: 46.54, market_value: 23270 },
  { code: '002815.SZ', name: '崇达技术', shares: 1500, current_price: 15.88, market_value: 23820 },
  { code: '002414.SZ', name: '高德红外', shares: 1000, current_price: 10.53, market_value: 10530 },
  { code: '159813.SZ', name: '半导体ETF鹏华', shares: 38700, current_price: 0.498, market_value: 19273 },
  { code: '510500.SH', name: '中证500ETF南方', shares: 1500, current_price: 5.965, market_value: 8948 },
]

const DOC = {
  version: 1,
  caps: { theme_pct: 40, stock_pct: 20 },
  themes: {
    泛电子: { codes: ['002815.SZ', '159813.SZ', '002414.SZ', '000823.SZ'] },
    军工卫星: { codes: ['600118.SH', '002683.SZ'] },
    电力公用: { codes: ['600011.SH'] },
  },
  exempt: { codes: ['510500.SH'] },
}

test('真实账本口径：泛电子 48.33%、军工卫星 20.97%', () => {
  const r = computeThemeExposure(LEDGER, DOC, TOTAL)
  assert.equal(r.checked, true)
  const fe = r.themes.find((t) => t.name === '泛电子')
  const wx = r.themes.find((t) => t.name === '军工卫星')
  assert.equal(fe.weight_pct, 48.33)   // (23820+19273+10530)/110958.27
  assert.equal(wx.weight_pct, 20.97)   // 23270/110958.27
  assert.equal(fe.mv, 53623)
  assert.equal(wx.mv, 23270)
})

test('超限判定：泛电子 bad 且超 8.33pp，军工卫星 ok', () => {
  const r = computeThemeExposure(LEDGER, DOC, TOTAL)
  const fe = r.themes.find((t) => t.name === '泛电子')
  const wx = r.themes.find((t) => t.name === '军工卫星')
  assert.equal(fe.level, 'bad')
  assert.equal(fe.over_pct, 8.33)
  assert.equal(wx.level, 'ok')
  assert.deepEqual(r.over, ['泛电子'])
})

test('exempt 标的（宽基ETF）不计入任何主题', () => {
  const r = computeThemeExposure(LEDGER, DOC, TOTAL)
  for (const t of r.themes) {
    assert.ok(!t.codes.includes('510500.SH'), t.name + ' 不应含 510500.SH')
  }
  // 510500 也不应被当作未分类
  assert.ok(!r.unclassified.includes('510500.SH'))
})

test('未分类标的必须单列，不得当作 ok', () => {
  const pos = LEDGER.concat([{ code: '999999.SZ', name: '神秘股', shares: 100, current_price: 10, market_value: 1000 }])
  const r = computeThemeExposure(pos, DOC, TOTAL)
  assert.deepEqual(r.unclassified, ['999999.SZ'])
})

test('一票属两主题：两边都计入（取最严）', () => {
  const doc = {
    caps: { theme_pct: 40 },
    themes: { A: { codes: ['600118.SH'] }, B: { codes: ['600118.SH'] } },
    exempt: { codes: [] },
  }
  const r = computeThemeExposure([{ code: '600118.SH', market_value: 20000 }], doc, 100000)
  assert.equal(r.themes.find((t) => t.name === 'A').weight_pct, 20)
  assert.equal(r.themes.find((t) => t.name === 'B').weight_pct, 20)
})

test('warn 档：超过上限 90% 但未超上限', () => {
  const doc = { caps: { theme_pct: 40 }, themes: { A: { codes: ['600118.SH'] } }, exempt: { codes: [] } }
  const r = computeThemeExposure([{ code: '600118.SH', market_value: 37000 }], doc, 100000)
  assert.equal(r.themes[0].weight_pct, 37)
  assert.equal(r.themes[0].level, 'warn')
})

test('themes.json 缺失：checked=false，权重 unknown，绝不假装查过', () => {
  const r = computeThemeExposure(LEDGER, null, TOTAL)
  assert.equal(r.checked, false)
  assert.deepEqual(r.themes, [])
  assert.deepEqual(r.over, [])
})

test('total_asset 与市值都缺失：权重 null、level unknown', () => {
  const r = computeThemeExposure([{ code: '600118.SH' }], DOC, 0)
  assert.equal(r.themes.length, 3)
  for (const t of r.themes) {
    assert.equal(t.weight_pct, null)
    assert.equal(t.level, 'unknown')
  }
  assert.deepEqual(r.unclassified, ['600118.SH'])
})

test('market_value 缺失时回退 shares×current_price', () => {
  const r = computeThemeExposure([{ code: '002815.SZ', shares: 1000, current_price: 20 }], DOC, 100000)
  assert.equal(r.themes.find((t) => t.name === '泛电子').mv, 20000)
})

test('空账本不报错', () => {
  const r = computeThemeExposure([], DOC, TOTAL)
  assert.equal(r.checked, true)
  assert.equal(r.market_value, 0)
  for (const t of r.themes) assert.equal(t.weight_pct, 0)
})

test('代码大小写与空格容错', () => {
  const r = computeThemeExposure([{ code: ' 002815.sz ', market_value: 10000 }], DOC, 100000)
  assert.equal(r.themes.find((t) => t.name === '泛电子').weight_pct, 10)
})

test('members：未持有的成员也要能反查主题（空仓股同样要过门禁）', () => {
  const r = computeThemeExposure([{ code: '002815.SZ', market_value: 10000 }], DOC, 100000)
  assert.deepEqual(r.members['000823.SZ'], ['泛电子'], '未持仓成员必须在 members 里')
  assert.deepEqual(r.members['600011.SH'], ['电力公用'])
  assert.equal(r.members['510500.SH'], undefined, 'exempt 不该出现在 members')
  // 占用仍只按实际持仓算
  assert.deepEqual(r.themes.find((t) => t.name === '泛电子').codes, ['002815.SZ'])
})

// ---- 回归：集中度渲染函数已按用户要求退出分析环节（2026-12-04），只保留展示用的 computeThemeExposure ----
test('pure 不再导出 renderThemeExposure / renderThemeBudget', () => {
  const pure = require('../src/lib/pure.js')
  assert.equal(pure.renderThemeExposure, undefined)
  assert.equal(pure.renderThemeBudget, undefined)
  assert.equal(typeof pure.computeThemeExposure, 'function', '展示接口仍要用它')
})

