// test/report-assembly.test.js
const test = require('node:test')
const assert = require('node:assert/strict')
const { buildTechAppendix, sortChartPaths } = require('../src/lib/pure.js')

const deepText = [
  '## 深度分析：测试(600519.SH)',
  '### 1 蜡烛图形态',
  '| 形态 | 日期 |',
  '|---|---|',
  '| 看跌吞没 | 20261201 |',
  '![蜡烛](E:/x/.dsh-invest/charts/600519_SH_candle.svg)',
  '### 2 均线体系',
  'MA20 上方运行。',
  '### 8 measure move 量度',
  '目标 12.34。',
  '### 9 财务估值',
  'PE 12.3。',
].join('\n')

test('只取深度阶段 ### 1–### 8，原样保留表格与价位', () => {
  const out = buildTechAppendix([{ code: '深度', ok: true, text: deepText }], '')
  assert.match(out, /## 技术面详版/)
  assert.match(out, /### 1 蜡烛图形态/)
  assert.match(out, /\| 看跌吞没 \| 20261201 \|/)
  assert.match(out, /### 8 measure move 量度/)
  assert.ok(!out.includes('### 9 财务估值'), '9 之后不属技术详版')
  assert.ok(!out.includes('## 深度分析：测试'), '不重复阶段标题')
})

test('无深度阶段 / 深度阶段失败 → 空串', () => {
  assert.equal(buildTechAppendix([{ code: '选股', ok: true, text: '### 1 蜡烛图形态' }], ''), '')
  assert.equal(buildTechAppendix([{ code: '深度', ok: false, text: deepText }], ''), '')
  assert.equal(buildTechAppendix([], ''), '')
})

test('主报告已内联的图在附录里不重复', () => {
  const summary = '结论先行。\n![](E:/x/.dsh-invest/charts/600519_SH_candle.svg)\n'
  const out = buildTechAppendix([{ code: '深度', ok: true, text: deepText }], summary)
  assert.ok(!out.includes('600519_SH_candle.svg'), '已内联的图不应再出现')
  assert.match(out, /### 1 蜡烛图形态/, '小节本身仍保留')
})

test('单只超 5000 字截断并标注', () => {
  const long = '### 1 蜡烛图形态\n' + 'x'.repeat(6000) + '\n### 2 均线体系\n短。'
  const out = buildTechAppendix([{ code: '深度', ok: true, text: long }], '')
  assert.ok(out.length < 6000)
  assert.match(out, /技术详版已截断/)
  assert.ok(!out.includes('### 2 均线体系'), '超限后不再追加后续小节')
})

test('多只合计超 20000 字截断并标注', () => {
  const one = (tag) => ['### 1 蜡烛图形态', tag + 'x'.repeat(4500), '### 2 均线体系', 'y'.repeat(4500)].join('\n')
  const out = buildTechAppendix([
    { code: '深度', ok: true, text: one('A') },
    { code: '深度', ok: true, text: one('B') },
    { code: '深度', ok: true, text: one('C') },
    { code: '深度', ok: true, text: one('D') },
    { code: '深度', ok: true, text: one('E') },
  ], '')
  assert.ok(out.length <= 20100)
  assert.match(out, /技术详版已截断/)
  // 5 只 × 约 4.5k > 20000：必须真的撞在「合计」上限上（前 4 只在、第 5 只被裁掉）
  assert.ok(out.includes('Axxxx') && out.includes('Dxxxx'), '前 4 只应保留')
  assert.ok(!out.includes('Exxxx'), '第 5 只应被合计上限裁掉')
})

test('深度阶段未按 ### 1–### 8 分节 → 如实提示，不静默返回空串', () => {
  const out = buildTechAppendix([{ code: '深度', ok: true, text: '## 深度分析：测试(600519.SH)\n没有分节的正文。' }], '')
  assert.match(out, /## 技术面详版/)
  assert.match(out, /未按 ### 1–### 8 分节/)
  assert.ok(!out.includes('没有分节的正文'), '未分节正文不应被当成技术小节塞进附录')
})

test('## 1–## 8 两级标题也能切出技术小节', () => {
  const out = buildTechAppendix([{ code: '深度', ok: true, text: '## 1 蜡烛图形态\n看跌吞没。\n## 9 财务估值\nPE 12.3。' }], '')
  assert.match(out, /## 1 蜡烛图形态/)
  assert.match(out, /看跌吞没/)
  assert.ok(!out.includes('## 9 财务估值'), '9 之后不属技术详版')
})

test('sortChartPaths：技术面 → 基本面 → 组合，未知类型排最后', () => {
  const sorted = sortChartPaths([
    'E:/c/600519_SH_pie.svg', 'E:/c/600519_SH_radar.svg', 'E:/c/600519_SH_candle.svg',
    'E:/c/600519_SH_pct.svg', 'E:/c/600519_SH_osc.svg', 'E:/c/600519_SH_flow.svg',
    'E:/c/600519_SH_macd.svg', 'E:/c/600519_SH_price.svg', 'E:/c/compare_20261203.svg', 'E:/c/other.svg',
    'E:/c/portfolio_weight.svg',
  ])
  assert.deepEqual(sorted.map((p) => p.split('/').pop()), [
    '600519_SH_candle.svg', '600519_SH_osc.svg', '600519_SH_flow.svg', '600519_SH_macd.svg', '600519_SH_price.svg',
    '600519_SH_pct.svg', '600519_SH_radar.svg', '600519_SH_pie.svg', 'compare_20261203.svg', 'portfolio_weight.svg', 'other.svg',
  ])
})
