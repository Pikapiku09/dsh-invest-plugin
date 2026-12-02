/** 今日行动卡：把「结论 → 现在该不该动」压成一张卡。
 *  这里只做排序、数量金额文案与提交体组装；判定与账本都在服务端/持仓工作区，
 *  前端记录人工意向也绝不改账本。 */

export type DecisionAction = '禁止执行' | '可试仓' | '待人工确认' | '计划失效' | '等待触发'
export type DecisionIntent = '接受' | '放弃' | '延后复核'

/** 高频区顺序：先看不能碰的，再看能试的，最后才是等待与已失效 */
export const DECISION_ORDER: DecisionAction[] = ['禁止执行', '可试仓', '待人工确认', '计划失效', '等待触发']
export const DECISION_INTENTS: DecisionIntent[] = ['接受', '放弃', '延后复核']

/** 未知状态（后端新增档位）排最后，绝不被当成最高优先级顶到首屏 */
function rank(action: string): number {
  const i = DECISION_ORDER.indexOf(action as DecisionAction)
  return i < 0 ? DECISION_ORDER.length : i
}

/** 依赖稳定排序（ES2019+）：同档内保持服务端顺序。服务端的趋势同档重排（偏强按赔率、止盈优先复核）靠这一点才不会被冲掉，勿改成不稳定实现。 */
export function sortDecisions<T extends { action: string }>(items: T[]): T[] {
  return (items || []).slice().sort((a, b) => rank(a.action) - rank(b.action))
}

export function visibleDecisions<T extends { action: string }>(items: T[], limit = 3): T[] {
  return sortDecisions(items || []).slice(0, Math.max(0, limit))
}

const money = (value: number): string => {
  const text = String(Math.round(Math.abs(value)))
  let out = ''
  for (let i = 0; i < text.length; i += 1) {
    if (i > 0 && (text.length - i) % 3 === 0) out += ','
    out += text[i]
  }
  return (value < 0 ? '-' : '') + out
}

const positive = (value: number | null | undefined): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null

/** 计划数量/金额：缺失就是「待定」，不拿 0 或 NaN 装成一份计划 */
export function planText(qty: number | null | undefined, amount: number | null | undefined): { qty: string; amount: string; missing: boolean } {
  const q = positive(qty)
  const a = positive(amount)
  return {
    qty: q === null ? '数量待定' : money(q) + ' 股',
    amount: a === null ? '金额待定' : '¥' + money(a),
    missing: q === null || a === null,
  }
}

/** 「接受」只对能落地的判定开放：禁止执行/失效/等待都不该被一句接受掩盖 */
const ACCEPTABLE_ACTIONS: DecisionAction[] = ['可试仓', '待人工确认']
const ACCEPT_BLOCK_REASONS: Record<string, string> = {
  禁止执行: '判定是禁止执行：先处理阻断项，不能直接接受。',
  计划失效: '计划已失效：等结论重出或重新评估后再接受。',
  等待触发: '还没到触发条件：等价格进入区间后再接受。',
}

/** 返回按钮上的禁用理由；null = 可以接受 */
export function acceptBlockedReason(action: string): string | null {
  if (ACCEPTABLE_ACTIONS.includes(action as DecisionAction)) return null
  return ACCEPT_BLOCK_REASONS[action] || '当前判定「' + String(action || '未判定') + '」不可接受，先看阻断项。'
}

/** 重绘后恢复焦点：同一字段可能有多张卡，必须 code+signature 都对上 */
export function sameDecisionTarget(
  a: { code?: string | null; signature?: string | null },
  b: { code?: string | null; signature?: string | null },
): boolean {
  return String(a?.code || '') === String(b?.code || '') && String(a?.signature || '') === String(b?.signature || '')
}

/** 放弃与延后是「不动」的决定：必须留下理由，否则事后没人知道当时看到了什么 */
export function reasonRequired(decision: DecisionIntent | string): boolean {
  return decision === '放弃' || decision === '延后复核'
}

/** 意向校验：返回可直接展示的错误文案，合法则 null（视图与提交共用同一口径） */
export function intentReasonError(decision: DecisionIntent | string, reason: unknown): string | null {
  if (!DECISION_INTENTS.includes(decision as DecisionIntent)) return '非法人工意向：' + String(decision)
  if (!reasonRequired(decision)) return null
  return String(reason == null ? '' : reason).trim() ? null : '放弃 / 延后复核 需要写一句理由，别让后来的人猜你为什么不动。'
}

/** 人工意向提交体：只有这 4 个字段，账本/计划字段一律不带上 */
export function buildConfirmPayload(
  item: { code?: string | null; signature?: string | null },
  decision: DecisionIntent | string,
  reason = '',
): { code: string; signature: string; decision: DecisionIntent; reason: string } {
  const code = String(item?.code || '').trim()
  if (!code) throw new Error('缺少标的代码 code，拒绝记录意向')
  const signature = String(item?.signature || '').trim()
  if (!signature) throw new Error('缺少结论签名 signature，拒绝记录意向')
  if (!DECISION_INTENTS.includes(decision as DecisionIntent)) throw new Error('非法人工意向：' + String(decision))
  const problem = intentReasonError(decision, reason)
  if (problem) throw new Error(problem)
  return { code, signature, decision: decision as DecisionIntent, reason: String(reason || '').trim() }
}
