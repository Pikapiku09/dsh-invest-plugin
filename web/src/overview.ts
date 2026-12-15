import { emptyState, errorState, pageHeader, runStatusBadge, sectionHeading, skeletonPage, stanceBadge } from './components';
import { escapeHtml, formatDateTime, formatDuration, truncate } from './format';
import { icon } from './icons';
import { allRunRows } from './run-history';
import { reportForRun, sortConclusions } from './selectors';
import type { AppState } from './state';
import type { ConclusionRecord, DecisionItem, IndexResponse, LiveHoldingRow, LiveLogEntry, LiveSignalRef, LiveWatchRow, RunRecord, WatchAlert, WatchlistItem } from './types';
import { alertMessageWithQty, alertQty, positionTargetSane, watchDistance, watchDistSwitch, type WatchDistMode } from './watch-metrics';
import { acceptBlockedReason, blockerView, decisionTone, hiddenCount, holdingRiskView, intentLabel, partitionDecisions, planText, researchStanceText, sortDecisions, visibleDecisions } from './decision';
import { triggerSummary, watchUntilSummary } from './watch-execution';
import { renderMarketStrip, renderStopReviewDue } from './p2-view';

function stockName(index: IndexResponse, code?: string): string {
  return code ? (index.codes?.[code]?.name || code) : '未识别标的';
}

function runCode(run: RunRecord, records: ConclusionRecord[]): string {
  return run.codes?.[0] || records.find((record) => String(record.run_id) === String(run.id))?.code || '';
}

function runConclusion(run: RunRecord, records: ConclusionRecord[]): ConclusionRecord | undefined {
  const code = runCode(run, records);
  return sortConclusions(records.filter((record) => String(record.run_id) === String(run.id) && (!code || record.code === code)))[0];
}


function latestPerCode(records: ConclusionRecord[]): ConclusionRecord[] {
  const seen = new Set<string>();
  return sortConclusions(records).filter((record) => {
    if (!record.code || seen.has(record.code)) return false;
    seen.add(record.code);
    return true;
  });
}

const val = (v: unknown): string => (v === null || v === undefined || v === '') ? '—' : String(v);
const pctText = (v: number | null): string => (v === null || !Number.isFinite(v)) ? '—' : (v > 0 ? '+' : '') + v + '%';

/** 监控规则列：观察 → 买入区间/失效价；持有 → 按当前口径把目标(止盈)或止损放在前面
 *  止盈价倒挂（低于成本/止损）时直接标「价位异常」，不再当正常目标展示（v0.53.0） */
function watchRuleCell(it: WatchlistItem, mode: WatchDistMode): string {
  if (it.state === '观察') {
    const w = it.watch;
    const zone = (w.buy_low !== null && w.buy_high !== null) ? (w.buy_low + ' ~ ' + w.buy_high) : '待补录买入区间';
    return '<div class="target-cell"><span>买区 <b>' + escapeHtml(zone) + '</b></span><small>失效价 ' + escapeHtml(val(w.stop)) + '</small></div>';
  }
  const p = it.position;
  if (mode === 'target' && !positionTargetSane(it)) {
    return '<div class="target-cell"><span>目标 <b class="target-bad" title="止盈目标低于成本或止损价，价位语义异常，请在档案里修正">' + escapeHtml(val(p.target)) + '</b></span><small>价位异常，需修正</small></div>';
  }
  return mode === 'target'
    ? '<div class="target-cell"><span>目标 <b>' + escapeHtml(val(p.target)) + '</b></span><small>止损 ' + escapeHtml(val(p.stop)) + '</small></div>'
    : '<div class="target-cell"><span>止损 <b>' + escapeHtml(val(p.stop)) + '</b></span><small>目标 ' + escapeHtml(val(p.target)) + '</small></div>';
}

/** 距离列：观察 → 距买点；持有 → 按口径距止盈/距止损（正值 = 尚有空间） */
function watchDistCell(it: WatchlistItem, mode: WatchDistMode): string {
  const d = watchDistance(it, mode);
  if (d === null) return '<span class="muted">—</span>';
  // 观察：现价已低于/触及买区下沿（d<=0）值得关注；持有：剩余空间 <=3% 值得关注
  const near = it.state === '观察' ? d <= 0 : d <= 3;
  // 持有期 d<=0 = 现价已越过止盈/止损（触发），比「接近」更该跳出来
  const hit = it.state === '持有' && d <= 0;
  const title = hit ? ' title="现价已' + (mode === 'target' ? '达到止盈目标' : '跌破止损价') + '"' : '';
  return '<span class="watch-dist ' + (near ? 'watch-dist-near' : '') + (hit ? ' watch-dist-hit' : '') + '"' + title + '>' + escapeHtml(pctText(d)) + (hit ? ' 已触发' : '') + '</span>';
}

const SIGNAL_LABEL: Record<string, string> = { buy: '买入', invalidate: '观察失效', stop: '止损', target: '止盈', add: '加仓', trim: '减仓' };

/** 最新信号列：取该标的最近一条提醒，未读高亮；标注购买仓位数 */
function watchSignalCell(it: WatchlistItem, alerts: WatchAlert[]): string {
  const a = alerts.find((x) => x.code === it.code);
  if (!a) return '<span class="muted">—</span>';
  const tone = a.level === 'bad' ? 'watch-sig-bad' : a.level === 'good' ? 'watch-sig-good' : 'watch-sig-info';
  const qtyValue = alertQty(a, [it]);
  const qty = qtyValue === null ? '' : qtyValue + '股';
  return '<span class="watch-signal ' + tone + (a.read ? '' : ' unread') + '" title="' + escapeHtml(a.message) + '">'
    + escapeHtml(SIGNAL_LABEL[a.kind] || a.kind) + (qty ? ' · ' + escapeHtml(qty) : '') + ' · ' + escapeHtml(formatDateTime(a.ts, true)) + '</span>';
}

function watchRow(it: WatchlistItem, alerts: WatchAlert[], mode: WatchDistMode): string {
  const m = it.monitor;
  return '<tr class="clickable-row" data-action="select-code" data-code="' + escapeHtml(it.code) + '">'
    + '<td>' + stanceBadge(it.state) + '</td>'
    + '<td><div class="stock-cell"><strong>' + escapeHtml(it.name || it.code) + '</strong><small>' + escapeHtml(it.code) + '</small></div></td>'
    + '<td><div class="watch-price"><b>' + escapeHtml(val(m.current_price)) + '</b><small>' + (m.refreshed_at ? escapeHtml(formatDateTime(m.refreshed_at, true)) : '未刷新') + '</small></div></td>'
    + '<td>' + watchRuleCell(it, mode) + '</td>'
    + '<td>' + watchDistCell(it, mode) + '</td>'
    + '<td>' + watchSignalCell(it, alerts) + '</td>'
    + '<td class="table-action">' + icon('arrow', 15) + '</td></tr>';
}

/** 标的档案监控面板：替代原「最近结论」+「最新观点分布」，消除重复列表 */
function watchPanel(state: AppState): string {
  const doc = state.watchlist;
  if (!doc) {
    return '<section class="panel overview-conclusions" id="overview-watchlist">'
      + sectionHeading('标的档案监控', '观察 + 持仓统一管理 · 每日收盘刷新现价 · 落入区间触发提醒')
      + (state.watchlistLoading ? '<p class="muted compact">正在读取标的档案…</p>'
        : emptyState('标的档案尚未就绪', state.watchlistError
          ? '监控接口读取失败：' + state.watchlistError + '（改动 index.js 后需重启 DSH GUI 才生效）'
          : '完成一次投研或手动建档后，这里会显示观察与持仓标的的监控状态。', 'layers'))
      + '</section>';
  }
  // 名称兜底：结论流水不带 name 时档案 name 会退化成代码，用主库索引补全
  const index = state.index;
  const items = (doc.items || [])
    .filter((it) => it.state === '观察' || it.state === '持有')
    .map((it) => ({ ...it, name: (it.name && it.name !== it.code) ? it.name : (index ? stockName(index, it.code) : it.code) }));
  const alerts = doc.alerts || [];
  const unread = alerts.filter((a) => !a.read).length;
  const watchCount = items.filter((it) => it.state === '观察').length;
  const holdCount = items.filter((it) => it.state === '持有').length;
  const actions = '<div class="watch-actions">'
    + (unread ? '<span class="watch-unread">' + icon('alert', 14) + ' ' + unread + ' 条未读</span><button class="text-button" data-action="watch-alerts-read">全部已读</button>' : '')
    + '<button class="button button-secondary" data-action="refresh-watchlist"' + (state.watchlistRefreshing ? ' disabled' : '') + '>'
    + icon('sparkles', 14) + (state.watchlistRefreshing ? ' 刷新中…' : ' 刷新现价') + '</button></div>';
  const summary = '<div class="watch-summary">观察 <b>' + watchCount + '</b> · 持有 <b>' + holdCount + '</b> · 今日信号 <b>' + alerts.length + '</b>'
    + ' · 档案更新 ' + escapeHtml(doc.updated_at ? formatDateTime(doc.updated_at, true) : '—') + '</div>';
  const mode = state.watchDistMode;
  const distHead = mode === 'target' ? '距止盈' : '距止损';
  const table = items.length
    ? '<div class="table-scroll"><table class="data-table"><thead><tr><th>状态</th><th>标的</th><th>现价</th><th>监控规则</th>'
      + '<th title="正值＝尚有空间；观察标的按买入区间计算">' + distHead + '</th><th>最新信号</th><th></th></tr></thead><tbody>'
      + items.map((it) => watchRow(it, alerts, mode)).join('') + '</tbody></table></div>'
    : emptyState('档案中暂无观察或持有标的', '观察/看多结论会自动建档，也可在标的档案页手动新建。', 'layers');
  const unreadBar = unread ? '<div class="watch-unread-bar">' + icon('alert', 15)
    + alerts.filter((a) => !a.read).slice(0, 3).map((a) => '<span class="watch-unread-item ' + (a.level === 'bad' ? 'watch-sig-bad' : 'watch-sig-good') + '">' + escapeHtml(alertMessageWithQty(a, items)) + '</span>').join('')
    + '</div>' : '';
  // v0.53.0：持有标的止盈价倒挂（低于成本/止损）时在面板顶部亮黄条，点标的进档案修正
  const badLevelItems = items.filter((it) => it.state === '持有' && !positionTargetSane(it) && it.position.target !== null);
  const badLevelBar = badLevelItems.length
    ? '<div class="inline-warning">' + icon('alert', 15) + '<span>' + badLevelItems.length + ' 只持有标的的止盈价低于成本或止损价（价位倒挂，多为回踩位误写）：'
      + badLevelItems.slice(0, 4).map((it) => '<button class="text-button" data-action="select-code" data-code="' + escapeHtml(it.code) + '">' + escapeHtml(it.name || it.code) + '（目标 ' + escapeHtml(val(it.position.target)) + '）</button>').join('、')
      + '。距离计算与止盈提醒已暂停，请在档案「编辑规则」里修正。</span></div>'
    : '';
  return '<section class="panel overview-conclusions" id="overview-watchlist">'
    + sectionHeading('标的档案监控', '观察 + 持仓统一管理 · 每日收盘刷新现价 · 落入区间触发提醒', actions)
    + summary + watchDistSwitch(mode, 'watch-mode-overview') + badLevelBar + unreadBar + table + '</section>';
}

/**
 * 今日行动卡（P1）：把「结论 → 现在该不该动」放在概览第一屏。
 *
 * 设计取舍：
 * - 只列判定结果与计划，不给新建议；接受/放弃/暂不处理只是记录人的意向，绝不改账本。
 * - 分层展示研究立场 / 新增仓位检查 / 持仓风险 / 人工处理：看空是带时间的研究观点，不能被买入门槛吞掉；
 *   「没形成计划」是信息不全，不是风险，红色只留给真阻断（blockerDetails.kind = risk）。
 * - 主视图默认 3 张，展开态存 AppState；已处理（放弃且无生效持仓风险）不占主视图名额。
 * - 数量/金额缺失显示「待定」，触发条件/有效期复用档案页同一套文案与「待补」口径。
 * - 完整依据折叠，原始时间线仍留在盘中盯盘面板里，不重复铺开。
 */
/** 趋势标注：基线动作保持原样，另列调整结果与原因；缺字段（旧记录）不渲染 */
function trendBadge(it: DecisionItem): string {
  const t = it.trendEffect;
  if (!t) return '';
  const rank = t.rank && t.rank.applied ? `<small>同档排序：第 ${(t.rank.baselineIndex ?? 0) + 1} → ${(t.rank.adjustedIndex ?? 0) + 1} 位（赔率 ${escapeHtml(String(t.rank.value ?? '—'))}）</small>` : '';
  const head = t.applied
    ? `<span class="decision-trend decision-trend-on" title="${escapeHtml(t.reasonLabel || '')}">${escapeHtml(t.label || t.level)}</span>`
    : (t.level && t.level !== '无' ? `<span class="decision-trend" title="${escapeHtml(t.reasonLabel || '')}">趋势${escapeHtml(t.level)}</span>` : '');
  const why = t.reasonLabel ? `<small class="decision-trend-why">趋势 v${t.snapshotVersion ?? '—'}：${escapeHtml(t.reasonLabel)}${t.applied ? `（基线「${escapeHtml(t.baseline)}」→「${escapeHtml(t.adjusted)}」）` : ''}</small>` : '';
  return head + rank + why;
}

function decisionCard(it: DecisionItem, saving: string, reason: string): string {
  const signature = String(it.signature || '');
  const busy = saving === it.code + '|' + signature;
  const action = String(it.action || '未判定');
  const tone = decisionTone(action);
  const trigger = triggerSummary(it.trigger);
  const until = watchUntilSummary(it.watch_until);
  const plan = planText(it.planQty, it.planAmount);
  const basis = (text: string | null | undefined): string => {
    const value = String(text || '').trim();
    return value ? '<small>' + escapeHtml(truncate(value, 40)) + '</small>' : '<small class="muted">依据待补</small>';
  };
  // 口径只说非默认的那两种：默认盘中触价是多数，标出来只是噪音
  const basisTypeTag = (type: string | null | undefined): string => {
    const text = String(type || '').trim().toLowerCase();
    if (text === 'close') return '<small class="decision-basis-type">收盘确认</small>';
    if (text === 'trailing') return '<small class="decision-basis-type">移动止盈</small>';
    return '';
  };
  const reasons = (it.reasons || []).filter(Boolean);
  const blockers = blockerView(it);
  // 计划缺口走中性说明；只有真风险阻断才上红框，机器代号只放 title
  const planGapText = String(it.planGap?.text || '').trim() || blockers.plan.join('；');
  const riskBlockers = blockers.risk.length
    ? '<div class="decision-blockers">' + icon('alert', 14) + '<span>'
      + blockers.risk.map((b) => b.code
        ? '<span title="' + escapeHtml(b.code) + '">' + escapeHtml(b.text) + '</span>'
        : escapeHtml(b.text)).join('；') + '</span></div>'
    : '';
  // 研究立场独立成层：看空是带时间的研究观点，不用红色，也不能被买入门槛吞掉
  const rs = it.researchStance;
  const stanceText = rs ? researchStanceText(rs) : null;
  const sourceBits: string[] = [];
  if (rs?.source?.stage) sourceBits.push(String(rs.source.stage));
  else if (rs?.source?.kind === 'archive') sourceBits.push('档案立场');
  if (rs?.ts) sourceBits.push(formatDateTime(rs.ts, true));
  const researchLayer = rs
    ? '<div class="decision-layer decision-research' + (rs.bearish ? ' decision-research-bearish' : '') + '">'
      + '<div class="decision-layer-head"><span>研究立场</span><small>' + escapeHtml(sourceBits.join(' · ') || '时间未知') + '</small></div>'
      + '<div class="decision-research-main"><b class="decision-stance' + (stanceText?.invalid ? ' is-invalid' : '') + '">'
      + escapeHtml(stanceText?.text || '未明') + '</b>'
      + (rs.bearish ? '<em>看空观点</em>' : '') + '</div>'
      + (String(rs.note || '').trim() ? '<p class="decision-research-note">' + escapeHtml(String(rs.note)) + '</p>' : '')
      + '</div>'
    : '';
  const planLayer = '<div class="decision-layer decision-plan' + (action === '未形成买入计划' ? ' decision-plan-gap' : '') + '">'
    + '<div class="decision-layer-head"><span>新增仓位检查</span><b class="decision-action">' + escapeHtml(action) + '</b></div>'
    + (planGapText ? '<p class="decision-plan-gap-text">' + escapeHtml(planGapText) + '</p>' : '')
    + '<div class="decision-facts">'
    + '<span>现在条件 <b class="' + (trigger.missing ? 'watch-fact-warn' : '') + '">' + escapeHtml(trigger.text) + '</b></span>'
    + '<span>计划 <b>' + escapeHtml(plan.qty) + ' / ' + escapeHtml(plan.amount) + '</b></span>'
    + '<span>现价 <b>' + escapeHtml(val(it.price)) + '</b></span>'
    + '<span>止损 <b>' + escapeHtml(val(it.stop)) + '</b>' + basis(it.stop_basis) + basisTypeTag(it.stop_basis_type) + '</span>'
    + '<span>目标 <b>' + escapeHtml(val(it.target)) + '</b>' + basis(it.target_basis) + basisTypeTag(it.target_basis_type) + '</span>'
    + '<span>复核 <b>' + (it.reviewAt ? escapeHtml(formatDateTime(it.reviewAt, true)) : escapeHtml(until.text)) + '</b>'
    + (until.missing ? '<small class="watch-fact-warn">有效期' + escapeHtml(until.text) + '</small>' : '') + '</span>'
    + '</div></div>';
  // 持仓风险层：执行价与研究价并列，冲突只提示「以档案为准」，绝不生成卖出股数
  const risk = it.holdingRisk ? holdingRiskView(it.holdingRisk) : null;
  const riskLayer = risk
    ? '<div class="decision-layer decision-holding">'
      + '<div class="decision-layer-head"><span>持仓风险</span><small>使用' + escapeHtml(risk.rule) + '</small></div>'
      + '<div class="decision-holding-grid">' + risk.rows.map((row) => '<div class="decision-holding-row' + (row.conflict ? ' is-conflict' : '') + '">'
        + '<span>' + escapeHtml(row.label) + '</span><b>' + escapeHtml(row.exec) + '<em>执行价</em></b><small>研究价 ' + escapeHtml(row.research) + '</small>'
        + '</div>').join('') + '</div>'
      + (risk.conflicts.length ? '<p class="decision-holding-warn">' + escapeHtml(risk.conflicts.join('；')) + '</p>' : '')
      + (risk.signal ? '<p class="decision-holding-signal">今日信号：' + escapeHtml(risk.signal.label)
        + (risk.signal.at ? ' · ' + escapeHtml(formatDateTime(risk.signal.at, true)) : '') + '（只提醒，不生成卖出股数）</p>' : '')
      + '</div>'
    : '';
  const intent = intentLabel(it.userDecision);
  const manualLayer = '<div class="decision-layer decision-handle">'
    + '<div class="decision-layer-head"><span>人工处理</span>'
    + (intent ? '<b class="decision-intent">已记意向：' + escapeHtml(intent) + '</b>' : '<small class="muted">未记录意向</small>')
    + (it.userDecisionAt ? '<small>' + escapeHtml(formatDateTime(it.userDecisionAt, true)) + '</small>' : '') + '</div>'
    + (String(it.userDecisionReason || '').trim() ? '<p class="decision-handle-reason">理由：' + escapeHtml(String(it.userDecisionReason)) + '</p>' : '')
    + '</div>';
  const acceptBlocked = acceptBlockedReason(action);
  // 展示名与提交值分开：「暂不处理」只是「延后复核」的用户可读说法，请求体仍按存储值留痕
  const buttons: Array<[string, string]> = [['接受', '接受'], ['放弃', '放弃'], ['延后复核', '暂不处理']];
  const actionButtons = buttons.map(([value, label]) => {
    const blocked = value === '接受' ? acceptBlocked : null;
    return '<button class="button ' + (value === '接受' ? 'button-primary' : 'button-secondary')
      + '" data-action="decision-confirm" data-decision="' + escapeHtml(value) + '" data-code="' + escapeHtml(it.code) + '" data-signature="' + escapeHtml(signature) + '"'
      + (busy || blocked ? ' disabled' : '') + (blocked ? ' title="' + escapeHtml(blocked) + '"' : '')
      + '>' + escapeHtml(busy ? '记录中…' : label) + '</button>';
  }).join('');
  return '<article class="decision-card decision-' + tone + '">'
    + '<div class="decision-card-head"><div class="decision-stock"><strong>' + escapeHtml(it.name || it.code) + '</strong>'
    + '<span class="mono">' + escapeHtml(it.code) + '</span></div>'
    + '<span class="decision-action">' + escapeHtml(action) + '</span>' + trendBadge(it) + '</div>'
    + researchLayer + planLayer + riskBlockers + riskLayer + manualLayer
    + '<p class="decision-counter">反方：' + escapeHtml(String(it.counter_case || '').trim() || '结论未给反方，按未验证处理') + '</p>'
    + '<details class="decision-detail" data-field="decision-detail-' + escapeHtml(signature) + '"><summary>完整依据</summary>'
    + '<p>' + escapeHtml(String(it.thesis || '结论未给核心逻辑').trim()) + '</p>'
    + (reasons.length ? '<ul>' + reasons.map((r) => '<li>' + escapeHtml(r) + '</li>').join('') + '</ul>' : '')
    + (it.invalidate_if ? '<p>失效条件：' + escapeHtml(String(it.invalidate_if)) + '</p>' : '')
    + '</details>'
    + '<input class="decision-reason" data-field="decision-reason" data-code="' + escapeHtml(it.code) + '" data-signature="' + escapeHtml(signature) + '"'
    + ' value="' + escapeHtml(reason) + '" maxlength="120" placeholder="写一句理由（放弃 / 暂不处理必填，接受可选）" aria-label="本次意向的理由" />'
    + '<div class="decision-actions">' + actionButtons + '</div>'
    + (acceptBlocked ? '<small class="decision-accept-hint">' + escapeHtml(acceptBlocked) + '</small>' : '')
    + '<small class="decision-note">接受 / 放弃 / 暂不处理只是记录你的意向，不会生成委托，也不改账本。暂不处理只记录意向，不保存复核日期，也不会到期提醒。</small>'
    + '</article>';
}

export function renderDecisionPanel(state: AppState): string {
  const doc = state.decisions;
  const head = sectionHeading('今日行动', '研究结论落到执行：先看真阻断与看空研究，再看能不能试仓 · 已处理可折叠',
    '<button class="text-button" data-action="decision-refresh"' + (state.decisionsLoading ? ' disabled' : '') + '>' + icon('refresh', 14) + (state.decisionsLoading ? ' 刷新中…' : ' 刷新') + '</button>');
  if (!doc) {
    return '<section class="panel decision-panel" id="overview-decisions">' + head
      + (state.decisionsLoading ? '<p class="muted compact">正在读取今日行动…</p>'
        : emptyState('行动卡尚未就绪', state.decisionsError
          ? '行动接口读取失败：' + state.decisionsError + '（改动 index.js 后需重启 DSH GUI 才生效）'
          : '服务端判定接口就绪后，这里会按执行档位列出今天要处理的标的。', 'sparkles'))
      + '</section>';
  }
  // 已处理（放弃且无生效持仓风险）不占主视图名额；主视图默认 3 张，展开状态存 AppState
  const { active, handled } = partitionDecisions(doc.items || []);
  const sorted = sortDecisions(active);
  const cards = state.decisionsExpanded ? sorted : visibleDecisions(active, 3);
  const hidden = hiddenCount(sorted, 3);
  const body = cards.length
    ? '<div class="decision-grid">' + cards.map((it) => decisionCard(it, state.decisionSaving, state.decisionReasons[it.code + '|' + String(it.signature || '')] || '')).join('') + '</div>'
      + (hidden > 0 || state.decisionsExpanded
        ? '<div class="decision-more"><button class="text-button" data-action="decision-toggle-expanded">'
          + (state.decisionsExpanded ? '收起' : '还有 ' + hidden + ' 条 · 展开全部') + '</button></div>'
        : '')
    : emptyState('今日没有可执行候选', String(doc.emptyAction || '').trim() || '不交易：没有满足条件的标的时，空仓也是决策。', 'layers');
  const handledBlock = handled.length
    ? '<div class="decision-handled">'
      + '<button class="text-button decision-handled-toggle" data-action="decision-toggle-handled">已处理（' + handled.length + '）'
      + (state.decisionsHandledOpen ? ' · 收起' : ' · 展开') + '</button>'
      + (state.decisionsHandledOpen
        ? '<ul class="decision-handled-list">' + handled.map((it) => '<li>'
          + '<span class="decision-handled-name">' + escapeHtml(it.name || it.code) + '<small>' + escapeHtml(it.code) + '</small></span>'
          + '<span class="decision-handled-intent">' + escapeHtml(intentLabel(it.userDecision) || '已处理') + '</span>'
          + '<span class="decision-handled-reason">' + escapeHtml(String(it.userDecisionReason || '').trim() || '—') + '</span>'
          + '<time>' + escapeHtml(it.userDecisionAt ? formatDateTime(it.userDecisionAt, true) : '—') + '</time>'
          + '</li>').join('') + '</ul>'
        : '') + '</div>'
    : '';
  return '<section class="panel decision-panel" id="overview-decisions">' + head + renderMarketStrip(doc.market) + body + handledBlock
    + '<p class="decision-meta">判定生成于 ' + escapeHtml(doc.generatedAt ? formatDateTime(doc.generatedAt, true) : '—') + '</p></section>';
}

/**
 * 盘中盯盘（live-watch）：把「现价 vs 账本计划」的事实差距放在概览第一屏。
 *
 * 设计取舍：
 * - 只做事实对照，不给新买卖建议；判断权留给人。
 * - 生效止损取「执行口径」= 档案 position.stop ?? watch.stop，因为提醒比对的就是它；
 *   最新结论给的止损并列展示，相差 >3% 打 ⚠ —— 不自动合并（合并规则属于纪律，不属于代码）。
 * - 盘中价只算偏离度，不据此算技术指标（MA/量能一律用日线收盘）。
 */
const liveNumText = (v: number | null, digits = 2): string =>
  (v === null || !Number.isFinite(v)) ? '—' : v.toFixed(digits);

/** 万元口径：看板头要一眼看懂钱，不要 104,731.28 这种数字 */
const liveMoney = (v: number | null): string => {
  if (v === null || !Number.isFinite(v)) return '—';
  const abs = Math.abs(v);
  if (abs >= 10000) return (v / 10000).toFixed(2) + ' 万';
  return v.toLocaleString('zh-CN', { maximumFractionDigits: 0 });
};

/** A 股口径：涨红跌绿 */
const liveTone = (v: number | null): string =>
  (v === null || !Number.isFinite(v) || v === 0) ? 'live-flat' : (v > 0 ? 'live-up' : 'live-down');

const livePctText = (v: number | null, digits = 2): string =>
  (v === null || !Number.isFinite(v)) ? '—' : (v > 0 ? '+' : '') + v.toFixed(digits) + '%';

function liveSignalChip(sig: LiveSignalRef | null): string {
  if (!sig) return '<span class="muted">—</span>';
  // 复用档案页已有的信号配色（watch-sig-*），保证同一个 kind 在两个页面颜色一致
  const tone = sig.kind === 'stop' || sig.kind === 'trim' ? 'watch-sig-bad' : sig.kind === 'buy' || sig.kind === 'target' ? 'watch-sig-good' : 'watch-sig-info';
  return '<span class="watch-signal ' + tone + '" title="' + escapeHtml(sig.at || '') + '">' + escapeHtml(SIGNAL_LABEL[sig.kind] || sig.kind) + '</span>';
}

function liveHoldingRow(h: LiveHoldingRow, asking: string): string {
  const stopTone = h.dist_stop_pct === null ? '' : (h.dist_stop_pct <= 0 ? 'live-bad' : h.dist_stop_pct <= 5 ? 'live-warn' : 'live-flat');
  const riskClass = h.dist_stop_pct !== null && h.dist_stop_pct <= 0 ? ' is-risk' : '';
  const conflict = h.stop_conflict
    ? '<span class="live-flag" title="' + escapeHtml('档案/执行止损 ' + val(h.eff_stop) + '（' + h.eff_stop_src + '）与最新结论止损 ' + val(h.concl_stop) + ' 相差超过 3%，请决定以哪个为准') + '">⚠</span>'
    : '';
  return '<tr class="clickable-row' + riskClass + '" data-action="select-code" data-code="' + escapeHtml(h.code) + '">'
    + '<td><div class="stock-cell"><strong>' + escapeHtml(h.name) + '</strong><small>' + escapeHtml(h.code) + '</small></div></td>'
    + '<td><div class="watch-price"><b>' + escapeHtml(liveNumText(h.price, 3)) + '</b><small class="' + liveTone(h.change_pct) + '">' + escapeHtml(livePctText(h.change_pct)) + '</small></div></td>'
    + '<td><div class="watch-price"><b>' + escapeHtml(liveNumText(h.cost, 3)) + '</b><small>' + escapeHtml(liveNumText(h.shares, 0)) + '股</small></div></td>'
    + '<td class="' + liveTone(h.pnl_pct) + '">' + escapeHtml(livePctText(h.pnl_pct))
    + '<small class="live-sub ' + liveTone(h.pnl) + '">' + escapeHtml(liveMoney(h.pnl)) + '</small></td>'
    + '<td class="num">' + escapeHtml(liveNumText(h.weight_pct, 1)) + '%</td>'
    + '<td><div class="watch-price"><b>' + escapeHtml(liveNumText(h.eff_stop, 3)) + conflict + '</b><small>' + escapeHtml(h.eff_stop_src) + (h.concl_stop !== null && h.stop_conflict ? ' / 结论 ' + escapeHtml(val(h.concl_stop)) : '') + '</small></div></td>'
    + '<td class="' + stopTone + '">' + escapeHtml(h.dist_stop_pct === null ? '—' : livePctText(h.dist_stop_pct))
    + '<small class="live-sub">' + escapeHtml(h.stop_state) + '</small></td>'
    + '<td>' + liveSignalChip(h.signal) + '</td>'
    + '<td class="table-action"><button class="text-button live-why" data-action="live-ask" data-code="' + escapeHtml(h.code) + '"' + (asking === h.code ? ' disabled' : '') + '>' + escapeHtml(asking === h.code ? '思考中…' : '为什么') + '</button></td></tr>';
}

function liveWatchRow(w: LiveWatchRow): string {
  const zone = (w.buy_low !== null && w.buy_high !== null) ? liveNumText(w.buy_low, 3) + ' ~ ' + liveNumText(w.buy_high, 3) : '未设买区';
  const distTone = w.in_buy_zone ? 'live-good' : (w.dist_buy_pct !== null && w.dist_buy_pct > -3 ? 'live-warn' : 'live-flat');
  return '<tr class="clickable-row" data-action="select-code" data-code="' + escapeHtml(w.code) + '">'
    + '<td><div class="stock-cell"><strong>' + escapeHtml(w.name) + '</strong><small>' + escapeHtml(w.code) + '</small></div></td>'
    + '<td><div class="watch-price"><b>' + escapeHtml(liveNumText(w.price, 3)) + '</b><small class="' + liveTone(w.change_pct) + '">' + escapeHtml(livePctText(w.change_pct)) + '</small></div></td>'
    + '<td class="' + (w.in_buy_zone ? 'live-good' : '') + '">' + escapeHtml(zone) + (w.in_buy_zone ? ' <span class="watch-signal watch-sig-good">已到价</span>' : '') + '</td>'
    + '<td class="' + distTone + '">' + escapeHtml(livePctText(w.dist_buy_pct)) + '</td>'
    + '<td>' + liveSignalChip(w.signal) + '</td></tr>';
}

const LIVE_LOG_TAG: Record<string, string> = { broadcast: '播报', event: '事件', 'tick-error': '异常', ask: '快问', explain: '解释' };

/** 本地日 YYYYMMDD：与后端 live-log 的 ymd 同源（后端缺失时用 ts 兜底） */
const localYmd = (d: Date): string => '' + d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
const logYmd = (e: LiveLogEntry): string => {
  if (e.ymd) return String(e.ymd);
  const d = new Date(String(e.ts || ''));
  return Number.isNaN(d.getTime()) ? '' : localYmd(d);
};

function liveLogItem(e: LiveLogEntry): string {
  const tone = e.level === 'bad' ? 'live-bad' : e.level === 'warn' ? 'live-warn' : e.level === 'good' ? 'live-good' : 'live-flat';
  const body = e.kind === 'broadcast' ? (e.text || '')
    : e.kind === 'ask' || e.kind === 'explain' ? '问：' + (e.question || '') + '｜答：' + (e.answer || '')
      : (e.message || e.text || '');
  return '<li class="live-log-item"><span class="live-log-time">' + escapeHtml(formatDateTime(e.ts, true)) + '</span>'
    + '<span class="live-log-tag ' + tone + '">' + escapeHtml(LIVE_LOG_TAG[e.kind] || e.kind) + '</span>'
    + '<span class="live-log-text">' + escapeHtml(truncate(body, 220)) + '</span></li>';
}

function livePanel(state: AppState): string {
  const doc = state.liveWatch;
  if (!doc) {
    // 接口未就绪时退回旧档案面板：页面不会空，也不会因为一次失败就看不到监控状态
    const hint = state.liveWatchLoading ? '正在读取盘中盯盘状态…'
      : (state.liveWatchError || '盘中盯盘接口尚未就绪') + (state.liveWatchError ? '（改动 index.js 后需重启 DSH GUI 才生效）' : '');
    return '<section class="panel live-panel"><div class="live-head"><div class="live-head-main"><span class="live-indicator"><i></i>盘中盯盘未就绪</span></div></div>'
      + '<p class="muted compact">' + escapeHtml(hint) + '</p></section>' + watchPanel(state);
  }
  const s = doc.settings;
  const snap = doc.snapshot;
  const sess = doc.session;
  const running = s.enabled && sess.inSession;
  const a = snap.account;
  const presets = ['极简', '标准', '盯盘'].map((p) => '<button class="live-preset' + (s.preset === p ? ' active' : '') + '" data-action="live-preset" data-preset="' + p + '" aria-pressed="' + (s.preset === p ? 'true' : 'false') + '"' + (state.liveWatchSaving ? ' disabled' : '') + '>' + p + '</button>').join('');
  const head = '<div class="live-head">'
    + '<div class="live-head-main">'
    + '<div class="live-title-row"><h2>盘中盯盘</h2>'
    + '<span class="' + (running ? 'live-indicator active' : 'live-indicator') + '"><i></i>' + escapeHtml(sess.label) + ' ' + escapeHtml(sess.hm) + (s.enabled ? '' : ' · 已暂停') + '</span></div>'
    + '<p class="live-subtitle">规则层每 ' + s.intervalSec + ' 秒抓一次现价 · 只做事实对照，不给新建议</p>'
    + '</div>'
    + '<div class="live-actions"><div class="live-presets" role="group" aria-label="盯盘档位">' + presets + '</div>'
    + '<button class="button ' + (s.enabled ? 'button-secondary' : 'button-primary') + '" data-action="live-toggle"' + (state.liveWatchSaving ? ' disabled' : '') + '>'
    + icon(s.enabled ? 'close' : 'play', 14) + (s.enabled ? ' 暂停盯盘' : ' 开启盯盘') + '</button>'
    + '<button class="button button-secondary" data-action="live-tick"' + (state.liveWatchTicking ? ' disabled' : '') + '>'
    + icon('refresh', 14) + (state.liveWatchTicking ? ' 抓取中…' : ' 立即刷新') + '</button>'
    + '</div></div>';
  const account = '<div class="live-account">'
    + '<div class="live-metric"><span>总资产</span><b>' + escapeHtml(liveMoney(a.total_asset)) + '</b></div>'
    + '<div class="live-metric"><span>可用现金</span><b>' + escapeHtml(liveMoney(a.cash)) + '</b></div>'
    + '<div class="live-metric"><span>仓位</span><b>' + escapeHtml(liveNumText(a.position_pct, 1)) + '%</b></div>'
    + '<div class="live-metric"><span>浮动盈亏</span><b class="' + liveTone(a.float_pnl) + '">' + escapeHtml((a.float_pnl !== null && a.float_pnl > 0 ? '+' : '') + liveMoney(a.float_pnl)) + '</b></div>'
    + '</div>';
  const meta = '<p class="live-meta">每 ' + s.intervalSec + ' 秒判定 · 播报节奏 ' + (s.broadcastEveryMin > 0 ? s.broadcastEveryMin + ' 分钟' : '仅事件')
    + ' · 最近 tick ' + escapeHtml(s.lastTickAt ? formatDateTime(s.lastTickAt, true) : '—')
    + ' · 今日 ' + s.tickCount + ' 次判定 / ' + s.eventCount + ' 条事件 / 快问 ' + s.llmCount + '/' + s.llmDailyCap
    + (s.lastError ? ' · <span class="live-bad">上次失败：' + escapeHtml(truncate(s.lastError, 80)) + '</span>' : '')
    + '</p>';
  const conflictBar = snap.conflicts.length
    ? '<div class="inline-note live-conflict">' + icon('alert', 15) + '<span><b>' + snap.conflicts.length + ' 项止损建议偏离执行口径</b>（超过 5% 才提示）：'
      + snap.conflicts.slice(0, 3).map((c) => escapeHtml(c)).join('；') + '。执行止损以档案为准，要不要上移由你决定。</span></div>'
    : '';
  const holdingsTable = snap.holdings.length
    ? '<div class="live-table-head"><h3>持仓对照</h3><span>' + snap.holdings.length + ' 只 · 市值 ' + escapeHtml(liveMoney(a.market_value)) + '</span></div>'
      + '<p class="table-scroll-hint live-scroll-hint">左右滑动查看全部列</p>'
      + '<div class="table-scroll"><table class="data-table live-table"><thead><tr><th>标的</th><th>现价 / 今日</th><th>成本 / 股数</th>'
      + '<th title="浮动盈亏（元）与收益率">浮盈</th><th>权重</th><th>生效止损</th><th>距止损</th><th>今日信号</th><th></th></tr></thead><tbody>'
      + snap.holdings.map((h) => liveHoldingRow(h, state.liveAsking)).join('') + '</tbody></table></div>'
    : emptyState('账本里没有在持标的', '先在持仓工作区确认账本，盯盘会按账本逐只比对。', 'layers');
  const watchTable = snap.watch.length
    ? '<details class="live-watch-details" data-field="live-watch-pool"><summary>观察池 ' + snap.watch.length + ' 只 · ' + snap.watch.filter((w) => w.in_buy_zone).length + ' 只已到价</summary>'
      + '<div class="table-scroll"><table class="data-table live-table"><thead><tr><th>标的</th><th>现价 / 今日</th><th>买入区</th><th>距买区</th><th>今日信号</th></tr></thead><tbody>'
      + snap.watch.map(liveWatchRow).join('') + '</tbody></table></div></details>'
    : '';
  // 时间线只留当天提醒：跨天记录收进折叠块，旧播报不再把今天的事顶下去
  const log = doc.log || [];
  const todayYmd = localYmd(new Date());
  const todayLog = log.filter((e) => logYmd(e) === todayYmd);
  const olderLog = log.filter((e) => logYmd(e) !== todayYmd);
  const logList = (items: LiveLogEntry[]): string => '<ul class="live-log">' + items.map(liveLogItem).join('') + '</ul>';
  // data-field 让 render() 记住展开状态，60 秒轮询重绘时不会被自动收起
  const todayHead = todayLog.slice(0, 4);
  const todayRest = todayLog.slice(4);
  const todayBlock = todayLog.length
    ? logList(todayHead)
      + (todayRest.length
        ? '<details class="live-more" data-field="live-log-today-more"><summary>今天还有 ' + todayRest.length + ' 条记录</summary>' + logList(todayRest) + '</details>'
        : '')
    : '';
  const olderBlock = olderLog.length
    ? '<details class="live-watch-details" data-field="live-log-older"><summary>更早的记录 ' + olderLog.length + ' 条</summary>' + logList(olderLog) + '</details>'
    : '';
  const timeline = (todayBlock
    ? todayBlock
    : '<p class="muted compact">' + (olderLog.length
      ? '今天还没有盘中记录，更早的 ' + olderLog.length + ' 条已折叠。'
      : '还没有播报记录。开启盯盘后，每 ' + s.broadcastEveryMin + ' 分钟会在这里留一条事实对照，触发规则时立即记一条事件。') + '</p>') + olderBlock;
  const answer = state.liveAnswer
    ? '<div class="live-answer"><div class="live-answer-head">' + icon('chat', 14) + '<b>' + escapeHtml(state.liveAnswer.code) + '</b><span>盘中快问</span></div>'
      + '<p>' + escapeHtml(state.liveAnswer.text || state.liveAnswer.error || '') + '</p></div>'
    : '';
  return '<section class="panel live-panel" id="overview-live">'
    + head + account + meta + conflictBar + holdingsTable + watchTable
    + '<div class="live-log-wrap"><div class="live-log-head"><h3 class="live-sub-head">盘中时间线</h3>'
    + '<span>今日 ' + todayLog.length + ' 条' + (olderLog.length ? ' · 更早 ' + olderLog.length + ' 条' : '') + '</span></div>' + timeline + '</div>'
    + answer
    + '</section>';
}

export function renderOverview(state: AppState): string {
  if (state.indexLoading && !state.index) return skeletonPage();
  if (!state.index) return pageHeader('投研概览', '聚合研究结论、运行记录与归档报告。') + errorState('暂时无法读取主库索引', state.indexError || '索引接口尚未就绪，请稍后重试。');

  const { index } = state;
  const records = sortConclusions(index.records || []);
  // 运行历史统一走 run-history：索引 runs + 缺日志的近期报告回填，避免停在最后一次成功写日志的时间
  const rows = allRunRows(index);
  const latestRecords = latestPerCode(records);
  const lastRun = rows[0];
  const lastCode = lastRun ? runCode(lastRun, records) : '';
  // 回填行没有 run_id，退化为「该代码最新一条结构化结论」
  const lastRecord = lastRun ? (runConclusion(lastRun, records) || (lastCode ? latestRecords.find((record) => record.code === lastCode) : undefined)) : undefined;
  const lastReport = lastRun ? reportForRun(index, lastRun) : null;
  const lastBackfilled = lastRun?.backfilled === true;
  const warning = state.indexError ? '<div class="inline-warning">' + icon('alert', 16) + '索引刷新失败，当前展示上次数据：' + escapeHtml(state.indexError) + '</div>' : '';
  const header = pageHeader('投研概览', '盘中持仓对照、上次分析与最近运行，一屏看清当前状态。', '<button class="button button-primary" data-action="navigate" data-view="tasks">' + icon('sparkles', 16) + '发起新分析</button>');
  // 顶部统计卡已移除（标的档案 / 待处理提醒 / 累计运行）：档案规模与待处理提醒在下方监控面板可见，
  // 累计运行改为左侧栏环形进度（含任务类型分类），概览只保留「上次分析 + 最近运行 + 档案监控」三段式。

  const openLast = lastBackfilled
    ? '<button class="button button-primary" data-action="open-report-id" data-id="' + escapeHtml(lastRun?.report_id ?? '') + '">' + icon('file', 15) + '阅读报告</button>'
    : (lastReport ? '<button class="button button-primary" data-action="open-run" data-id="' + escapeHtml(lastRun?.id ?? '') + '">' + icon('file', 15) + '阅读报告</button>' : '');
  const askLast = lastReport ? '<button class="button button-secondary" data-action="ask-report" data-path="' + escapeHtml(lastReport.path) + '">' + icon('chat', 15) + '追问这份报告</button>' : '';
  const lastAnalysis = lastRun ? '<section class="panel last-analysis"><div class="last-analysis-label"><span>' + icon('sparkles', 15) + '上次分析</span><time>' + escapeHtml(formatDateTime(lastRun.ts_local || lastRun.created_at)) + (lastBackfilled ? ' · 报告回填' : '') + '</time></div>'
    + '<div class="last-stock"><strong>' + escapeHtml(stockName(index, lastCode)) + '</strong><span class="mono">' + escapeHtml(lastCode || '—') + '</span>' + (lastRecord ? stanceBadge(lastRecord.stance, lastRecord.stance_raw) : '<span class="stance-badge stance-neutral">未形成结构化结论</span>') + '</div>'
    + '<h2 title="' + escapeHtml(lastRun.question || '未命名研究任务') + '">' + escapeHtml(truncate(lastRun.question || '未命名研究任务', 64)) + '</h2>'
    + '<p>' + escapeHtml(truncate(lastRecord?.thesis || '本次运行没有提取到结论摘要，可直接打开报告查看完整分析。', 180)) + '</p>'
    + '<div class="last-levels"><div><span>目标</span><b>' + escapeHtml(lastRecord?.target ?? '—') + '</b></div><div><span>止损</span><b>' + escapeHtml(lastRecord?.stop ?? '—') + '</b></div><div><span>耗时</span><b>' + escapeHtml(formatDuration(lastRun.elapsed_ms)) + '</b></div></div>'
    + '<div class="last-analysis-actions">' + openLast + askLast + (lastCode ? '<button class="button button-secondary" data-action="select-code" data-code="' + escapeHtml(lastCode) + '">' + icon('archive', 15) + '查看档案</button>' : '') + '</div></section>' : '';

  const runItems = rows.slice(0, 3).map((run) => {
    const code = runCode(run, records);
    const record = runConclusion(run, records) || (code ? latestRecords.find((item) => item.code === code) : undefined);
    const hasReport = Boolean(reportForRun(index, run));
    const action = run.backfilled ? 'open-report-id' : 'open-run';
    const actionId = run.backfilled ? String(run.report_id ?? '') : String(run.id);
    return '<button class="recent-run" data-action="' + action + '" data-id="' + escapeHtml(actionId) + '"><span class="recent-run-top"><span class="mode-tag">' + escapeHtml(run.mode || '未标模式') + '</span><span class="recent-run-time">' + escapeHtml(formatDateTime(run.ts_local || run.created_at, true)) + '</span></span><span class="recent-run-main"><strong>' + escapeHtml(stockName(index, code)) + '</strong>' + (record ? stanceBadge(record.stance, record.stance_raw) : runStatusBadge(run)) + '</span><span class="recent-run-question">' + escapeHtml(truncate(run.question || '未命名研究任务', 48)) + '</span><span class="recent-run-meta"><span class="recent-run-code">' + escapeHtml(code || '组合/市场') + '</span><span>' + (hasReport ? '可读报告' : '无归档') + ' · ' + formatDuration(run.elapsed_ms) + '</span></span></button>';
  }).join('');
  const recentRuns = '<section class="panel overview-runs"><div class="rail-head"><div><h2>最近运行</h2><p>最近 3 次流水线：标的、结论与报告入口</p></div><button class="text-button" data-action="goto-runs">全部记录' + icon('arrow', 14) + '</button></div><div class="recent-run-list">' + (runItems || emptyState('暂无运行记录', '从一键任务开始第一次分析。', 'runs')) + '</div></section>';

  // 概览第一屏给「现在怎么样了」（盘中盯盘），其次才是「上次分析」。
  // 行业暴露面板已移除：热力快照从未生成过，且 4 只持仓里 2 只是 ETF 无行业分类，
  // 面板长期停在一句「跑脚本生成快照」的提示上，占位置不产生信息。API 与生成脚本保留备用。
  // 第一屏：市场节奏（能不能加仓）→ 盘中盯盘（现在怎么样）→ 上次分析（最近判断）→ 最近运行（追溯）
  // 今日行动卡已按用户要求从概览移除（2026-12-04）：判定接口与 renderDecisionPanel 保留，
  // 标的档案的止损人工复核仍靠它给的计划签名（plan_signature）才能提交。
  return '<div class="overview-page">' + header + warning + renderStopReviewDue(state.stopReviews) + renderMarketStrip(state.decisions?.market)
    + '<div class="overview-layout"><div class="overview-main">' + livePanel(state) + '</div><aside class="overview-rail">' + lastAnalysis + recentRuns + '</aside></div></div>';
}
