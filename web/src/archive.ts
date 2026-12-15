import { emptyState, errorState, loadingBlock, pageHeader, runStatusBadge, sectionHeading, skeletonPage, stanceBadge } from './components';
import { displayValue, escapeHtml, formatDateTime, formatDuration, formatNumber, truncate } from './format';
import { renderFundamentalsCard } from './fundamentals';
import { icon } from './icons';
import { notifyEnabled, notifyPermission } from './notify';
import { codeEntries, recordsForCode, reportForRun, runsForCode, sortConclusions } from './selectors';
import { latestReportForCode } from './run-history';
import type { AppState } from './state';
import type { ConclusionRecord, WatchAlert, WatchlistItem } from './types';
import { triggerSummary, watchUntilSummary } from './watch-execution';
import { renderStopReviewBlock } from './p2-view';
import { alertMessageWithQty, alertQty, alertQtyIsCurrent, exitQtyLabel, levelHit, positionTargetSane, targetPlan, watchDistance, watchDistLabel, watchDistSwitch } from './watch-metrics';
import { renderRuleCompare, ruleCompareModel } from './rule-compare';

/** 提醒类型 → 中文标签（止盈/止损/买入…） */
const ALERT_KIND_LABEL: Record<string, string> = {
  buy: '买入', invalidate: '观察失效', stop: '止损', target: '止盈', add: '加仓', trim: '减仓',
};

/** 日检标记 → 人话。actionable=true 只要「该移出」类（远离买区/过期）；缺触发条件或有效期属待补录，不算待清理 */
export function staleReasonText(reasons: WatchlistItem['monitor']['stale'], actionable = false): string {
  if (!reasons || !reasons.length) return '';
  return reasons.map((r) => {
    if (r.kind === 'far') return `现价高出买区 ${r.dist_pct ?? '—'}%（连续 ${r.days ?? '—'} 个日检日）`;
    if (r.kind === 'expired') return `观察期限 ${r.watch_until ?? ''} 已过期`;
    if (r.kind === 'incomplete') return actionable ? '' : '缺触发条件或有效期（待补录）';
    return '';
  }).filter(Boolean).join('；');
}

/** 该标的的日检标记拆成「待清理」（可一键移出）与「待补录」（只需补字段）两路 */
function staleParts(item: WatchlistItem): { cleanup: string; fields: string } {
  const reasons = item.monitor?.stale;
  return { cleanup: staleReasonText(reasons, true), fields: (reasons || []).some((r) => r.kind === 'incomplete') ? '缺触发条件或有效期（待补录）' : '' };
}

/** 该标的最新的相关提醒（alerts 已按时间倒序）：优先未读，其次最近一条 */
function alertForCode(alerts: WatchAlert[], code: string): WatchAlert | undefined {
  const mine = alerts.filter((alert) => alert.code === code);
  return mine.find((alert) => !alert.read) || mine[0];
}

function alertTone(alert: WatchAlert): string {
  return alert.level === 'bad' ? 'hl-bad' : alert.level === 'good' ? 'hl-good' : 'hl-warn';
}

/** 提醒徽标：类型 + 购买仓位数（买入=计划买入股数；止盈/止损=持仓股数）
 *  历史提醒没有 qty 时按当前档案补齐并标注「当前」，避免误读为触发时仓位 */
function alertBadge(alert: WatchAlert | undefined, items: WatchlistItem[]): string {
  if (!alert) return '';
  const qty = alertQty(alert, items);
  const current = qty !== null && alertQtyIsCurrent(alert) ? '（当前）' : '';
  const qtyText = qty !== null ? `<em>${qty}股${current}</em>` : '';
  // 趋势标注（可选字段）：只在已应用时追加「优先复核」等文字，旧提醒按原格式渲染
  const t = alert.trendEffect;
  const trendText = t && t.applied && t.label ? `<em class="alert-trend" title="${escapeHtml(t.reasonLabel || '')}">${escapeHtml(t.label)}</em>` : '';
  return `<span class="alert-badge ${alertTone(alert)}${alert.read ? ' is-read' : ''}" title="${escapeHtml(alert.message)}">`
    + `${escapeHtml(ALERT_KIND_LABEL[alert.kind] || alert.kind)}${qtyText}${trendText}</span>`;
}

/** 系统通知开关（Windows 通知）：区分「待授权（点一下就申请）」/ 已授权 / 已拒绝 */
function notifyToggle(): string {
  const enabled = notifyEnabled();
  const permission = notifyPermission();
  const label = !enabled ? '系统通知：关'
    : permission === 'granted' ? '系统通知：开'
      : permission === 'denied' ? '系统通知：未授权'
        : '系统通知：待授权';
  return `<button class="button button-secondary notify-toggle ${enabled && permission === 'granted' ? 'is-on' : ''}" data-action="toggle-notify" title="触发止盈/止损/买入提醒时弹出 Windows 通知（需在浏览器允许通知）">${icon('alert', 14)}${label}</button>`;
}

function activeAlerts(state: AppState): WatchAlert[] {
  return state.watchlist?.alerts || [];
}

function holdingPanel(state: AppState): string {
  if (state.holdingsLoading && !state.holdings) return `<section class="archive-holdings"><h3>${icon('wallet', 16)}实时持仓</h3>${loadingBlock('读取账本')}</section>`;
  if (state.holdingsError && !state.holdings) return `<section class="archive-holdings"><h3>${icon('wallet', 16)}实时持仓</h3><p class="compact-error">${escapeHtml(state.holdingsError)}</p></section>`;
  const holdings = state.holdings;
  const positions = holdings?.positions || [];
  const mode = state.watchDistMode;
  const alerts = activeAlerts(state);
  const rows = positions.map((position) => {
    const it = (state.watchlist?.items || []).find((x) => x.code === position.code && x.state === '持有');
    const d = it ? watchDistance(it, mode) : null;
    const label = it ? watchDistLabel(it, mode) : '距止盈';
    const distHtml = it
      ? `<span class="holding-dist ${d !== null && d <= 3 ? 'watch-dist-near' : ''}${d !== null && d <= 0 ? ' watch-dist-hit' : ''}">${escapeHtml(label)} <b>${d === null ? '—' : (d > 0 ? '+' : '') + d + '%'}</b></span>`
      : '<span class="holding-dist">未建档</span>';
    const alert = alertForCode(alerts, position.code);
    const statusHtml = position.status && position.status !== '持有' ? `<small class="holding-status">${escapeHtml(position.status)}</small>` : '';
    return `<div class="holding-item ${state.selectedCode === position.code ? 'selected' : ''} ${alert ? 'alert-hl ' + alertTone(alert) : ''}">
      <button class="holding-item-main" data-action="select-code" data-code="${escapeHtml(position.code)}"><span class="holding-copy"><strong>${escapeHtml(position.name || position.code)}</strong><small>${escapeHtml(position.code)} · 成本 ${escapeHtml(position.cost ?? '—')}</small></span><span class="holding-qty"><span class="holding-shares">${position.shares !== undefined ? `${formatNumber(position.shares)} 股` : position.weight_pct !== undefined ? `${position.weight_pct}%` : '—'}</span>${statusHtml}${distHtml}${alertBadge(alert, state.watchlist?.items || [])}</span></button>
      <button class="holding-quick" data-action="quick-check" data-code="${escapeHtml(position.code)}" title="对该持仓发起个股快检">${icon('sparkles', 13)}<span>快检</span></button>
    </div>`;
  }).join('');
  return `<section class="archive-holdings"><div class="archive-section-title"><h3>${icon('wallet', 16)}实时持仓</h3><span>${positions.length} 项</span></div>
    ${positions.length ? `<div class="holding-list">${rows}</div>` : '<p class="muted compact">账本暂无持仓</p>'}
    <div class="holding-footer">${holdings?.account?.total_asset !== undefined ? `<span>总资产 <b>${escapeHtml(holdings.account.total_asset)}</b></span>` : '<span>持仓账本实时读取</span>'}<small>${formatDateTime(holdings?.updated_at, true)}</small></div>
    <div class="holding-footer"><span>点击「快检」直接对已有持仓发起个股快诊</span></div>
  </section>`;
}

/** 观察栏：最近扫描出来的观察标的，按最近结论时间倒序，支持一键个股快检 */
function watchPanel(state: AppState): string {
  const staleCount = (state.watchlist?.items || []).filter((it) => it.state === '观察' && !!staleParts(it).cleanup).length;
  const doc = state.watchlist;
  const items = (doc?.items || [])
    .filter((it) => it.state === '观察')
    .slice()
    .sort((a, b) => String(b.watch?.last_conclusion_ts || b.watch?.created_at || '')
      .localeCompare(String(a.watch?.last_conclusion_ts || a.watch?.created_at || '')));
  if (!items.length) {
    return `<section class="archive-holdings"><div class="archive-section-title"><h3>${icon('search', 16)}观察</h3><span>最近扫描</span></div><p class="muted compact">暂无观察标的。扫描或分析后，观察/看多结论会自动进入这里。</p></section>`;
  }
  const alerts = activeAlerts(state);
  const rows = items.map((it) => {
    const w = it.watch;
    const zone = (w.buy_low !== null && w.buy_high !== null) ? `${w.buy_low} ~ ${w.buy_high}` : '买区待补录';
    const ts = w.last_conclusion_ts || w.created_at;
    const name = (it.name && it.name !== it.code) ? it.name : (state.index?.codes?.[it.code]?.name || it.code);
    const alert = alertForCode(alerts, it.code);
    const qtyText = (typeof w.buy_qty === 'number' && Number.isFinite(w.buy_qty)) ? ` · 计划 ${w.buy_qty} 股` : '';
    const stale = staleParts(it);
    const staleLine = (stale.cleanup || stale.fields)
      ? `<div class="holding-stale"><small>${stale.cleanup ? '待清理：' + escapeHtml(stale.cleanup) : '待补录：' + escapeHtml(stale.fields)}</small>`
        + (stale.cleanup ? '<button class="text-button" data-action="watch-remove" data-code="' + escapeHtml(it.code) + '">移出观察</button>' : '')
        + '</div>'
      : '';
    return `<div class="holding-item ${state.selectedCode === it.code ? 'selected' : ''} ${alert ? 'alert-hl ' + alertTone(alert) : ''}">
      <button class="holding-item-main" data-action="select-code" data-code="${escapeHtml(it.code)}"><span class="holding-copy"><strong>${escapeHtml(name)}</strong><small>${escapeHtml(it.code)} · 买区 ${escapeHtml(zone)}${escapeHtml(qtyText)}</small></span><span class="holding-qty"><small class="holding-time">${ts ? escapeHtml(formatDateTime(ts, true)) : '—'}</small>${alertBadge(alert, state.watchlist?.items || [])}</span></button>
      <button class="holding-quick" data-action="quick-check" data-code="${escapeHtml(it.code)}" title="对该观察标的发起个股快检">${icon('sparkles', 13)}<span>快检</span></button>
      ${staleLine}
    </div>`;
  }).join('');
  return `<section class="archive-holdings"><div class="archive-section-title"><h3>${icon('search', 16)}观察</h3><span>最近扫描</span>`
    + (staleCount ? `<button class="text-button" data-action="watch-remove-stale" title="把日检标为「可能已经没用」的观察标的一次移出（可随时改回）">移出待清理 ${staleCount} 只</button>` : '')
    + `</div><div class="holding-list">${rows}</div>
    <div class="holding-footer"><span>${items.length} 只观察 · 最近扫描在前 · 点击快检直接发起个股快诊</span></div></section>`;
}

/** 单条结论卡：最新一条完整展开；更早记录放进可折叠的 timeline-history 里 */
function timelineCard(record: ConclusionRecord, index: number): string {
  const invalidation = record.invalidate_if;
  const difference = record.diff_from_previous ?? record.diff ?? record.changes;
  return `<article class="timeline-card${index === 0 ? ' is-current' : ''}">
    <div class="timeline-head"><div>${stanceBadge(record.stance, record.stance_raw)}<time>${formatDateTime(record.asof || record.ts)}</time></div><span class="run-reference">${record.run_id ? `RUN #${escapeHtml(record.run_id)}` : record.callId ? `CALL ${escapeHtml(record.callId)}` : 'STRUCTURED'}</span></div>
    <div class="trade-levels"><div><small>目标 L1</small><strong>${escapeHtml(record.target ?? '—')}</strong></div><div><small>止损 / 风险线</small><strong>${escapeHtml(record.stop ?? '—')}</strong></div></div>
    <div class="thesis-block"><h4>核心论据</h4><p>${escapeHtml(record.thesis || '报告未提供论据摘要。')}</p></div>
    ${invalidation ? `<div class="invalid-block"><h4>${icon('alert', 14)}失效条件</h4><p>${escapeHtml(displayValue(invalidation))}</p></div>` : ''}
    ${difference ? `<div class="diff-block"><h4>与上次差异</h4><p>${escapeHtml(displayValue(difference))}</p></div>` : ''}
    <div class="timeline-foot"><span>${record.source ? `来源：${escapeHtml(record.source)}` : index === 0 ? '最新结论' : '历史结论'}</span>${record.report_id ? `<button class="text-button" data-action="open-report-id" data-id="${escapeHtml(record.report_id)}">阅读报告${icon('arrow', 14)}</button>` : ''}</div>
  </article>`;
}

/** 结论链：最新一条直接可读，历史结论先露一行摘要，点开看论据 / 差异 / 报告 */
function conclusionTimeline(records: ConclusionRecord[], code: string): string {
  if (!records.length) return emptyState('暂无结构化结论', '可查看下方相关运行原文；新任务完成后会自动补充结论链。', 'layers');
  const current = records[0];
  const older = records.slice(1).map((record, offset) => {
    const index = offset + 1;
    const field = `archive-history-${code}-${record.id ?? index}`;
    return `<article class="timeline-item timeline-old"><div class="timeline-marker"><i></i><span></span></div><details class="timeline-history" data-field="${escapeHtml(field)}">
      <summary class="timeline-history-summary"><span class="timeline-history-main">${stanceBadge(record.stance, record.stance_raw)}<time>${formatDateTime(record.asof || record.ts)}</time></span><span class="timeline-history-levels"><span>目标 <b>${escapeHtml(record.target ?? '—')}</b></span><span>止损 <b>${escapeHtml(record.stop ?? '—')}</b></span></span><span class="timeline-history-toggle" aria-hidden="true"></span></summary>
      ${timelineCard(record, index)}
    </details></article>`;
  }).join('');
  return `<div class="timeline"><article class="timeline-item timeline-current"><div class="timeline-marker"><i></i><span></span></div>${timelineCard(current, 0)}</article>${older}</div>`;
}

const v = (x: unknown): string => (x === null || x === undefined || x === '') ? '—' : String(x);

/** 编辑表单里的一个数字/文本输入（data-field 供全量重绘后恢复焦点与光标） */
function watchField(label: string, field: string, value: unknown, placeholder = ''): string {
  const raw = (value === null || value === undefined) ? '' : String(value);
  return `<label class="watch-field"><span>${escapeHtml(label)}</span><input data-field="watch-edit-${escapeHtml(field)}" data-watch-field="${escapeHtml(field)}" type="text" inputmode="decimal" value="${escapeHtml(raw)}" placeholder="${escapeHtml(placeholder)}" /></label>`;
}

/** 编辑表单里的一个枚举选择（口径这类字段只能是固定几个值，用输入框容易写脏） */
function watchSelect(label: string, field: string, value: unknown, options: Array<[string, string]>): string {
  const current = String(value === null || value === undefined ? '' : value).trim().toLowerCase();
  return `<label class="watch-field"><span>${escapeHtml(label)}</span><select data-field="watch-edit-${escapeHtml(field)}" data-watch-field="${escapeHtml(field)}">`
    + options.map(([val, text]) => `<option value="${escapeHtml(val)}"${val === current ? ' selected' : ''}>${escapeHtml(text)}</option>`).join('')
    + '</select></label>';
}

/** 标的档案监控卡片：关键执行价位优先，规则明细次之；对照块与自定义复核按需展开 */
function monitorPanel(state: AppState, code: string, records: ConclusionRecord[]): string {
  const head = `<div class="archive-section-title"><h3>${icon('sparkles', 16)}监控规则</h3><span>执行口径 · 触发提醒以此为准</span></div>`;
  const doc = state.watchlist;
  const it: WatchlistItem | undefined = doc?.items.find((x) => x.code === code);
  if (!it) {
    return `<section class="panel watch-monitor archive-monitor"><div class="watch-head">${head}</div>
      <div class="watch-empty"><p>该标的尚未进入标的档案。观察/看多结论会自动建档；也可手动建立观察档案后补录买入区间。</p>
      <button class="button button-secondary" data-action="watch-create" data-code="${escapeHtml(code)}">${icon('sparkles', 14)} 建立观察档案</button></div></section>`;
  }
  const m = it.monitor, w = it.watch, p = it.position;
  const alerts = (doc?.alerts || []).filter((a) => a.code === code).slice(0, 3);
  const mode = state.watchDistMode;
  const d = watchDistance(it, mode);
  const distLabel = watchDistLabel(it, mode);
  const stateSelect = `<select class="watch-state-select" data-watch-state data-code="${escapeHtml(code)}" aria-label="档案状态">`
    + ['观察', '持有', '已清仓', '已移除'].map((s) => `<option value="${s}"${it.state === s ? ' selected' : ''}>${s}</option>`).join('') + '</select>';
  const top = `<div class="watch-monitor-top">
    <div class="watch-monitor-state">${stanceBadge(it.state)}${stateSelect}</div>
    <div class="watch-monitor-price"><span>现价</span><b>${escapeHtml(v(m.current_price))}</b><small>${m.refreshed_at ? escapeHtml(formatDateTime(m.refreshed_at, true)) : '未刷新'}</small></div>
    <div class="watch-monitor-dist"><span>${escapeHtml(distLabel)}</span><b>${escapeHtml(d === null ? '—' : (d > 0 ? '+' : '') + d + '%')}</b></div>
  </div>`;
  // 分批止盈计划：只在持有态算；观察期还没有持仓股数，算金额没有意义
  const plan = it.state === '持有' ? targetPlan(it) : null;
  const stopLossNote = plan && plan.stopLoss !== null ? '（全清约亏\u00A0' + formatNumber(Math.abs(plan.stopLoss)) + '\u00A0元）' : '';
  // 现价已触达的价位：关键事实卡用整格高亮类名（watch-hit-target / watch-hit-stop / watch-fact-warn）
  const hit = levelHit(it);
  const basisFact = (label: string, text: string | null | undefined): [string, string, string?] => {
    const s = String(text || '').trim();
    return [label, s || '待补（结论未给技术依据）', s ? undefined : 'watch-fact-warn'];
  };
  // 触发口径：不写出来，同一个价位到底盘中报还是收盘报，用户只能靠猜
  const basisTypeTag = (type: string | null | undefined): string => {
    const text = String(type || '').trim().toLowerCase();
    if (text === 'close') return '（收盘确认）';
    if (text === 'trailing') return '（移动止盈）';
    return '';
  };
  const triggerText = triggerSummary(w.trigger);
  const watchUntilText = watchUntilSummary(w.watch_until);
  const stale = staleParts(it);
  let keyFacts: Array<[string, string, string?]>;
  let detailFacts: Array<[string, string, string?]>;
  if (it.state === '观察') {
    keyFacts = [
      ['买入区间', (w.buy_low !== null && w.buy_high !== null) ? (w.buy_low + ' ~ ' + w.buy_high) : '待补录'],
      ['触发条件', triggerText.text, triggerText.missing ? 'watch-fact-warn' : undefined],
      ['有效期', watchUntilText.text, watchUntilText.missing ? 'watch-fact-warn' : undefined],
    ];
    detailFacts = [
      ['理想买点 / 购买仓位数', v(w.ideal_buy) + ' / ' + (typeof w.buy_qty === 'number' && Number.isFinite(w.buy_qty) ? w.buy_qty + ' 股' : '待定')],
      ['失效价', v(w.stop)],
      ['结论目标 / 止损', v(w.target) + ' / ' + v(w.stop)],
      ...(stale.cleanup ? [['日检待清理判定', stale.cleanup + '（只提示，移出与否由你决定）', 'watch-fact-warn'] as [string, string, string?]] : []),
      ...(stale.fields ? [['日检待补录', stale.fields + '（补上后不再提示）', 'watch-fact-warn'] as [string, string, string?]] : []),
      ['失效条件', w.invalidate_if || '—'],
      ['核心逻辑', w.thesis || '—'],
    ];
  } else {
    keyFacts = [
      ['止盈目标 / 卖出', ((p.target !== null && !positionTargetSane(it)) ? `${v(p.target)}（价位异常）` : v(p.target)) + ' · ' + exitQtyLabel(p.target_qty, p.shares) + basisTypeTag(p.target_basis_type) + (hit.target ? ' · 已触发' : ''), hit.target ? 'watch-hit-target' : undefined],
      ['止损价 / 止损量', v(p.stop) + ' · ' + exitQtyLabel(p.stop_qty, p.shares) + basisTypeTag(p.stop_basis_type) + stopLossNote + (hit.stop ? ' · 已触发' : ''), hit.stop ? 'watch-hit-stop' : undefined],
      ['成本 / 股数', v(p.cost) + ' / ' + (p.shares !== null ? p.shares + ' 股' : '—')],
    ];
    detailFacts = [
      ['建仓线 / 理想买点', ((w.buy_low !== null && w.buy_high !== null) ? (w.buy_low + ' ~ ' + w.buy_high) : '待补录') + ' / ' + v(w.ideal_buy)],
      basisFact('止盈依据', p.target_basis),
      basisFact('止损依据', p.stop_basis),
      ['加仓区间', (p.add_low !== null && p.add_high !== null) ? (p.add_low + ' ~ ' + p.add_high) : '待补录'],
      ['减仓线 / 移动止盈', v(p.trim_line) + ' / ' + v(p.trailing_stop)],
      ['失效条件', w.invalidate_if || '—'],
    ];
  }
  // 价位倒挂或存在被拒绝的同步值时给出解释与入口，不静默（v0.53.0）
  const levelWarning = (p.target !== null && !positionTargetSane(it))
    ? `<div class="inline-warning">${icon('alert', 15)}止盈目标 ${v(p.target)} 低于成本或止损价（价位倒挂，多为回踩位被误当止盈目标写入）。距止盈计算与止盈提醒已暂停，请在「编辑规则」里修正目标价。</div>`
    : '';
  // 研究结论 vs 执行规则：左列只读最新结构化结论，右列是真正会触发提醒的执行价；
  // 历史 sync_ignored 在这个块里带时间展示，避免旧拒写看起来像本次（2026-12-02）
  const latestConclusion = sortConclusions(records.filter((record) => record.code === code))[0] || null;
  const compareModel = ruleCompareModel(it, latestConclusion);
  const adoptionTone = compareModel.adoption.status === 'full' ? ' is-good'
    : (compareModel.adoption.status === 'research_only' || compareModel.adoption.status === 'partial') ? ' is-warn' : '';
  const ruleCompare = `<details class="archive-fold rule-compare-fold" data-field="archive-rule-compare-${escapeHtml(code)}">
    <summary class="archive-fold-summary"><span class="archive-fold-title">研究结论 vs 执行规则</span><span class="archive-fold-pill${adoptionTone}">采用状态：${escapeHtml(compareModel.adoption.label)}</span><span class="archive-fold-note">研究是观点，执行是规则 · 核对采用状态与复核提案</span><span class="archive-fold-toggle" aria-hidden="true"></span></summary>
    <div class="archive-fold-body">${renderRuleCompare(it, latestConclusion)}</div>
  </details>`;
  // 分批止盈计划表：价位 × 股数 → 金额与盈亏，顺带暴露「没排完 / 排超了」（2026-11-30）
  const planHtml = plan && plan.tiers.length
    ? '<div class="watch-plan"><div class="watch-plan-head"><span>分批止盈计划</span><small>'
      + (plan.totalAmount !== null ? '合计卖出 ' + plan.totalQty + ' 股 / ' + formatNumber(plan.totalAmount) + ' 元' : '填了价位与股数后自动算金额')
      + (plan.restQty !== null && plan.restQty > 0 ? ' · 未排 ' + plan.restQty + ' 股' : '')
      + (plan.overQty > 0 ? ' · 超排 ' + plan.overQty + ' 股' : '') + '</small></div>'
      + '<div class="table-scroll"><table class="data-table"><thead><tr><th>档位</th><th>价位</th><th>卖出股数</th><th>卖出金额</th><th>相对成本盈亏</th></tr></thead><tbody>'
      + plan.tiers.map((t) => '<tr' + (t.issue ? ' class="plan-issue"' : '') + '><td>第 ' + t.tier + ' 档' + (t.issue ? ' <small>' + escapeHtml(t.issue) + '</small>' : '') + '</td><td>'
        + escapeHtml(v(t.price)) + '</td><td>' + escapeHtml(v(t.qty)) + '</td><td>'
        + (t.amount === null ? '—' : formatNumber(t.amount)) + '</td><td>'
        + (t.pnl === null ? '—' : (t.pnl >= 0 ? '+' : '') + formatNumber(t.pnl)) + '</td></tr>').join('')
      + '</tbody></table></div></div>'
    : '';
  const factsHtml = `<div class="watch-facts">${keyFacts.map(([k, value, cls]) => `<div class="watch-fact${cls ? ' ' + cls : ''}"><small>${escapeHtml(k)}</small><strong>${escapeHtml(value)}</strong></div>`).join('')}</div>`
    + (detailFacts.length ? `<div class="watch-facts-more">${detailFacts.map(([k, value, cls]) => `<div class="watch-fact-row${cls ? ' ' + cls : ''}"><small>${escapeHtml(k)}</small><span>${escapeHtml(value)}</span></div>`).join('')}</div>` : '');
  // 触发说明条：事实卡是高亮「哪一格」，这里给「所以做什么」，省掉再点一次的距离
  const hitBits: string[] = [];
  if (hit.target) hitBits.push('已达止盈 ' + v(p.target) + '，按计划卖出 ' + exitQtyLabel(p.target_qty, p.shares));
  if (hit.stop) hitBits.push('已破止损 ' + v(p.stop) + '，按规则离场 ' + exitQtyLabel(p.stop_qty, p.shares));
  const hitBar = hitBits.length
    ? `<div class="watch-hit-bar ${hit.stop ? 'is-stop' : 'is-target'}">${icon('alert', 15)}<span>现价 ${escapeHtml(v(m.current_price))}：${escapeHtml(hitBits.join('；'))}</span></div>`
    : '';
  const signalHtml = alerts.length
    ? `<div class="watch-signal-block"><div class="watch-subhead"><span>最近信号</span><small>${alerts.length} 条</small></div><div class="watch-alerts">${alerts.map((a) => `<div class="watch-alert ${a.level === 'bad' ? 'watch-sig-bad' : a.level === 'good' ? 'watch-sig-good' : 'watch-sig-info'}${a.kind === 'target' || a.kind === 'stop' ? ' watch-alert-hit' : ''}"><span>${escapeHtml(alertMessageWithQty(a, doc?.items || []))}</span><small>${escapeHtml(formatDateTime(a.ts, true))}</small></div>`).join('')}</div></div>`
    : '<p class="muted compact watch-no-signal">暂无触发信号。每日收盘刷新现价后，落入规则区间会在此提醒。</p>';
  const editForm = state.watchEditOpen ? `<div class="watch-edit">
    <div class="watch-edit-head"><strong>编辑监控规则</strong><small>保存后才会改写提醒与持仓同步</small></div>
    <div class="watch-edit-grid">
      <label class="watch-field"><span>名称</span><input data-field="watch-edit-name" data-watch-field="name" type="text" value="${escapeHtml(it.name)}" /></label>
      <label class="watch-field"><span>信号提醒</span><label class="watch-check"><input data-watch-notify type="checkbox"${m.notify ? ' checked' : ''} /> 启用（关闭后不再比对）</label></label>
    </div>
    <h4>观察期规则（买入区间监控）</h4>
    <div class="watch-edit-grid">
      ${watchField('买入区间下沿', 'buy_low', w.buy_low, '如 51.5')}
      ${watchField('买入区间上沿', 'buy_high', w.buy_high, '如 53.5')}
      ${watchField('结论有效期', 'watch_until', w.watch_until, 'YYYY-MM-DD，留空＝待补')}
      <label class="watch-field"><span>触发类型</span><select data-field="watch-edit-trigger.kind" data-watch-field="trigger.kind">
        <option value=""${!w.trigger?.kind ? ' selected' : ''}>待补</option>
        <option value="zone"${w.trigger?.kind === 'zone' ? ' selected' : ''}>进入回踩买入区</option>
        <option value="pullback_confirm"${w.trigger?.kind === 'pullback_confirm' ? ' selected' : ''}>突破后回到确认区</option>
      </select></label>
      ${watchField('触发区间下沿', 'trigger.low', w.trigger?.low)}
      ${watchField('触发区间上沿', 'trigger.high', w.trigger?.high)}
      ${watchField('突破参考位', 'trigger.reference', w.trigger?.reference, '无可靠值留空，不编造')}
      ${watchField('理想买点', 'ideal_buy', w.ideal_buy)}
      ${watchField('计划买入股数', 'buy_qty', w.buy_qty, '如 500（买入提醒标注购买仓位数）')}
      ${watchField('失效价', 'stop', w.stop, '跌破触发观察失效')}
      <label class="watch-field wide"><span>失效条件</span><input data-field="watch-edit-invalidate_if" data-watch-field="invalidate_if" type="text" value="${escapeHtml(w.invalidate_if)}" /></label>
    </div>
    <h4>持有期规则（建仓后生效）</h4>
    <div class="watch-edit-grid">
      ${watchField('成本', 'pos.cost', p.cost)}
      ${watchField('股数', 'pos.shares', p.shares)}
      ${watchField('目标价（止盈）', 'pos.target', p.target)}
      ${watchSelect('止盈判定口径', 'pos.target_basis_type', p.target_basis_type, [['', '盘中触价（默认）'], ['close', '收盘确认'], ['trailing', '移动止盈']])}
      ${watchField('止盈卖出股数', 'pos.target_qty', p.target_qty, '留空＝吃下其余（无后续档即整仓）')}
      ${watchField('第2档止盈价', 'pos.target_2', p.target_2, '留空＝不分批')}
      ${watchField('第2档股数', 'pos.target_2_qty', p.target_2_qty, '留空＝这一档不排')}
      ${watchField('第3档止盈价', 'pos.target_3', p.target_3)}
      ${watchField('第3档股数', 'pos.target_3_qty', p.target_3_qty, '留空＝这一档不排')}
      ${watchField('止损股数', 'pos.stop_qty', p.stop_qty, '留空＝整仓')}
      ${watchField('止损价', 'pos.stop', p.stop)}
      ${watchSelect('止损判定口径', 'pos.stop_basis_type', p.stop_basis_type, [['', '盘中触价（默认）'], ['close', '收盘确认']])}
      ${watchField('加仓下沿', 'pos.add_low', p.add_low)}
      ${watchField('加仓上沿', 'pos.add_high', p.add_high)}
      ${watchField('减仓线', 'pos.trim_line', p.trim_line)}
      ${watchField('移动止盈', 'pos.trailing_stop', p.trailing_stop)}
    </div>
    <div class="watch-edit-actions">
      <button class="button button-primary" data-action="watch-save" data-code="${escapeHtml(code)}">${state.watchlistSaving ? '保存中…' : '保存监控规则'}</button>
      <button class="button button-secondary" data-action="watch-toggle-edit">取消</button>
    </div></div>` : '';
  const modeRow = `<div class="watch-mode-row">${watchDistSwitch(mode, 'watch-mode-archive')}<span class="field-help">正值＝尚有空间；切换后「监控规则」优先级与距离同步变化，观察标的按买入区间计算</span></div>`;
  const actions = `<div class="watch-head-actions">
    <button class="button button-secondary" data-action="quick-check" data-code="${escapeHtml(code)}">${icon('sparkles', 14)} 个股快检</button>
    <button class="button ${state.watchEditOpen ? 'button-secondary' : 'button-primary'}" data-action="watch-toggle-edit">${state.watchEditOpen ? '收起编辑' : '编辑规则'}</button>
  </div>`;
  return `<section class="panel watch-monitor archive-monitor">
    <div class="watch-head">${head}${actions}</div>
    ${top}${modeRow}${levelWarning}${hitBar}${factsHtml}${planHtml}${signalHtml}${ruleCompare}${editForm}
  </section>`;
}

/** 移动端标的切换器：窄屏时详情在前、浏览列表在后，顶部原生下拉可直接换股 */
function archivePicker(state: AppState, selected: string | null): string {
  if (!state.index) return '';
  const watchByCode = new Map((state.watchlist?.items || []).map((it) => [it.code, it.state]));
  const heldCodes = new Set((state.holdings?.positions || []).map((p) => p.code));
  const rank = (code: string): number => heldCodes.has(code) ? 0 : watchByCode.get(code) === '观察' ? 1 : 2;
  const entries = codeEntries(state.index).slice().sort((a, b) => rank(a.code) - rank(b.code) || b.activity - a.activity || a.code.localeCompare(b.code));
  const known = new Set(entries.map((entry) => entry.code));
  const extra = selected && !known.has(selected)
    ? `<option value="${escapeHtml(selected)}" selected>${escapeHtml(state.holdings?.positions?.find((p) => p.code === selected)?.name || state.watchlist?.items?.find((it) => it.code === selected)?.name || state.index.codes?.[selected]?.name || selected)} · ${escapeHtml(selected)}</option>`
    : '';
  const options = entries.map(({ code, entry }) => {
    const name = entry.name || state.watchlist?.items?.find((it) => it.code === code)?.name || code;
    const tag = heldCodes.has(code) ? '账本持仓' : (watchByCode.get(code) || '索引');
    return `<option value="${escapeHtml(code)}"${code === selected ? ' selected' : ''}>${escapeHtml(name)} · ${escapeHtml(code)} · ${escapeHtml(tag)}</option>`;
  }).join('');
  const placeholder = selected ? '' : '<option value="" selected>选择一个标的…</option>';
  return `<label class="archive-mobile-picker"><span>切换标的</span><select data-archive-picker aria-label="切换标的">${placeholder}${extra}${options}</select></label>`;
}

function archiveDetail(state: AppState): string {
  const code = state.selectedCode;
  const picker = archivePicker(state, code);
  if (!code || !state.index) return `<div class="archive-detail">${picker}<section class="panel archive-placeholder">${emptyState('选择一个标的', '从左侧持仓或标的索引进入，查看完整结论链与相关运行。', 'archive')}</section></div>`;
  const position = state.holdings?.positions?.find((item) => item.code === code);
  const watchItem = state.watchlist?.items?.find((item) => item.code === code);
  const displayName = position?.name || state.index.codes?.[code]?.name || code;
  const stateLabel = watchItem?.state || (position ? '持有' : '未建档');
  // 防御性过滤：接口串码或上一标的异步残留均不得混入当前档案
  const sourceRecords = state.archiveRecords.length || state.archiveLoading || state.archiveError ? state.archiveRecords : recordsForCode(state.index, code);
  const records = sortConclusions(sourceRecords.filter((record) => record.code === code));
  const latest = records[0];
  const runs = runsForCode(state.index, code);
  // 每次运行都带「个股知识库」入口：气泡带 data-code，固定进当前这只票的知识库
  // （多标的报告也不会被带到别只）；行本身仍点开报告全文
  const runRows = runs.slice(0, 12).map((run) => {
    const reportPath = reportForRun(state.index, run)?.path || '';
    const askButton = reportPath
      ? `<button class="icon-button small" data-action="ask-report" data-path="${escapeHtml(reportPath)}" data-code="${escapeHtml(code)}" title="查看这只标的的个股知识库" aria-label="查看这只标的的个股知识库">${icon('chat', 15)}</button>`
      : '<span class="muted" title="该次运行没有归档报告">—</span>';
    return `<tr data-action="open-run" data-id="${escapeHtml(run.id)}" tabindex="0" class="clickable-row"><td class="table-date">${formatDateTime(run.ts_local || run.created_at, true)}</td><td><span class="mode-tag">${escapeHtml(run.mode || '—')}</span></td><td>${escapeHtml(truncate(run.question || '—', 42))}</td><td>${formatDuration(run.elapsed_ms)}</td><td>${runStatusBadge(run)}</td><td class="table-action"><span class="row-actions">${askButton}<button class="icon-button small" data-action="open-run" data-id="${escapeHtml(run.id)}" title="打开报告全文" aria-label="打开报告全文">${icon('external', 14)}</button></span></td></tr>`;
  }).join('');
  const latestReport = latestReportForCode(state.index, code);
  const reviews = (state.stopReviews?.items || []).filter((item) => item.code === code);
  const stopReviewBlock = renderStopReviewBlock(state.stopReviews?.items || [], code, {
    signature: state.decisions?.items?.find((item) => item.code === code)?.signature || '',
    draft: state.stopReviewDrafts[code],
    saving: state.stopReviewSaving && state.selectedCode === code,
    error: state.stopReviewError,
    notice: state.stopReviewNotice,
  });
  const heroStrip = `<div class="symbol-strip">
    ${latest ? `<div class="symbol-verdict"><span class="symbol-verdict-label">最新结论</span>${stanceBadge(latest.stance, latest.stance_raw)}<time>${formatDateTime(latest.asof || latest.ts, true)}</time></div><div class="symbol-levels"><div class="symbol-level"><span>结论目标</span><b>${escapeHtml(latest.target ?? '—')}</b></div><div class="symbol-level"><span>结论止损</span><b>${escapeHtml(latest.stop ?? '—')}</b></div></div>` : '<div class="symbol-verdict is-empty"><span class="symbol-verdict-label">最新结论</span><span>暂无结构化结论</span></div>'}
    <div class="symbol-counts"><span><b>${records.length}</b>条结论</span><span><b>${runs.length}</b>次相关运行</span></div>
  </div>`;
  return `<div class="archive-detail">${picker}
    <section class="panel symbol-summary">
      <div class="symbol-head">
        <div class="symbol-identity">
          <div class="symbol-title-row"><h2 class="symbol-code">${escapeHtml(displayName)}</h2><span class="symbol-ticker">${escapeHtml(code)}</span>${stanceBadge(stateLabel)}</div>
          <p class="symbol-sub">${position ? `${escapeHtml(displayName)} · ${position.shares !== undefined ? `持仓 ${formatNumber(position.shares)} 股` : '在持仓账本中'} · 成本 ${escapeHtml(position.cost ?? '—')}` : '当前不在实时持仓账本中'}</p>
        </div>
        <div class="symbol-actions"><button class="button button-secondary" data-action="ask-latest-report" data-code="${escapeHtml(code)}" ${latestReport ? '' : 'disabled title="该标的还没有归档报告"'}>${icon('chat', 15)}个股知识库</button><button class="button button-secondary" data-action="compare-add" data-code="${escapeHtml(code)}" title="把这只票填进「个股知识库 → 对比」的空槽，再选一只即可同口径对比">${icon('layers', 15)}加入对比</button></div>
      </div>
      ${heroStrip}
    </section>
    ${state.archiveNotice ? `<div class="inline-warning archive-notice">${icon('alert', 15)}${escapeHtml(state.archiveNotice)}</div>` : ''}
    <div class="archive-workspace">
      ${monitorPanel(state, code, records)}
      <div class="archive-fund-slot">${renderFundamentalsCard(state)}</div>
      <details class="panel archive-fold-panel stop-review-fold" data-field="archive-stop-review-${escapeHtml(code)}">
        <summary class="archive-fold-summary"><span class="archive-fold-title">止损人工复核</span><span class="archive-fold-pill">${reviews.length ? `${reviews.length} 条记录` : '暂无记录'}</span><span class="archive-fold-note">不按机械止损时留痕 · 只记录理由与失效条件，不改档案止损价</span><span class="archive-fold-toggle" aria-hidden="true"></span></summary>
        <div class="archive-fold-body">${stopReviewBlock}</div>
      </details>
      <section class="panel timeline-panel">${sectionHeading('结论链时间线', '最新判断展开 · 更早结论点击展开查看')}${state.archiveLoading ? loadingBlock('正在读取结构化结论链') : state.archiveError && !records.length ? errorState('结论链读取失败', state.archiveError) : conclusionTimeline(records, code)}</section>
      <section class="panel archive-runs-panel">
        <details class="archive-runs-fold" data-field="archive-runs-${escapeHtml(code)}">
          <summary class="archive-runs-summary"><span class="archive-runs-summary-main"><strong>相关运行</strong><small>该标的出现于以下研究任务 · 展开查看报告与知识库入口</small></span><span class="archive-runs-summary-meta">${runs.length ? `${runs.length} 次 · 最近 ${formatDateTime(runs[0].ts_local || runs[0].created_at, true)}` : '暂无'}</span><span class="archive-fold-toggle" aria-hidden="true"></span></summary>
          <div class="archive-runs-body">${runs.length ? `<p class="table-scroll-hint archive-table-hint">左右滑动查看全部列</p><div class="table-scroll"><table class="data-table"><thead><tr><th>时间</th><th>模式</th><th>问题</th><th>耗时</th><th>状态</th><th></th></tr></thead><tbody>${runRows}</tbody></table></div>${runs.length > 12 ? '<p class="list-limit">仅显示最近 12 次运行</p>' : ''}` : emptyState('没有相关运行', '该标的尚未关联到历史研究任务。', 'runs')}</div>
        </details>
      </section>
    </div>
  </div>`;
}

export function renderArchive(state: AppState): string {
  if (state.indexLoading && !state.index) return skeletonPage();
  if (!state.index) return pageHeader('标的档案', '持仓、结论与运行记录的统一视图。', notifyToggle()) + errorState('暂时无法读取标的索引', state.indexError || '索引接口尚未就绪。');
  const entries = codeEntries(state.index, state.archiveQuery);
  const visible = entries.slice(0, 80);
  const alerts = activeAlerts(state);
  // 档案页顶部只保留通知开关；「刷新基本面」按钮留在基本面卡片内
  return `<div class="archive-page">${pageHeader('标的档案', '沿时间追溯每一次判断，实时持仓与历史研究不再脱节。', notifyToggle())}<div class="archive-layout"><aside class="panel archive-browser">
    <div class="search-field">${icon('search', 16)}<input data-field="archive-query" value="${escapeHtml(state.archiveQuery)}" placeholder="搜索代码或名称" aria-label="过滤标的" /></div>
    ${holdingPanel(state)}
    ${watchPanel(state)}
    <section class="archive-codes"><div class="archive-section-title"><h3>${icon('archive', 16)}标的索引</h3><span>${entries.length} 个</span></div>
      <div class="code-list">${visible.map(({ code, entry }) => {
        const alert = alertForCode(alerts, code);
        return `<button class="code-list-item ${state.selectedCode === code ? 'selected' : ''} ${alert ? 'alert-hl ' + alertTone(alert) : ''}" data-action="select-code" data-code="${escapeHtml(code)}"><span><strong>${escapeHtml(entry.name || code)}</strong><small>${escapeHtml(code)}</small>${alertBadge(alert, state.watchlist?.items || [])}</span><span class="code-counts">${entry.records?.length || 0} 结论<small>${entry.runs?.length || 0} 运行</small></span></button>`;
      }).join('') || emptyState('没有匹配标的', '试试输入完整代码或缩短关键词。', 'search')}</div>
      ${entries.length > visible.length ? `<p class="list-limit">仅显示前 80 个，请继续输入以缩小范围</p>` : ''}
    </section>
  </aside>${archiveDetail(state)}</div></div>`;
}
