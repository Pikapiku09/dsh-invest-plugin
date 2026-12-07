// 止损人工复核（P2）：纯逻辑，不读环境、不写盘、不下单，输入显式、结果可复算。
//
// 分工：机械止损是否执行由人决定；这里只负责「人工否决之后」的记账口径——
//   1. 为什么这次不按机械止损（reason）与改后什么条件下必须回头重估（newInvalidCondition）都是必填，
//      缺一条就不允许落库，避免出现「没有理由地扛单」。
//   2. 复核日必须是真实日历日，且不得早于当天；过期只由调用方提醒，本模块不伪造日期、不自动延期。
//   3. 原档案的 stop / target / 账本字段一概不读不写——本模块的输出只有复核记录本身。
//   4. 合并键是 code + plan_signature：换计划就是新记录，旧计划不再被覆盖；
//      已复核（closed）记录是历史，永久保留，只有同计划的未复核记录会被新一轮覆盖。
//   5. 脏记录（缺 code/plan）不参与同键判断，既不覆盖别人也不被覆盖，留给上层报诊断。

const A_SHARE_CODE = /^\d{6}\.(SH|SZ|BJ)$/
const DATE_RE = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/
const COMPACT_RE = /^(\d{4})(\d{2})(\d{2})$/

const LIMITS = { reason: 200, newInvalidCondition: 300, planSignature: 120 }

const pad2 = (n) => (n < 10 ? '0' : '') + n

// 只接受真实存在的日历日；2026-02-30 / 202611 / 下周三 一律拒绝，不猜
function normalizeYmd(raw) {
  const s = String(raw == null ? '' : raw).trim()
  const m = s.match(DATE_RE) || s.match(COMPACT_RE)
  if (!m) return null
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  if (mo < 1 || mo > 12 || d < 1) return null
  const dt = new Date(y, mo - 1, d)
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null
  return y + '-' + pad2(mo) + '-' + pad2(d)
}

// now 接受 Date / ISO 字符串 / 毫秒时间戳；不合法就报错，不用「当前时间」兜底
function toDate(now) {
  if (now instanceof Date) return Number.isFinite(now.getTime()) ? now : null
  if (typeof now === 'number') {
    const d = new Date(now)
    return Number.isFinite(d.getTime()) ? d : null
  }
  if (typeof now === 'string' && now.trim()) {
    const d = new Date(now.trim())
    return Number.isFinite(d.getTime()) ? d : null
  }
  return null
}

// 按本地日历日比较，避免跨时区/夏令时把「当天」算成逾期
const dayOf = (d) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())
const dayDiff = (a, b) => Math.round((dayOf(b) - dayOf(a)) / 86400000)
const text = (v) => String(v == null ? '' : v).trim()
const localYmd = (d) => d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
const unknownStatus = (until) => ({ review_until: until || null, overdue: false, days_left: null, status: '未知', degraded: true })

// 到期状态：已复核优先（不再算逾期，但 days_left 留档）；now 非法只能报未知，不能假装待复核
export function reviewStatus(review, now) {
  const raw = review && typeof review === 'object' ? review : {}
  const until = normalizeYmd(raw.review_until)
  const dt = toDate(now)
  const closed = raw.closed === true
  if (!dt) return unknownStatus(until)
  const out = { review_until: until, overdue: false, days_left: null, status: closed ? '已复核' : '待复核', degraded: false }
  if (!until) return out
  out.days_left = dayDiff(dt, new Date(until + 'T00:00:00'))
  if (closed) return out
  out.overdue = out.days_left < 0
  out.status = out.overdue ? '已逾期' : '待复核'
  return out
}

// 超长不丢条，但必须留痕：截断本身要能被上层看见，否则等于静默改写了用户理由
function clip(raw, limit, field, issues, truncated) {
  const value = text(raw)
  if (value.length <= limit) return value
  truncated.push(field)
  issues.push((field === 'reason' ? '理由' : field === 'newInvalidCondition' ? '新失效条件' : '计划标识') + '超过 ' + limit + ' 字，已截断保存')
  return value.slice(0, limit)
}

export function createStopReview(input) {
  const issues = []
  const truncated = []
  let datePast = false
  const src = input && typeof input === 'object' ? input : {}
  const code = text(src.code).toUpperCase()
  if (!A_SHARE_CODE.test(code)) issues.push('标的代码不合法（要 600519.SH 这种形式）：' + (code || '空'))
  const reason = clip(src.reason, LIMITS.reason, 'reason', issues, truncated)
  if (!reason) issues.push('缺少人工复核理由 reason：这次为什么不按机械止损必须有据可查')
  const condRaw = src.newInvalidCondition != null ? src.newInvalidCondition : src.new_invalid_condition
  const condition = clip(condRaw, LIMITS.newInvalidCondition, 'newInvalidCondition', issues, truncated)
  if (!condition) issues.push('缺少新失效条件 newInvalidCondition：改后什么条件下必须回头复核')
  const sigRaw = src.planSignature != null ? src.planSignature : src.plan_signature
  const planSignature = clip(sigRaw, LIMITS.planSignature, 'planSignature', issues, truncated)
  if (!planSignature) issues.push('缺少计划标识 planSignature：落库后无法按计划合并、也不会进逾期提醒，请先补计划标识')
  const rawUntil = src.reviewUntil != null ? src.reviewUntil : src.review_until
  const review_until = normalizeYmd(rawUntil)
  if (!review_until) issues.push('复核日 reviewUntil 不是真实日历日：' + (text(rawUntil) || '空'))
  const now = toDate(src.now)
  if (!now) issues.push('now 不是合法时间，不能用当前时间顶替')
  if (review_until && now) {
    const today = localYmd(now)
    if (review_until < today) {
      datePast = true
      issues.push('复核日 ' + review_until + ' 不得早于今天 ' + today + '；过期计划要顺延就明说，不自动延期')
    }
  }
  const fatal = !A_SHARE_CODE.test(code) || !reason || !condition || !planSignature || !review_until || !now || datePast
  if (fatal) return { ok: false, review: null, status: null, issues, truncated }
  const review = {
    code,
    plan_signature: planSignature,
    reason,
    new_invalid_condition: condition,
    review_until,
    created_at: now.toISOString(),
    closed: false,
  }
  return { ok: true, review, status: reviewStatus(review, now), issues, truncated }
}

// 复核完成：只回写 closed/closed_at，其余字段与账本一律不碰；原对象保持只读
export function markReviewed(review, now) {
  const src = review && typeof review === 'object' ? review : null
  const dt = toDate(now)
  if (!src) {
    return { ok: false, review: null, status: unknownStatus(null), issues: ['缺少复核记录，无法标记为已复核'], truncated: [] }
  }
  if (!dt) return { ok: false, review: src, status: unknownStatus(normalizeYmd(src.review_until)), issues: ['now 不是合法时间，不能用当前时间顶替'], truncated: [] }
  const closedAt = src.closed === true && src.closed_at ? src.closed_at : dt.toISOString()
  const next = Object.assign({}, src, { closed: true, closed_at: closedAt })
  return { ok: true, review: next, status: reviewStatus(next, dt), issues: [], truncated: [] }
}

const keyOf = (x) => {
  const code = text(x.code)
  const sig = text(x.plan_signature)
  return code && sig ? code + '|' + sig : ''
}

// 列表合并：换计划即新记录；已复核历史永久保留；只有同计划的未复核记录被覆盖。脏记录不参与同键判断
export function mergeStopReviews(list, review) {
  const arr = Array.isArray(list) ? list.filter((x) => x && typeof x === 'object') : []
  if (!review || typeof review !== 'object') return arr.slice()
  const newKey = keyOf(review)
  const merged = arr.filter((x) => {
    if (x.closed === true) return true
    if (!newKey) return true
    return keyOf(x) !== newKey
  })
  merged.push(review)
  const key = (x) => normalizeYmd(x.review_until) || '9999-12-31'
  return merged.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0))
}

// 到期提醒：同一 code+plan 只报最新一条未关闭记录；脏记录无法定位标的/计划，不提醒
export function dueStopReviews(list, now) {
  const arr = Array.isArray(list) ? list : []
  const latest = new Map()
  const at = (x) => {
    const d = toDate(x.created_at)
    return d ? d.getTime() : 0
  }
  for (const x of arr) {
    if (!x || typeof x !== 'object' || x.closed === true) continue
    const key = keyOf(x)
    if (!key) continue
    if (!reviewStatus(x, now).overdue) continue
    const prev = latest.get(key)
    if (!prev || at(x) >= at(prev)) latest.set(key, x)
  }
  return arr.filter((x) => x && typeof x === 'object' && latest.get(keyOf(x)) === x)
}
