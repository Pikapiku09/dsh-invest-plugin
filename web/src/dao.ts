import { emptyState, sectionHeading } from './components';
import { escapeHtml } from './format';
import { icon } from './icons';
import { renderMarkdown } from './markdown';
import { DAO_KINDS, DAO_PERSONA, DAO_ROLES } from './state';
import { injectLabel, personaLabel } from './dao-distill';
import type { AppState } from './state';
import type { DaoEntry, DaoKind, DaoRole } from './types';
import spaceBg from './assets/dao-space.webp';

/** 时间只显示到分钟：条目时间用于排序与追溯，不需要秒 */
function stamp(value: string): string {
  return String(value || '').replace('T', ' ').slice(0, 16);
}

function kindBadge(kind: DaoKind): string {
  return `<span class="dao-kind dao-kind-${kind}">${kind}</span>`;
}

function tagsHtml(tags: DaoRole[]): string {
  if (!tags.length) return '<span class="dao-tag dao-tag-general">通用</span>';
  return tags.map((tag) => `<span class="dao-tag">${escapeHtml(tag)}</span>`).join('');
}

/** 条目筛选：类型 + 注入角色 + 关键词（标题/正文/标签），全在前端做——条数上限 200，不值得再开接口 */
function entryMatches(state: AppState, item: DaoEntry): boolean {
  if (state.daoKindFilter !== '全部' && item.kind !== state.daoKindFilter) return false;
  if (state.daoRoleFilter !== '全部') {
    const roles: string[] = item.tags.length ? item.tags : ['通用'];
    if (!roles.includes(state.daoRoleFilter)) return false;
  }
  const query = state.daoQuery.trim().toLowerCase();
  if (!query) return true;
  return `${item.title} ${item.body} ${item.tags.join(' ')}`.toLowerCase().includes(query);
}

function entryCard(state: AppState, item: DaoEntry): string {
  const selected = state.daoDraft.id === item.id;
  const preview = item.body.replace(/\s+/g, ' ').slice(0, 140);
  return `<article class="dao-card${selected ? ' selected' : ''}${item.pinned ? ' pinned' : ''}">
    <button class="dao-card-main" data-action="dao-edit" data-id="${escapeHtml(item.id)}" title="点击编辑这条">
      <span class="dao-card-head">${kindBadge(item.kind)}<strong>${escapeHtml(item.title)}</strong>${item.pinned ? `<span class="dao-pin" title="置顶：注入时排最前">${icon('top', 12)}置顶</span>` : ''}</span>
      <span class="dao-card-tags">${tagsHtml(item.tags)}<span class="dao-card-time">${escapeHtml(stamp(item.updated_at))}</span></span>
      <span class="dao-card-body">${escapeHtml(preview)}</span>
    </button>
    <div class="dao-card-actions">
      <button class="text-button" data-action="dao-edit" data-id="${escapeHtml(item.id)}">${icon('edit', 13)}编辑</button>
      <button class="text-button danger" data-action="dao-delete" data-id="${escapeHtml(item.id)}">${icon('trash', 13)}删除</button>
    </div>
  </article>`;
}

function filterRow(label: string, all: string, values: string[], current: string, action: string, dataKey: string): string {
  const chips = values.map((value) => `<button class="dao-chip${current === value ? ' active' : ''}" data-action="${action}" data-${dataKey}="${escapeHtml(value)}">${escapeHtml(value)}</button>`).join('');
  return `<div class="dao-filter-row"><span class="dao-filter-label">${escapeHtml(label)}</span>
    <button class="dao-chip${current === all ? ' active' : ''}" data-action="${action}" data-${dataKey}="${escapeHtml(all)}">全部</button>${chips}</div>`;
}

// ── 抽屉里的条目库 ──────────────────────────────────────────────

function listPanel(state: AppState): string {
  const items = state.daoEntries.filter((item) => entryMatches(state, item));
  const body = items.length
    ? items.map((item) => entryCard(state, item)).join('')
    : state.daoEntries.length
      ? `<p class="dao-list-empty muted">没有符合筛选条件的条目。</p>`
      : emptyState('还没有条目', '先和悟道大师聊，聊出有用的东西再打成标签入库；也可以直接新建一条。', 'book');
  return `<div class="dao-list">
    <div class="dao-list-head">
      <div class="search-field">${icon('search', 16)}<input data-field="dao-query" value="${escapeHtml(state.daoQuery)}" placeholder="搜索标题 / 正文 / 标签" aria-label="搜索悟道条目" /></div>
      <div class="dao-list-actions">
        <button class="button button-primary" data-action="dao-new">${icon('plus', 14)}新建条目</button>
        <span class="muted compact">${items.length} / ${state.daoEntries.length} 条</span>
      </div>
      ${filterRow('类型', '全部', DAO_KINDS, state.daoKindFilter, 'dao-filter-kind', 'kind')}
      ${filterRow('注入', '全部', DAO_ROLES, state.daoRoleFilter, 'dao-filter-role', 'role')}
    </div>
    <div class="dao-list-body">${body}</div>
    ${state.daoError ? `<p class="dao-error">${escapeHtml(state.daoError)}</p>` : ''}
    <p class="dao-list-foot">注入预算：每个角色最多 8 条 / 1200 字，按置顶→最近更新排序；进提示词的只有前 160 字摘要。</p>
  </div>`;
}

/** 手动新建 / 编辑已有条目用的完整表单 */
function editorPanel(state: AppState): string {
  const draft = state.daoDraft;
  const creating = !draft.id;
  return `<div class="dao-editor" tabindex="-1">
    ${sectionHeading(creating ? '新建条目' : '编辑条目', '保存后，下一次跑流水线就会按新内容注入')}
    <div class="dao-field">
      <span>标题 <em>留空自动取正文前 20 字</em></span>
      <input data-field="dao-title" value="${escapeHtml(draft.title)}" maxlength="60" placeholder="一句话说清这条纪律，例如：跌破 20 日线先减半" />
    </div>
    <div class="dao-field">
      <span>类型</span>
      <div class="dao-chip-row">${DAO_KINDS.map((kind) => `<button class="dao-chip${draft.kind === kind ? ' active' : ''}" data-action="dao-kind" data-kind="${kind}">${kind}</button>`).join('')}</div>
    </div>
    <div class="dao-field">
      <span>注入给谁 <em>不选 = 通用，每个角色都会带上</em></span>
      <div class="dao-chip-row">${DAO_ROLES.map((role) => `<button class="dao-chip${draft.tags.includes(role) ? ' active' : ''}" data-action="dao-tag" data-tag="${role}">${role}</button>`).join('')}</div>
    </div>
    <div class="dao-field">
      <span>正文 <em data-dao-body-count>${draft.body.length} / 4000 字</em></span>
      <textarea data-field="dao-body" rows="7" maxlength="4000" placeholder="把当时的判断、依据、错在哪、下次怎么改写清楚。">${escapeHtml(draft.body)}</textarea>
    </div>
    <label class="dao-check"><input type="checkbox" data-action="dao-pin"${draft.pinned ? ' checked' : ''} /> 置顶（注入排序最前，适合铁律）</label>
    ${state.daoNotice ? `<p class="dao-notice">${escapeHtml(state.daoNotice)}</p>` : ''}
    <div class="dao-editor-actions">
      <button class="button button-secondary" data-action="dao-cancel">取消编辑</button>
      <button class="button button-primary" data-action="dao-save"${state.daoSaving ? ' disabled' : ''}>${state.daoSaving ? '保存中…' : (creating ? '保存条目' : '保存修改')}</button>
    </div>
  </div>`;
}

function statsRow(state: AppState): string {
  const stats = state.daoStats;
  if (!stats) return '';
  const cell = (label: string, value: number): string => `<span class="dao-stat${value ? '' : ' is-zero'}">${escapeHtml(label)} <strong>${value}</strong></span>`;
  return `<div class="dao-stats">
    ${cell('沉淀', stats.total)}
    ${cell('置顶', stats.pinned)}
    ${cell('通用', stats.byRole['通用'] || 0)}
    ${DAO_ROLES.map((role) => cell(role, stats.byRole[role] || 0)).join('')}
  </div>`;
}

/** 底部抽屉：默认收起，只留一条细带。展开后左列表、右编辑。 */
function dock(state: AppState): string {
  const open = state.daoDockOpen;
  const total = state.daoEntries.length;
  const head = `<button class="dao-dock-handle" data-action="dao-dock-toggle" aria-expanded="${open ? 'true' : 'false'}" aria-controls="daoDockBody" title="${open ? '收起条目库' : '展开条目库'}">
    <span class="dao-dock-grip" aria-hidden="true"></span>
    <span class="dao-dock-label">${icon('book', 13)}条目库 <strong>${total}</strong></span>
    <span class="dao-dock-hint">${open ? '收起' : '展开'}</span>
  </button>`;
  if (!open) return `<footer class="dao-dock is-collapsed">${head}</footer>`;
  const editing = Boolean(state.daoDraft.id) || state.daoNewDraft;
  return `<footer class="dao-dock is-open">${head}
    ${statsRow(state)}
    <div class="dao-dock-body" id="daoDockBody">
      ${listPanel(state)}
      ${editing ? editorPanel(state) : `<div class="dao-dock-empty">
        <span class="dao-dock-empty-icon" aria-hidden="true">${icon('book', 22)}</span>
        <h3>选一条条目，或直接新建</h3>
        <p>点左侧任意条目查看全文并修改；也可以把对话里聊明白的纪律沉淀成草稿，再确认入库。</p>
        <p class="muted">不选注入角色即「通用」，所有分析师都会带上；每条最多取前 160 字摘要进入提示词。</p>
        <button class="button button-secondary" data-action="dao-new">${icon('plus', 14)}新建条目</button>
      </div>`}
    </div>
  </footer>`;
}

// ── 中间：对话 ────────────────────────────────────────────────

function threadHtml(state: AppState): string {
  const turns = state.daoThread.map((turn, index) => {
    const assistant = turn.role === 'assistant';
    // 用时贴在气泡右下角：慢不丢人，糊里糊涂地慢才丢人
    // 视角 + 用时：慢不丢人，糊里糊涂地慢才丢人；上一轮是谁在说也要看得见
    const metaParts = assistant ? [escapeHtml(personaLabel(turn.persona))] : [];
    if (assistant && turn.elapsedMs) metaParts.push(`用时 ${(turn.elapsedMs / 1000).toFixed(1)}s`);
    const meta = metaParts.length ? `<div class="dao-turn-meta">${metaParts.join(' · ')}</div>` : '';
    // data-dao-turn：回答到达后要滚到「这条回答的开头」。不能只看 :last-child，pending 气泡也在末尾
    return `<div class="dao-turn dao-turn-${turn.role}" data-dao-turn="${index}">
        <div class="dao-bubble${assistant ? ' dao-markdown' : ''}">${assistant ? renderMarkdown(turn.text) : escapeHtml(turn.text).replace(/\n/g, '<br/>')}${meta}</div>
      </div>`;
  }).join('');
  const pending = state.daoChatLoading
    ? `<div class="dao-turn dao-turn-assistant">
        <div class="dao-bubble dao-pending"><span class="dao-typing"><i></i><i></i><i></i></span><span class="dao-wait" data-dao-wait>0.0s</span></div>
      </div>`
    : '';
  return `<div class="dao-thread-inner">${turns}${pending}</div>`;
}

/**
 * 蒸馏出来的待审草稿：一次最多 3 条，逐条可改可删，确认哪条才入库哪条。
 * 正文给全量——只露 240 字等于让人签一份没读过的合同。
 */
function draftCards(state: AppState): string {
  // 最后一条入库后列表空了，但「已入库」的提示必须留着：否则最后一击没有任何落点
  if (!state.daoDrafts.length) {
    return state.daoNotice ? '<div class="dao-draft-list"><p class="dao-notice">' + escapeHtml(state.daoNotice) + '</p></div>' : '';
  }
  const cards = state.daoDrafts.map((draft, index) => {
    const saving = state.daoDraftSavingIndex === index;
    return `<div class="dao-draft" data-draft-index="${index}">
      <div class="dao-draft-head">${icon('sparkles', 14)}<span>第 ${index + 1} 条 / 共 ${state.daoDrafts.length} 条</span>
        <button class="text-button danger" data-action="dao-draft-remove" data-index="${index}">${icon('trash', 12)}删除</button>
      </div>
      <div class="dao-draft-origin">
        <span>来源：${draft.source === 'manual' ? '手动补写' : '这段对话'}</span>
        <span>视角：${escapeHtml(personaLabel(draft.persona))}</span>
        <span>注入：${escapeHtml(injectLabel(draft.tags))}</span>
      </div>
      <input class="dao-draft-title" data-field="dao-draft-title" data-index="${index}" value="${escapeHtml(draft.title)}" maxlength="60" placeholder="给它起个名字，例如：跌破 20 日线先减半" />
      <div class="dao-draft-tags">
        <span class="dao-filter-label">类型</span>
        ${DAO_KINDS.map((kind) => `<button class="dao-chip${draft.kind === kind ? ' active' : ''}" data-action="dao-draft-kind" data-index="${index}" data-kind="${kind}">${kind}</button>`).join('')}
      </div>
      <div class="dao-draft-tags">
        <span class="dao-filter-label">注入给谁（自动带的，可改；不选=通用）</span>
        ${DAO_ROLES.map((role) => `<button class="dao-chip${draft.tags.includes(role) ? ' active' : ''}" data-action="dao-draft-tag" data-index="${index}" data-tag="${role}">${role}</button>`).join('')}
      </div>
      <textarea class="dao-draft-text" data-field="dao-draft-body" data-index="${index}" rows="6" maxlength="4000" aria-label="第 ${index + 1} 条草稿正文">${escapeHtml(draft.body)}</textarea>
      <div class="dao-draft-actions">
        <button class="button button-primary" data-action="dao-draft-confirm" data-index="${index}"${saving ? ' disabled' : ''}>${saving ? '入库中…' : '确认入库'}</button>
      </div>
    </div>`;
  }).join('');
  return `<div class="dao-draft-list">${cards}${state.daoNotice ? `<p class="dao-notice">${escapeHtml(state.daoNotice)}</p>` : ''}</div>`;
}

function composer(state: AppState, showReveal: boolean): string {
  const persona = personaLabel(DAO_PERSONA);
  // 上次的对话默认收起来：进来先看见星环和一条干净的输入条。
  // 想看才点——灰色文字按钮，不抢视线。
  const reveal = showReveal
    ? `<button class="dao-reveal" data-action="dao-reveal-thread" title="展开上一次的对话记录">${icon('chat', 13)}查看上次内容<span class="dao-reveal-count">${state.daoThread.length} 条</span></button>`
    : '';
  return `<div class="dao-composer-wrap">
    ${draftCards(state)}
    <div class="dao-bar">
      <textarea class="dao-bar-input" data-field="dao-chat" rows="1" placeholder="和${escapeHtml(persona)}说说你的判断、犹豫或者复盘…" title="Enter 发送，Shift+Enter 换行" aria-label="悟道对话输入">${escapeHtml(state.daoChatDraft)}</textarea>
      <button class="dao-send" data-action="dao-send"${state.daoChatLoading ? ' disabled' : ''} title="发送（Enter）" aria-label="发送对话">
        ${state.daoChatLoading ? '<span class="dao-send-wait">…</span>' : icon('send', 17)}
      </button>
    </div>
    <div class="dao-under">
      <span class="dao-persona" title="悟道只有这一位大师：追问、拆解，再陪你落到纪律">${icon('chat', 13)}${escapeHtml(persona)}</span>
      <span class="dao-under-spacer"></span>
      <button class="text-button" data-action="dao-distill"${state.daoThread.length < 2 || state.daoDistilling ? ' disabled' : ''}>${state.daoDistilling ? '提炼中…' : '沉淀为条目'}</button>
      <button class="text-button" data-action="dao-clear-thread"${state.daoThread.length ? '' : ' disabled'}>${icon('trash', 12)}清空</button>
    </div>
    ${reveal}
    ${state.daoChatError ? `<p class="dao-error">${escapeHtml(state.daoChatError)}</p>` : ''}
  </div>`;
}

/**
 * 悟道页（v0.80.0 交互重做）
 *
 * 一屏三件事：背景是深空，中间一条对话框，其余全部收进底部抽屉。
 *
 * 两个状态，靠「对话框自己滑下去」衔接：
 *  - 收起态（进页面时）：对话框停在正中，上次的对话不显示，只留一个灰色文字按钮；
 *  - 对话态：对话框滑到底部，对话区吃掉上方整块空间。
 * 这样一进来画面是干净的，真聊起来才把屏幕让给内容。
 */
export function renderDao(state: AppState): string {
  const hasThread = state.daoThread.length > 0 || state.daoChatLoading;
  // 只有真的有对话才谈得上「展开」；没有对话时永远居中
  const open = state.daoThreadOpen && hasThread;
  const empty = !hasThread && !state.daoDrafts.length;
  const classes = [
    'dao-stage',
    empty ? 'is-empty' : '',
    open ? 'is-conversing' : '',
    state.daoSlideIn ? 'slide-in' : '',
    state.daoDockOpen ? 'dock-open' : '',
  ].filter(Boolean).join(' ');
  return `<div class="${classes}">
    <div class="dao-stage-bg" style="background-image:url(${spaceBg})" aria-hidden="true"></div>
    <div class="dao-stage-veil" aria-hidden="true"></div>
    <main class="dao-stage-main">
      ${open ? `<div class="dao-thread" role="log" aria-live="polite">${threadHtml(state)}</div>` : ''}
      ${composer(state, !open && state.daoThread.length > 0)}
      <footer class="dao-stage-foot">
        <h1>悟道</h1>
        <p>把判断、纪律和复盘留下来，按角色自动注进流水线。只存本机，不上传。</p>
      </footer>
    </main>
    ${dock(state)}
  </div>`;
}
