// 跟踪复盘（v1.0.0）：判断质量页的主视图
// 选股结果（买了的、没买的）→ 后续走势 → 止损/止盈推演 → 我的实盘 → 下次参考计划，一条链看完。
import { errorState, loadingBlock, pageHeader, sectionHeading, stanceBadge } from './components';
import { escapeHtml, truncate } from './format';
import { icon } from './icons';
import type { AppState } from './state';
import type { TrackOutcome, TrackPlan, TrackPoolItem, TrackRuleAgg, TrackSell } from './types';

const DASH = '—';
const pct = (v: number | null | undefined, digits = 2): string =>
  (typeof v === 'number' && Number.isFinite(v) ? `${v > 0 ? '+' : ''}${v.toFixed(digits)}%` : DASH);
const num = (v: number | null | undefined, digits = 3): string =>
  (typeof v === 'number' && Number.isFinite(v) ? String(Number(v.toFixed(digits))) : DASH);
const money = (v: number | null | undefined): string =>
  (typeof v === 'number' && Number.isFinite(v) ? (v > 0 ? '+' : '') + v.toLocaleString('zh-CN', { maximumFractionDigits: 2 }) : DASH);
const tone = (v: number | null | undefined): string => (typeof v === 'number' && Number.isFinite(v) ? (v > 0 ? 'value-up' : v < 0 ? 'value-down' : '') : '');

const HIT_LABEL: Record<string, string> = {
  stop: '先触止损', target: '先到止盈', sameDay: '同日双触', neither: '20 日内均未触及',
};

function statusClass(status: string): string {
  if (status === '持有中') return 'is-held';
  if (status === '观察中') return 'is-watch';
  if (status === '已卖出') return 'is-sold';
  if (status === '已过期') return 'is-stale';
  return 'is-missing';
}

export function renderQualityTabs(state: AppState): string {
  const active = state.qualityTab === 'stats' ? 'stats' : 'tracking';
  const tab = (key: 'tracking' | 'stats', label: string, hint: string): string =>
    `<button type="button" role="tab" id="quality-tab-${key}" class="quality-tab${active === key ? ' active' : ''}" aria-selected="${active === key}" aria-controls="quality-panel-${key}" tabindex="${active === key ? 0 : -1}" data-action="quality-tab" data-tab="${key}"><strong>${label}</strong><span>${hint}</span></button>`;
  return `<div class="quality-tabs" role="tablist" aria-label="判断质量视图">
    ${tab('tracking', '跟踪复盘', '选股结果跟踪 · 止损止盈复盘 · 实盘对照 · 下次计划')}
    ${tab('stats', '命中统计', '回测命中率 · 执行验证 · 采集审计')}
  </div>`;
}

function poolItemHtml(it: TrackPoolItem): string {
  const p = it.price;
  const l = it.latest;
  const bits: string[] = [];
  if (l) {
    bits.push(`<span class="tr-chip">最新：${stanceBadge(l.stance)}<small>${escapeHtml(l.date)} · ${escapeHtml(l.stage || DASH)}</small></span>`);
    if (l.stop !== null || l.target !== null) bits.push(`<span class="tr-chip">止损 <b>${num(l.stop)}</b> · 止盈 <b>${num(l.target)}</b></span>`);
    if (l.buyLow !== null || l.buyHigh !== null) bits.push(`<span class="tr-chip">买区 <b>${num(l.buyLow)}–${num(l.buyHigh)}</b></span>`);
    if (l.confidence !== null) bits.push(`<span class="tr-chip">置信度 <b>${num(l.confidence, 2)}</b></span>`);
  }
  const path = it.path;
  let pathHtml = '';
  if (!path) pathHtml = `<p class="tr-note">后续走势：暂无行情（缺日线缓存）。</p>`;
  else if (path.pending) pathHtml = `<p class="tr-note">后续走势：${escapeHtml(path.note || '待结论日后首个交易日收盘确定基准')}。</p>`;
  else if (path.notTriggered) pathHtml = `<p class="tr-note">${escapeHtml(path.note || '观察类结论：其后 20 个交易日内未触及买区')}；基准日 ${escapeHtml(path.baseDate || DASH)} 收盘 ${num(path.baseClose)}。</p>`;
  else {
    const hit = path.firstHit ? (HIT_LABEL[path.firstHit] || path.firstHit) : DASH;
    const p2: string[] = [];
    p2.push(`<span class="tr-chip">入场：${path.entryKind === 'buyZone' ? '触及买区' : '基准日收盘'} <b>${num(path.entryPrice)}</b><small>${escapeHtml(path.entryDate || DASH)}</small></span>`);
    p2.push(`<span class="tr-chip">5 / 10 / 20 日收益：<b class="${tone(path.ret5Pct)}">${pct(path.ret5Pct)}</b> / <b class="${tone(path.ret10Pct)}">${pct(path.ret10Pct)}</b> / <b class="${tone(path.ret20Pct)}">${pct(path.ret20Pct)}</b></span>`);
    p2.push(`<span class="tr-chip">最大浮盈 <b class="value-up">${pct(path.mfePct)}</b> · 最大浮亏 <b class="value-down">${pct(path.maePct)}</b></span>`);
    if (path.levels) {
      p2.push(`<span class="tr-chip">${escapeHtml(hit)}${path.daysToFirst !== null && path.daysToFirst !== undefined ? `（${path.daysToFirst} 个交易日）` : ''}</span>`);
      if (path.whipsaw === true) p2.push(`<span class="tr-chip is-warn">止损后收盘重回买价（被洗出）</span>`);
      if (typeof path.sellEarlyPct === 'number') p2.push(`<span class="tr-chip is-warn">止盈后最高续涨 ${pct(path.sellEarlyPct)}</span>`);
    }
    if (path.mature === false) p2.push(`<span class="tr-chip">观察期不足 20 个交易日</span>`);
    pathHtml = `<div class="tr-chips">${p2.join('')}</div>`;
  }
  const priceStats = p
    ? `<div class="tr-chips">
        <span class="tr-chip">现价 <b>${num(p.last)}</b><small>${escapeHtml(p.lastDate || DASH)}${p.lastTime ? ' ' + escapeHtml(p.lastTime) : ''}${p.priceSource === '实时行情' ? ' · 实时' : p.priceSource === '日线收盘' ? ' · 收盘' : ''}</small></span>
        <span class="tr-chip">入选以来 <b class="${tone(p.retSinceFirstPct)}">${pct(p.retSinceFirstPct)}</b><small>自 ${escapeHtml(p.sinceFirstDate || DASH)}</small></span>
        <span class="tr-chip">区间最高 <b class="value-up">${pct(p.maxHighPct)}</b> · 最低 <b class="value-down">${pct(p.minLowPct)}</b></span>
        <span class="tr-chip">同期上证 <b class="${tone(p.indexRetPct)}">${pct(p.indexRetPct)}</b></span>
      </div>`
    : '';
  const timeline = it.timeline.length
    ? `<div class="table-scroll" tabindex="0" role="region" aria-label="${escapeHtml(it.code)} 结论时间线"><table class="data-table tr-timeline-table">
        <thead><tr><th>日期</th><th>角色</th><th>立场</th><th>关键价位</th><th>建议</th><th>之后 5 日</th><th>之后 20 日</th><th>结果</th></tr></thead>
        <tbody>${it.timeline.slice().reverse().map((t) => {
          const levels = [t.stop !== null ? `止损 ${num(t.stop)}` : '', t.target !== null ? `止盈 ${num(t.target)}` : '', (t.buyLow !== null || t.buyHigh !== null) ? `买区 ${num(t.buyLow)}–${num(t.buyHigh)}` : ''].filter(Boolean).join(' · ') || DASH;
          const outcome = t.status === 'notTriggered' ? '买区未触发' : t.status === 'pendingBase' ? '待基准日' : t.status === 'noData' ? '缺行情' : t.firstHit ? (HIT_LABEL[t.firstHit] || t.firstHit) : DASH;
          return `<tr><td class="table-date">${escapeHtml(t.date)}</td><td>${escapeHtml(t.stage || DASH)}</td><td>${stanceBadge(t.stance)}</td><td>${escapeHtml(levels)}</td><td class="question-cell">${escapeHtml(t.actionNote || t.thesis || DASH)}</td><td class="numeric ${tone(t.ret5Pct)}">${pct(t.ret5Pct)}</td><td class="numeric ${tone(t.ret20Pct)}">${pct(t.ret20Pct)}</td><td>${escapeHtml(outcome)}</td></tr>`;
        }).join('')}</tbody>
      </table></div>`
    : '';
  const body = it.coverage === 'uncovered'
    ? `<p class="tr-note">结论库无此标的记录，仅展示持仓账本信息，暂无止盈止损建议可对照。</p>`
    : `<div class="tr-stock-facts">
        <p class="tr-note">首次入选 ${escapeHtml(it.firstDate || DASH)} · 最近结论 ${escapeHtml(it.latestDate || DASH)}${l ? `（${escapeHtml(l.stage || DASH)}）` : ''} · 共 ${it.signalCount} 条结论</p>
        <div class="tr-chips">${bits.join('')}</div>
        ${l ? `<p class="tr-latest"><strong>最新建议：</strong>${escapeHtml(l.actionNote || l.thesis || DASH)}</p>${l.thesis && l.actionNote ? `<p class="tr-note">${escapeHtml(l.thesis)}</p>` : ''}${l.invalidateIf ? `<p class="tr-note">失效条件：${escapeHtml(l.invalidateIf)}</p>` : ''}` : ''}
        ${priceStats}
        ${pathHtml}
      </div>
      ${timeline ? `<h4 class="tr-subhead">结论时间线（最近 ${it.timeline.length} 条）</h4>${timeline}` : ''}`;
  return `<details class="panel tr-stock ${statusClass(it.status)}" data-field="tracking-stock-${escapeHtml(it.code)}">
    <summary class="tr-stock-sum">
      <span class="tr-stock-id"><strong>${escapeHtml(it.code)}</strong><span>${escapeHtml(it.name)}</span><em class="tr-status ${statusClass(it.status)}">${escapeHtml(it.status)}</em>${it.bought ? '<em class="tr-tag">买过</em>' : ''}</span>
      <span class="tr-stock-mid">${l ? `${stanceBadge(l.stance)}<span>${escapeHtml(truncate(l.actionNote || l.thesis || DASH, 46))}</span>` : '<span class="muted">AI 未覆盖</span>'}</span>
      <span class="tr-stock-num"><strong class="${tone(p?.retSinceFirstPct)}">${pct(p?.retSinceFirstPct)}</strong><small>入选以来 · 现价 ${num(p?.last)}</small></span>
    </summary>
    <div class="tr-stock-body">${body}</div>
  </details>`;
}

function poolSection(state: AppState, tr: NonNullable<AppState['tracking']>): string {
  const filter = state.trackingFilter || 'all';
  const items = tr.pool.items.filter((it) => {
    if (filter === 'bought') return it.bought;
    if (filter === 'unbought') return !it.bought;
    if (filter === 'watching') return it.status === '持有中' || it.status === '观察中';
    if (filter === 'exited') return it.sold || it.status === '已卖出' || it.status === '已过期';
    return true;
  });
  const counts: Record<string, number> = {
    all: tr.pool.total, bought: tr.pool.boughtCount, unbought: tr.pool.total - tr.pool.boughtCount,
    watching: tr.pool.holdingCount + tr.pool.watchingCount, exited: tr.pool.soldCount + tr.pool.staleCount,
  };
  const labels: Array<[string, string]> = [['all', '全部'], ['bought', '买过'], ['unbought', '未买'], ['watching', '跟踪中'], ['exited', '已退出']];
  const tabs = labels.map(([k, label]) => `<button type="button" class="tr-filter${filter === k ? ' active' : ''}" aria-pressed="${filter === k}" data-action="tracking-filter" data-filter="${k}">${label}<span>${counts[k] ?? 0}</span></button>`).join('');
  const stats: Array<[string, number]> = [['全部', tr.pool.total], ['买过', tr.pool.boughtCount], ['持有中', tr.pool.holdingCount], ['观察中', tr.pool.watchingCount], ['已卖出', tr.pool.soldCount], ['已过期', tr.pool.staleCount]];
  if (tr.pool.noDataCount) stats.push(['缺行情', tr.pool.noDataCount]);
  const statsHtml = stats.map(([label, n]) => `<span class="tr-stat"><b>${n}</b><small>${label}</small></span>`).join('');
  return `<section class="panel tr-section tr-pool-section">
    <details class="tr-pool-fold" data-field="tracking-pool">
      <summary class="tr-pool-sum">
        <div class="tr-pool-top">
          <div class="tr-pool-heading">
            <span class="tr-pool-icon">${icon('layers', 17)}</span>
            <div><h2>跟踪池</h2><p>选股与分析覆盖的标的，持续跟踪建议与后续走势。</p></div>
          </div>
          <span class="tr-pool-toggle"><span class="tr-pool-when-closed">展开名单（${tr.pool.total}）</span><span class="tr-pool-when-open">收起名单</span>${icon('chevron', 14)}</span>
        </div>
        <div class="tr-pool-stats" aria-label="跟踪池概览">${statsHtml}</div>
      </summary>
      <div class="tr-pool-body" id="tr-pool-body">
        <div class="tr-filters" role="group" aria-label="跟踪池筛选">${tabs}</div>
        <div class="tr-pool">${items.length ? items.map(poolItemHtml).join('') : '<p class="tr-note">暂无符合筛选条件的标的。</p>'}</div>
      </div>
    </details>
  </section>`;
}

function outcomeKpi(label: string, value: string, hint: string, cls = ''): string {
  return `<div class="tr-kpi ${cls}"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong><small>${escapeHtml(hint)}</small></div>`;
}

function outcomeRows(o: TrackOutcome, name: string): string {
  return `<tr><td><strong>${escapeHtml(name)}</strong>${o.thin ? ' <em class="tr-thin">仅记录</em>' : ''}</td><td class="numeric">${o.n}</td><td class="numeric">${o.firstStop}</td><td class="numeric">${o.firstTarget}</td><td class="numeric">${o.sameDay}</td><td class="numeric">${o.neither}</td><td class="numeric">${o.firstStop ? `${o.whipsaw}/${o.firstStop}（${o.whipsawRate ?? DASH}%）` : DASH}</td><td class="numeric">${pct(o.sellEarlyAvg)}</td><td class="numeric ${tone(o.avgRet20)}">${pct(o.avgRet20)}</td></tr>`;
}

function ruleRow(r: { label: string } & { overall: TrackRuleAgg }): string {
  const o = r.overall;
  return `<tr><td>${escapeHtml(r.label)}</td><td class="numeric">${o.n}</td><td class="numeric ${tone(o.avgReturn)}">${pct(o.avgReturn)}</td><td class="numeric">${o.winRate === null ? DASH : `${o.winRate}%`}</td><td class="numeric">${o.stopRate === null ? DASH : `${o.stopRate}%`}</td><td class="numeric">${o.earlyN ? `${o.whipCount}/${o.earlyN}（${o.whipRate ?? DASH}%）` : DASH}</td><td class="numeric">${o.furtherUpsideAvg === null ? DASH : pct(o.furtherUpsideAvg)}</td></tr>`;
}

function exitSection(state: AppState, tr: NonNullable<AppState['tracking']>): string {
  const ex = tr.exitReview;
  const o = ex.outcome;
  const byRegime = ex.byRegime.map((x) => outcomeRows(x, x.regime)).join('');
  const byWidth = ex.byStopWidth.map((x) => `<tr><td>${escapeHtml(x.label)}</td><td class="numeric">${x.n}</td><td class="numeric">${x.firstStop}</td><td class="numeric">${x.firstTarget}</td><td class="numeric">${x.whipsawRate === null ? DASH : `${x.whipsawRate}%`}</td><td class="numeric ${tone(x.avgRet20)}">${pct(x.avgRet20)}</td></tr>`).join('');
  const rules = ex.rules.map(ruleRow).join('');
  return `<section class="panel tr-section" id="tr-exit">
    <div class="tr-section-head">
      <div>${sectionHeading('退出复盘', '按后续真实走势复核带止损/止盈的信号：触发顺序、洗出与续涨情况，并对比不同退出方式。')}</div>
      <button type="button" class="button button-secondary" data-action="save-review-note" ${state.trackingSaving ? 'disabled' : ''}>${icon('sparkles', 15)}${state.trackingSaving ? '保存中…' : '保存复盘至悟道'}</button>
    </div>
    <div class="tr-kpis">
      ${outcomeKpi('已到期多头信号', String(ex.evaluated), `含止损止盈 ${ex.levelEvaluated} 条 · 不含冻结样本`)}
      ${outcomeKpi('先触止损', String(o.firstStop), `占样本 ${o.n ? Math.round((o.firstStop / o.n) * 100) + '%' : DASH}`)}
      ${outcomeKpi('先到止盈', String(o.firstTarget), `占样本 ${o.n ? Math.round((o.firstTarget / o.n) * 100) + '%' : DASH}`)}
      ${outcomeKpi('止损后收回', o.firstStop ? `${o.whipsaw}/${o.firstStop}` : DASH, '止损后 20 日内收盘重回买价或触及目标价')}
      ${outcomeKpi('止盈后续涨均值', pct(o.sellEarlyAvg), `${o.sellEarlyN} 条止盈样本 · 最大 ${pct(o.sellEarlyMax)}`)}
      ${outcomeKpi('平均最大浮盈 / 浮亏', `${pct(o.avgMfe)} / ${pct(o.avgMae)}`, `20 日平均收益 ${pct(o.avgRet20)}`)}
    </div>
    ${o.thin || o.n < 30 ? `<p class="tr-callout">${icon('alert', 14)} 带止损止盈的到期样本 ${o.n} 条，${o.thin ? '不足 30 条，仅作记录，不构成规律。' : '刚过 30 条门槛，仍需更多样本验证。'}</p>` : ''}
    <ul class="tr-evidence">${ex.evidence.map((e) => `<li>${escapeHtml(e)}</li>`).join('')}</ul>
    <h3 class="tr-subhead">止损 / 止盈触发顺序 · 按市况分组</h3>
    <div class="table-scroll" tabindex="0" role="region" aria-label="按市况分组的止损止盈结果">
      <table class="data-table tr-table"><thead><tr><th>当时市况</th><th class="numeric">样本</th><th class="numeric">先触止损</th><th class="numeric">先到止盈</th><th class="numeric">同日双触</th><th class="numeric">均未触及</th><th class="numeric">止损后重回买价</th><th class="numeric">止盈后续涨均值</th><th class="numeric">20 日平均收益</th></tr></thead><tbody>${byRegime}</tbody></table>
    </div>
    <p class="tr-scroll-hint">左右滑动查看完整表格</p>
    <h3 class="tr-subhead">退出方式对比 · 同批信号</h3>
    <p class="tr-note">入场点相同，仅调整离场规则；未计手续费与滑点，胜率为单笔收益 &gt; 0 的占比。</p>
    <div class="table-scroll" tabindex="0" role="region" aria-label="不同退出方式推演">
      <table class="data-table tr-table"><thead><tr><th>退出方式</th><th class="numeric">样本</th><th class="numeric">平均收益</th><th class="numeric">胜率</th><th class="numeric">止损/均线离场率</th><th class="numeric">离场后重回买价</th><th class="numeric">止盈后续涨均值</th></tr></thead><tbody>${rules || '<tr><td colspan="7" class="muted">样本不足，暂无规则推演。</td></tr>'}</tbody></table>
    </div>
    <p class="tr-scroll-hint">左右滑动查看完整表格</p>
    ${byWidth ? `<details class="quality-fold tr-fold" data-field="tracking-stop-width"><summary><span class="quality-fold-title"><strong>按止损宽度分组</strong><span>按止损距买价分档观察</span></span></summary><div class="quality-fold-body"><div class="table-scroll" tabindex="0" role="region" aria-label="按止损宽度分组"><table class="data-table tr-table"><thead><tr><th>止损距买价</th><th class="numeric">样本</th><th class="numeric">先触止损</th><th class="numeric">先到止盈</th><th class="numeric">止损后收回占比</th><th class="numeric">20 日平均收益</th></tr></thead><tbody>${byWidth}</tbody></table></div></details>` : ''}
  </section>`;
}

function sellRow(s: TrackSell): string {
  return `<tr>
    <td class="table-date">${escapeHtml(s.date)}</td>
    <td><strong>${escapeHtml(s.name)}</strong><br><small class="muted">${escapeHtml(s.code)}</small></td>
    <td class="numeric">${s.shares ?? DASH}</td>
    <td class="numeric">${num(s.price)}</td>
    <td>${s.estimated ? '<em class="tr-tag is-warn">按现价估算</em>' : '<em class="tr-tag is-ok">成交价录入</em>'}</td>
    <td class="numeric ${tone(s.realized)}">${money(s.realized)}${s.realizedPct !== null ? `（${pct(s.realizedPct)}）` : ''}</td>
    <td>${s.aiStance ? `${stanceBadge(s.aiStance)} <small class="muted">${escapeHtml(s.aiDate || '')}</small>` : '<span class="muted">当时无结论</span>'}</td>
    <td class="numeric ${tone(s.afterPct)}">${s.afterAvailable ? pct(s.afterPct) : '<span class="muted">无后续行情</span>'}</td>
  </tr>`;
}

function realSection(tr: NonNullable<AppState['tracking']>): string {
  const r = tr.real;
  const positions = r.positions.length ? r.positions.map((p) => {
    const flags = p.flags.map((f) => `<li class="tr-flag is-${f.tone}">${escapeHtml(f.text)}</li>`).join('');
    return `<article class="tr-pos">
      <div class="tr-pos-head"><strong>${escapeHtml(p.name)}</strong><span class="muted">${escapeHtml(p.code)}</span><span class="tr-pos-pnl ${tone(p.pnlPct)}">${pct(p.pnlPct)}</span></div>
      <div class="tr-chips">
        <span class="tr-chip">${p.shares ?? DASH} 股 · 成本 <b>${num(p.cost)}</b><small>账本快照</small></span>
        <span class="tr-chip">现价 <b>${num(p.price)}</b><small>${escapeHtml(p.priceSource)}</small></span>
        <span class="tr-chip">市值 <b>${p.marketValue !== null ? p.marketValue.toLocaleString('zh-CN', { maximumFractionDigits: 0 }) : DASH}</b> · 权重 <b>${p.weightPct === null ? DASH : p.weightPct + '%'}</b></span>
        <span class="tr-chip">我的止损 <b>${num(p.stop)}</b>${p.stopSource ? `<small>${escapeHtml(p.stopSource)}</small>` : ''} · 止盈 <b>${num(p.target)}</b>${p.targetSource ? `<small>${escapeHtml(p.targetSource)}</small>` : ''}</span>
        <span class="tr-chip">AI 止损 <b>${num(p.aiStop)}</b> · 止盈 <b>${num(p.aiTarget)}</b><small>${p.aiDate ? escapeHtml(p.aiDate + ' ' + (p.aiStage || '')) : '未覆盖'}</small></span>
      </div>
      ${p.aiStance ? `<p class="tr-note">AI 最新：${stanceBadge(p.aiStance)} ${escapeHtml(p.aiAction || '')}</p>` : ''}
      <ul class="tr-flags">${flags}</ul>
    </article>`;
  }).join('') : '<p class="tr-note">账本暂无持仓。</p>';
  const sells = r.sells.length ? `<div class="table-scroll" tabindex="0" role="region" aria-label="账本卖出复盘"><table class="data-table tr-table"><thead><tr><th>日期</th><th>标的</th><th class="numeric">股数</th><th class="numeric">价格</th><th>价格口径</th><th class="numeric">估算已实现</th><th>卖出时 AI 结论</th><th class="numeric">卖出后涨跌</th></tr></thead><tbody>${r.sells.slice().reverse().map(sellRow).join('')}</tbody></table></div><p class="tr-scroll-hint">左右滑动查看完整表格</p>` : '<p class="tr-note">暂无卖出记录。</p>';
  const removals = r.removals.length ? `<details class="quality-fold tr-fold" data-field="tracking-removals"><summary><span class="quality-fold-title"><strong>全部移除记录（${r.removals.length} 次）</strong><span>含截图确认移除（无成交价）；退出后走势按该日后行情计算</span></span></summary><div class="quality-fold-body"><div class="table-scroll" tabindex="0" role="region" aria-label="账本移除记录"><table class="data-table tr-table"><thead><tr><th>日期</th><th>标的</th><th>动作</th><th class="numeric">参考价</th><th class="numeric">退出后至今</th></tr></thead><tbody>${r.removals.slice().reverse().map((x) => `<tr><td class="table-date">${escapeHtml(x.date)}</td><td>${escapeHtml(x.name)}<br><small class="muted">${escapeHtml(x.code)}</small></td><td>${x.hasSettlement ? '账本结算卖出' : (x.action === 'confirm' ? '截图/导入确认移除' : '档案同步移除')}</td><td class="numeric">${num(x.price)}</td><td class="numeric ${tone(x.afterPct)}">${x.afterAvailable ? pct(x.afterPct) : '<span class="muted">无后续行情</span>'}</td></tr>`).join('')}</tbody></table></div></div></details>` : '';
  return `<section class="panel tr-section" id="tr-real">
    ${sectionHeading('我的实盘', '持仓成本、止盈止损、AI 建议与实际卖出对照。')}
    <div class="tr-positions">${positions}</div>
    ${r.totals.sellCount ? `<p class="tr-note">账本卖出 ${r.totals.sellCount} 笔：${r.totals.estimatedCount} 笔<strong>按登记时现价估算</strong>，${r.totals.userPriceCount} 笔按成交价录入；估算已实现收益合计 <strong class="${tone(r.totals.realizedEstimated)}">${money(r.totals.realizedEstimated)} 元</strong>，非券商对账单口径。</p>` : ''}
    ${r.caveats.length ? `<p class="tr-callout">${icon('alert', 14)} ${escapeHtml(r.caveats[0])}</p>` : ''}
    <h3 class="tr-subhead">账本卖出复盘</h3>
    ${sells}
    ${removals}
  </section>`;
}

function planCard(p: TrackPlan): string {
  return `<article class="tr-plan">
    <div class="tr-plan-head"><span><strong>${escapeHtml(p.name)}</strong> <small class="muted">${escapeHtml(p.code)}</small></span><span class="tr-status ${statusClass(p.status)}">${escapeHtml(p.status)}</span>${stanceBadge(p.stance)}</div>
    <div class="tr-chips">
      <span class="tr-chip">参考止损 <b>${num(p.stop)}</b> · 参考止盈 <b>${num(p.target)}</b>${(p.buyLow !== null || p.buyHigh !== null) ? ` · 买区 <b>${num(p.buyLow)}–${num(p.buyHigh)}</b>` : ''}</span>
      <span class="tr-chip">观察期 <b>${p.horizonDays}</b> 个交易日</span>
      <span class="tr-chip ${p.thin ? 'is-warn' : ''}">历史样本 <b>${p.sampleN}</b> 条${p.thin ? ' · 样本不足，仅作参考' : ''}</span>
    </div>
    <p class="tr-note">${escapeHtml(p.basis)}</p>
    ${p.invalidateIf ? `<p class="tr-note">失效条件：${escapeHtml(p.invalidateIf)}</p>` : ''}
  </article>`;
}

function plansSection(tr: NonNullable<AppState['tracking']>): string {
  const held = tr.plans.filter((p) => p.status === '持有中');
  const watching = tr.plans.filter((p) => p.status !== '持有中');
  const head = watching.slice(0, 10);
  const rest = watching.slice(10);
  return `<section class="panel tr-section" id="tr-plans">
    ${sectionHeading('下次参考计划', '跟踪中标的沿用最新结论的止盈止损位与当前市况下的历史样本；仅供参考，不构成买卖指令。')}
    ${held.length ? `<h3 class="tr-subhead">持有中（${held.length}）</h3><div class="tr-plans">${held.map(planCard).join('')}</div>` : ''}
    ${head.length ? `<h3 class="tr-subhead">观察中（${watching.length}）</h3><div class="tr-plans">${head.map(planCard).join('')}</div>` : ''}
    ${rest.length ? `<details class="quality-fold tr-fold" data-field="tracking-plans-more"><summary><span class="quality-fold-title"><strong>展开其余 ${rest.length} 条观察计划</strong></span></summary><div class="quality-fold-body"><div class="tr-plans">${rest.map(planCard).join('')}</div></div></details>` : ''}
    ${!tr.plans.length ? '<p class="tr-note">暂无可跟踪的参考计划。</p>' : ''}
  </section>`;
}

export function renderTrackingView(state: AppState): string {
  const header = pageHeader(
    '判断质量',
    '跟踪选股与实际操作：后续走势、退出复盘、实盘对照与参考计划。',
    `<button class="button button-secondary" data-action="tracking-refresh" ${state.trackingLoading ? 'disabled' : ''}>${icon('refresh', 15)}${state.trackingLoading ? '刷新中…' : '刷新跟踪'}</button>`,
  );
  const tabs = renderQualityTabs(state);
  const tr = state.tracking;
  if (state.trackingLoading && !tr) return `${header}${tabs}<div role="tabpanel" id="quality-panel-tracking" aria-labelledby="quality-tab-tracking">${loadingBlock('正在计算跟踪与复盘（自动补拉缺失日线，首次稍慢）')}</div>`;
  if (state.trackingError && !tr) return `${header}${tabs}<div role="tabpanel" id="quality-panel-tracking" aria-labelledby="quality-tab-tracking">${errorState('跟踪复盘读取失败', state.trackingError)}<button type="button" class="button button-secondary" data-action="tracking-refresh">${icon('refresh', 15)}重试</button></div>`;
  if (!tr) return `${header}${tabs}<div role="tabpanel" id="quality-panel-tracking" aria-labelledby="quality-tab-tracking"><p class="tr-note">暂无跟踪数据，请点击右上角「刷新跟踪」。</p></div>`;
  const m = tr.market;
  const stale = state.trackingError ? `<p class="tr-callout">${icon('alert', 14)} 刷新失败：${escapeHtml(state.trackingError)}；以下为上次成功读取的数据。</p>` : '';
  const marketTone = m.regime === '上行' ? 'is-up' : m.regime === '下行' ? 'is-down' : 'is-flat';
  const marketBar = `<section class="panel tr-market ${marketTone}">
    <div class="tr-market-main">
      <span class="tr-market-label">${icon('chart', 15)} 市场状态 · ${escapeHtml(m.label)}</span>
      <strong class="tr-market-regime">${escapeHtml(m.regime)}</strong>
      <span class="tr-market-date">${escapeHtml(m.date || DASH)} 收盘 <b>${num(m.close)}</b></span>
    </div>
    <div class="tr-market-stats">
      <span>20 日线 <b>${num(m.ma20)}</b></span>
      <span>60 日线 <b>${num(m.ma60)}</b></span>
      <span>20 日涨跌 <b class="${tone(m.ret20Pct)}">${pct(m.ret20Pct)}</b></span>
      <span>60 日涨跌 <b class="${tone(m.ret60Pct)}">${pct(m.ret60Pct)}</b></span>
    </div>
    <p class="tr-note">按上证收盘与 20 日线、20 日涨跌划分上行 / 震荡 / 下行；当前${m.regime === '上行' && m.ma60 !== null && m.close !== null && m.close < m.ma60 ? '站上 20 日线、仍在 60 日线下方，' : ''}仅为行情事实，不构成预测。</p>
  </section>`;
  const jump = (target: string, label: string, count?: number): string =>
    `<button type="button" class="tr-quicknav-btn" data-action="scroll-to" data-target="${target}">${label}${typeof count === 'number' ? `<b>${count}</b>` : ''}</button>`;
  const quickNav = `<nav class="tr-quicknav" aria-label="判断质量本页导航">
    <span class="tr-quicknav-label">本页内容</span>
    ${jump('tr-pool-body', '跟踪池', tr.pool.total)}
    ${jump('tr-exit', '退出复盘')}
    ${jump('tr-real', '我的实盘', tr.real.positions.length)}
    ${jump('tr-plans', '下次参考计划', tr.plans.length)}
  </nav>`;
  return `${header}${tabs}
  <div role="tabpanel" id="quality-panel-tracking" aria-labelledby="quality-tab-tracking" class="tr-wrap">
    ${stale}${marketBar}${quickNav}
    ${poolSection(state, tr)}
    ${exitSection(state, tr)}
    ${realSection(tr)}
    ${plansSection(tr)}
    <details class="panel quality-fold tr-fold" data-field="tracking-caveats"><summary><span class="quality-fold-title"><strong>口径与限制</strong><span>这些数字怎么算、哪些地方不能当结论</span></span></summary><div class="quality-fold-body"><ul class="tr-caveats">${tr.caveats.map((c) => `<li>${escapeHtml(c)}</li>`).join('')}</ul></div></details>
  </div>`;
}
