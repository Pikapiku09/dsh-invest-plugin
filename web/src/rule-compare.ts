// 档案页「研究结论 vs 执行规则」对照块：只做事实并列，不合并、不写入。
// 研究结论是带时间与来源的观点；执行规则是档案里真正会触发提醒的价位。
// 本文件要能被 node --test 直接导入，保持零本地运行时依赖（同 p2-view / decision）。

import type { ConclusionRecord, WatchlistItem } from './types'

function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] || char)
}

const val = (value: unknown): string => (value === null || value === undefined || value === '') ? '—' : String(value)

const positive = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') return null
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? number : null
}

/** 千分位：股数要一眼读懂，又不能依赖运行环境的 locale（测试要确定性） */
function group3(value: number): string {
  const text = String(Math.abs(Math.round(value)))
  let out = ''
  for (let i = 0; i < text.length; i += 1) {
    if (i > 0 && (text.length - i) % 3 === 0) out += ','
    out += text[i]
  }
  return (value < 0 ? '-' : '') + out
}

/** MM-DD HH:mm：拒写记录必须带时间，否则旧记录看起来像本次 */
function shortTime(value: unknown): string {
  const raw = String(value ?? '').trim()
  if (!raw) return ''
  const date = /^\d{4}-\d{2}-\d{2}[T\s]/.test(raw) || /^\d{13}$/.test(raw) ? new Date(/^\d{13}$/.test(raw) ? Number(raw) : raw) : null
  if (date && !Number.isNaN(date.getTime())) {
    return String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0')
      + ' ' + String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0')
  }
  return raw.slice(5, 16).replace('T', ' ')
}

/** 立场展示：原文存在即说明归一失败，显示原文并标「立场无效」，不孤零零写「未明」。
 *  复合写法（含分隔符）同样不能装成单一枚举。 */
function stanceDisplay(stance: unknown, raw: unknown): { text: string; invalid: boolean } {
  const base = String(stance ?? '').trim()
  const rawText = String(raw ?? '').trim()
  if (rawText) return { text: '立场无效：' + rawText, invalid: true }
  if (!base || base === '未明') return { text: base || '未明', invalid: true }
  if (/[/／、，,；;+&]|\s并\s/.test(base)) return { text: '立场无效：' + base, invalid: true }
  return { text: base, invalid: false }
}

const FIELD_LABEL: Record<string, string> = { target: '止盈', stop: '止损', add_zone: '加仓区', invalidate_if: '失效条件', plan: '计划' }
const FIELD_STATE: Record<string, string> = { adopted: '已采用', skipped: '跳过', 'n/a': '不适用' }
const ADOPTION_LABEL: Record<string, string> = {
  full: '已采用',
  research_only: '仅研究参考（不改执行价）',
  // partial：有的价位写入了、有的被语义校验挡下——不能笼统说「不改执行价」
  partial: '部分采用（逐项见下）',
  none: '本次未采用',
}

export interface RuleCompareResearch {
  stance: string
  stanceRaw: string | null
  stanceInvalid: boolean
  ts: string | null
  stage: string | null
  reportId: string | null
  reportPath: string | null
  target: string
  stop: string
  invalidateIf: string
  actionNote: string
  missing: boolean
}

export interface RuleCompareExec {
  state: string
  target: string
  stop: string
  tiers: string
  basis: string
  trimLine: string
  trailingStop: string
  shares: string
}

export interface RuleCompareAdoption {
  status: string
  label: string
  reasons: string[]
  ts: string | null
  fields: Array<{ label: string; value: string }>
}

export interface RuleCompareProposal {
  /** 研究给出的目标价/止损价（只读，未保存前不生效） */
  target: string
  stop: string
  /** 分档股数：默认不填，明确告诉用户「不填就是整仓」 */
  targetQty: string
  stopQty: string
  /** 适用仓位的说明：纪律常量是上限，不是建议 */
  position: string
  /** 触发口径（R3 落结构后才有值） */
  basis: string
  /** 来源：阶段 / 报告 / 结论时间 / 结论签名 */
  source: string
  /** 报告原文的失效条件（未结构化，原样展示） */
  invalidateIf: string
  ready: boolean
  blocked: string
}

export interface RuleCompareModel {
  research: RuleCompareResearch
  exec: RuleCompareExec
  adoption: RuleCompareAdoption
  notices: string[]
  ignored: string[]
  suggestions: { target: string; stop: string }
  proposal: RuleCompareProposal
}

function tiersText(position: Record<string, unknown>): string {
  const bits: string[] = []
  const shares = positive(position.shares)
  const firstQty = positive(position.target_qty)
  if (firstQty !== null) bits.push('首档 ' + group3(firstQty) + ' 股')
  else if (shares !== null) bits.push('首档按剩余持仓 ' + group3(shares) + ' 股整仓')
  const secondQty = positive(position.target_2_qty)
  if (secondQty !== null) bits.push('第2档 ' + group3(secondQty) + ' 股')
  const thirdQty = positive(position.target_3_qty)
  if (thirdQty !== null) bits.push('第3档 ' + group3(thirdQty) + ' 股')
  const stopQty = positive(position.stop_qty)
  if (stopQty !== null) bits.push('止损 ' + group3(stopQty) + ' 股')
  return bits.length ? bits.join(' · ') : '股数待录'
}

/** 提案：把「研究结论」变成一份可以照着填的表单草稿。
 *  这里只组装事实与纪律常量，绝不写入——真正落盘要用户再点「保存监控规则」。 */
function buildProposal(
  conclusion: ConclusionRecord | null | undefined,
  research: RuleCompareResearch,
  position: Record<string, unknown>,
): RuleCompareProposal {
  const shares = positive(position.shares)
  const targetQty = positive(position.target_qty)
  const stopQty = positive(position.stop_qty)
  const researchTarget = positive(conclusion?.target)
  const researchStop = positive(conclusion?.stop)
  // 适用仓位只说纪律常量：单票 20% 上限、试仓 5%，都是上限，不是建议加多少
  const capBits = ['单票上限 20%', '试仓 5%']
  const held = shares !== null ? group3(shares) + ' 股' : '待定'
  const positionText = capBits.join(' · ') + '（这是纪律上限，不是建议买入量）；当前持仓 ' + held
  const basisBits: string[] = []
  const targetType = String(position.target_basis_type || '').trim().toLowerCase()
  const stopType = String(position.stop_basis_type || '').trim().toLowerCase()
  if (researchTarget !== null) basisBits.push('止盈 ' + (targetType === 'close' ? '收盘确认' : targetType === 'trailing' ? '移动止盈' : '盘中触价'))
  if (researchStop !== null) basisBits.push('止损 ' + (stopType === 'close' ? '收盘确认' : '盘中触价'))
  const sourceBits: string[] = []
  if (research.stage) sourceBits.push(research.stage)
  if (research.reportPath || research.reportId) sourceBits.push('有报告')
  if (research.ts) sourceBits.push(shortTime(research.ts) || research.ts)
  // 结论签名把意向绑定到这一条结论：没有签名，提案就只是「当前屏幕上写的数字」
  if (conclusion?.id !== undefined && conclusion?.id !== null) sourceBits.push('结论 #' + String(conclusion.id))
  const ready = researchTarget !== null || researchStop !== null
  return {
    target: researchTarget !== null ? String(researchTarget) : '',
    stop: researchStop !== null ? String(researchStop) : '',
    targetQty: targetQty !== null ? String(targetQty) : '',
    stopQty: stopQty !== null ? String(stopQty) : '',
    position: positionText,
    basis: basisBits.length ? basisBits.join(' · ') : '未标注口径（按盘中触价）',
    source: sourceBits.length ? sourceBits.join(' · ') : '来源不明',
    invalidateIf: String(research.invalidateIf || '').trim(),
    ready,
    blocked: ready ? '' : '研究结论没有给出价格，没有可提案的内容',
  }
}

/** 对照模型：左列只读最新结构化结论（没有就如实说没有），右列读档案执行规则，
 *  底部读 watch.last_sync 说明本次是否采用；历史 sync_ignored 单独列出并带时间。 */
export function ruleCompareModel(item: WatchlistItem | null | undefined, conclusion: ConclusionRecord | null | undefined): RuleCompareModel {
  const watch = (item?.watch || {}) as Record<string, unknown>
  const position = (item?.position || {}) as Record<string, unknown>
  const sync = (watch.last_sync || null) as Record<string, unknown> | null

  const display = stanceDisplay(conclusion?.stance, conclusion?.stance_raw)
  const target = conclusion ? val(conclusion.target) : '—'
  const stop = conclusion ? val(conclusion.stop) : '—'
  const research: RuleCompareResearch = {
    stance: display.text,
    stanceRaw: conclusion?.stance_raw ? String(conclusion.stance_raw) : null,
    stanceInvalid: display.invalid,
    ts: conclusion ? String(conclusion.asof || conclusion.ts || '') || null : null,
    stage: conclusion?.stage ? String(conclusion.stage) : null,
    reportId: conclusion?.report_id ? String(conclusion.report_id) : null,
    reportPath: conclusion?.report ? String(conclusion.report) : null,
    target,
    stop,
    invalidateIf: conclusion ? String(conclusion.invalidate_if || '') : '',
    actionNote: conclusion?.action_note ? String(conclusion.action_note) : '',
    missing: !conclusion,
  }

  const targetBasis = String(position.target_basis || '').trim()
  const stopBasis = String(position.stop_basis || '').trim()
  const basisBits: string[] = []
  if (targetBasis) basisBits.push('止盈依据 ' + targetBasis)
  if (stopBasis) basisBits.push('止损依据 ' + stopBasis)
  const pick = (a: unknown, b: unknown): unknown => (a === null || a === undefined || a === '') ? b : a
  const execTargetRaw = pick(position.target, watch.target)
  const execStopRaw = pick(position.stop, watch.stop)
  const exec: RuleCompareExec = {
    state: String(item?.state || '—'),
    target: val(execTargetRaw),
    stop: val(execStopRaw),
    // 观察期还没有持仓，谈分档没有意义；如实说清楚，别让「股数待录」看起来像漏填
    tiers: String(item?.state || '') === '持有' ? tiersText(position) : '观察期未建仓，无分档股数',
    basis: basisBits.length ? basisBits.join('；') : '依据待补',
    trimLine: val(position.trim_line),
    trailingStop: val(position.trailing_stop),
    shares: val(position.shares),
  }

  const status = sync ? String(sync.adoption || 'unknown') : 'unknown'
  const fields = sync && sync.fields && typeof sync.fields === 'object'
    ? Object.entries(sync.fields as Record<string, unknown>).map(([key, value]) => ({
      label: FIELD_LABEL[key] || key, value: FIELD_STATE[String(value)] || String(value),
    }))
    : []
  const adoption: RuleCompareAdoption = {
    status,
    label: sync ? (ADOPTION_LABEL[status] || '未知状态：' + status) : '暂无同步记录',
    reasons: sync && Array.isArray(sync.reasons) ? sync.reasons.map(String).filter(Boolean) : [],
    ts: sync?.ts ? String(sync.ts) : null,
    fields,
  }

  const notices: string[] = []
  const researchTarget = positive(conclusion?.target)
  const execTarget = positive(position.target)
  if (String(item?.state || '') === '持有'
    && researchTarget !== null && execTarget !== null && researchTarget !== execTarget
    && positive(position.target_qty) === null) {
    const shares = positive(position.shares)
    notices.push('研究目标 ' + researchTarget + ' 与执行目标 ' + execTarget + ' 不同；未设置分档股数，首档将按剩余持仓 '
      + (shares === null ? '—' : group3(shares)) + ' 股整仓卖出。')
  }
  if (conclusion?.stance_conflict) {
    const conflict = conclusion.stance_conflict
    notices.push('下游阶段「' + String(conflict.stage || '—') + '」立场「' + String(conflict.raw || '—')
      + '」无效，已保留「' + String(conflict.kept_stage || '—') + '」的研究候选；执行价未改动。')
  }

  const ignored = (Array.isArray(position.sync_ignored) ? position.sync_ignored : [])
    .map((entry) => {
      const row = (entry || {}) as Record<string, unknown>
      const field = FIELD_LABEL[String(row.field || '')] || String(row.field || '字段')
      const when = shortTime(row.ts) || '时间未知'
      return when + ' 拒写 ' + field + ' ' + val(row.value) + '：' + String(row.reason || '未写原因')
    })

  return {
    research,
    exec,
    adoption,
    notices,
    ignored,
    suggestions: { target, stop },
    proposal: buildProposal(conclusion, research, position),
  }
}

/** 对照块渲染：纯字符串，所有动态文本都转义；不改任何执行字段 */
export function renderRuleCompare(item: WatchlistItem | null | undefined, conclusion: ConclusionRecord | null | undefined): string {
  const model = ruleCompareModel(item, conclusion)
  const research = model.research
  const sourceLink = research.reportId
    ? ' <button class="text-button" data-action="open-report-id" data-id="' + escapeHtml(research.reportId) + '">报告</button>'
    : research.reportPath
      ? ' <button class="text-button" data-action="open-report-path" data-path="' + escapeHtml(research.reportPath) + '">报告</button>'
      : ''
  const adoptionTone = model.adoption.status === 'none' || model.adoption.status === 'unknown' ? ' is-warn' : ''
  const reasonList = model.adoption.reasons.length
    ? '<ul>' + model.adoption.reasons.map((reason) => '<li>' + escapeHtml(reason) + '</li>').join('') + '</ul>'
    : ''
  const fieldChips = model.adoption.fields.length
    ? '<div class="rule-compare-fields">' + model.adoption.fields.map((field) => '<span>' + escapeHtml(field.label) + '：' + escapeHtml(field.value) + '</span>').join('') + '</div>'
    : ''
  const ignoredBlock = model.ignored.length
    ? '<div class="rule-compare-ignored"><b>历史拒写（不随本次同步）</b><ul>'
      + model.ignored.map((text) => '<li>' + escapeHtml(text) + '</li>').join('') + '</ul></div>'
    : ''
  const noticeBlock = model.notices.length
    ? '<div class="rule-compare-notice">' + model.notices.map((notice) => '<p>' + escapeHtml(notice) + '</p>').join('') + '</div>'
    : ''
  const proposal = model.proposal
  // 提案块：研究价 → 可核对的一份表单草稿。这里一个字段都不写，只给出「点应用后表单会填什么」
  const proposalBlock = proposal.ready
    ? '<div class="rule-compare-proposal"><div class="rule-compare-proposal-head"><b>复核提案</b>'
      + '<small>点「应用提案」只预填表单，要再点「保存监控规则」才写入；未保存前提醒与账本都不变</small></div>'
      + '<div class="rule-compare-proposal-grid">'
      + '<span>目标价 <b>' + escapeHtml(proposal.target) + '</b></span>'
      + '<span>止损价 <b>' + escapeHtml(proposal.stop) + '</b></span>'
      + '<span>首档股数 <b>' + escapeHtml(proposal.targetQty || '留空＝整仓') + '</b></span>'
      + '<span>止损股数 <b>' + escapeHtml(proposal.stopQty || '留空＝整仓') + '</b></span>'
      + '<span>适用仓位 <b>' + escapeHtml(proposal.position) + '</b></span>'
      + '<span>触发口径 <b>' + escapeHtml(proposal.basis) + '</b></span>'
      + '<span class="wide">来源 <b>' + escapeHtml(proposal.source) + '</b></span>'
      + (proposal.invalidateIf ? '<span class="wide">失效条件（报告原文，非结构化）<b>' + escapeHtml(proposal.invalidateIf) + '</b></span>' : '')
      + '</div></div>'
    : '<div class="rule-compare-proposal is-empty"><b>无法生成提案</b><small>' + escapeHtml(proposal.blocked) + '</small></div>'
  const proposalAction = proposal.ready
    ? '<button class="button button-secondary" data-action="watch-apply-proposal" data-code="' + escapeHtml(item?.code || '') + '">应用提案（只预填，不保存）</button>'
    : ''
  return '<div class="rule-compare" data-code="' + escapeHtml(item?.code || '') + '">\n'
    + '<div class="rule-compare-head"><h4>研究结论 vs 执行规则</h4><small>研究是观点，执行是规则；未点「保存监控规则」不会改写任何提醒</small></div>\n'
    + '<div class="rule-compare-grid">'
    + '<div class="rule-compare-col rule-compare-research"><div class="rule-compare-col-head"><span>最新研究结论</span><time>'
    + escapeHtml(research.ts ? shortTime(research.ts) : '时间未知') + '</time></div>'
    + '<div class="rule-compare-stance-row"><span class="rule-compare-stance' + (research.stanceInvalid ? ' is-invalid' : '') + '">'
    + escapeHtml(research.stance) + '</span>'
    + (research.actionNote ? '<em>动作说明：' + escapeHtml(research.actionNote) + '</em>' : '') + '</div>'
    + '<p class="rule-compare-source">来源：' + escapeHtml(research.stage || '—') + sourceLink
    + (research.missing ? '<span class="muted"> · 暂无结构化结论</span>' : '') + '</p>'
    + '<div class="rule-compare-levels"><span>研究目标 <b>' + escapeHtml(research.target) + '</b></span>'
    + '<span>研究止损 <b>' + escapeHtml(research.stop) + '</b></span></div>'
    + '<p class="rule-compare-rule-note">报告口径：' + escapeHtml(research.invalidateIf || '—') + '</p>'
    + '</div>'
    + '<div class="rule-compare-col rule-compare-exec"><div class="rule-compare-col-head"><span>当前执行规则</span><time>状态 '
    + escapeHtml(model.exec.state) + '</time></div>'
    + '<div class="rule-compare-levels"><span>执行止盈 <b>' + escapeHtml(model.exec.target) + '</b></span>'
    + '<span>执行止损 <b>' + escapeHtml(model.exec.stop) + '</b></span></div>'
    + '<p class="rule-compare-tier">分档股数：' + escapeHtml(model.exec.tiers) + '</p>'
    + '<p class="rule-compare-basis">依据：' + escapeHtml(model.exec.basis) + '</p>'
    + '<p class="rule-compare-basis">减仓线 ' + escapeHtml(model.exec.trimLine) + ' · 移动止盈 ' + escapeHtml(model.exec.trailingStop) + '</p>'
    + '</div></div>\n'
    + '<div class="rule-compare-adoption' + adoptionTone + '"><b>采用状态：' + escapeHtml(model.adoption.label) + '</b>'
    + (model.adoption.ts ? '<time>' + escapeHtml(shortTime(model.adoption.ts)) + '</time>' : '') + reasonList + fieldChips + '</div>\n'
    + noticeBlock
    + ignoredBlock
    + '<div class="rule-compare-actions">' + proposalAction
    + '<button class="text-button" data-action="watch-open-edit" data-code="' + escapeHtml(item?.code || '') + '">复核规则</button>'
    + '<small>研究建议值（只读）：目标 ' + escapeHtml(model.suggestions.target) + ' / 止损 ' + escapeHtml(model.suggestions.stop)
    + '；不会自动写入，点「保存监控规则」才会生效。</small></div>'
    + proposalBlock
    + '</div>'
}
