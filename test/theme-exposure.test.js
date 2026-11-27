// computeThemeExposure 单元测试（node:test，零依赖）
// 运行：node --test test/theme-exposure.test.js
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { computeThemeExposure, renderThemeExposure, renderThemeBudget } = require('../src/lib/pure.js')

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

// ---- renderThemeExposure：断言真正注入给各角色的文本 ----
test('注入文本：泛电子超限行 + 告警句，未持仓主题不出现', () => {
  const lines = renderThemeExposure(DOC, LEDGER, TOTAL, 'X/themes.json')
  const text = lines.join('\n')
  assert.ok(text.includes('| 泛电子 | 53623 | 48.33% | 40% | ⚠ 超 8.33pp |'), text)
  assert.ok(text.includes('| 军工卫星 | 23270 | 20.97% | 40% | ok |'), text)
  assert.ok(text.includes('⚠ 泛电子 已超 40% 主题上限'), text)
  assert.ok(text.includes('该主题标的不得加仓'), text)
  assert.ok(!text.includes('| 电力公用 |'), '未持仓主题不应出现在表里')
  assert.ok(!text.includes('未分类'), '全部归好类时不该有未分类行')
})

test('注入文本：主题表缺失/为空必须明说未校验', () => {
  assert.ok(renderThemeExposure(null, LEDGER, TOTAL, 'X/themes.json').join('')
    .includes('主题表缺失（X/themes.json），本次未校验——不要假定集中度合规'))
  const empty = renderThemeExposure({ themes: {} }, LEDGER, TOTAL, 'X/themes.json').join('')
  assert.ok(empty.includes('主题表为空（X/themes.json），本次未校验'))
})

test('注入文本：未分类标的单独成行并提示可能低估', () => {
  const pos = LEDGER.concat([{ code: '999999.SZ', market_value: 1000 }])
  const text = renderThemeExposure(DOC, pos, TOTAL, 'X/themes.json').join('\n')
  assert.ok(text.includes('| 未分类 | - | - | 40% | ⚠ 待补 themes.json：999999.SZ |'), text)
  assert.ok(text.includes('集中度可能被低估'), text)
})

// ---- renderThemeBudget：选股环节的前置硬约束 ----
test('选股预算：列出当前占用并点名超限主题', () => {
  const text = renderThemeBudget(DOC, LEDGER, TOTAL, 'X/themes.json')
  assert.ok(text.includes('【主题预算硬约束（先看这条再选股）】'), text)
  assert.ok(text.includes('同一个主题的候选标的在名单里最多 2 只'), text)
  assert.ok(text.includes('当前主题占用（上限 40%）：泛电子 48.33% / 军工卫星 20.97%'), text)
  assert.ok(text.includes('⚠ 已超限：泛电子'), text)
  assert.ok(text.includes('不得作为新建仓推荐'), text)
})

test('选股预算：主题表缺失必须降级为「自证未校验」而非沉默', () => {
  const text = renderThemeBudget(null, LEDGER, TOTAL, 'X/themes.json')
  assert.ok(text.includes('主题表缺失，X/themes.json 不存在'), text)
  assert.ok(text.includes('主题权重未校验'), text)
})

test('选股预算：未分类标的要在选股前就提醒', () => {
  const pos = LEDGER.concat([{ code: '999999.SZ', market_value: 1000 }])
  const text = renderThemeBudget(DOC, pos, TOTAL, 'X/themes.json')
  assert.ok(text.includes('账本有 1 只标的未归入主题表：999999.SZ'), text)
})

