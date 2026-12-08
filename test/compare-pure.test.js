// 对比页三条新纯函数：实时价选取 / 图表路径白名单 / 规则版解释
//
// 为什么必须单测：
//   · 实时价一旦把「更旧的价格」盖到收盘价上，用户会拿过期数字做决策；
//   · 图表路径一旦放行越界，前端 <img data-chart-path> 就能读到 charts 目录外的文件；
//   · 模型超时后的规则版解释是「不显示完整内容」的兜底，必须保证五段齐全。
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { pickLiveQuotes, isSafeChartPath, buildCompareRuleAnswer } = require('../src/lib/pure.js')

const STOCKS = [
  { code: '000823.SZ', asof: '20261124' },
  { code: '002815.SZ', asof: '20261124' },
]

test('pickLiveQuotes：实时价日期不早于 as-of 才允许覆盖收盘价', () => {
  const live = pickLiveQuotes(STOCKS, [
    { code: '000823', price: 20.5, change_pct: 7.33, time: '20261125103000' },
    { code: '002815', price: 15.1, change_pct: 5, time: '20261124150000' },
  ])
  assert.equal(live['000823.SZ'].price, 20.5)
  assert.equal(live['000823.SZ'].chg_pct, 7.33)
  assert.equal(live['002815.SZ'].price, 15.1, '同日收盘后的实时价不算更旧')
})

test('pickLiveQuotes：更旧 / 无时间 / 非法价格 / 不在对比里的票 一律丢弃', () => {
  const live = pickLiveQuotes(STOCKS, [
    { code: '000823', price: 18.0, change_pct: -1, time: '20261121150000' },
    { code: '002815', price: 15.1, change_pct: 5 },
    { code: '600118', price: 48.0, change_pct: 1, time: '20261125103000' },
  ])
  assert.deepEqual(live, {})
  const bad = pickLiveQuotes(STOCKS, [{ code: '000823', price: 0, change_pct: 0, time: '20261125103000' }])
  assert.deepEqual(bad, {}, '价格 ≤0 不得覆盖')
  assert.deepEqual(pickLiveQuotes(STOCKS, []), {})
  assert.deepEqual(pickLiveQuotes(STOCKS, null), {})
})

test('pickLiveQuotes：代码带市场前后缀、带分隔符的时间也能匹配', () => {
  const live = pickLiveQuotes(STOCKS, [{ code: 'sz000823', price: 20.5, change_pct: 7.33, time: '2026-11-25 10:30:00' }])
  assert.equal(live['000823.SZ'].price, 20.5)
  assert.equal(live['000823.SZ'].time, '2026-11-25 10:30:00', '原始时间串原样保留，格式化交给前端')
})

test('isSafeChartPath：只放行 charts 目录内的 svg/png', () => {
  const dir = 'E:/work/.dsh-invest/charts/'
  assert.equal(isSafeChartPath('E:/work/.dsh-invest/charts/compare_20261124_abc.svg', dir), true)
  assert.equal(isSafeChartPath('E:\\work\\.dsh-invest\\charts\\000823_SZ_candle.svg', dir), true)
  assert.equal(isSafeChartPath('E:/work/.dsh-invest/charts/x.png', dir), true)
  assert.equal(isSafeChartPath('E:/work/.dsh-invest/charts/../../secret.svg', dir), false)
  assert.equal(isSafeChartPath('E:/work/other/x.svg', dir), false)
  assert.equal(isSafeChartPath('E:/work/.dsh-invest/charts/x.txt', dir), false)
  assert.equal(isSafeChartPath('', dir), false)
  assert.equal(isSafeChartPath('E:/work/.dsh-invest/charts/a.svg', ''), false)
})

test('buildCompareRuleAnswer：模型没回来时也要给出完整五段结论', () => {
  const facts = {
    stocks: [
      { code: '000823.SZ', name: '超声电子', price: 20.5, plan: { eff_stop: 17.35, target: 22, odds: 0.48, invalidate_if: '收盘跌破 17.35' } },
      { code: '002815.SZ', name: '崇达技术', price: 15.1, plan: { eff_stop: null, target: null, odds: null, invalidate_if: '' } },
    ],
    verdict: {
      dims: [
        { label: '估值（PE_TTM）', winner: '002815.SZ', note: '' },
        { label: '质量（ROE）', winner: null, note: '缺少数据' },
      ],
      score: { '000823.SZ': 1, '002815.SZ': 1 },
      tied: true,
      gates: [
        { rule: 'H3', level: 'warn', code: '000823.SZ', name: '超声电子', text: '赔率 0.48:1 < 3:1，按纪律只能观察' },
        { rule: 'H1', level: 'info', code: '002815.SZ', name: '崇达技术', text: '空仓标的，最多可建仓约 19.4%' },
      ],
    },
  }
  const text = buildCompareRuleAnswer(facts, '对比分析超时（240 秒）')
  assert.match(text, /规则版/)
  assert.match(text, /对比分析超时（240 秒）/, '必须写明模型为什么没回来')
  assert.match(text, /六维打平/)
  assert.match(text, /估值（PE_TTM）→崇达技术/)
  assert.match(text, /质量（ROE）→缺少数据/)
  assert.match(text, /赔率 0\.48:1 < 3:1/, '硬约束原样带出')
  assert.doesNotMatch(text, /最多可建仓约 19\.4%/, 'info 级不算「需先处理」')
  assert.match(text, /超声电子 现价 20\.500/)
  assert.match(text, /崇达技术 现价 15\.100/)
  assert.match(text, /收盘跌破 17\.35/)
  assert.match(text, /崇达技术：未登记/)
})

test('buildCompareRuleAnswer：领先时写领先者名字，硬约束条数写对', () => {
  const facts = {
    stocks: [
      { code: '000823.SZ', name: '超声电子', price: 19.1, plan: { eff_stop: 17.35, target: 22, odds: 1.66, invalidate_if: '' } },
      { code: '002815.SZ', name: '崇达技术', price: 14.38, plan: { eff_stop: 12.5, target: null, odds: null, invalidate_if: '' } },
    ],
    verdict: {
      dims: [{ label: '价格位置（距 250 日高回撤）', winner: '000823.SZ', note: '' }],
      score: { '000823.SZ': 2, '002815.SZ': 1 },
      tied: false,
      gates: [
        { rule: 'H1', level: 'bad', code: '000823.SZ', name: '超声电子', text: '权重 36.6% 超 20% 上限' },
        { rule: 'H4', level: 'warn', code: '002815.SZ', name: '崇达技术', text: '没有目标价' },
      ],
    },
  }
  const text = buildCompareRuleAnswer(facts, '模型不可用')
  assert.match(text, /超声电子 领先/)
  assert.match(text, /2 条硬约束需先处理/)
  assert.match(text, /权重 36\.6% 超 20% 上限/)
  assert.match(text, /没有目标价/)
})
