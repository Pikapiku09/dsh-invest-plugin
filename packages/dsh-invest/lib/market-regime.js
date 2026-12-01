// 市场状态纯函数（task-30 / 口径复刻 index.js:3004-3017）
//
// 分工：调用方负责取指数日线（上证），本模块只做确定性判定，不取数、不读环境、不写盘。
// 目的：把「同一周几十条结论共享同一段行情」的同质样本切开，并给节奏门禁一个稳定输入。
//
// 口径：结论基准日（ymd 当日或其后第一个交易日）——收盘 vs MA20、20 日涨跌，
// 双确认定上行/下行，混合为震荡；不足 20 根或窗口内有坏价则未知。
// live 模式（实盘现算）额外要求数据新鲜：最后一日距 now 超过 7 个自然日、或请求日期在未来 → 未知；
// 回测传入显式 ymd 时不套陈旧判断（历史数据本来就在过去）。

export const REGIMES = ['上行', '下行', '震荡', '未知']

// 节奏映射：震荡只降频，下行与未知直接禁加仓（宁可少做，不可在错的方向加码）。
const RHYTHM = {
  上行: { frequency: '正常', allowAdd: true },
  震荡: { frequency: '降低', allowAdd: true },
  下行: { frequency: '暂停', allowAdd: false },
  未知: { frequency: '暂停', allowAdd: false },
}

const DAY_MS = 86400000

// 兼容 20261124 / 2026-11-24 / Date；非法返回 ''。
function ymdOf(v) {
  if (v instanceof Date && Number.isFinite(v.getTime())) {
    const p = (n) => String(n).padStart(2, '0')
    return String(v.getFullYear()) + p(v.getMonth() + 1) + p(v.getDate())
  }
  const digits = String(v == null ? '' : v).replace(/\D/g, '')
  return digits.length >= 8 ? digits.slice(0, 8) : ''
}

const utcOf = (ymd) => Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(4, 6)) - 1, Number(ymd.slice(6, 8)))

const closeOf = (bar) => {
  const n = Number(bar && bar.close)
  return Number.isFinite(n) && n > 0 ? n : null
}

// bars: [{ trade_date, close }]，按 trade_date 升序。
export function regimeAt(bars, ymd, opts) {
  const target = ymdOf(ymd)
  if (!target || !Array.isArray(bars) || !bars.length) return '未知'

  const live = Boolean(opts && opts.live)
  if (live) {
    const nowYmd = ymdOf(opts && opts.now)
    if (!nowYmd) return '未知'
    if (utcOf(target) > utcOf(nowYmd)) return '未知'
    const last = ymdOf(bars[bars.length - 1].trade_date)
    if (!last || (utcOf(nowYmd) - utcOf(last)) / DAY_MS > 7) return '未知'
  }

  const dates = bars.map((b) => ymdOf(b.trade_date))
  const j = dates.findIndex((d) => d && d >= target)
  if (j < 20) return '未知'

  const closes = []
  for (let k = j - 19; k <= j; k++) {
    const c = closeOf(bars[k])
    if (c === null) return '未知'
    closes.push(c)
  }
  const base = closeOf(bars[j - 20])
  if (base === null) return '未知'

  const ma20 = closes.reduce((a, b) => a + b, 0) / closes.length
  const ret20 = closes[closes.length - 1] / base - 1
  const c = closes[closes.length - 1]
  if (c > ma20 && ret20 > 0) return '上行'
  if (c < ma20 && ret20 < 0) return '下行'
  return '震荡'
}

// 节奏门禁：输入市场状态，输出频率档与是否允许加仓；未知状态一律按最保守处理。
export function rhythmOf(regime) {
  const key = Object.prototype.hasOwnProperty.call(RHYTHM, regime) ? regime : '未知'
  const r = RHYTHM[key]
  return { regime: key, frequency: r.frequency, allowAdd: r.allowAdd }
}
