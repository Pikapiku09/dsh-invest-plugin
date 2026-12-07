/** 今日行动卡：把「结论 → 现在该不该动」压成一张卡。
 *  这里只做排序、分层文案与提交体组装；判定与账本都在服务端/持仓工作区，
 *  前端记录人工意向也绝不改账本。
 *  本文件要能被 node --test 直接导入（类型剥离），保持零本地运行时依赖。 */

export type DecisionAction = '禁止执行' | '可试仓' | '待人工确认' | '计划失效' | '等待触发' | '未形成买入计划'
export type DecisionIntent = '接受' | '放弃' | '延后复核'

/** 高频区顺序：先看不能碰的，再看能试的，最后才是等待、已失效与「还没形成计划」 */
export const DECISION_ORDER: DecisionAction[] = ['禁止执行', '可试仓', '待人工确认', '计划失效', '等待触发', '未形成买入计划']
export const DECISION_INTENTS: DecisionIntent[] = ['接受', '放弃', '延后复核']

/** 服务端 PLANGAP 的机器码；旧接口没有 blockerDetails 时，只能靠这组代号区分「没计划」与「真阻断」 */
const PLAN_GAP_CODES = new Set(['buy_zone_missing', 'trigger_missing', 'watch_until_missing', 'stop_missing'])

export interface ResearchStanceLike {
  stance?: string | null
  raw?: string | null
  bearish?: boolean
  ts?: string | null
  source?: { kind?: string | null; stage?: string | null; report?: string | null; callId?: string | null } | null
  note?: string | null
}

export interface BlockerDetailLike {
  code?: string | null
  text?: string | null
  kind?: string | null
}

export interface DecisionItemLike {
  action?: string | null
  blockers?: string[] | null
  reasons?: string[] | null
  blockerDetails?: BlockerDetailLike[] | null
  researchStance?: ResearchStanceLike | null
  holdingRisk?: HoldingRiskLike | null
  handled?: boolean
  userDecision?: string | null
}

export interface HoldingRiskLike {
  rule?: string | null
  exec?: {
    stop?: number | null; target?: number | null
    stop_basis?: string | null; target_basis?: string | null
    stop_basis_type?: string | null; target_basis_type?: string | null
    trim_line?: number | null; trailing_stop?: number | null; shares?: number | null
  } | null
  research?: { stop?: number | null; target?: number | null } | null
  conflict?: { stop?: boolean; target?: boolean } | null
  todaySignal?: { kind?: string | null; at?: string | null } | null
  active?: boolean
}

/** 卡片色调：禁止执行=红、可试仓=绿、待人工确认=琥珀、计划失效/未形成计划=灰、等待触发=蓝。
 *  看空研究立场不在这里上红色——它是带时间的研究观点，用琥珀警示单独展示。 */
export function decisionTone(action: unknown): string {
  const map: Record<string, string> = { 禁止执行: 'bad', 可试仓: 'good', 待人工确认: 'warn', 计划失效: 'muted', 等待触发: 'info', 未形成买入计划: 'muted' }
  return map[String(action || '')] || 'info'
}

/**
 * 档位：0 = 真阻断（禁止执行），1 = 看空研究立场，其余按 DECISION_ORDER 序号后移。
 * 这样看空观点不会再被买入门槛吞掉，但真阻断仍然压在最前；返回值只表示档位，排序由 sortDecisions 负责。
 * 未知档位排最后，绝不被当成最高优先级顶到首屏。
 */
export function decisionRank(item: DecisionItemLike | null | undefined): number {
  const action = String(item?.action || '')
  if (action === '禁止执行') return 0
  if (item?.researchStance?.bearish) return 1
  const index = DECISION_ORDER.indexOf(action as DecisionAction)
  return index < 0 ? DECISION_ORDER.length + 1 : index + 1
}

/** 依赖稳定排序（ES2019+）：同档内保持服务端顺序。服务端的趋势同档重排（偏强按赔率、止盈优先复核）靠这一点才不会被冲掉，勿改成不稳定实现。 */
export function sortDecisions<T extends DecisionItemLike>(items: T[]): T[] {
  return (items || []).slice().sort((a, b) => decisionRank(a) - decisionRank(b))
}

export function visibleDecisions<T extends DecisionItemLike>(items: T[], limit = 3): T[] {
  return sortDecisions(items || []).slice(0, Math.max(0, limit))
}

/** 主视图之外还剩多少条（先分区再统计；不把已处理算进「还有 N 条」） */
export function hiddenCount(items: ArrayLike<unknown> | null | undefined, limit = 3): number {
  const total = items ? items.length : 0
  return Math.max(0, total - Math.max(0, limit))
}

/** 已处理判定：以服务端 handled 为准；旧接口按「放弃且没有生效中的持仓风险」兜底。
 *  持仓风险不因买入计划被放弃而消失，所以 holdingRisk.active 时仍留在主视图。 */
export function isHandledDecision(item: DecisionItemLike | null | undefined): boolean {
  if (typeof item?.handled === 'boolean') return item.handled
  if (String(item?.userDecision || '') !== '放弃') return false
  return !(item?.holdingRisk && item.holdingRisk.active)
}

export function partitionDecisions<T extends DecisionItemLike>(items: T[] | null | undefined): { active: T[]; handled: T[] } {
  const active: T[] = []
  const handled: T[] = []
  ;(items || []).forEach((item) => { (isHandledDecision(item) ? handled : active).push(item) })
  return { active, handled }
}

/** 意向展示名：「延后复核」只是存储值，用户看到的是「暂不处理」（不保存复核日期，也不到期提醒） */
export function intentLabel(decision: string | null | undefined): string {
  if (decision === '延后复核') return '暂不处理'
  return decision ? String(decision) : ''
}

/** 阻断分层：plan = 计划缺口（中性展示），risk = 真阻断（红框）。
 *  旧接口没有 blockerDetails 时，只把「非计划缺口」当风险，文案优先用中文 reasons；
 *  机器代号永远不直接进用户可见文案。 */
export function blockerView(item: DecisionItemLike | null | undefined): { risk: Array<{ code: string; text: string }>; plan: string[] } {
  const detailList = Array.isArray(item?.blockerDetails) ? item.blockerDetails : []
  const details = detailList.filter((detail) => detail && (detail.text || detail.code))
  if (details.length) {
    const risk: Array<{ code: string; text: string }> = []
    const plan: string[] = []
    details.forEach((detail) => {
      const text = String(detail.text || '').trim() || '存在未说明的阻断项'
      if (String(detail.kind || '') === 'plan') plan.push(text)
      else risk.push({ code: String(detail.code || ''), text })
    })
    return { risk, plan }
  }
  const codes = (Array.isArray(item?.blockers) ? item.blockers : []).filter(Boolean).map(String)
  if (!codes.length) return { risk: [], plan: [] }
  const reasons = (Array.isArray(item?.reasons) ? item.reasons : []).filter(Boolean).map(String)
  if (codes.every((code) => PLAN_GAP_CODES.has(code))) {
    return { risk: [], plan: reasons.length ? reasons : ['买入计划尚不完整（缺买入区间、触发条件、有效期或止损位）。'] }
  }
  const riskCode = codes.find((code) => !PLAN_GAP_CODES.has(code)) || ''
  return {
    risk: [{ code: riskCode, text: reasons.length ? reasons.join('；') : '存在阻断项，请展开完整依据核对。' }],
    plan: [],
  }
}

/** 研究立场文案：stance_raw 存在即说明归一失败，显示原文并标「立场无效」，不孤零零写「未明」。
 *  复合写法（含分隔符）也不能装成单一枚举——主立场只能是六态之一。 */
export function researchStanceText(stance: ResearchStanceLike | null | undefined): { text: string; invalid: boolean } {
  const value = String(stance?.stance || '').trim()
  const raw = String(stance?.raw || '').trim()
  if (raw) return { text: '立场无效：' + raw, invalid: true }
  if (!value || value === '未明') return { text: value || '未明', invalid: true }
  if (/[/／、，,；;+&]|\s并\s/.test(value)) return { text: '立场无效：' + value, invalid: true }
  return { text: value, invalid: false }
}

export interface HoldingRiskView {
  rule: string
  rows: Array<{ label: string; exec: string; research: string; conflict: boolean }>
  conflicts: string[]
  signal: { label: string; at: string | null } | null
  active: boolean
}

const riskNum = (value: number | string | null | undefined): string => {
  if (value === null || value === undefined || value === '') return '—'
  const number = Number(value)
  return Number.isFinite(number) ? String(number) : '—'
}

const SIGNAL_LABEL: Record<string, string> = { stop: '止损', 'stop-config': '止损配置', target: '止盈', trim: '减仓' }

/** 持仓风险视图：执行价与研究价并列展示，冲突只提示「执行以档案为准」，绝不生成卖出股数 */
export function holdingRiskView(risk: HoldingRiskLike | null | undefined): HoldingRiskView {
  const exec = risk?.exec || {}
  const research = risk?.research || {}
  const conflict = risk?.conflict || {}
  const rows = [
    { label: '止损', exec: riskNum(exec.stop), research: riskNum(research.stop), conflict: Boolean(conflict.stop) },
    { label: '止盈', exec: riskNum(exec.target), research: riskNum(research.target), conflict: Boolean(conflict.target) },
  ]
  const conflicts: string[] = []
  if (conflict.stop) conflicts.push('研究止损与执行止损相差较大，执行以档案为准')
  if (conflict.target) conflicts.push('研究目标与执行止盈相差较大，执行以档案为准')
  const kind = String(risk?.todaySignal?.kind || '')
  return {
    rule: String(risk?.rule || '档案执行规则'),
    rows,
    conflicts,
    signal: kind ? { label: SIGNAL_LABEL[kind] || kind, at: risk?.todaySignal?.at ? String(risk.todaySignal.at) : null } : null,
    active: Boolean(risk?.active),
  }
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

/** 「接受」只对能落地的判定开放：禁止执行/失效/等待/没计划都不该被一句接受掩盖 */
const ACCEPTABLE_ACTIONS: DecisionAction[] = ['可试仓', '待人工确认']
const ACCEPT_BLOCK_REASONS: Record<string, string> = {
  禁止执行: '判定是禁止执行：先处理阻断项，不能直接接受。',
  计划失效: '计划已失效：等结论重出或重新评估后再接受。',
  等待触发: '还没到触发条件：等价格进入区间后再接受。',
  未形成买入计划: '还没形成买入计划：先补齐买入区间、触发条件、有效期与止损位，再谈接受。',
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
  return String(reason == null ? '' : reason).trim() ? null : '放弃 / 暂不处理 需要写一句理由，别让后来的人猜你为什么不动。'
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
