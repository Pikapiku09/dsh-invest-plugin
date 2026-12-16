// 判断质量回测 + 数据溯源（v0.97.0 信息层级重排）
//
// 这个页面要回答两个问题：
//   ① 这套流水线的判断准不准？（先看命中率 / 样本数 / 95% 区间，再看盈亏比与期望值）
//   ② 这些数据从哪来、有没有漏？（审计与逐条明细按需展开，不再挡在结论前面）
//
// 口径不变：结论日后第 5/20 个交易日收盘价、前复权、相对上证超额；
// 单桶 30 条以下只算记录「仅作记录」，命中率旁永远带样本数与 95% 置信区间。
import { emptyState, errorState, loadingBlock, pageHeader, sectionHeading, skeletonPage, stanceBadge } from './components';
import { renderShadowTrades } from './shadow-trades';
import { renderQualityTabs, renderTrackingView } from './tracking-review';
import { renderOpportunityCost } from './p2-view';
import { escapeHtml, formatDateTime, truncate } from './format';
import { icon } from './icons';
import type { AppState } from './state';
import type { BacktestGroup, BacktestRow, BacktestSummary, ConclusionAuditResponse } from './types';

const pct = (v: number | null | undefined): string => (v === null || v === undefined || !Number.isFinite(v) ? '—' : `${v > 0 ? '+' : ''}${v.toFixed(2)}%`);
const rate = (v: number | null | undefined): string => (v === null || v === undefined || !Number.isFinite(v) ? '—' : `${v.toFixed(1)}%`);

function toneClass(v: number | null | undefined): string {
  if (v === null || v === undefined) return 'muted';
  return v > 0 ? 'value-up' : v < 0 ? 'value-down' : '';
}

/** 置信区间文本：样本少时区间会非常宽，这正是要传达的信息 */
function ciText(ci: { low: number; high: number } | null | undefined): string {
  if (!ci || !Number.isFinite(ci.low) || !Number.isFinite(ci.high)) return '';
  return `95% 区间 ${ci.low.toFixed(0)}–${ci.high.toFixed(0)}%`;
}

/** S0/S1 纪律：单桶 30 条以下只算「记录」，不算「结论」 */
const THIN_SAMPLE = 30;
/** 带百分号的指标不能走 statCard 的数值格式化（Number('48.8%') 会变成 NaN → —） */
function qualityCard(label: string, value: string, hint: string, iconName: string, tone = ''): string {
  return `<article class="stat-card quality-kpi ${tone}"><div class="stat-top"><span>${escapeHtml(label)}</span><span class="stat-icon">${icon(iconName, 19)}</span></div><strong class="stat-value">${escapeHtml(value)}</strong><div class="stat-hint">${escapeHtml(hint)}</div></article>`;
}

function sampleNote(overall: BacktestSummary | null): string {
  if (!overall) return '暂无可评估样本';
  const n = overall.hits5;
  if (!n) return '还没有走完 5 个交易日的样本';
  const ci = ciText(overall.rate5CI);
  const base = ci ? `${n} 条样本 · ${ci}` : `${n} 条样本`;
  return n < THIN_SAMPLE ? `${base} · 不足 ${THIN_SAMPLE} 条，仅作记录` : base;
}

function scrollHint(): string {
  return '<p class="quality-scroll-hint">左右滑动查看完整表格</p>';
}

// ===== 总览 KPI =====
function summaryCards(overall: BacktestSummary | null, matched: number, total: number): string {
  const rate5 = overall && typeof overall.rate5 === 'number' ? overall.rate5 : null;
  const pl = overall && typeof overall.plRatio === 'number' ? overall.plRatio : null;
  const exp = overall && typeof overall.expectancy === 'number' ? overall.expectancy : null;
  const winLoss = overall && typeof overall.avgWin === 'number' && typeof overall.avgLoss === 'number'
    ? `平均盈利 ${pct(overall.avgWin)} / 平均亏损 ${pct(-Math.abs(overall.avgLoss))}`
    : '样本不足，暂不能计算盈亏比';
  return `<div class="stats-grid quality-kpis">
    ${qualityCard('5 日命中率', rate(rate5), sampleNote(overall), 'chart', rate5 === null ? '' : rate5 >= 50 ? 'accent-mint' : 'accent-amber')}
    ${qualityCard('盈亏比', pl === null ? '—' : pl.toFixed(2), winLoss, 'runs', pl === null ? '' : pl > 1 ? 'accent-mint' : 'accent-amber')}
    ${qualityCard('单笔期望', pct(exp), exp === null ? '样本不足，暂不能计算期望' : '胜率×平均盈利 − 败率×平均亏损；>0 才有正向期望', 'arrow', exp === null ? '' : exp > 0 ? 'accent-mint' : 'accent-amber')}
    ${qualityCard('可回测结论', String(matched), `共 ${overall ? overall.samples : total} 条结论有日线覆盖`, 'database')}
  </div>`;
}

function samplePill(overall: BacktestSummary | null): string {
  if (!overall) return '<span class="quality-pill">暂无可评估样本</span>';
  const n = overall.hits5;
  if (!n) return '<span class="quality-pill">暂无到期样本，先积累记录</span>';
  if (n < THIN_SAMPLE) return `<span class="quality-pill is-warn">样本 ${n} 条 · 不足 ${THIN_SAMPLE} 条，仅作记录</span>`;
  return `<span class="quality-pill">样本 ${n} 条 · 按历史样本解读，不预示未来</span>`;
}

// ===== 数据来源与完整性（折叠，放在结论之后） =====
function auditPanel(state: AppState): string {
  const audit = state.audit;
  const backfilling = state.backfillRunning;
  const importing = state.importRunning;
  const local = state.backtest?.localInstance;
  const staleAudit = Boolean(audit && state.auditError);
  const line = audit
    ? `近 ${audit.runs.recentWindowDays} 天覆盖 ${rate(audit.runs.recentCoverage)} · 结论 ${audit.conclusions.total} 条 · 未进库 ${audit.missing.length} 条${staleAudit ? ' · 刷新失败，显示上次结果' : ''}`
    : state.auditLoading ? '正在读取采集审计…' : state.auditError ? '采集审计读取失败' : '展开查看';
  const head = `<summary>
    <span class="quality-fold-title">${icon('database', 16)}<strong>数据从哪来 · 有没有漏</strong><span>采集口径、覆盖率与未进库原因</span></span>
    <span class="quality-fold-meta${staleAudit ? ' is-error' : ''}">${escapeHtml(line)}</span>
  </summary>`;
  if (state.auditLoading && !audit) return `<details class="panel quality-fold quality-audit" data-field="quality-audit" data-quality-fold="audit">${head}<div class="quality-fold-body">${loadingBlock('正在审计采集链路')}</div></details>`;
  if (state.auditError && !audit) return `<details class="panel quality-fold quality-audit" data-field="quality-audit" data-quality-fold="audit">${head}<div class="quality-fold-body">${errorState('审计失败', state.auditError)}</div></details>`;
  if (!audit) return `<details class="panel quality-fold quality-audit" data-field="quality-audit" data-quality-fold="audit">${head}<div class="quality-fold-body"><p class="quality-note">暂无采集审计数据。</p></div></details>`;

  const r = audit.runs;
  const cov = r.recentCoverage;
  const covTone = cov === null ? '' : cov >= 95 ? 'accent-mint' : cov >= 70 ? 'accent-amber' : '';
  const modeRows = audit.byMode.map((m) => `<tr>
    <td>${escapeHtml(m.mode)}</td>
    <td class="numeric">${m.runs}</td>
    <td class="numeric">${m.withConclusions}</td>
    <td class="numeric">${m.conclusions}</td>
    <td class="numeric">${m.failed}</td>
  </tr>`).join('');
  const missingRows = audit.missing.slice(-10).reverse().map((m) => `<tr>
    <td class="table-date">${formatDateTime(m.ts, true)}</td>
    <td><span class="mode-tag">${escapeHtml(m.mode)}</span></td>
    <td class="question-cell">${escapeHtml(truncate(m.question || '—', 40))}</td>
    <td class="muted small">${escapeHtml(m.reason)}</td>
  </tr>`).join('');

  const actions = `<div class="quality-audit-actions">
    <button class="button button-secondary" data-action="conclusions-export">${icon('download', 15)}导出数据</button>
    <button class="button button-secondary" data-action="conclusions-import" ${importing ? 'disabled' : ''}>${icon('upload', 15)}${importing ? '导入中' : '导入数据'}</button>
    <input type="file" id="conclusions-import-file" accept=".jsonl,.json,.txt" hidden>
    <button class="button button-secondary" data-action="conclusions-backfill" ${backfilling ? 'disabled' : ''}>${icon('archive', 15)}${backfilling ? '补录中' : '扫描历史报告'}</button>
  </div>`;
  const coverage = `<div class="stats-grid quality-kpis">
    ${qualityCard(`近 ${r.recentWindowDays} 天覆盖率`, rate(cov), `${r.recentWith} / ${r.recentReal} 次真实运行产出了结论`, 'check', covTone)}
    ${qualityCard('累计覆盖率', rate(r.realCoverage), `${r.realWith} / ${r.realTotal} 次真实运行`, 'database')}
    ${qualityCard('结论总数', String(audit.conclusions.total), `覆盖 ${audit.conclusions.distinctCodes} 只标的`, 'archive')}
    ${qualityCard('可解析报告', String(audit.reports.parseable), `共 ${audit.reports.total} 份归档报告含结构化行`, 'file')}
  </div>`;
  const lineage = `<div class="inline-note">${icon('file', 15)}<span><strong>采集口径</strong>：${escapeHtml(audit.lineage.source)}。<br>
    <strong>回测口径</strong>：${escapeHtml(audit.lineage.window)}。<br>
    <strong>边界</strong>：${escapeHtml(audit.lineage.note)}<br>
    <strong>共享</strong>：「导出数据」生成单文件 jsonl——只含结构化结论（含提问与模型论据，不含持仓账本与凭证），发给装了同款插件的朋友，对方「导入数据」即可合并，按运行+标的自动去重，重复导入无副作用。</span></div>`;
  const instance = `<div class="quality-instance-row">${icon('user', 15)}<strong>本机标识</strong>
    <input type="text" class="quality-instance-input" data-instance-name value="${escapeHtml(local?.name || '')}" placeholder="如：小李的电脑" aria-label="本机标识">
    <span>多人共享数据时用来区分来源（改完回车生效；实例号 ${escapeHtml((local?.id || '').slice(0, 8))}）</span>
  </div>`;
  const recovered = r.recovered ? `<div class="inline-warning">${icon('alert', 15)}另有 ${r.recovered} 条「报告回填」记录（早期版本未写运行日志时按报告补的），它们当时没有结构化结论，已从覆盖率分母中剔除，不算遗漏。</div>` : '';
  const stale = state.auditError ? `<div class="inline-warning">${icon('alert', 15)}审计刷新失败：${escapeHtml(state.auditError)}（当前展示上一次结果）</div>` : '';
  const modes = `<div class="quality-table-block">
    <h3 class="quality-subhead">按任务模式看采集</h3>
    <div class="table-scroll" tabindex="0" role="region" aria-label="按任务模式看采集"><table class="data-table">
      <thead><tr><th>模式</th><th class="numeric">运行次数</th><th class="numeric">有结论</th><th class="numeric">结论条数</th><th class="numeric">失败运行</th></tr></thead>
      <tbody>${modeRows}</tbody>
    </table></div>${scrollHint()}
  </div>`;
  const missing = missingRows ? `<details class="ask-raw quality-missing" data-field="quality-missing"><summary>最近未进库的运行（${audit.missing.length} 条，点开查看原因）</summary>
    <div class="table-scroll" tabindex="0" role="region" aria-label="最近未进库的运行"><table class="data-table"><thead><tr><th>时间</th><th>模式</th><th>问题</th><th>原因</th></tr></thead><tbody>${missingRows}</tbody></table></div>${scrollHint()}
  </details>` : '';

  return `<details class="panel quality-fold quality-audit" data-field="quality-audit" data-quality-fold="audit">${head}
    <div class="quality-fold-body">${stale}${actions}${coverage}${lineage}${instance}${recovered}${modes}${missing}${executionPanel(audit)}</div>
  </details>`;
}

/** 执行率对账：建议与持仓是否一致（只提示，不判断对错） */
function executionPanel(audit: ConclusionAuditResponse | null): string {
  const ex = audit && audit.execution;
  if (!ex || !ex.available) return '';
  const rows = (ex.notExecuted || []).map((x) => `<tr>
    <td>${escapeHtml(x.code)}</td>
    <td>${stanceBadge(x.stance)}</td>
    <td class="muted small">${escapeHtml(x.kind)}</td>
    <td class="table-date">${formatDateTime(x.ts, true)}</td>
  </tr>`).join('');
  return `<div class="quality-execution">
    <div class="quality-execution-head"><div><h3>执行率对账</h3><p>${escapeHtml(ex.note || '')}</p></div><span class="record-count">账本 ${ex.positions} 只 · 与建议匹配 ${ex.matched} 只</span></div>
    ${rows ? `<div class="table-scroll" tabindex="0" role="region" aria-label="执行率对账"><table class="data-table"><thead><tr><th>标的</th><th>最新结论</th><th>差异</th><th>结论时间</th></tr></thead><tbody>${rows}</tbody></table></div>${scrollHint()}`
      : `<p class="quality-note">${icon('check', 15)}<span>每只标的最新结论与当前持仓一致，没有发现未执行项。</span></p>`}
  </div>`;
}

// ===== 分组切面（一次只展示一个维度，避免六张长表堆叠） =====
type QualityDimKey = 'stage' | 'regime' | 'confidence' | 'stance' | 'month' | 'instance';
interface QualityDim {
  key: QualityDimKey; label: string; title: string; meta: string; groups: BacktestGroup[]; firstCol: string;
}

function groupTableHtml(title: string, meta: string, groups: BacktestGroup[], firstCol: string): string {
  const rows = groups.map((g) => {
    const thin5 = g.hits5 > 0 && g.hits5 < THIN_SAMPLE;
    const thin20 = g.hits20 > 0 && g.hits20 < THIN_SAMPLE;
    const cell5 = `${rate(g.rate5)}<span class="quality-sample${thin5 ? ' is-thin' : ''}">${g.hits5} 条${thin5 ? ' · 仅记录' : ''}</span>`;
    const cell20 = `${rate(g.rate20)}<span class="quality-sample${thin20 ? ' is-thin' : ''}">${g.hits20} 条${thin20 ? ' · 仅记录' : ''}</span>`;
    return `<tr>
      <td>${g.name === '—' ? '<span class="muted">—</span>' : escapeHtml(g.name)}</td>
      <td class="numeric">${g.samples}</td>
      <td class="numeric">${cell5}</td>
      <td class="numeric">${cell20}</td>
      <td class="numeric">${g.plRatio === null || g.plRatio === undefined ? '—' : g.plRatio.toFixed(2)}</td>
      <td class="numeric ${toneClass(g.avgEx5)}">${pct(g.avgEx5)}</td>
    </tr>`;
  }).join('');
  return `<div class="quality-group-heading"><h3>${escapeHtml(title)}</h3><p>${escapeHtml(meta)}</p></div>
    <div class="table-scroll" tabindex="0" role="region" aria-label="${escapeHtml(title)}分组表">
      <table class="data-table">
        <thead><tr><th>${escapeHtml(firstCol)}</th><th class="numeric">结论数</th><th class="numeric">5 日命中率 / 样本</th><th class="numeric">20 日命中率 / 样本</th><th class="numeric">盈亏比</th><th class="numeric">平均超额</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
    ${scrollHint()}
    <div class="quality-note">${icon('alert', 15)}<span>单桶少于 ${THIN_SAMPLE} 条只算记录、不算结论（样本数旁标「仅记录」）。同一周内的结论共享同一段行情，不是独立样本；命中率高于 50% 但盈亏比小于 1，仍然会亏钱。</span></div>`;
}

function groupsPanel(state: AppState, data: NonNullable<AppState['backtest']>): string {
  const confGroups = data.byConfidence || [];
  const confMeta = (data.confidenceCoverage || 0) > 0
    ? `其中 ${data.confidenceCoverage} 条带置信度（v0.45.0 起才有）；回答「它说很有把握时是不是真的更准」`
    : '暂无置信度数据：历史结论没有该字段，从 v0.45.0 起的新结论才会带上';
  const all: QualityDim[] = [
    { key: 'stage', label: '角色', groups: data.byStage || [], title: '按角色', meta: '谁给的结论更靠谱；样本量小的别急着下判断', firstCol: '角色' },
    { key: 'regime', label: '市场状态', groups: data.byRegime || [], title: '按市场状态', meta: '同一周内的结论共享同一段行情——不是独立样本；跨市况对比才回答「它什么时候可信」', firstCol: '市场状态' },
    { key: 'confidence', label: '置信度', groups: confGroups, title: '按置信度', meta: confMeta, firstCol: '置信度' },
    { key: 'stance', label: '立场', groups: data.byStance || [], title: '按立场', meta: '观察类样本最多但不计命中率，可看它们的后续走势', firstCol: '立场' },
    { key: 'month', label: '月份', groups: data.byMonth || [], title: '按月份', meta: '同一个月内市场环境相近，命中率会同步漂移', firstCol: '月份' },
    { key: 'instance', label: '来源', groups: data.byInstance || [], title: '按来源', meta: '多人共享数据时区分「谁的判断」——本机标识可在数据来源里修改；同一实例的结论才可比', firstCol: '来源' },
  ];
  const dims = all.filter((d) => d.groups.length > 0);
  if (!dims.length) return '';
  const active = dims.find((d) => d.key === state.qualityDim) || dims[0];
  const tabs = dims.map((d) => `<button type="button" role="tab" class="quality-dim-tab${d.key === active.key ? ' active' : ''}" aria-selected="${d.key === active.key}" data-action="backtest-dim" data-dim="${d.key}">${escapeHtml(d.label)}</button>`).join('');
  return `<section class="panel quality-groups">
    ${sectionHeading('分组切面', '同一批结论换几个角度切；先看样本数，再读命中率，最后看盈亏比与平均超额。')}
    <div class="quality-dim-tabs" role="tablist" aria-label="分组维度">${tabs}</div>
    <div class="quality-group-panel" id="qualityDimPanel" role="tabpanel" aria-label="${escapeHtml(active.title)}">
      ${groupTableHtml(active.title, active.meta, active.groups, active.firstCol)}
    </div>
  </section>`;
}

// ===== 逐条明细 =====
function detailTableHtml(rows: BacktestRow[]): string {
  const sorted = rows.slice().reverse().slice(0, 60);
  const body = sorted.map((row) => {
    const hit = row.hit5 === null ? '<span class="muted">未到期</span>'
      : row.hit5 ? '<span class="hit-yes">命中</span>' : '<span class="hit-no">未中</span>';
    // 复权修正量（v0.46.0）：差异 >= 0.05pp 才提示，否则满屏噪声
    const d5 = row.ret5 !== null && row.ret5 !== undefined && row.ret5Raw !== null && row.ret5Raw !== undefined
      ? Math.abs(row.ret5 - row.ret5Raw) : 0;
    const adjHint = d5 >= 0.05 ? `<span class="muted small" title="未复权 ${pct(row.ret5Raw)}，差额来自除权除息"> ⚖</span>` : '';
    return `<tr>
      <td class="table-date">${formatDateTime(row.ts, true)}</td>
      <td>${escapeHtml(row.code)}</td>
      <td>${stanceBadge(row.stance)}</td>
      <td class="muted small">${escapeHtml(row.stage || '—')}</td>
      <td>${regimeBadge(row.regime)}</td>
      <td class="numeric">${row.confidence === null || row.confidence === undefined ? '<span class="muted">—</span>' : row.confidence.toFixed(2)}</td>
      <td class="numeric">${row.base === null ? '—' : row.base.toFixed(2)}</td>
      <td class="numeric ${toneClass(row.ret5)}">${pct(row.ret5)}${adjHint}</td>
      <td class="numeric ${toneClass(row.ex5)}">${pct(row.ex5)}</td>
      <td>${hit}</td>
      <td class="muted small" title="${escapeHtml(row.report || '')}">${escapeHtml(row.source === 'backfill' ? '回溯补录' : (row.runId || '—'))}</td>
    </tr>`;
  }).join('');
  return `<div class="table-scroll" tabindex="0" role="region" aria-label="逐条明细"><table class="data-table quality-detail-table">
    <thead><tr><th>时间</th><th>标的</th><th>结论</th><th>角色</th><th>市况</th><th class="numeric">置信度</th><th class="numeric">基准价</th><th class="numeric">5 日</th><th class="numeric">超额</th><th>5日命中</th><th>溯源</th></tr></thead>
    <tbody>${body}</tbody>
  </table></div>${scrollHint()}`;
}

/** 市场状态徽标：上行/下行/震荡/null（指数历史不足） */
function regimeBadge(regime: string | null | undefined): string {
  if (regime === '上行') return '<span class="hit-yes">上行</span>';
  if (regime === '下行') return '<span class="hit-no">下行</span>';
  if (regime === '震荡') return '<span class="muted">震荡</span>';
  return '<span class="muted">—</span>';
}

function secondarySummary(state: AppState): string {
  const bits: string[] = [];
  const t = state.strategyTrials;
  if (t?.ok && t.summary?.long_trials) bits.push(`影子交易 ${t.summary.long_trials.n} 笔`);
  const port = t?.portfolio?.total_return;
  if (typeof port === 'number' && Number.isFinite(port)) bits.push(`撮合模拟 ${port > 0 ? '+' : ''}${(port * 100).toFixed(2)}%`);
  const total = state.opportunity?.summary?.total;
  if (typeof total === 'number' && total > 0) bits.push(`观察机会成本 ${total} 条`);
  return bits.length ? bits.join(' · ') : '把结论当成真实买卖做一遍：影子交易、撮合模拟与观察类机会成本';
}

function pageWrap(content: string): string {
  return `<div class="quality-page" role="tabpanel" id="quality-panel-stats" aria-labelledby="quality-tab-stats">${content}</div>`;
}

export function renderBacktest(state: AppState): string {
  if (state.qualityTab === 'tracking') return `<div class="quality-page">${renderTrackingView(state)}</div>`;
  return renderStats(state);
}

function renderStats(state: AppState): string {
  const busy = state.backtestLoading || state.auditLoading || state.strategyTrialsLoading || state.opportunityLoading || state.backfillRunning || state.importRunning;
  const header = pageHeader(
    '判断质量',
    '用历史结论对照真实走势：先看总体命中率、样本数与置信区间，再看分角色、分市况的差异；数据来源与逐条明细按需展开。',
    `<button class="button button-secondary" data-action="backtest-refresh" ${busy ? 'disabled' : ''}>${icon('refresh', 15)}${state.backtestLoading ? '回测中…' : busy ? '刷新中…' : '重新回测'}</button>`,
  ) + renderQualityTabs(state);

  if (state.backtestLoading && !state.backtest) return pageWrap(header + skeletonPage());
  if (state.backtestError && !state.backtest) return pageWrap(header + errorState('回测失败', state.backtestError) + auditPanel(state));
  const data = state.backtest;
  if (!data) return pageWrap(header + emptyState('尚无回测数据', '点右上「重新回测」读取结论库并计算；采集口径与审计可先在下方展开查看。', 'chart') + auditPanel(state));
  if (!data.total) return pageWrap(header + `<div class="inline-warning">${icon('alert', 15)}结论库还是空的：跑一次带结构化的任务（个股/深度分析模式）后再回来。</div>` + auditPanel(state));

  const overall = data.overall;
  const warnings = data.warnings.length
    ? `<div class="inline-warning">${icon('alert', 15)}<span>${escapeHtml(data.warnings.slice(0, 4).join('；'))}${data.warnings.length > 4 ? `（共 ${data.warnings.length} 条）` : ''}</span></div>`
    : '';
  const adjNote = (data.adjUniverse || 0) > 0
    ? `复权因子覆盖 ${data.adjCoverage ?? 0} / ${data.adjUniverse} 只标的${(data.adjCoverage ?? 0) < (data.adjUniverse ?? 0) ? '（其余为 ETF 等无因子标的，按未复权计算）' : ''}。`
    : '';
  const method = `<details class="quality-method" data-field="quality-method">
    <summary><span class="quality-method-title">${icon('file', 15)}<strong>口径与限制</strong></span><span class="quality-method-peek">前复权 · 相对上证超额 · 观察不计命中 · 20 日窗口较慢</span></summary>
    <div class="quality-method-body">
      <strong>命中</strong>：看多/持有/加仓 → 上涨；拒绝/回避/减仓/离场 → 下跌；观察不计命中率。<br>
      <strong>收益按前复权</strong>（close × adj_factor）计算——未复权价在除权除息日会自然下跳，直接算会被误判成下跌。${escapeHtml(adjNote)}<br>
      <strong>超额</strong>＝个股区间收益 − 上证指数同区间收益。<strong>盈亏比</strong>＝平均盈利 ÷ 平均亏损（>1 才有正向赔率）。<br>
      <strong>市况</strong>＝结论基准日的上证：收盘 vs MA20 与 20 日涨跌双确认（同向定上/下行，混合为震荡）——同一周内的结论共享同一段行情，跨市况看命中率才回答「它什么时候可信」。<br>
      20 日窗口需要更长时间积累，样本少时显示「—」。
    </div>
  </details>`;

  const hero = `<section class="quality-hero">
    <div class="quality-hero-top">
      <div><span class="quality-kicker">${icon('chart', 15)}最近一次回测</span>
        <p class="quality-hero-meta">更新于 ${escapeHtml(formatDateTime(data.generatedAt))} · 行情覆盖至 ${escapeHtml(data.lastTradeDate || '—')} · 可回测 ${data.matched} / ${data.total} 条</p></div>
      ${samplePill(overall)}
    </div>
    ${summaryCards(overall, data.matched, data.total)}
    <p class="quality-read-hint">${icon('alert', 15)}<span><strong>先看样本数：</strong>单桶少于 ${THIN_SAMPLE} 条只算记录、不算结论。命中率要连同 95% 区间一起读；命中率高于 50% 但盈亏比小于 1，仍可能亏钱。</span></p>
  </section>`;

  const detailFold = data.rows.length
    ? `<details class="quality-fold quality-details" data-field="quality-details" data-quality-fold="rows">
        <summary><span class="quality-fold-title">${icon('file', 16)}<strong>逐条明细</strong><span>最近 60 条；收益按前复权计算，⚖ 表示未复权价差 0.05pp 以上</span></span><span class="quality-fold-meta">${data.rows.length} 条可回测</span></summary>
        <div class="quality-fold-body">${detailTableHtml(data.rows)}</div>
      </details>`
    : '';
  const secondaryFold = `<details class="quality-fold quality-secondary" data-field="quality-secondary" data-quality-fold="execution">
    <summary><span class="quality-fold-title">${icon('runs', 16)}<strong>执行验证</strong><span>把结论当成真实买卖做一遍：影子交易、撮合模拟与观察类机会成本</span></span><span class="quality-fold-meta">${escapeHtml(secondarySummary(state))}</span></summary>
    <div class="quality-fold-body">${renderShadowTrades(state)}${renderOpportunityCost(state.opportunity, { loading: state.opportunityLoading, error: state.opportunityError })}</div>
  </details>`;

  return pageWrap(header + hero + warnings + method + groupsPanel(state, data) + secondaryFold + detailFold + auditPanel(state));
}
