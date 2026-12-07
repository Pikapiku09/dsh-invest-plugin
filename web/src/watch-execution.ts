import type { WatchTrigger } from './types'

/** 有效价位：有限正数。0/负数/NaN/Infinity 都视为无效，避免「看起来像正常触发」 */
function price(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}

function present(value: number | null | undefined): boolean {
  return value !== null && value !== undefined
}

/** 触发条件摘要：zone=进入回踩买入区；pullback_confirm=突破后回到确认区（不是追买）。
 *  旧档案没有 trigger 时显示「待补」，不拿买入区间或现价编造；倒挂/无效价位一律标待补。 */
export function triggerSummary(trigger: WatchTrigger | null | undefined): { text: string; missing: boolean } {
  if (!trigger || !trigger.kind) return { text: '待补（结论未给触发条件）', missing: true }
  const prefix = trigger.kind === 'zone' ? '进入回踩买入区'
    : trigger.kind === 'pullback_confirm' ? '突破后回到确认区' : ''
  if (!prefix) return { text: '待补（触发类型无法识别：' + String(trigger.kind) + '）', missing: true }
  const badRef = present(trigger.reference) && price(trigger.reference) === null
  const ref = (!badRef && present(trigger.reference)) ? '（突破参考位 ' + trigger.reference + '）' : ''
  if (badRef || (present(trigger.low) && price(trigger.low) === null) || (present(trigger.high) && price(trigger.high) === null)) {
    return { text: prefix + '（价位无效，需重估）', missing: true }
  }
  const low = price(trigger.low)
  const high = price(trigger.high)
  if (low !== null && high !== null) {
    if (low > high) return { text: prefix + '（区间倒挂：' + low + ' > ' + high + '，需重估）', missing: true }
    return { text: prefix + ' ' + low + ' ~ ' + high + ref, missing: false }
  }
  if (low !== null) return { text: prefix + ' ' + low + ' 以上' + ref, missing: false }
  if (high !== null) return { text: prefix + ' ' + high + ' 以下' + ref, missing: false }
  return { text: prefix + '（价位待补）', missing: true }
}

/** 研究结论有效期：到期必须重估，不做「看起来还有效」的展示。
 *  逐段校验日历（2026-02-30 不能被 Date 顺延成 3 月 2 日）。 */
export function watchUntilSummary(value: string | null | undefined): { text: string; missing: boolean } {
  const raw = String(value || '').trim()
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw)
  if (!m) return { text: '待补（结论未给有效期）', missing: true }
  const year = Number(m[1]), month = Number(m[2]), day = Number(m[3])
  const end = new Date(year, month - 1, day, 23, 59, 59)
  const valid = end.getFullYear() === year && end.getMonth() === month - 1 && end.getDate() === day
  if (!valid) return { text: '待补（有效期无效：' + raw + '）', missing: true }
  const expired = end.getTime() < Date.now()
  return { text: expired ? raw + '（已过期，需重估）' : raw, missing: expired }
}
