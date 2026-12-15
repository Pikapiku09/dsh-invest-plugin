import { sectionHeading } from './components';
import { escapeHtml, formatDateTime, truncate } from './format';
import { icon } from './icons';
import type { AppState } from './state';
import type { MxHistoryItem, MxTable } from './types';

/**
 * 外部数据源（妙想）试跑台。
 *
 * 定位：只做「看它返回什么、口径对不对」的展示与留痕。
 * 行情/财务/资金数字仍以 Tushare pack 为准；选股结果不进任何决策链路。
 */
const CAPABILITIES = [
  { id: 'data', label: '金融数据', hint: '行情 / 财务 / 关联关系，自然语言问句', placeholder: '如：贵州茅台最新价', needsQuery: true },
  { id: 'search', label: '资讯搜索', hint: '新闻 / 公告 / 研报 / 政策，信源已按金融场景筛选', placeholder: '如：中国卫星最新公告', needsQuery: true },
  { id: 'xuangu', label: '智能选股', hint: '按条件筛股票；结果仅供查看，不进决策链路', placeholder: '如：股价大于10元的A股', needsQuery: true },
  { id: 'zixuan', label: '自选股', hint: '读取东方财富通行证自选股（固定查询）', placeholder: '', needsQuery: false },
] as const;

const ROW_LIMIT = 50;
const CONTENT_LIMIT = 400;

/** 当前能力是否需要输入问句（main.ts 的空问句前置校验复用它） */
export function mxNeedsQuery(capability: string): boolean {
  const current = CAPABILITIES.find((item) => item.id === capability) || CAPABILITIES[0];
  return current.needsQuery;
}

function capabilityLabel(id: string): string {
  return CAPABILITIES.find((item) => item.id === id)?.label || id;
}

function tableHtml(table: MxTable): string {
  const rows = table.rows.slice(0, ROW_LIMIT);
  const head = table.columns.map((column) => `<th>${escapeHtml(column)}</th>`).join('');
  const body = rows.map((row) => `<tr>${table.columns.map((column) => `<td>${escapeHtml(String(row[column] ?? ''))}</td>`).join('')}</tr>`).join('');
  const more = table.rows.length > ROW_LIMIT ? `<p class="field-help">共 ${table.rows.length} 行，只显示前 ${ROW_LIMIT} 行；完整结果在落盘文件里。</p>` : '';
  return `<div class="mx-table"><h4>${escapeHtml(table.title)}</h4><div class="mx-table-scroll"><table class="data-table"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>${more}</div>`;
}

function resultHtml(state: AppState): string {
  const result = state.mxResult;
  if (!result) return '';
  if (result.kind === 'items') {
    const items = result.items || [];
    if (!items.length) return '<p class="muted">没有条目。</p>';
    return `<div class="mx-items">${items.map((item) => {
      const meta = [item.date, item.type, item.org, item.rating, item.entity].filter(Boolean).join(' · ');
      return `<article class="mx-item"><div class="mx-item-head"><strong>${escapeHtml(item.title)}</strong><span class="mx-item-meta">${escapeHtml(meta)}</span></div><p>${escapeHtml(truncate(item.content, CONTENT_LIMIT))}</p></article>`;
    }).join('')}</div>`;
  }
  const tables = result.tables || [];
  if (!tables.length) return '<p class="muted">没有表格。</p>';
  return tables.map(tableHtml).join('');
}

function historyHtml(items: MxHistoryItem[]): string {
  if (!items.length) return '';
  const rows = items.map((item) => {
    const outcome = item.ok ? `${item.count} 行/条` : `失败：${truncate(item.reason || '未知原因', 60)}`;
    return `<li><span class="mono">${escapeHtml(capabilityLabel(item.capability))}</span><span class="mx-history-query">${escapeHtml(item.query || '（无问句）')}</span><span class="muted">${escapeHtml(formatDateTime(item.at, true))} · ${escapeHtml(outcome)}</span></li>`;
  }).join('');
  const latest = items[0];
  return `<details class="mx-history" data-field="mx-history">
    <summary class="mx-history-head"><span>最近查询</span><span class="mx-history-meta">${items.length} 条 · 最近 ${escapeHtml(capabilityLabel(latest.capability))} ${escapeHtml(formatDateTime(latest.at, true))}</span></summary>
    <ul>${rows}</ul>
  </details>`;
}

export function renderMxSources(state: AppState): string {
  const current = CAPABILITIES.find((item) => item.id === state.mxCapability) || CAPABILITIES[0];
  const caps = CAPABILITIES.map((item) => `<button type="button" class="mx-cap${item.id === current.id ? ' active' : ''}" data-action="mx-capability" data-capability="${item.id}" aria-pressed="${item.id === current.id}" title="${escapeHtml(item.hint)}">${escapeHtml(item.label)}</button>`).join('');
  const status = state.mxConfigured
    ? '<span class="config-badge custom">已配置 MX_APIKEY</span>'
    : '<span class="config-badge dirty">未配置 MX_APIKEY（用户级环境变量），重启 DSH 后生效</span>';
  const input = current.needsQuery
    ? `<div class="mx-input-wrap">${icon('search', 15)}<input class="mx-query-input" data-field="mx-query" value="${escapeHtml(state.mxQuery)}" placeholder="${escapeHtml(current.placeholder)}" autocomplete="off" aria-label="${escapeHtml(current.label)}查询" /></div>`
    : `<div class="mx-fixed-note">${icon('filter', 15)}<span>自选股是固定查询，不需要输入问句。</span></div>`;
  const runButton = `<button type="button" class="button button-primary mx-run" data-action="mx-run" ${state.mxLoading ? 'disabled' : ''}>${state.mxLoading ? '<span class="spinner"></span>查询中' : `${icon('search', 15)}查询`}</button>`;
  const empty = !state.mxLoading && !state.mxError && !state.mxReason && !state.mxResult
    ? `<div class="mx-empty">${icon('search', 22)}<p>选一个能力${current.needsQuery ? '，输入问句' : ''}后点「查询」查看返回；结果只作线索，不改决策。</p></div>`
    : '';
  const loading = state.mxLoading ? '<div class="loading-block mx-loading"><span class="spinner"></span><span>正在查询妙想…</span></div>' : '';
  return `<section class="panel mx-panel">
    ${sectionHeading('外部数据源', '妙想（东方财富）试跑台：只当线索源，行情与财务数字仍以 Tushare pack 为准', status)}
    <div class="mx-tabs" role="group" aria-label="妙想能力">${caps}</div>
    <p class="field-help mx-hint">${escapeHtml(current.hint)}</p>
    <div class="mx-query">${input}${runButton}</div>
    ${state.mxError ? `<div class="inline-warning">${icon('alert', 15)}${escapeHtml(state.mxError)}</div>` : ''}
    ${state.mxReason ? `<div class="inline-warning">${icon('alert', 15)}${escapeHtml(state.mxReason)}</div>` : ''}
    ${loading}${empty}${resultHtml(state)}
    ${historyHtml(state.mxHistory)}
  </section>`;
}
