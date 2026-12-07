// 趋势快照服务：文章 → 作者信号 → 等权计票 → 指数行情确认 → 只读快照。
// 读写、取数、子代理全部由 index.js 注入，便于单测；本模块不碰账本、档案和研究结论。
import { promises as fsp } from 'node:fs'
import { dirname } from 'node:path'
import * as trend from './trend.js'

// 默认读写：与 wechat.js 同样直接用 node:fs，数据目录与日报一致；写入走临时文件 + rename 保证原子
async function nodeReadJson(file, fallback) {
  try { return JSON.parse(await fsp.readFile(file, 'utf8')) } catch { return fallback }
}
async function nodeWriteJson(file, value) {
  await fsp.mkdir(dirname(file), { recursive: true })
  const tmp = file + '.' + process.pid + '.' + Date.now().toString(36) + '.tmp'
  await fsp.writeFile(tmp, JSON.stringify(value, null, 2), 'utf8')
  try { await fsp.rename(tmp, file) } catch (e) { await fsp.rm(tmp, { force: true }); throw e }
}

const EXTRACT_VERSION = 'x1'
const REFRESH_MIN_MS = 60 * 1000
const MODEL_ROLES = ['primaryPrediction', 'xmStrategy', 'supplementForward']
const INDEXES = [['上证', 'sh000001', '000001.SH'], ['创业板', 'sz399006', '399006.SZ']]
const dash = (s) => String(s).slice(0, 4) + '-' + String(s).slice(4, 6) + '-' + String(s).slice(6, 8)

export function createTrendService(deps) {
  const { wechat, readToken, hasParent, runPrompt, readSettings } = deps
  const readJson = deps.readJson || nodeReadJson
  const writeJson = deps.writeJson || nodeWriteJson
  const env = deps.env || {}
  const now = deps.now || (() => Date.now())
  const doFetch = deps.fetch || globalThis.fetch
  // 数据目录以调用方在运行时算出的为准（wechat.WECHAT_DIR 在模块加载时就固定，可能回退到写死的作者本机路径）
  const wechatDir = deps.wechatDir || wechat.WECHAT_DIR
  const dir = wechatDir + '/trend'
  const extractDir = dir + '/_extract'
  const calFile = wechatDir + '/trading-calendar.json'

  // 日历可在运行中被 Tushare 的休市日覆盖；store 持有的是这个代理对象
  let impl = trend.createCalendar()
  const calendar = {
    get source() { return impl.source },
    get degraded() { return impl.degraded },
    isTradeDay: (d) => impl.isTradeDay(d),
    nextTradeDay: (d) => impl.nextTradeDay(d),
    prevTradeDay: (d) => impl.prevTradeDay(d),
  }
  const store = trend.createTrendStore({ dir, calendar, now })
  let calSyncedOn = ''
  let readyPromise = null
  let lastRefreshAt = 0
  let chain = Promise.resolve()
  let inflight = null

  // 停用趋势调整、恢复基线判定：环境变量 DSH_INVEST_TREND=0，或 settings.json 里 "trendAdjust": false
  const adjustEnabled = async () => {
    if (env.DSH_INVEST_TREND === '0') return false
    try { const s = await readSettings(); if (s && s.trendAdjust === false) return false } catch (e) { /* 读取失败按默认开启 */ }
    return true
  }

  const post = async (body) => {
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), 15000)
    try {
      const r = await doFetch('https://api.tushare.pro', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ctl.signal })
      return JSON.parse(await r.text())
    } finally { clearTimeout(timer) }
  }

  // 交易日历：每个自然日最多同步一次；失败沿用本地文件，再失败退化为仅周末休市并在快照里标 degraded
  const syncCalendar = async () => {
    const today = trend.shDate(now())
    if (calSyncedOn === today) return
    calSyncedOn = today
    impl = await trend.loadCalendar(calFile)
    const saved = await readJson(calFile, null)
    if (saved && saved.updatedDate === today) return
    const token = await readToken()
    if (!token) return
    try {
      const y = Number(today.slice(0, 4))
      const j = await post({ api_name: 'trade_cal', token, params: { exchange: 'SSE', start_date: (y - 1) + '0101', end_date: (y + 1) + '1231', is_open: '0' } })
      if (j.code !== 0 || !j.data || !Array.isArray(j.data.items)) return
      const at = j.data.fields.indexOf('cal_date')
      const closed = j.data.items.map((row) => String(row[at])).filter((s) => s.length === 8).map(dash)
      if (!closed.length) return
      await writeJson(calFile, { source: 'tushare', updatedDate: today, closed })
      impl = trend.createCalendar({ closed, source: 'tushare' })
    } catch (e) { /* 同步失败：沿用本地日历 */ }
  }

  // 盘中：腾讯指数报价，来源时间取接口自带的时间戳
  const fetchQuotes = async () => {
    const out = {}
    try {
      const ctl = new AbortController()
      const timer = setTimeout(() => ctl.abort(), 8000)
      let buf
      try {
        const r = await doFetch('https://qt.gtimg.cn/q=' + INDEXES.map((x) => x[1]).join(','), { signal: ctl.signal })
        buf = new Uint8Array(await r.arrayBuffer())
      } finally { clearTimeout(timer) }
      const text = new TextDecoder('latin1').decode(buf)
      for (const line of text.split(';')) {
        for (const [scope, sym] of INDEXES) {
          if (line.indexOf('v_' + sym + '=') < 0) continue
          const f = line.slice(line.indexOf('"') + 1, line.lastIndexOf('"')).split('~')
          const t = String(f[30] || '')
          out[scope] = {
            price: Number(f[3]), prevClose: Number(f[4]),
            quoteAt: t.length === 14 ? dash(t) + ' ' + t.slice(8, 10) + ':' + t.slice(10, 12) + ':' + t.slice(12, 14) : '',
            source: '腾讯财经 ' + sym,
          }
        }
      }
    } catch (e) { /* 取不到按缺失处理，回基线 */ }
    return out
  }

  // 盘后：已发布的当日指数日线
  const fetchDailyBars = async (tradeDate) => {
    const out = {}
    const token = await readToken()
    if (!token) return out
    for (const [scope, , code] of INDEXES) {
      try {
        const j = await post({ api_name: 'index_daily', token, params: { ts_code: code, trade_date: tradeDate.split('-').join('') } })
        if (j.code !== 0 || !j.data || !Array.isArray(j.data.items) || !j.data.items.length) continue
        const f = j.data.fields
        const row = j.data.items[0]
        const get = (k) => row[f.indexOf(k)]
        out[scope] = { tradeDate, close: Number(get('close')), preClose: Number(get('pre_close')), source: 'Tushare index_daily ' + code, publishedAt: tradeDate + ' 15:00' }
      } catch (e) { /* 缺失按基线 */ }
    }
    return out
  }

  // 抽取：模型只摘录原文；服务端校验证据并缓存。坏 JSON 不缓存，下次还会重试。
  const extract = async (article, tradeDate, allowModel) => {
    const key = trend.extractKey(article, tradeDate, EXTRACT_VERSION)
    const file = extractDir + '/' + key + '.json'
    const cached = await readJson(file, null)
    if (cached && Array.isArray(cached.items)) return { items: cached.items, pending: false }
    if (!trend.authorOf(article.account) || !MODEL_ROLES.includes(article.role)) return { items: [], pending: false }
    if (trend.normText(article.markdown || article.digest).length < 20) return { items: [], pending: false } // 纯图：只展示，不计票
    if (!allowModel || !hasParent()) return { items: [], pending: true }
    const raw = await runPrompt(trend.buildTrendExtractPrompt(article, { tradeDate }))
    const parsed = trend.validateExtraction(raw, article)
    const broken = parsed.rejected.some((r) => r.reason === 'invalid_json' || r.reason === 'invalid_shape')
    if (broken) return { items: [], pending: true }
    await writeJson(file, { key, tradeDate, sn: article.sn, at: now(), items: parsed.items, rejected: parsed.rejected })
    return { items: parsed.items, pending: false }
  }

  const doRefresh = async (opts) => {
    await syncCalendar().catch(() => {})
    const nowMs = now()
    const tradeDate = trend.activeTradeDate(nowMs, calendar)
    if (!tradeDate) return { snapshot: store.active(), changed: false }
    const enabled = await adjustEnabled()
    const issues = []
    let articles = []
    try { articles = await wechat.readTrendArticles(tradeDate) } catch (e) { issues.push('读取公众号文章失败：' + String(e && e.message ? e.message : e).slice(0, 120)) }
    const entries = []
    for (const article of articles) {
      try {
        const r = await extract(article, tradeDate, opts.extract === true)
        if (r.pending) issues.push('待抽取：' + article.sn)
        entries.push({ article, items: r.items })
      } catch (e) { issues.push('抽取失败 ' + article.sn + '：' + String(e && e.message ? e.message : e).slice(0, 120)) }
    }
    const signals = trend.buildSignalRecords(entries, { asOfMs: nowMs, tradeDate, calendar })
    const sameDay = trend.shDate(nowMs) === tradeDate
    const mins = trend.shMinutes(nowMs)
    const quotes = sameDay && mins >= 9 * 60 + 30 && mins < 15 * 60 ? await fetchQuotes() : {}
    const dailyBars = sameDay && mins >= 15 * 60 ? await fetchDailyBars(tradeDate) : {}
    const draft = trend.buildSnapshot({ tradeDate, asOfMs: nowMs, signals, quotes, dailyBars, calendar, enabled, issues })
    const result = await store.publish(draft)
    lastRefreshAt = now()
    return result
  }

  // 重算：同一时刻只跑一个；热路径（不抽取）的并发调用共用在跑的那次
  const refresh = (opts = {}) => {
    if (inflight && opts.extract !== true) return inflight
    const run = chain.then(() => doRefresh(opts))
    chain = run.catch(() => {})
    inflight = run
    const clear = () => { if (inflight === run) inflight = null }
    run.then(clear, clear)
    return run
  }

  const ready = () => {
    if (!readyPromise) readyPromise = (async () => { await syncCalendar().catch(() => {}); try { await store.restore() } catch (e) { /* 坏缓存按无缓存处理 */ } })()
    return readyPromise
  }

  // 取当前快照：新鲜（默认 60 秒内、开关与期次都没变）就直接给，否则重算一次（不触发模型抽取）
  const current = async (opts = {}) => {
    await ready()
    const enabled = await adjustEnabled()
    const active = store.active()
    const maxAge = opts.maxAgeMs === undefined ? REFRESH_MIN_MS : opts.maxAgeMs
    const fresh = active && now() - lastRefreshAt < maxAge && active.enabled === enabled && active.tradeDate === trend.activeTradeDate(now(), calendar)
    if (fresh) return active
    try { return (await refresh({ extract: opts.extract === true })).snapshot } catch (e) { return store.active() }
  }

  return { current, refresh, ready, store, calendar, adjustEnabled }
}
