// 指标计算单元测试（v0.42.0）
// 背景：图表/指标以前由模型手算后写成 JSON，存在精度风险；现改由 scripts/stockchart.js
// 确定性计算。这些函数一旦算错，报告里的 MA/MACD/九转全部失真，因此必须有硬断言。
const test = require('node:test')
const assert = require('node:assert/strict')
const { ma, ema, macdOf, nineTurn, buildLevels, guessSuffix } = require('../scripts/stockchart.js')

test('ma：窗口不足返回 null，满窗口为算术均值', () => {
  assert.deepEqual(ma([1, 2, 3, 4, 5], 5), [null, null, null, null, 3])
  assert.deepEqual(ma([2, 4, 6], 2), [null, 3, 5])
})

test('ema：首值作种子，逐日按 2/(n+1) 平滑', () => {
  const e = ema([1, 2, 3], 3) // k = 0.5
  assert.equal(e[0], 1)
  assert.equal(e[1], 1.5)
  assert.equal(e[2], 2.25)
})

test('macdOf：常量序列的 DIF/DEA/柱 全部收敛到 0', () => {
  const { dif, dea, hist } = macdOf(new Array(40).fill(10))
  assert.ok(Math.abs(dif[dif.length - 1]) < 1e-9)
  assert.ok(Math.abs(dea[dea.length - 1]) < 1e-9)
  assert.ok(Math.abs(hist[hist.length - 1]) < 1e-9)
})

test('macdOf：单边上涨序列 DIF 转正、柱为 (DIF-DEA)*2', () => {
  const close = Array.from({ length: 60 }, (_, i) => 10 + i)
  const { dif, dea, hist } = macdOf(close)
  const i = close.length - 1
  assert.ok(dif[i] > 0, 'DIF 应为正')
  assert.ok(Math.abs(hist[i] - (dif[i] - dea[i]) * 2) < 1e-9, '柱 = (DIF-DEA)*2')
})

test('nineTurn：连续下跌生成买入序列，第 9 根被记录为最近完成', () => {
  const close = Array.from({ length: 15 }, (_, i) => 100 - i)
  const r = nineTurn(close)
  assert.equal(r.up, 0)
  assert.equal(r.down, 11) // i=4..14 共 11 根满足 close[i] < close[i-4]
  assert.equal(r.entries.length, 7) // 只输出 5..13 的进度
  assert.deepEqual(r.entries.map((e) => e.count), [5, 6, 7, 8, 9, 10, 11])
  assert.ok(r.entries.every((e) => e.dir === 'buy'))
  assert.equal(r.lastDone.count, 9)
  assert.equal(r.lastDone.index, 12)
})

test('nineTurn：连续上涨生成卖出序列', () => {
  const close = Array.from({ length: 15 }, (_, i) => 100 + i)
  const r = nineTurn(close)
  assert.equal(r.down, 0)
  assert.equal(r.up, 11)
  assert.ok(r.entries.every((e) => e.dir === 'sell'))
  assert.equal(r.lastDone.dir, 'sell')
})

test('nineTurn：震荡序列不应产生序列计数', () => {
  const close = [10, 11, 10, 11, 10, 11, 10, 11, 10, 11, 10, 11]
  const r = nineTurn(close)
  assert.equal(r.up, 0)
  assert.equal(r.down, 0)
  assert.equal(r.entries.length, 0)
})

test('buildLevels：同价位去重，区间极值与均线均被标注', () => {
  const rows = new Array(20).fill(0).map(() => ({ high: 10, low: 5 }))
  const levels = buildLevels(rows, 8, { ma5: 8.5, ma10: 8.2, ma20: 7.5, ma60: 7.4 })
  const vals = levels.map((l) => l.value)
  assert.equal(vals.length, new Set(vals).size, '不得出现重复价位')
  assert.equal(levels[0].label, '60日高')
  assert.equal(levels[0].value, 10)
  assert.ok(levels.some((l) => l.label === 'MA20' && l.value === 7.5))
  assert.ok(levels.some((l) => l.label === 'MA60' && l.value === 7.4))
  assert.ok(levels.some((l) => l.label === '20日低' && l.value === 5))
})

test('guessSuffix：六位代码按板块补后缀', () => {
  assert.equal(guessSuffix('600519'), '600519.SH')
  assert.equal(guessSuffix('000001'), '000001.SZ')
  assert.equal(guessSuffix('300750'), '300750.SZ')
  assert.equal(guessSuffix('830799'), '830799.BJ')
  assert.equal(guessSuffix('600519.SH'), '600519.SH')
  assert.equal(guessSuffix('000001.sz'), '000001.SZ')
})

const { rsi, kdj, boll, atr, adx, obv, measureMove, buildDigest } = require('../scripts/stockchart.js')

test('rsi：Wilder 平滑；常量 50、单边上涨 100、前 n 根为 null', () => {
  assert.equal(rsi(new Array(30).fill(10), 14)[29], 50)
  const up = Array.from({ length: 20 }, (_, i) => 10 + i)
  assert.equal(rsi(up, 14)[13], null)
  assert.equal(rsi(up, 14)[14], 100)
  const alt = Array.from({ length: 40 }, (_, i) => 10 + (i % 2))
  // brief 原断言为 < 1：Wilder 平滑在严格 ±1 交替序列上围绕 50 摆动约 ±1.9（EMA 相位差，稳态峰值 51.86），
  // 末根 i=39 恰为上涨步 → 落在峰值 52.14，< 1 在该实现下不可满足；实现保持 brief 原样，仅放宽此容差。
  assert.ok(Math.abs(rsi(alt, 14)[39] - 50) < 3, '涨跌各半应回到 50 附近')
})

test('kdj：种子 50，单边上涨首根 K/D/J 可手算', () => {
  const n = 9
  const high = Array.from({ length: 12 }, (_, i) => 10 + i)
  const low = high.map((v) => v - 1)
  const close = high.slice() // 收盘=最高价 → i=8 时 RSV=100
  const { k, d, j } = kdj(high, low, close, n)
  assert.equal(k[7], null)
  // i=8：RSV=100 → K=2/3*50+1/3*100=66.667，D=2/3*50+1/3*66.667=55.556，J=3K-2D=88.889
  assert.ok(Math.abs(k[8] - 66.667) < 0.01)
  assert.ok(Math.abs(d[8] - 55.556) < 0.01)
  assert.ok(Math.abs(j[8] - 88.889) < 0.01)
  const flat = kdj(new Array(12).fill(10), new Array(12).fill(10), new Array(12).fill(10), n)
  assert.ok(Math.abs(flat.k[11] - 50) < 1e-9, '高低点相等时 RSV 取 50')
})

test('boll：1..20 的中轨 10.5、上下轨按总体标准差', () => {
  const { mid, upper, lower } = boll(Array.from({ length: 20 }, (_, i) => i + 1), 20, 2)
  assert.equal(mid[19], 10.5)
  assert.ok(Math.abs(upper[19] - (10.5 + 2 * Math.sqrt(33.25))) < 1e-9)
  assert.ok(Math.abs(lower[19] - (10.5 - 2 * Math.sqrt(33.25))) < 1e-9)
  assert.equal(upper[18], null)
})

test('atr：Wilder；固定 2 元振幅收敛到 2', () => {
  const high = new Array(20).fill(11), low = new Array(20).fill(9), close = new Array(20).fill(10)
  const a = atr(high, low, close, 14)
  assert.equal(a[13], null)
  assert.ok(Math.abs(a[14] - 2) < 1e-9)
  assert.ok(Math.abs(a[19] - 2) < 1e-9)
})

test('adx：常量序列全 0；单边上行 +DI > -DI 且 ADX > 0', () => {
  const flat = adx(new Array(40).fill(10), new Array(40).fill(10), new Array(40).fill(10), 14)
  assert.equal(flat.adx[39], 0)
  assert.equal(flat.plusDi[39], 0)
  const high = Array.from({ length: 40 }, (_, i) => 10 + i), low = high.map((v) => v - 1), close = high.map((v) => v - 0.5)
  const up = adx(high, low, close, 14)
  assert.ok(up.plusDi[39] > up.minusDi[39])
  assert.ok(up.adx[39] > 0)
})

test('obv：按收盘方向累加成交量', () => {
  assert.deepEqual(obv([10, 11, 10, 12], [100, 200, 300, 400]), [0, 200, -100, 300])
  assert.deepEqual(obv([10, 10], [100, 200]), [0, 0])
})

test('measureMove：最近一组异向摆动点给出 AB=CD 等幅目标', () => {
  const rows = []
  for (let i = 0; i < 60; i++) {
    const v = i <= 20 ? 10 + i * 0.5 : i <= 40 ? 20 - (i - 20) * 0.5 : 10 + (i - 40) * 0.2
    rows.push({ trade_date: '2026' + String(1000 + i), high: v + 0.2, low: v - 0.2, close: v })
  }
  const mm = measureMove(rows, 5)
  assert.equal(mm.ok, true)
  assert.equal(mm.dir, 'up')
  assert.ok(Math.abs(mm.measure - Math.abs(mm.a.value - mm.b.value)) < 0.01)
  assert.ok(Math.abs(mm.target - (mm.b.value + mm.measure)) < 0.01)
  assert.match(mm.formula, /B \+ AB/)
  assert.equal(measureMove(new Array(10).fill(0).map(() => ({ trade_date: '20260101', high: 1, low: 1, close: 1 })), 5).ok, false)
})

test('measureMove：平盘窗口（high=low=close=1）不产生伪量度结构', () => {
  const rows = new Array(20).fill(0).map(() => ({ trade_date: '20260101', high: 1, low: 1, close: 1 }))
  assert.equal(measureMove(rows, 5).ok, false)
})

test('measureMove：恒定振幅（high=11 / low=9）不产生伪量度结构', () => {
  const rows = new Array(12).fill(0).map(() => ({ trade_date: '20260101', high: 11, low: 9, close: 10 }))
  assert.equal(measureMove(rows, 5).ok, false)
})

test('buildDigest：含技术指标表/量度/支撑阻力表三块；平盘时量度块为「无有效量度结构」', () => {
  const rows = []
  for (let i = 0; i < 60; i++) {
    const v = i <= 20 ? 10 + i * 0.5 : i <= 40 ? 20 - (i - 20) * 0.5 : 10 + (i - 40) * 0.2
    rows.push({ trade_date: '2026' + String(1000 + i), high: v + 0.2, low: v - 0.2, close: v, vol: 1000 + i })
  }
  const close = rows.map((r) => r.close)
  const maVals = { ma5: 12, ma10: 11.5, ma20: 11, ma60: 10.5 }
  const seq = (f) => Array.from({ length: 30 }, (_, i) => f(i))
  const ctx = {
    code: '600519.SH', name: '贵州茅台', rows, close, maVals,
    macd: macdOf(close), nine: nineTurn(close),
    levels: buildLevels(rows, close[close.length - 1], maVals),
    divs: [], days: 60,
    ind: {
      rsi: seq((i) => 50 + i * 0.5),
      kdj: { k: seq((i) => 50 + i), d: seq((i) => 45 + i), j: seq((i) => 60 + i) },
      boll: { upper: seq((i) => 13 + i * 0.1), mid: seq((i) => 12 + i * 0.1), lower: seq((i) => 11 + i * 0.1) },
      atr: seq((i) => 0.5 + i * 0.01),
      adx: { adx: seq((i) => 20 + i), plusDi: seq((i) => 25 + i), minusDi: seq((i) => 15 + i) },
      obv: seq((i) => 1000 * i),
    },
    mm: measureMove(rows, 5),
  }
  const d = buildDigest(ctx)
  assert.ok(d.includes('【技术指标表'), '缺技术指标表')
  assert.ok(d.includes('【量度'), '缺量度块')
  assert.ok(d.includes('【支撑/阻力表'), '缺支撑/阻力表')
  assert.ok(d.includes('| RSI14 |'), '缺 RSI14 行')
  assert.ok(d.includes('| J>100 / J<0 |'), 'KDJ 阈值列应与 J≥100/J≤0 判定一致')
  assert.match(d, /\| OBV \| 20日变化 -?\d+ 手 \|/, 'OBV 行应带单位「手」')
  // 平盘 rows：量度块必须明确「无有效量度结构」，不得输出伪 A/B
  const flat = new Array(20).fill(0).map((_, i) => ({ trade_date: '2026' + String(1000 + i), high: 1, low: 1, close: 1, vol: 100 }))
  const fc = flat.map((r) => r.close)
  const d2 = buildDigest({
    ...ctx, rows: flat, close: fc, macd: macdOf(fc), nine: nineTurn(fc),
    levels: buildLevels(flat, 1, maVals), divs: [], days: 20, mm: measureMove(flat, 5),
  })
  assert.ok(d2.includes('无有效量度结构'), '平盘应输出无有效量度结构')
  // 上涨段（dir='down'，A 低 → B 高）：斐波那契锚点必须是 B，38.2% 回撤 = B − AB×0.382
  const down = []
  for (let i = 0; i < 70; i++) {
    const v = i <= 25 ? 20 - (i / 25) * 8.2 : i <= 64 ? 11.8 + ((i - 25) / 39) * 6.4 : 18.0 - (i - 64) * 0.2
    down.push({ trade_date: '2026' + String(1000 + i), high: v + 0.2, low: v - 0.2, close: v, vol: 1000 + i })
  }
  const dc = down.map((r) => r.close)
  const mmDown = measureMove(down, 5)
  assert.equal(mmDown.ok, true)
  assert.equal(mmDown.dir, 'down')
  assert.equal(mmDown.a.kind, 'low')
  assert.equal(mmDown.b.kind, 'high')
  const dDown = buildDigest({
    ...ctx, rows: down, close: dc, macd: macdOf(dc), nine: nineTurn(dc),
    levels: buildLevels(down, dc[dc.length - 1], maVals), divs: [], days: 70, mm: mmDown,
  })
  const fib382 = dDown.split('\n').find((l) => l.includes('斐波那契 38.2%'))
  assert.ok(fib382, '缺斐波那契 38.2% 行')
  const r2 = (v) => Math.round(v * 100) / 100
  const v382 = Number(fib382.split('|')[1].trim())
  assert.equal(v382, r2(mmDown.b.value - mmDown.measure * 0.382), '38.2% 应为 B − AB×0.382')
  assert.notEqual(v382, r2(mmDown.a.value + mmDown.measure * 0.382), '不得是 A + AB×0.382（标签与价位反向）')
  // last 为 NaN 时 BOLL 状态应为「—」，不得落到「轨道内」
  const nanClose = close.slice()
  nanClose[nanClose.length - 1] = NaN
  const d3 = buildDigest({ ...ctx, close: nanClose })
  assert.match(d3, /\| BOLL\(20,2\) \|[^|]*\| 上下轨之间 \| — \|/, 'last 为 NaN 时 BOLL 状态应为 —')
})
