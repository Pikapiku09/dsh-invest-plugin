/** 悟道蒸馏草稿：把 /dao/distill 的返回归一成待审批列表。
 *  纯函数，不碰 DOM——草稿会直接进「确认入库」按钮，归一规则必须能被单测钉住：
 *  坏草稿当场剔除，绝不因为模型多给了一条就把垃圾写进以后每次运行都注入的提示词。 */
import type { DaoDistillDraft, DaoKind, DaoRole } from './types'

const KINDS: DaoKind[] = ['纪律', '反思', '复盘', '心得']
const ROLES: DaoRole[] = ['选股', '消息', '深度', '总判断', '波段']
const PERSONA_LABELS: Record<string, string> = {
  // 2026-12-04 用户改名：前台统一「悟道大师」；旧值（教练 / 悟道教练）仍要能读成人话
  教练: '悟道大师', 悟道教练: '悟道大师', 悟道大师: '悟道大师',
  选股: '选股分析师', 消息: '消息分析师', 深度: '深度分析师', 总判断: '总判断师', 波段: '波段池管理师',
}

const text = (value: unknown): string => String(value == null ? '' : value).replace(/\r\n/g, '\n').trim()

/** 视角显示名：单大师后后端一律回「悟道大师」，旧的历史值也能读成人话 */
export function personaLabel(persona: unknown): string {
  const name = text(persona)
  return PERSONA_LABELS[name] || name || '悟道大师'
}

/** 注入位置：空标签 = 通用（每个角色都会带上） */
export function injectLabel(tags: Array<string | null | undefined> | null | undefined): string {
  const roles = (Array.isArray(tags) ? tags : []).map((tag) => text(tag)).filter((tag) => ROLES.includes(tag as DaoRole))
  return roles.length ? roles.join(' / ') : '通用（所有角色）'
}

function normalizeTags(tags: unknown): DaoRole[] {
  const list = Array.isArray(tags) ? tags : []
  const out: DaoRole[] = []
  for (const raw of list) {
    const tag = text(raw)
    // 「通用」等于全角色注入，具体角色标签再多也没有额外含义：统一收敛成空标签
    if (tag === '通用') continue
    if (ROLES.includes(tag as DaoRole) && !out.includes(tag as DaoRole)) out.push(tag as DaoRole)
  }
  return out.slice(0, 2)
}

function draftFromRaw(raw: unknown, fallbackPersona: unknown): DaoDistillDraft | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const item = raw as Record<string, unknown>
  const body = text(item.body)
  if (!body) return null
  return {
    title: text(item.title).slice(0, 60) || body.slice(0, 20),
    body,
    kind: KINDS.includes(item.kind as DaoKind) ? item.kind as DaoKind : '心得',
    tags: normalizeTags(item.tags),
    source: 'chat',
    persona: personaLabel(item.persona || fallbackPersona || '教练'),
  }
}

/** 契约：{drafts:[...]}；迁移期仍接受旧的单条 {draft}。最多 3 条，空正文当场剔除。 */
export function normalizeDistillPayload(payload: unknown): DaoDistillDraft[] {
  const data = (payload || {}) as Record<string, unknown>
  const list: unknown[] = Array.isArray(data.drafts) ? data.drafts
    : data.draft ? [data.draft]
      : []
  const out: DaoDistillDraft[] = []
  for (const raw of list) {
    const draft = draftFromRaw(raw, data.persona)
    if (!draft) continue
    out.push(draft)
    if (out.length >= 3) break
  }
  return out
}
