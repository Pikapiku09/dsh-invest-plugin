// 防守型事件排雷前置取数卡 + 结论块 Schema 校验（手写 ESM，纯函数 + fetcher）
// 口径：缺源/未知一律【待核实】，绝不默认安全；high 风险不得看多；硬 Schema 错误不落库。

const STANCES = ["看多", "观察", "持有", "减仓", "离场", "拒绝"]
const POSITION_TIERS = ["normal", "very_optimistic"]
const CHECK_STATUSES = ["通过", "拒绝", "未知"]
const TRIGGER_KINDS = ["zone", "pullback_confirm"]
const RISK_LEVELS = ["low", "medium", "high", "unknown"]
const REQUIRED_SOURCES = ["em_bignews", "em_operations", "em_predict"]

const UNLOCK_LOOKAHEAD_DAYS = 20
const REDUCTION_LOOKBACK_DAYS = 30
const ANNOUNCEMENT_LOOKBACK_DAYS = 30
const FORECAST_LOOKBACK_DAYS = 90
const VIOLATION_LOOKBACK_DAYS = 180
const EVENT_CACHE_TTL_MS = 5 * 60 * 1000

const EVENT_GUARD_HEADER = "【防守型事件排雷卡｜确定性取数】"
const EVENT_CACHE = new Map()

function isPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v)
}

function isBlank(v) {
  return v === undefined || v === null || (typeof v === "string" && v.trim() === "")
}

function parseNum(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : null
  if (typeof v === "string") {
    const s = v.trim()
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(s)) return null
    const n = Number(s)
    return Number.isFinite(n) ? n : null
  }
  return null
}

function pad2(n) {
  return (n < 10 ? "0" : "") + n
}

// 真实日历日校验（与 pure.js normalizeYmd 同口径），返回 YYYY-MM-DD 或 null
function toRealYmd(raw) {
  if (typeof raw !== "string" && typeof raw !== "number") return null
  const s = String(raw).trim()
  const m = s.match(/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/) || s.match(/^(\d{4})(\d{2})(\d{2})$/)
  if (!m) return null
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  if (mo < 1 || mo > 12 || d < 1) return null
  const dt = new Date(Date.UTC(y, mo - 1, d))
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null
  return y + "-" + pad2(mo) + "-" + pad2(d)
}

function dateOnly(raw) {
  if (typeof raw !== "string") return null
  const m = raw.trim().match(/^(\d{4}-\d{2}-\d{2})/)
  if (m) return toRealYmd(m[1])
  return toRealYmd(raw)
}

// 当前中国（UTC+8，无夏令时）日历日
function cnYmd(now) {
  if (now === undefined || now === null || now === "") now = new Date()
  if (typeof now === "string") {
    const s = now.trim()
    if (/^\d{4}[-/]\d{1,2}[-/]\d{1,2}$/.test(s) || /^\d{8}$/.test(s)) {
      const ymd = toRealYmd(s)
      if (ymd) return ymd
    }
    const ms = Date.parse(s)
    if (Number.isFinite(ms)) return new Date(ms + 8 * 3600 * 1000).toISOString().slice(0, 10)
    return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10)
  }
  let ms = NaN
  if (now instanceof Date) ms = now.getTime()
  else if (typeof now === "number") ms = now
  else ms = Date.parse(String(now))
  if (!Number.isFinite(ms)) ms = Date.now()
  return new Date(ms + 8 * 3600 * 1000).toISOString().slice(0, 10)
}

function dayDiff(fromYmd, toYmd) {
  const a = Date.UTC(Number(fromYmd.slice(0, 4)), Number(fromYmd.slice(5, 7)) - 1, Number(fromYmd.slice(8, 10)))
  const b = Date.UTC(Number(toYmd.slice(0, 4)), Number(toYmd.slice(5, 7)) - 1, Number(toYmd.slice(8, 10)))
  return Math.round((b - a) / 86400000)
}

// ── checklist 兼容解析：数组 / 映射对象 / 单对象（status 或 approved 布尔） ──
function checklistItemStatus(item) {
  if (typeof item === "string") {
    const s = item.trim()
    return CHECK_STATUSES.includes(s) ? s : null
  }
  if (typeof item === "boolean") return item ? "通过" : "拒绝"
  if (isPlainObject(item)) {
    if (item.status !== undefined && item.status !== null) {
      const s = String(item.status).trim()
      return CHECK_STATUSES.includes(s) ? s : null
    }
    if (typeof item.approved === "boolean") return item.approved ? "通过" : "拒绝"
  }
  return null
}

function parseChecklist(raw) {
  const statuses = []
  const errors = []
  const badItem = (field) => errors.push({ field, message: "checklist 项 status 只能是 通过/拒绝/未知（或 approved 布尔）" })
  if (Array.isArray(raw)) {
    raw.forEach((item, i) => {
      const st = checklistItemStatus(item)
      if (st) statuses.push({ key: "[" + i + "]", status: st })
      else badItem("checklist[" + i + "].status")
    })
    return { statuses, errors }
  }
  if (!isPlainObject(raw)) {
    errors.push({ field: "checklist", message: "checklist 必须为对象或数组" })
    return { statuses, errors }
  }
  if (raw.status !== undefined || typeof raw.approved === "boolean") {
    const st = checklistItemStatus(raw)
    if (st) statuses.push({ key: "checklist", status: st })
    else badItem("checklist.status")
    return { statuses, errors }
  }
  let source = raw
  if (Array.isArray(raw.items)) {
    const nested = parseChecklist(raw.items)
    return nested
  }
  if (Array.isArray(raw.checklist)) {
    return parseChecklist(raw.checklist)
  }
  for (const key of Object.keys(source)) {
    const val = source[key]
    let st = null
    if (typeof val === "string" || typeof val === "boolean") st = checklistItemStatus(val)
    else if (isPlainObject(val)) st = checklistItemStatus(val)
    if (st) statuses.push({ key, status: st })
    else badItem("checklist." + key + ".status")
  }
  return { statuses, errors }
}

// ── 结论块 Schema 校验 ──
function validateConclusionSchema(raw, ctx = {}) {
  const errors = []
  const add = (field, message) => errors.push({ field, message })
  if (!isPlainObject(raw)) {
    return { ok: false, errors: [{ field: "", message: "结论必须是对象" }], value: null }
  }
  const value = Object.assign({}, raw)

  const code = typeof raw.code === "string" ? raw.code.trim().toUpperCase() : ""
  if (!code) add("code", "缺少股票代码（应为 6 位数字.SH/SZ/BJ）")
  else if (!/^\d{6}\.(SH|SZ|BJ)$/.test(code)) add("code", "股票代码格式非法「" + String(raw.code).slice(0, 20) + "」，应为 6 位数字.SH/SZ/BJ")
  value.code = code

  const stance = typeof raw.stance === "string" ? raw.stance.trim() : ""
  if (!STANCES.includes(stance)) {
    add("stance", "立场「" + (raw.stance === undefined || raw.stance === null ? "空" : String(raw.stance).slice(0, 30)) + "」不在白名单（" + STANCES.join("/") + "）")
  } else {
    value.stance = stance
  }

  if (!isBlank(raw.confidence)) {
    const n = parseNum(raw.confidence)
    if (n === null || n < 0 || n > 1) add("confidence", "confidence 必须为 0–1 的有限数，收到「" + String(raw.confidence).slice(0, 30) + "」")
  }

  const prices = {}
  for (const f of ["target", "stop", "buy_low", "buy_high"]) {
    if (isBlank(raw[f])) { prices[f] = null; continue }
    const n = parseNum(raw[f])
    if (n === null || !(n > 0)) {
      add(f, f + " 必须为大于 0 的有限数，收到「" + String(raw[f]).slice(0, 30) + "」")
      prices[f] = null
    } else {
      prices[f] = n
    }
  }
  // 价格次序只约束「新增买入计划」（看多/观察）；持有/减仓/离场的研究价由档案同步层既有语义校验处理
  const isBuyPlan = stance === "看多" || stance === "观察"
  if (isBuyPlan) {
    if (prices.buy_low !== null && prices.buy_high !== null && prices.buy_low > prices.buy_high) {
      add("buy_low", "buy_low(" + prices.buy_low + ") 不得大于 buy_high(" + prices.buy_high + ")")
    }
    if (prices.stop !== null && prices.buy_low !== null && !(prices.stop < prices.buy_low)) {
      add("stop", "stop(" + prices.stop + ") 必须小于 buy_low(" + prices.buy_low + ")")
    }
    if (prices.target !== null && prices.stop !== null && !(prices.target > prices.stop)) {
      add("target", "target(" + prices.target + ") 必须大于 stop(" + prices.stop + ")")
    }
    if (prices.target !== null && prices.buy_low !== null && !(prices.target > prices.buy_low)) {
      add("target", "target(" + prices.target + ") 必须大于 buy_low(" + prices.buy_low + ")")
    }
  }

  if (!isBlank(raw.trigger)) {
    let t = raw.trigger
    if (typeof t === "string") {
      try { t = JSON.parse(t) } catch (e) { t = null }
    }
    if (!isPlainObject(t)) {
      add("trigger", "trigger 必须为对象")
    } else {
      const kind = typeof t.kind === "string" ? t.kind.trim() : ""
      if (!TRIGGER_KINDS.includes(kind)) add("trigger.kind", "trigger.kind 只能是 " + TRIGGER_KINDS.join("/") + "，收到「" + String(t.kind === undefined || t.kind === null ? "" : t.kind).slice(0, 20) + "」")
      const low = parseNum(t.low)
      const high = parseNum(t.high)
      if (low === null || !(low > 0)) add("trigger.low", "trigger.low 必须为大于 0 的有限数")
      if (high === null || !(high > 0)) add("trigger.high", "trigger.high 必须为大于 0 的有限数")
      if (low !== null && high !== null && low > 0 && high > 0 && !(low < high)) {
        add("trigger.low", "trigger.low(" + low + ") 必须小于 trigger.high(" + high + ")")
      }
      if (kind === "pullback_confirm" && !isBlank(t.reference)) {
        const ref = parseNum(t.reference)
        if (ref === null || !(ref > 0)) add("trigger.reference", "trigger.reference 必须为大于 0 的有限数")
      }
      value.trigger = t
    }
  }

  if (!isBlank(raw.watch_until)) {
    const ymd = toRealYmd(raw.watch_until)
    if (!ymd) add("watch_until", "watch_until「" + String(raw.watch_until).slice(0, 30) + "」不是真实日历日（YYYY-MM-DD）")
    else value.watch_until = ymd
  }

  let tier = "normal"
  if (!isBlank(raw.position_tier)) {
    const t = typeof raw.position_tier === "string" ? raw.position_tier.trim() : ""
    if (!POSITION_TIERS.includes(t)) add("position_tier", "position_tier 只能是 normal/very_optimistic，收到「" + String(raw.position_tier).slice(0, 30) + "」")
    else tier = t
  }
  value.position_tier = tier

  if (raw.checklist !== undefined && raw.checklist !== null) {
    const cl = parseChecklist(raw.checklist)
    for (const e of cl.errors) errors.push(e)
    if (stance === "看多" && cl.statuses.some((s) => s.status === "拒绝")) {
      add("checklist", "checklist 存在明确拒绝项，stance 不得为看多")
    }
  }

  return { ok: errors.length === 0, errors, value }
}

// ── 守卫规则：事件 high 降级 / 缺源待核实 / 极乐观档保守降 normal ──
function applyGuardRules(block, opts = {}) {
  if (!isPlainObject(block)) {
    return { block, issues: ["结论不是对象，无法执行守卫规则"], degraded: true }
  }
  const out = Object.assign({}, block)
  const issues = []
  const card = opts && opts.eventCard
  const risk = isPlainObject(card) && RISK_LEVELS.includes(card.risk_level) ? card.risk_level : "unknown"
  let missing = []
  if (isPlainObject(card) && !isBlank(card.sources_missing)) {
    missing = Array.isArray(card.sources_missing)
      ? card.sources_missing.map(String).filter(Boolean)
      : [String(card.sources_missing)]
  }
  const unverified = !isPlainObject(card) || risk === "unknown" || missing.length > 0
  // 外部传入低风险但缺源的卡不可信：按 unknown 留痕
  out.event_risk_level = (risk === "low" && unverified) ? "unknown" : risk
  out.data_status = unverified ? "待核实" : "已核实"

  if (!isPlainObject(card)) {
    issues.push("事件排雷卡缺失/无效：data_status=待核实，不得视为无风险")
  } else if (risk === "unknown") {
    issues.push("事件排雷缺源或结果未知：data_status=待核实，不得视为无风险")
  } else if (missing.length > 0) {
    issues.push("事件排雷部分缺源（" + missing.join("、") + "）：data_status=待核实")
  }

  if (risk === "high" && out.stance === "看多") {
    out.stance = "观察"
    const details = Array.isArray(card.flags)
      ? card.flags.filter((f) => isPlainObject(f) && f.level === "high").map((f) => f.detail || f.type || "").filter(Boolean).slice(0, 2).join("；")
      : ""
    issues.push("事件排雷高风险" + (details ? "（" + details + "）" : "") + "：看多强制降为观察")
  }

  if (out.position_tier === "very_optimistic") {
    const downgrade = []
    if (unverified) downgrade.push("事件排雷【待核实】/缺源")
    if (risk === "high") downgrade.push("事件排雷 high")
    const conf = parseNum(out.confidence)
    if (conf === null || conf < 0.8 || conf > 1) {
      downgrade.push(conf === null ? "confidence 缺失" : (conf > 1 ? "confidence=" + conf + ">1" : "confidence=" + conf + "<0.8"))
    }
    if (out.checklist === undefined || out.checklist === null) {
      downgrade.push("缺 checklist 全过证据")
    } else {
      const cl = parseChecklist(out.checklist)
      if (cl.errors.length > 0) downgrade.push("checklist 格式无效/存在非白名单状态")
      else if (!cl.statuses.length) downgrade.push("checklist 为空（无全过证据）")
      else {
        const bad = cl.statuses.filter((s) => s.status !== "通过")
        if (bad.length) downgrade.push("checklist 非全过（" + bad.slice(0, 4).map((s) => s.key + ":" + s.status).join("、") + "）")
      }
    }
    if (downgrade.length) {
      out.position_tier = "normal"
      issues.push("极乐观仓位档降为 normal：" + downgrade.join("；"))
    } else {
      out.position_tier = "very_optimistic"
    }
  } else {
    out.position_tier = "normal"
  }

  return { block: out, issues, degraded: issues.length > 0 }
}

// ── 东财三路事件 payload 解析与分类 ──
function isValidBignewsPayload(p) {
  if (!isPlainObject(p)) return false
  return ["xsjj", "sdgdcgbd", "ggcgbd", "wgcl"].some((k) => Array.isArray(p[k])) || isPlainObject(p.dstx)
}

function isValidOperationsPayload(p) {
  return isPlainObject(p) && Array.isArray(p.zxgg)
}

function isValidPredictPayload(p) {
  if (!isPlainObject(p)) return false
  if (isPlainObject(p.result) && Array.isArray(p.result.data)) return true
  if (isPlainObject(p.result) && p.result.data == null && p.success === true) return true
  if (p.result === null && typeof p.message === "string" && /返回数据为空|暂无数据|无数据|没有找到|no data/i.test(p.message)) return true
  return false
}

function pickPayload(payloads, names) {
  if (!isPlainObject(payloads)) return undefined
  for (const n of names) {
    if (Object.prototype.hasOwnProperty.call(payloads, n) && payloads[n] !== undefined) return payloads[n]
  }
  return undefined
}

function fmtPct(n) {
  return n === null ? "未知" : (Math.round(n * 100) / 100) + "%"
}

function fmtAmount(n) {
  if (n === null) return ""
  if (n >= 1e8) return "约" + (Math.round(n / 1e6) / 100) + "亿元"
  if (n >= 1e4) return "约" + (Math.round(n / 1e2) / 100) + "万元"
  return "约" + Math.round(n) + "元"
}

function classifyForecast(type, content) {
  const t = String(type || "").trim()
  if (t) {
    // 减亏/扭亏/预增等不是负向；必须先于「亏」判定
    if (/减亏|扭亏|预盈|预增|略增|续盈|盈利|增长/.test(t)) return null
    if (/预亏|首亏|续亏|增亏|亏损/.test(t)) return { level: "high", label: "亏损" }
    if (/预减|大幅下降|大幅下滑|下降/.test(t)) return { level: "high", label: "预减" }
    if (/略减/.test(t)) return { level: "medium", label: "略减" }
    return null
  }
  const c = String(content || "")
  if (!c) return null
  if (/减亏|扭亏|预盈|预增|略增|续盈/.test(c)) return null
  if (/预亏|首亏|续亏|增亏/.test(c)) return { level: "high", label: "亏损" }
  if (/预减|大幅下降|大幅下滑/.test(c)) return { level: "high", label: "预减" }
  if (/略减/.test(c)) return { level: "medium", label: "略减" }
  return null
}

// 公告标题：返回 {level, category} 或 null；排除项按类别分别生效，避免一票否决其他风险词
function classifyAnnouncementTitle(title) {
  const text = String(title || "").trim()
  if (!text) return null
  const hits = [] // {level, category}
  const isExpress = /业绩快报/.test(text)

  const negated = (re) => re.test(text)

  // 1) 立案/调查/行政处罚/市场禁入
  if (/(?:被?立案(?:调查|告知)?|立案告知|接受.{0,8}调查|涉嫌.{0,8}(?:违法|违规|犯罪)|行政处罚|市场禁入)/.test(text)
    && !negated(/终止调查|不予处罚|未被立案|不存在.{0,6}(?:立案|处罚)|不涉及.{0,6}(?:立案|处罚|调查)/)) {
    hits.push({ level: "high", category: "立案/处罚" })
  }

  // 2) ST / 退市风险警示（撤销风险警示、摘帽、ST摘帽属利好，排除）
  const stExcluded = /撤销.{0,20}(?:退市)?(?:其他)?风险警示|申请撤销.{0,20}风险警示|撤销.{0,10}ST|ST摘帽|摘帽|不存在退市风险|终止上市风险.{0,6}消除/.test(text)
  if (!stExcluded && /退市风险警示|其他风险警示|\*?ST|面值退市|终止上市|退市/.test(text)) {
    hits.push({ level: "high", category: "ST/退市风险" })
  }

  // 3) 业绩负向词（减亏/扭亏/预盈/预增不含在负向模式里）
  if (/预亏|首亏|续亏|增亏|预减|大幅下降|大幅下滑|业绩变脸/.test(text)) {
    hits.push({ level: "high", category: "业绩负向" })
  } else if (/略减/.test(text)) {
    hits.push({ level: "medium", category: "业绩略减" })
  }

  // 4) 减持：减持完毕/未减持/承诺不减持/终止减持计划等排除
  const reductionExcluded = /减持完毕|减持完成|已完成减持|减持计划.{0,12}(?:完成|完毕|到期|实施完毕|期限届满|终止|取消)|实施完毕|到期未减持|未减持|不减持|承诺不减持|不再减持|提前终止减持|终止减持计划|取消减持计划/.test(text)
  if (!reductionExcluded) {
    if (/减持计划|拟减持|计划减持/.test(text)) hits.push({ level: "high", category: "减持计划" })
    else if (/减持/.test(text)) hits.push({ level: "medium", category: "减持" })
  }

  // 5) 问询/关注/监管函
  if (/问询函|关注函|监管函|警示函|监管措施|监管工作函/.test(text)) {
    hits.push({ level: "high", category: "监管函件" })
  }

  // 6) 违规/违法（无违规等否定语境排除）
  if (/违规|违法/.test(text) && !/无违规|不存在违规|未发生违规|不涉及违规|未发现.{0,6}违规/.test(text)) {
    hits.push({ level: "high", category: "违规" })
  }

  // 7) 中风险提示：解禁、下修（下修转股价属正常条款不计）、业绩快报只作 medium
  if (/解禁|限售股.{0,6}上市流通|限售股份.{0,6}上市流通/.test(text)) {
    hits.push({ level: "medium", category: "解禁" })
  }
  if (/下修/.test(text) && !/下修.{0,6}转股价|转股价格.{0,4}向下修正|向下修正.{0,4}转股价格/.test(text)) {
    hits.push({ level: "medium", category: "下修" })
  }
  if (isExpress) hits.push({ level: "medium", category: "业绩快报" })

  if (!hits.length) return null
  const hasHigh = hits.some((h) => h.level === "high")
  const hasMedium = hits.some((h) => h.level === "medium")
  // 业绩快报只作 medium 提示：标题含业绩快报时，高风险词也不升 high
  let level = hasHigh ? "high" : (hasMedium ? "medium" : null)
  if (isExpress && level === "high") level = "medium"
  if (!level) return null
  const cats = Array.from(new Set(hits.filter((h) => h.level === level || (level === "medium" && isExpress)).map((h) => h.category)))
  return { level, category: cats.join("/") }
}

function classifyEventCard(payloads, opts = {}) {
  const srcOpts = isPlainObject(opts) ? opts : {}
  const asOf = cnYmd(
    srcOpts.now !== undefined ? srcOpts.now
      : srcOpts.asOf !== undefined ? srcOpts.asOf
        : isPlainObject(payloads) ? (payloads.now !== undefined ? payloads.now : (payloads.asOf !== undefined ? payloads.asOf : payloads.as_of)) : undefined,
  )
  const flags = []
  const sourcesOk = []
  const sourcesMissing = []
  const pushFlag = (level, type, detail, date, source) => {
    flags.push({ level, type, detail: String(detail || ""), date: date || "", source, as_of: asOf })
  }

  const bnRaw = isPlainObject(payloads) ? pickPayload(payloads, ["bignews", "em_bignews", "CompanyBigNews", "companyBigNews"]) : undefined
  const opRaw = isPlainObject(payloads) ? pickPayload(payloads, ["operations", "em_operations", "OperationsRequired", "operationsRequired"]) : undefined
  const prRaw = isPlainObject(payloads) ? pickPayload(payloads, ["predict", "em_predict", "forecast", "NEWPREDICT", "newpredict"]) : undefined

  const bnOk = isValidBignewsPayload(bnRaw)
  const opOk = isValidOperationsPayload(opRaw)
  const prOk = isValidPredictPayload(prRaw)
  if (bnOk) sourcesOk.push("em_bignews"); else sourcesMissing.push("em_bignews")
  if (opOk) sourcesOk.push("em_operations"); else sourcesMissing.push("em_operations")
  if (prOk) sourcesOk.push("em_predict"); else sourcesMissing.push("em_predict")

  if (bnOk) {
    const bn = bnRaw
    // 1) 未来 20 日限售解禁：占总股本 ≥3% high，≥1% medium，比例未知 medium（保守）
    for (const row of Array.isArray(bn.xsjj) ? bn.xsjj : []) {
      if (!isPlainObject(row)) continue
      const dt = dateOnly(row.LIFT_DATE)
      if (!dt) continue
      const delta = dayDiff(asOf, dt)
      if (delta < 0 || delta > UNLOCK_LOOKAHEAD_DAYS) continue
      let ratio = parseNum(row.TOTAL_SHARES_RATIO)
      if (ratio === null) ratio = parseNum(row.UNLIMITED_A_SHARES_RATIO)
      let level = null
      if (ratio === null) level = "medium"
      else if (ratio >= 3) level = "high"
      else if (ratio >= 1) level = "medium"
      if (!level) continue
      const kind = row.LIFT_TYPE ? "（" + String(row.LIFT_TYPE).slice(0, 30) + "）" : ""
      pushFlag(level, "unlock", "未来20日内限售解禁：" + dt + " 占总股本" + fmtPct(ratio) + kind + "，解禁数量" + (parseNum(row.LIFT_NUM) !== null ? parseNum(row.LIFT_NUM) : "未知"), dt, "em_bignews")
    }

    // 2) 近 30 日重要股东/高管减持：小额不判 high，大额（估算金额≥5000万 / 占总股本≥1% / 减持自身持股≥5%且金额或比例可证）才 high
    const reductionRows = []
    for (const row of Array.isArray(bn.sdgdcgbd) ? bn.sdgdcgbd : []) {
      if (isPlainObject(row)) reductionRows.push({ row, role: "重要股东" })
    }
    for (const row of Array.isArray(bn.ggcgbd) ? bn.ggcgbd : []) {
      if (isPlainObject(row)) reductionRows.push({ row, role: "高管" })
    }
    for (const { row, role } of reductionRows) {
      const dt = dateOnly(row.CHANGE_DATE || row.END_DATE || row.NOTICE_DATE)
      if (!dt) continue
      const delta = dayDiff(dt, asOf)
      if (delta < 0 || delta > REDUCTION_LOOKBACK_DAYS) continue
      let chg = parseNum(row.CHANGE_SHARES)
      if (chg === null) chg = parseNum(row.HOLD_CHANGE)
      if (chg === null || !(chg < 0)) continue
      const shares = -chg
      const holder = String(row.HOLDER_NAME || row.PERSON_NAME || role).trim()
      // 香港中央结算/HKSCC 为名义持有人通道，不是真实重要股东减持
      if (/香港中央结算|HKSCC|中央结算/.test(holder)) continue
      const reason = String(row.CHANGE_REASON || "")
      if (/送转|转增|配股|被动稀释|股权激励|回购注销/.test(reason)) continue
      const price = parseNum(row.AVERAGE_PRICE) || parseNum(row.PRICE) || parseNum(row.DEAL_PRICE)
      let amount = null
      for (const k of ["CHANGE_AMOUNT", "CHANGE_AMT", "REDUCE_AMOUNT", "REDUCTION_AMOUNT", "AMOUNT", "REDUCE_AMT"]) {
        const v = parseNum(row[k])
        if (v !== null && v > 0) { amount = v; break }
      }
      if (amount === null && price !== null && price > 0) amount = shares * price
      let ratioTotal = null
      for (const k of ["TOTAL_SHARES_RATIO", "REDUCE_RATIO", "REDUCTION_RATIO", "CHANGE_SHARES_RATIO"]) {
        const v = parseNum(row[k])
        if (v !== null) { ratioTotal = Math.abs(v); break }
      }
      if (ratioTotal === null) {
        const holdNum = parseNum(row.HOLD_NUM)
        const holdRatio = parseNum(row.HOLD_NUM_RATIO)
        if (holdNum !== null && holdNum > 0 && holdRatio !== null && holdRatio > 0) {
          ratioTotal = (shares / (holdNum / (holdRatio / 100))) * 100
        }
      }
      let ratioHeld = null
      const holderRatio = parseNum(row.CHANGE_RATIO)
      if (holderRatio !== null) ratioHeld = Math.abs(holderRatio)
      const after = parseNum(row.CHANGE_AFTER_HOLDNUM)
      if (ratioHeld === null && after !== null && after >= 0) ratioHeld = (shares / (shares + after)) * 100
      const isHigh = (ratioTotal !== null && ratioTotal >= 1)
        || (amount !== null && amount >= 50000000)
        || (ratioHeld !== null && ratioHeld >= 5 && (amount === null || amount >= 5000000))
      const level = isHigh ? "high" : "medium"
      const parts = ["近30日" + role + "减持：" + holder + " 减持" + shares + "股"]
      if (ratioTotal !== null) parts.push("占总股本" + fmtPct(ratioTotal))
      if (ratioHeld !== null) parts.push("占其持股" + fmtPct(ratioHeld))
      if (amount !== null) parts.push("金额" + fmtAmount(amount))
      pushFlag(level, "reduction", parts.join("，") + "（" + dt + "）", dt, "em_bignews")
    }

    // 3) 近 180 日违规处理记录
    for (const row of Array.isArray(bn.wgcl) ? bn.wgcl : []) {
      if (!isPlainObject(row)) continue
      const dt = dateOnly(row.NOTICE_DATE || row.PUNISH_DATE || row.DISPOSE_DATE)
      if (!dt) continue
      const delta = dayDiff(dt, asOf)
      if (delta < 0 || delta > VIOLATION_LOOKBACK_DAYS) continue
      const vtype = String(row.VIOLATE_TYPE || row.VIOLATION_TYPE || row.CASE_SUMMARY || "违规处理").slice(0, 40)
      const punish = String(row.PUNISH_TYPE || "").slice(0, 30)
      pushFlag("high", "violation", "近180日违规处理记录：" + dt + " " + vtype + (punish ? "／" + punish : ""), dt, "em_bignews")
    }
  }

  if (opOk) {
    // 4) 近 30 日公告标题风险词（含否定/利好语境排除）
    for (const row of Array.isArray(opRaw.zxgg) ? opRaw.zxgg : []) {
      if (!isPlainObject(row)) continue
      const dt = dateOnly(row.notice_date || row.display_time || row.NOTICE_DATE)
      if (!dt) continue
      const delta = dayDiff(dt, asOf)
      if (delta < 0 || delta > ANNOUNCEMENT_LOOKBACK_DAYS) continue
      const title = String(row.title || "").trim()
      if (!title) continue
      const hit = classifyAnnouncementTitle(title)
      if (!hit) continue
      pushFlag(hit.level, "announcement", "公告[" + hit.category + "]（" + dt + "）：" + title.slice(0, 90), dt, "em_operations")
    }
  }

  if (prOk) {
    // 5) 近 90 日业绩预告：减亏≠亏损；预亏/首亏/续亏/预减 high，略减 medium
    const rows = isPlainObject(prRaw.result) && Array.isArray(prRaw.result.data) ? prRaw.result.data : []
    const seen = new Set()
    for (const row of rows) {
      if (!isPlainObject(row)) continue
      const nd = dateOnly(row.NOTICE_DATE)
      if (!nd) continue
      const delta = dayDiff(nd, asOf)
      if (delta < 0 || delta > FORECAST_LOOKBACK_DAYS) continue
      const type = String(row.PREDICT_TYPE || "").trim()
      const cls = classifyForecast(type, row.PREDICT_CONTENT)
      if (!cls) continue
      const key = type + "|" + nd + "|" + cls.level
      if (seen.has(key)) continue
      seen.add(key)
      const content = String(row.PREDICT_CONTENT || "").replace(/\s+/g, " ").slice(0, 80)
      pushFlag(cls.level, "forecast", "业绩预告[" + (type || cls.label) + "]（" + nd + "）：" + content, nd, "em_predict")
    }
  }

  const hasHigh = flags.some((f) => f.level === "high")
  const hasMedium = flags.some((f) => f.level === "medium")
  const riskLevel = hasHigh ? "high" : hasMedium ? "medium" : (sourcesMissing.length === 0 ? "low" : "unknown")
  return {
    code: isPlainObject(payloads) && typeof payloads.code === "string" ? payloads.code : "",
    as_of: asOf,
    risk_level: riskLevel,
    flags,
    sources_ok: sourcesOk,
    sources_missing: sourcesMissing,
  }
}

// ── 取数 ──
function normalizeStockCode(input) {
  const s = String(input === undefined || input === null ? "" : input).trim().toUpperCase()
  const m = s.match(/^(?:(SH|SZ|BJ)\.?)?(\d{6})(?:\.(SH|SZ|BJ))?$/)
  if (!m) return ""
  const digits = m[2]
  let suffix = m[3] || m[1] || ""
  if (!suffix) {
    if (/^[69]/.test(digits)) suffix = "SH"
    else if (/^[023]/.test(digits)) suffix = "SZ"
    else if (/^[48]/.test(digits)) suffix = "BJ"
    else return ""
  }
  return digits + "." + suffix
}

function parseJsonPayload(raw) {
  if (raw !== null && typeof raw === "object") return raw
  if (typeof raw !== "string") return null
  let s = raw.replace(/^\uFEFF/, "").trim()
  if (!s) return null
  try { return JSON.parse(s) } catch (e) { /* JSONP 容错 */ }
  const start = s.search(/[{[]/)
  if (start < 0) return null
  const open = s.charAt(start)
  const close = open === "{" ? "}" : "]"
  const end = s.lastIndexOf(close)
  if (end <= start) return null
  try { return JSON.parse(s.slice(start, end + 1)) } catch (e) { return null }
}

async function defaultHttpFetcher(url, meta = {}) {
  if (typeof fetch !== "function") throw new Error("Node 内置 fetch 不可用")
  const timeoutMs = Number.isFinite(meta.timeoutMs) && meta.timeoutMs > 0 ? meta.timeoutMs : 6000
  const ctrl = typeof AbortController === "function" ? new AbortController() : null
  const timer = ctrl ? setTimeout(() => { try { ctrl.abort() } catch (e) { /* ignore */ } }, timeoutMs) : null
  try {
    const res = await fetch(url, {
      signal: ctrl ? ctrl.signal : undefined,
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        "Accept": "application/json, text/plain, */*",
        "Referer": "https://emweb.securities.eastmoney.com/",
      },
    })
    if (!res.ok) throw new Error("HTTP " + res.status)
    return await res.text()
  } finally {
    if (timer) clearTimeout(timer)
  }
}

async function callFetcher(fetcher, url, meta) {
  const raw = await Promise.resolve(fetcher(url, meta))
  // 兼容注入 fetcher 返回原生 Response
  if (raw && typeof raw === "object" && typeof raw.text === "function" && typeof raw.ok === "boolean") {
    if (!raw.ok) throw new Error("HTTP " + raw.status)
    return await raw.text()
  }
  return raw
}

function withTimeout(promise, ms) {
  const limit = Number.isFinite(ms) && ms > 0 ? ms : 6000
  let timer = null
  return new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error("事件取数超时（" + limit + "ms）")), limit)
    Promise.resolve(promise).then(
      (v) => { clearTimeout(timer); resolve(v) },
      (e) => { clearTimeout(timer); reject(e) },
    )
  })
}

function emptyUnknownCard(code, asOf) {
  return { code, as_of: asOf, risk_level: "unknown", flags: [], sources_ok: [], sources_missing: REQUIRED_SOURCES.slice() }
}

async function fetchEventCards(codes, opts = {}) {
  const o = isPlainObject(opts) ? opts : {}
  const timeoutRaw = Number(o.timeoutMs)
  const timeoutMs = Number.isFinite(timeoutRaw) && timeoutRaw > 0 ? timeoutRaw : 6000
  const asOf = cnYmd(o.now !== undefined ? o.now : new Date())
  const list = Array.isArray(codes) ? codes : (codes === undefined || codes === null ? [] : [codes])
  const normalized = []
  const seen = new Set()
  for (const c of list) {
    const code = normalizeStockCode(c)
    if (code && !seen.has(code)) { seen.add(code); normalized.push(code) }
  }
  if (!normalized.length) return {}

  const explicitSkip = typeof process !== "undefined" && process.env && process.env.DSH_INVEST_SKIP_EVENTS === "1"
  if (explicitSkip) {
    const out = {}
    for (const code of normalized) out[code] = Object.assign(emptyUnknownCard(code, asOf), { skipped: true })
    return out
  }

  const injected = typeof o.fetcher === "function"
  const f = injected ? o.fetcher : defaultHttpFetcher
  const cacheAllowed = !injected
  const nowMs = Date.now()
  const cards = new Map()
  const pending = []

  for (const code of normalized) {
    const cacheKey = code + "|" + asOf
    if (cacheAllowed) {
      const hit = EVENT_CACHE.get(cacheKey)
      if (hit && nowMs - hit.at < EVENT_CACHE_TTL_MS) { cards.set(code, hit.card); continue }
    }
    const digits = code.slice(0, 6)
    const prefix = code.slice(7)
    const urls = {
      bignews: "https://emweb.securities.eastmoney.com/PC_HSF10/CompanyBigNews/PageAjax?code=" + prefix + digits,
      operations: "https://emweb.securities.eastmoney.com/PC_HSF10/OperationsRequired/PageAjax?code=" + prefix + digits,
      predict: "https://datacenter-web.eastmoney.com/api/data/v1/get?reportName=RPT_PUBLIC_OP_NEWPREDICT&columns=SECURITY_CODE,REPORT_DATE,PREDICT_TYPE,PREDICT_CONTENT,NOTICE_DATE&filter=(SECURITY_CODE=%22" + digits + "%22)&sortColumns=NOTICE_DATE&sortTypes=-1&pageSize=2",
    }
    pending.push((async () => {
      const names = ["bignews", "operations", "predict"]
      const raws = await Promise.all(names.map(async (source) => {
        try {
          const raw = await withTimeout(callFetcher(f, urls[source], { timeoutMs, code, source }), timeoutMs)
          return parseJsonPayload(raw)
        } catch (e) {
          return null
        }
      }))
      const card = classifyEventCard({ code, bignews: raws[0], operations: raws[1], predict: raws[2] }, { now: asOf })
      card.code = code
      if (cacheAllowed) {
        EVENT_CACHE.set(cacheKey, { at: nowMs, card })
        if (EVENT_CACHE.size > 200) {
          for (const k of EVENT_CACHE.keys()) {
            if (EVENT_CACHE.size <= 150) break
            EVENT_CACHE.delete(k)
          }
        }
      }
      cards.set(code, card)
    })())
  }
  await Promise.all(pending)
  const out = {}
  for (const code of normalized) out[code] = cards.get(code) || emptyUnknownCard(code, asOf)
  return out
}

// ── prompt 注入文本 ──
function renderEventGuardBlock(cardsByCode) {
  const lines = [EVENT_GUARD_HEADER]
  const map = isPlainObject(cardsByCode) ? cardsByCode : {}
  const entries = Object.entries(map).filter(([, c]) => isPlainObject(c))
  if (!entries.length) {
    lines.push("（本轮无可用事件排雷卡：数据源未取到或未指定个股，一律按【待核实】处理，不得视为无风险）")
    return lines.join("\n")
  }
  lines.push("口径：仅列示已取得的结构化事件字段；缺源/未知一律【待核实】，不得当成无风险；high 风险不得看多；未知/缺源不得给 very_optimistic。")
  for (const [key, card] of entries) {
    const level = RISK_LEVELS.includes(card.risk_level) ? card.risk_level : "unknown"
    const missing = Array.isArray(card.sources_missing) ? card.sources_missing.map(String).filter(Boolean) : []
    const ok = Array.isArray(card.sources_ok) ? card.sources_ok.map(String).filter(Boolean) : []
    const flags = Array.isArray(card.flags) ? card.flags.filter((f) => isPlainObject(f)) : []
    const verified = level !== "unknown" && missing.length === 0
    const asOf = card.as_of || card.asOf || "-"
    lines.push("")
    lines.push("◆ " + (card.code || key) + " ｜ 事件风险等级：" + level + (verified ? "" : "（【待核实】）") + " ｜ as_of：" + asOf)
    if (flags.length) {
      lines.push("命中 flags：")
      for (const f of flags) {
        lines.push("- [" + (f.level || "?") + "] " + (f.type || "event") + "：" + (f.detail || "") + "（date=" + (f.date || "-") + "，source=" + (f.source || "-") + "，as_of=" + (f.as_of || asOf) + "）")
      }
    } else if (level === "low" && verified) {
      lines.push("命中 flags：无（三路必需源均已成功返回且未见命中）")
    } else {
      lines.push("命中 flags：无（但存在缺源/未知，不能视为无风险）")
    }
    lines.push("数据源成功：" + (ok.length ? ok.join("、") : "无"))
    lines.push("缺源【待核实】：" + (missing.length ? missing.join("、") : "无"))
  }
  return lines.join("\n")
}

export {
  validateConclusionSchema,
  applyGuardRules,
  classifyEventCard,
  fetchEventCards,
  renderEventGuardBlock,
  EVENT_GUARD_HEADER,
}
