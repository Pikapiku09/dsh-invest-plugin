// 防守型事件排雷纯函数测试（分类、缺源语义、渲染、注入 fetcher；不发真实网络）
import test from 'node:test'
import assert from 'node:assert/strict'
import { classifyEventCard, fetchEventCards, renderEventGuardBlock, EVENT_GUARD_HEADER } from '../packages/dsh-invest/lib/guard.js'

const NOW = '2026-12-20'
const clean = () => ({
  bignews: { xsjj: [], sdgdcgbd: [], ggcgbd: [], wgcl: [], dstx: { code: 0, data: [] } },
  operations: { zxgg: [] },
  predict: { result: { data: [] }, success: true },
})
const classify = (payloads, now = NOW) => classifyEventCard(payloads, { now })
const announcementCard = (title, date = '2026-12-10') => {
  const p = clean()
  p.operations = { zxgg: [{ notice_date: date + ' 00:00:00', title }] }
  return classify(p)
}
const forecastCard = (rows) => {
  const p = clean()
  p.predict = { result: { data: rows }, success: true }
  return classify(p)
}

function assertFlagShape(flag) {
  for (const k of ['level', 'type', 'detail', 'date', 'source', 'as_of']) {
    assert.ok(k in flag, 'flag 缺字段 ' + k + ': ' + JSON.stringify(flag))
  }
  assert.ok(['high', 'medium'].includes(flag.level), JSON.stringify(flag))
  assert.equal(flag.as_of, NOW)
}

test('三路必需源全部成功且无命中 → low；无命中但有缺源 → unknown（不得默认安全）', () => {
  const low = classify(clean())
  assert.equal(low.risk_level, 'low')
  assert.deepEqual(low.flags, [])
  assert.deepEqual(low.sources_ok, ['em_bignews', 'em_operations', 'em_predict'])
  assert.deepEqual(low.sources_missing, [])
  assert.equal(low.as_of, NOW)

  const allMissing = classify(null)
  assert.equal(allMissing.risk_level, 'unknown')
  assert.deepEqual(allMissing.sources_missing, ['em_bignews', 'em_operations', 'em_predict'])
  assert.deepEqual(allMissing.sources_ok, [])

  for (const [key, source] of [['bignews', 'em_bignews'], ['operations', 'em_operations'], ['predict', 'em_predict']]) {
    const p = clean()
    p[key] = null
    const r = classify(p)
    assert.equal(r.risk_level, 'unknown', key + ' 缺失必须 unknown')
    assert.deepEqual(r.sources_missing, [source])
    assert.deepEqual(r.sources_ok.filter((s) => s !== source).length, 2)
  }

  // 畸形/空 payload 不能算成功
  const malformed = classify({
    bignews: {},
    operations: { error: 'schema changed' },
    predict: { result: { data: 'not-array' }, success: true },
  })
  assert.equal(malformed.risk_level, 'unknown')
  assert.deepEqual(malformed.sources_ok, [])
  assert.deepEqual(malformed.sources_missing, ['em_bignews', 'em_operations', 'em_predict'])
  const emptyPredict = classify({ bignews: clean().bignews, operations: clean().operations, predict: {} })
  assert.equal(emptyPredict.risk_level, 'unknown')
  assert.deepEqual(emptyPredict.sources_missing, ['em_predict'])
})

test('解禁：未来 20 日 ≥3% high、≥1% medium、<1% 无雷；窗口外不计', () => {
  const withUnlock = (ratio, date) => {
    const p = clean()
    p.bignews.xsjj = [{ LIFT_DATE: date + ' 00:00:00', TOTAL_SHARES_RATIO: ratio, LIFT_TYPE: '首发限售股份', LIFT_NUM: 1000000 }]
    return classify(p)
  }
  const high = withUnlock(3.0, '2026-12-25')
  assert.equal(high.risk_level, 'high')
  assert.equal(high.flags.length, 1)
  assertFlagShape(high.flags[0])
  assert.equal(high.flags[0].type, 'unlock')
  assert.equal(high.flags[0].level, 'high')
  assert.equal(high.flags[0].source, 'em_bignews')
  assert.equal(high.flags[0].date, '2026-12-25')
  assert.match(high.flags[0].detail, /解禁/)
  assert.match(high.flags[0].detail, /3%/)

  const medium = withUnlock(1.0, '2026-12-25')
  assert.equal(medium.risk_level, 'medium')
  assert.equal(medium.flags[0].level, 'medium')

  const justBelow = withUnlock(2.99, '2026-12-25')
  assert.equal(justBelow.risk_level, 'medium')
  const tiny = withUnlock(0.99, '2026-12-25')
  assert.equal(tiny.risk_level, 'low')
  assert.deepEqual(tiny.flags, [])

  // 20 日边界含第 20 天；第 21 天与过去日期不计
  assert.equal(withUnlock(4, '2027-01-09').risk_level, 'high')
  assert.equal(withUnlock(4, '2027-01-10').risk_level, 'low')
  assert.equal(withUnlock(4, '2026-12-19').risk_level, 'low')
  // 兜底字段：TOTAL_SHARES_RATIO 缺失时用 UNLIMITED_A_SHARES_RATIO
  const p = clean()
  p.bignews.xsjj = [{ LIFT_DATE: '2026-12-25', UNLIMITED_A_SHARES_RATIO: 2.5 }]
  assert.equal(classify(p).flags[0].level, 'medium')
  // 比例缺失：窗口内解禁保守记 medium
  const pUnknownRatio = clean()
  pUnknownRatio.bignews.xsjj = [{ LIFT_DATE: '2026-12-25', TOTAL_SHARES_RATIO: null, LIFT_NUM: 100 }]
  const ur = classify(pUnknownRatio)
  assert.equal(ur.risk_level, 'medium')
  assert.match(ur.flags[0].detail, /未知/)
})

test('减持：近 30 日重要股东/高管；小额不判 high，大额/高比例才 high，增持与通道账户不计', () => {
  const withRows = (sdRows, ggRows) => {
    const p = clean()
    p.bignews.sdgdcgbd = sdRows
    p.bignews.ggcgbd = ggRows
    return classify(p)
  }
  // 高管大额：4,000,000 股 × 20 元 = 8000 万 ≥ 5000 万 → high
  const bigExec = withRows([], [{ CHANGE_DATE: '2026-12-01 00:00:00', PERSON_NAME: '张三', CHANGE_SHARES: -4000000, AVERAGE_PRICE: 20, POSITION_NAME: '董事', CHANGE_REASON: '竞价交易' }])
  assert.equal(bigExec.risk_level, 'high')
  assert.equal(bigExec.flags[0].type, 'reduction')
  assert.equal(bigExec.flags[0].level, 'high')
  assertFlagShape(bigExec.flags[0])
  assert.match(bigExec.flags[0].detail, /高管减持/)
  // 小额：1000 股 × 10 元 = 1 万 → 只提示 medium，不判 high
  const smallExec = withRows([], [{ CHANGE_DATE: '2026-12-01 00:00:00', PERSON_NAME: '李四', CHANGE_SHARES: -1000, AVERAGE_PRICE: 10, CHANGE_REASON: '竞价交易' }])
  assert.equal(smallExec.risk_level, 'medium')
  assert.equal(smallExec.flags[0].level, 'medium')
  // 重要股东：减持 5,000,000 / 总股本 500,000,000 = 1% → high
  const bigHolder = withRows([{ END_DATE: '2026-12-05 00:00:00', HOLDER_NAME: '某控股股东', HOLD_CHANGE: '-5000000', HOLD_NUM: 50000000, HOLD_NUM_RATIO: 10, CHANGE_RATIO: -9.09, CHANGE_REASON: '临时公告' }], [])
  assert.equal(bigHolder.risk_level, 'high')
  assert.match(bigHolder.flags[0].detail, /重要股东减持/)
  assert.match(bigHolder.flags[0].detail, /占总股本1%/)
  // 重要股东小额：10 万股 / 5 亿 = 0.02%，自身持股仅减 0.2% → medium
  const smallHolder = withRows([{ END_DATE: '2026-12-05 00:00:00', HOLDER_NAME: '某小股东', HOLD_CHANGE: '-100000', HOLD_NUM: 50000000, HOLD_NUM_RATIO: 10, CHANGE_RATIO: -0.2, CHANGE_REASON: '临时公告' }], [])
  assert.equal(smallHolder.risk_level, 'medium')
  assert.equal(smallHolder.flags[0].level, 'medium')
  // 增持（正数）不算减持；HKSCC/香港中央结算通道不计；30 日窗口外不计；送转不计
  const ignored = withRows([
    { END_DATE: '2026-12-05', HOLDER_NAME: '增持股东', HOLD_CHANGE: '100000', HOLD_NUM: 10000000, HOLD_NUM_RATIO: 2, CHANGE_RATIO: 1, CHANGE_REASON: '临时公告' },
    { END_DATE: '2026-12-05', HOLDER_NAME: '香港中央结算有限公司', HOLD_CHANGE: '-9000000', HOLD_NUM: 10000000, HOLD_NUM_RATIO: 2, CHANGE_RATIO: -50, CHANGE_REASON: '临时公告' },
    { END_DATE: '2026-10-01', HOLDER_NAME: '旧减持股东', HOLD_CHANGE: '-9000000', HOLD_NUM: 10000000, HOLD_NUM_RATIO: 2, CHANGE_RATIO: -50, CHANGE_REASON: '临时公告' },
    { END_DATE: '2026-12-05', HOLDER_NAME: '送转股东', HOLD_CHANGE: '-100', HOLD_NUM: 10000000, HOLD_NUM_RATIO: 2, CHANGE_RATIO: -1, CHANGE_REASON: '送转股' },
  ], [
    { CHANGE_DATE: '2026-12-01', PERSON_NAME: '王五', CHANGE_SHARES: 500000, AVERAGE_PRICE: 10 },
    { CHANGE_DATE: '2026-12-01', PERSON_NAME: '赵六', CHANGE_SHARES: -100, AVERAGE_PRICE: 10, CHANGE_REASON: '股权激励' },
  ])
  assert.equal(ignored.risk_level, 'low')
  assert.deepEqual(ignored.flags, [])
  // 30 日边界：含第 30 天
  const boundary = withRows([], [{ CHANGE_DATE: '2026-11-20', PERSON_NAME: '边界', CHANGE_SHARES: -1000, AVERAGE_PRICE: 10 }])
  assert.equal(boundary.risk_level, 'medium')
})

test('公告标题：高风险词命中 high；减亏/ST摘帽/减持完毕/下修转股价/强制赎回不误报', () => {
  const highs = [
    '关于公司被中国证监会立案调查的公告',
    '关于收到中国证监会行政处罚决定书的公告',
    '关于公司股票被实施退市风险警示的公告',
    '关于2026年度业绩预亏的公告',
    '关于控股股东拟减持股份的预披露公告',
    '关于持股5%以上股东减持计划的公告',
    '关于收到上海证券交易所问询函的公告',
    '关于收到深圳证券交易所监管函的公告',
  ]
  for (const title of highs) {
    const r = announcementCard(title)
    assert.equal(r.risk_level, 'high', title + ' → ' + JSON.stringify(r.flags))
    assert.equal(r.flags[0].type, 'announcement')
    assert.equal(r.flags[0].source, 'em_operations')
    assertFlagShape(r.flags[0])
  }
  const safeTitles = [
    '关于公司股票撤销退市风险警示暨停牌的公告',
    '关于申请撤销对公司股票交易实施其他风险警示的公告',
    'ST摘帽：关于撤销其他风险警示的公告',
    '关于2026年年度业绩预告的公告：预计减亏',
    '关于2026年年度业绩预告的公告：预计扭亏为盈',
    '关于股东减持计划实施完毕的公告',
    '关于控股股东减持股份计划期限届满暨减持完毕的公告',
    '关于股东减持计划期限届满未减持股份的公告',
    '关于控股股东承诺不减持公司股份的公告',
    '关于股东减持计划终止的公告',
    '关于可转债转股价格向下修正的公告',
    '关于可转换公司债券强制赎回的提示性公告',
    '关于可转债提前赎回的实施公告',
  ]
  for (const title of safeTitles) {
    const r = announcementCard(title)
    assert.equal(r.risk_level, 'low', title + ' 不应误报 → ' + JSON.stringify(r.flags))
    assert.equal(r.flags.length, 0, title)
  }
  const mediumTitles = [
    '关于2026年度业绩预告的公告：预计略减',
    '关于持股5%以上股东减持进展的公告',
    '关于限售股份上市流通的提示性公告',
    '2026年年度业绩快报',
  ]
  for (const title of mediumTitles) {
    const r = announcementCard(title)
    assert.equal(r.risk_level, 'medium', title + ' → ' + JSON.stringify(r.flags))
    assert.equal(r.flags[0].level, 'medium')
  }
  // 业绩快报只作 medium：即使标题含风险词也不升 high
  const expressHigh = announcementCard('2026年度业绩快报：净利润预亏')
  assert.equal(expressHigh.risk_level, 'medium')
  assert.ok(expressHigh.flags.every((f) => f.level === 'medium'))
  // 公告窗口：30 天内；超窗忽略
  assert.equal(announcementCard('关于公司被立案调查的公告', '2026-12-01').risk_level, 'high')
  assert.equal(announcementCard('关于公司被立案调查的公告', '2026-10-01').risk_level, 'low')
})

test('业绩预告：预亏/首亏/续亏/预减 high、略减 medium；减亏/扭亏/预增不误报；90 日窗口', () => {
  const row = (type, date = '2026-12-01', content = '') => ({ PREDICT_TYPE: type, NOTICE_DATE: date + ' 00:00:00', REPORT_DATE: '2026-12-31 00:00:00', PREDICT_CONTENT: content || ('预计' + type) })
  for (const type of ['预亏', '首亏', '续亏', '增亏', '预减']) {
    const r = forecastCard([row(type)])
    assert.equal(r.risk_level, 'high', type + ' → ' + JSON.stringify(r.flags))
    assert.equal(r.flags[0].type, 'forecast')
    assert.equal(r.flags[0].source, 'em_predict')
    assertFlagShape(r.flags[0])
  }
  const slight = forecastCard([row('略减')])
  assert.equal(slight.risk_level, 'medium')
  assert.equal(slight.flags[0].level, 'medium')
  for (const type of ['减亏', '扭亏', '预盈', '预增', '略增', '续盈', '不确定']) {
    const r = forecastCard([row(type)])
    assert.equal(r.risk_level, 'low', type + ' 不应误报 → ' + JSON.stringify(r.flags))
    assert.equal(r.flags.length, 0, type)
  }
  // 内容写减亏但类型是预亏：结构化字段优先 → 负向
  const contradictory = forecastCard([row('预亏', '2026-12-01', '预计同比减亏')])
  assert.equal(contradictory.risk_level, 'high')
  // 窗口：90 日内；超窗忽略
  assert.equal(forecastCard([row('首亏', '2026-12-01')]).risk_level, 'high')
  assert.equal(forecastCard([row('首亏', '2026-09-01')]).risk_level, 'low')
})

test('违规记录：近 180 日 high；超窗不计', () => {
  const p = clean()
  p.bignews.wgcl = [{ NOTICE_DATE: '2026-10-01 00:00:00', VIOLATE_TYPE: '未依法履行其他职责', PUNISH_TYPE: '监管关注' }]
  const r = classify(p)
  assert.equal(r.risk_level, 'high')
  assert.equal(r.flags[0].type, 'violation')
  assert.match(r.flags[0].detail, /违规处理/)
  const old = clean()
  old.bignews.wgcl = [{ NOTICE_DATE: '2025-01-01 00:00:00', VIOLATE_TYPE: '未依法履行其他职责' }]
  assert.equal(classify(old).risk_level, 'low')
})

test('风险等级聚合：high 优先；部分缺源 + 命中仍保留命中等级并显式列缺源', () => {
  const p = clean()
  p.bignews.xsjj = [{ LIFT_DATE: '2026-12-25', TOTAL_SHARES_RATIO: 5 }]
  p.predict = null
  const r = classify(p)
  assert.equal(r.risk_level, 'high')
  assert.deepEqual(r.sources_missing, ['em_predict'])
  assert.deepEqual(r.sources_ok, ['em_bignews', 'em_operations'])
  const p2 = clean()
  p2.operations = { zxgg: [{ notice_date: '2026-12-10', title: '关于收到问询函的公告' }] }
  p2.bignews = null
  const r2 = classify(p2)
  assert.equal(r2.risk_level, 'high')
  assert.deepEqual(r2.sources_missing, ['em_bignews'])
  // 兼容 em_* 别名
  const alias = classify({ em_bignews: clean().bignews, em_operations: clean().operations, em_predict: clean().predict })
  assert.equal(alias.risk_level, 'low')
})

test('renderEventGuardBlock：标题/每票等级/flags/缺源【待核实】/as_of', () => {
  const cards = {
    '600519.SH': { code: '600519.SH', as_of: NOW, risk_level: 'low', flags: [], sources_ok: ['em_bignews', 'em_operations', 'em_predict'], sources_missing: [] },
    '002815.SZ': { code: '002815.SZ', as_of: NOW, risk_level: 'high', flags: [{ level: 'high', type: 'unlock', detail: '未来20日内限售解禁：占总股本5%', date: '2026-12-25', source: 'em_bignews', as_of: NOW }], sources_ok: ['em_bignews', 'em_operations', 'em_predict'], sources_missing: [] },
    '300750.SZ': { code: '300750.SZ', as_of: NOW, risk_level: 'unknown', flags: [], sources_ok: ['em_operations'], sources_missing: ['em_bignews', 'em_predict'] },
  }
  const text = renderEventGuardBlock(cards)
  assert.ok(text.startsWith(EVENT_GUARD_HEADER), text.slice(0, 80))
  assert.ok(text.includes('【防守型事件排雷卡｜确定性取数】'))
  for (const code of ['600519.SH', '002815.SZ', '300750.SZ']) assert.ok(text.includes(code), code)
  assert.match(text, /事件风险等级：low/)
  assert.match(text, /事件风险等级：high/)
  assert.match(text, /事件风险等级：unknown（【待核实】）/)
  assert.match(text, /\[high\] unlock：未来20日内限售解禁/)
  assert.match(text, /缺源【待核实】：em_bignews、em_predict/)
  assert.ok(text.includes('as_of：' + NOW))
  assert.match(text, /em_predict/)
  // 空对象也给出标题和待核实声明
  const emptyText = renderEventGuardBlock({})
  assert.ok(emptyText.includes(EVENT_GUARD_HEADER))
  assert.ok(emptyText.includes('【待核实】'))
})

test('fetchEventCards：注入 fetcher、JSONP 容错、每票三路独立失败不互相影响、超时保护', async () => {
  const cleanBn = JSON.stringify(clean().bignews)
  const cleanOpsJsonp = 'jQuery123456({"zxgg":[]});'
  const cleanPredictObj = clean().predict
  const calls = []
  const fetcher = async (url, meta) => {
    calls.push({ url, meta })
    if (url.includes('CompanyBigNews')) return cleanBn
    if (url.includes('OperationsRequired')) return cleanOpsJsonp
    if (url.includes('RPT_PUBLIC_OP_NEWPREDICT')) return cleanPredictObj
    throw new Error('unexpected url ' + url)
  }
  const cards = await fetchEventCards(['600519.SH', 'sz002815', '600519'], { now: NOW, timeoutMs: 2000, fetcher })
  assert.deepEqual(Object.keys(cards), ['600519.SH', '002815.SZ'], '代码归一、去重并保持输入顺序')
  for (const code of Object.keys(cards)) {
    const c = cards[code]
    assert.equal(c.code, code)
    assert.equal(c.risk_level, 'low')
    assert.equal(c.as_of, NOW)
    assert.deepEqual(c.sources_missing, [])
    assert.deepEqual(c.sources_ok, ['em_bignews', 'em_operations', 'em_predict'])
  }
  assert.equal(calls.length, 6, '每票三路')
  assert.ok(calls.some((c) => c.url.includes('CompanyBigNews') && c.url.includes('SH600519')))
  assert.ok(calls.some((c) => c.url.includes('OperationsRequired') && c.url.includes('SZ002815')))
  assert.ok(calls.some((c) => c.url.includes('filter=(SECURITY_CODE=%22002815%22)')))
  assert.ok(calls.every((c) => c.meta && ['bignews', 'operations', 'predict'].includes(c.meta.source)))

  // 单路抛错只影响该路：bignews 失败 → 缺源 unknown，其余两路仍 ok
  const failingCalls = []
  const failingFetcher = async (url) => {
    failingCalls.push(url)
    if (url.includes('CompanyBigNews')) throw new Error('ECONNRESET')
    if (url.includes('OperationsRequired')) return { ok: true, status: 200, text: async () => cleanOpsJsonp }
    return { ok: true, status: 200, text: async () => JSON.stringify(cleanPredictObj) }
  }
  const partial = await fetchEventCards(['600519.SH'], { now: NOW, timeoutMs: 2000, fetcher: failingFetcher })
  assert.equal(partial['600519.SH'].risk_level, 'unknown')
  assert.deepEqual(partial['600519.SH'].sources_missing, ['em_bignews'])
  assert.deepEqual(partial['600519.SH'].sources_ok, ['em_operations', 'em_predict'])
  assert.equal(failingCalls.length, 3)

  // 畸形 JSON/JSONP → 该路 missing
  const brokenFetcher = async (url) => {
    if (url.includes('CompanyBigNews')) return cleanBn
    if (url.includes('OperationsRequired')) return 'callback({bad json'
    return '<html>error</html>'
  }
  const broken = await fetchEventCards(['600519.SH'], { now: NOW, timeoutMs: 2000, fetcher: brokenFetcher })
  assert.deepEqual(broken['600519.SH'].sources_missing, ['em_operations', 'em_predict'])
  assert.equal(broken['600519.SH'].risk_level, 'unknown')
  assert.deepEqual(broken['600519.SH'].sources_ok, ['em_bignews'])

  // 超时保护：fetcher 永久挂起也必须在超时后返回 unknown 卡
  const t0 = Date.now()
  const hung = await fetchEventCards(['600519.SH'], { now: NOW, timeoutMs: 60, fetcher: () => new Promise(() => {}) })
  assert.ok(Date.now() - t0 < 1500, '超时后应及时返回')
  assert.equal(hung['600519.SH'].risk_level, 'unknown')
  assert.deepEqual(hung['600519.SH'].sources_missing, ['em_bignews', 'em_operations', 'em_predict'])

  assert.deepEqual(await fetchEventCards([], { fetcher }), {})
  assert.deepEqual(await fetchEventCards(['not-a-code'], { fetcher }), {})
})

test('fetchEventCards：DSH_INVEST_SKIP_EVENTS=1 不发网络直接返回 unknown 卡', async () => {
  const prev = process.env.DSH_INVEST_SKIP_EVENTS
  let calls = 0
  process.env.DSH_INVEST_SKIP_EVENTS = '1'
  try {
    const cards = await fetchEventCards(['600519.SH', '002815.SZ'], { now: NOW, fetcher: async () => { calls += 1; return null } })
    assert.equal(calls, 0, 'SKIP 时不得调用 fetcher')
    assert.deepEqual(Object.keys(cards), ['600519.SH', '002815.SZ'])
    for (const c of Object.values(cards)) {
      assert.equal(c.risk_level, 'unknown')
      assert.equal(c.as_of, NOW)
      assert.deepEqual(c.flags, [])
      assert.deepEqual(c.sources_missing, ['em_bignews', 'em_operations', 'em_predict'])
      assert.equal(c.skipped, true)
    }
  } finally {
    if (prev === undefined) delete process.env.DSH_INVEST_SKIP_EVENTS
    else process.env.DSH_INVEST_SKIP_EVENTS = prev
  }
})
