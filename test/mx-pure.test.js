// 妙想（东方财富）外部数据源：请求构造与响应解析的纯函数契约
// 运行：npm test 或 node --test test/
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { mxRequestFor, mxParse } = require('../src/lib/pure.js')

test('mxRequestFor：四个能力的 URL 与请求体口径', () => {
  assert.deepEqual(mxRequestFor('data', '贵州茅台最新价'), {
    url: 'https://mkapi2.dfcfs.com/finskillshub/api/claw/query',
    body: { toolQuery: '贵州茅台最新价' },
  })
  assert.deepEqual(mxRequestFor('search', '中国卫星最新公告'), {
    url: 'https://mkapi2.dfcfs.com/finskillshub/api/claw/news-search',
    body: { query: '中国卫星最新公告' },
  })
  assert.deepEqual(mxRequestFor('xuangu', '股价大于10元的A股'), {
    url: 'https://mkapi2.dfcfs.com/finskillshub/api/claw/stock-screen',
    body: { keyword: '股价大于10元的A股' },
  })
  // 自选股是固定查询，不需要自然语言问句
  assert.deepEqual(mxRequestFor('zixuan', ''), {
    url: 'https://mkapi2.dfcfs.com/finskillshub/api/claw/self-select/get',
    body: {},
  })
})

test('mxRequestFor：未知能力与空问句返回 null', () => {
  assert.equal(mxRequestFor('moni', 'x'), null)
  assert.equal(mxRequestFor('data', '   '), null)
  assert.equal(mxRequestFor('search', undefined), null)
})

test('mxParse data：按日期成行、指标列用中文名', () => {
  const r = mxParse('data', {
    status: 0,
    data: { data: { searchDataResultDTO: { dataTableDTOList: [{
      title: '贵州茅台(600519.SH)的收盘价',
      entityName: '贵州茅台 (600519.SH)',
      table: { headName: ['2026-12-08(日)', '2026-12-07(日)'], f2: [1502, 1532.88], f3: [1.2, 2.3] },
      nameMap: { f2: '收盘价', f3: '涨跌幅' },
      indicatorOrder: ['f2', 'f3'],
    }] } } },
  })
  assert.equal(r.ok, true)
  assert.equal(r.kind, 'table')
  assert.equal(r.tables.length, 1)
  assert.deepEqual(r.tables[0].columns, ['date', '收盘价', '涨跌幅'])
  assert.deepEqual(r.tables[0].rows[0], { date: '2026-12-08(日)', '收盘价': '1502', '涨跌幅': '1.2' })
  assert.equal(r.tables[0].rows[1]['收盘价'], '1532.88')
})

test('mxParse data：状态码非 0 时给出可读错误', () => {
  const r = mxParse('data', { status: 113, message: '今日调用次数已达上限' })
  assert.equal(r.ok, false)
  assert.match(r.error, /113/)
  assert.match(r.error, /今日调用次数已达上限/)
})

test('mxParse data：没有 dataTableDTOList 时不算成功', () => {
  assert.equal(mxParse('data', { status: 0, data: { data: {} } }).ok, false)
  assert.equal(mxParse('data', null).ok, false)
})

test('mxParse search：条目归一化，空结果如实失败', () => {
  const r = mxParse('search', {
    status: 0,
    data: { data: { llmSearchResponse: { data: [
      { title: '中国卫星临时股东会决议公告', content: '正文', date: '2026-12-01 10:00:00', insName: '东方财富', informationType: 'ANNOUNCEMENT', rating: '', entityFullName: '中国卫星(600118)' },
    ] } } },
  })
  assert.equal(r.ok, true)
  assert.equal(r.kind, 'items')
  assert.deepEqual(r.items[0], {
    title: '中国卫星临时股东会决议公告',
    date: '2026-12-01',
    type: '公告',
    org: '东方财富',
    rating: '',
    entity: '中国卫星(600118)',
    content: '正文',
  })
  assert.equal(mxParse('search', { status: 0, data: { data: { llmSearchResponse: { data: [] } } } }).ok, false)
})

test('mxParse xuangu：dataList 按 columns 映射中文列名', () => {
  const r = mxParse('xuangu', {
    status: 0,
    data: { data: { allResults: { result: {
      columns: [{ field: 'SECURITY_CODE', displayName: '股票代码' }, { field: 'NEWEST_PRICE', displayName: '最新价', dateMsg: '12-08' }],
      dataList: [{ SECURITY_CODE: '600519', NEWEST_PRICE: 1502, EXTRA: 'x' }],
    } } } },
  })
  assert.equal(r.ok, true)
  assert.deepEqual(r.tables[0].columns, ['股票代码', '最新价 12-08', 'EXTRA'])
  assert.deepEqual(r.tables[0].rows[0], { '股票代码': '600519', '最新价 12-08': '1502', EXTRA: 'x' })
})

test('mxParse xuangu：无 dataList 时回退解析 partialResults 表格', () => {
  const r = mxParse('xuangu', {
    status: 0,
    data: { data: { allResults: { result: { columns: [], dataList: [] } }, partialResults: '| 代码 | 名称 |\n| --- | --- |\n| 600519 | 贵州茅台 |' } },
  })
  assert.equal(r.ok, true)
  assert.deepEqual(r.tables[0].columns, ['代码', '名称'])
  assert.deepEqual(r.tables[0].rows[0], { 代码: '600519', 名称: '贵州茅台' })
})

test('mxParse zixuan：自选股列表在 data.allResults 下', () => {
  const r = mxParse('zixuan', {
    status: 0,
    data: { allResults: { result: {
      columns: [{ field: 'SECURITY_CODE', displayName: '股票代码' }, { field: 'CHG', displayName: '涨跌幅' }],
      dataList: [{ SECURITY_CODE: '600118', CHG: 7.52 }],
    } } },
  })
  assert.equal(r.ok, true)
  assert.deepEqual(r.tables[0].rows[0], { 股票代码: '600118', 涨跌幅: '7.52' })
  assert.equal(mxParse('zixuan', { status: 0, data: { allResults: { result: { columns: [], dataList: [] } } } }).ok, false)
})
