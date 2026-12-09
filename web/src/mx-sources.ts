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

function capabilityLabel(id: string): string {
  return CAPABILITIES.find((item) => item.id === id)?.label || id;
}

function tableHtml(table: MxTable): string {
  const rows = table.rows.slice(0, ROW_LIMIT);
  const head = table.columns.map((column) => `<th>${escapeHtml(column)}</th>`).join('');
  const body = rows.map((row) => `<tr>${table.columns.map((column) => `<td>${escapeHtml(String(row[column] ?? ''))}</td>`).join('')}</tr>`).join('');
  const more = table.rows.length > ROW_LIMIT ? `<p class="field-help">共 ${table.rows.length} 行，只显示前 ${ROW_LIMIT} 行；完整结果在落盘文件里。</p>` : '';
  return `<div class="mx-table"><h4>${escapeHtml(table.title)}</h4><table class="data-table"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>${more}</div>`;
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
    return `<li><span class="mono">${escapeHtml(capabilityLabel(item.capability))}</span><span>${escapeHtml(item.query || '（无问句）')}</span><span class="muted">${escapeHtml(formatDateTime(item.at, true))} · ${escapeHtml(outcome)}</span></li>`;
  }).join('');
  return `<div class="mx-history"><h4>最近查询</h4><ul>${rows}</ul></div>`;
}

export function renderMxSources(state: AppState): string {
  const current = CAPABILITIES.find((item) => item.id === state.mxCapability) || CAPABILITIES[0];
  const caps = CAPABILITIES.map((item) => `<button class="mx-cap${item.id === current.id ? ' active' : ''}" data-action="mx-capability" data-capability="${item.id}" title="${escapeHtml(item.hint)}">${escapeHtml(item.label)}</button>`).join('');
  const status = state.mxConfigured
    ? '<span class="config-badge">已配置 MX_APIKEY</span>'
    : '<span class="config-badge dirty">未配置 MX_APIKEY（用户级环境变量），重启 DSH 后生效</span>';
  const input = current.needsQuery
    ? `<input class="mx-query-input" data-field="mx-query" value="${escapeHtml(state.mxQuery)}" placeholder="${escapeHtml(current.placeholder)}" autocomplete="off" aria-label="${escapeHtml(current.label)}查询" />`
    : '<span class="muted">自选股是固定查询，不需要输入问句。</span>';
  const runButton = `<button class="button button-primary" data-action="mx-run" ${state.mxLoading ? 'disabled' : ''}>${state.mxLoading ? '<span class="spinner"></span>查询中' : `${icon('search', 15)}查询`}</button>`;
  return `<section class="settings-section mx-section">
    ${sectionHeading('外部数据源', '妙想（东方财富）试跑台：只当线索源，行情与财务数字仍以 Tushare pack 为准', status)}
    <div class="mx-caps">${caps}</div>
    <p class="field-help">${escapeHtml(current.hint)}</p>
    <div class="mx-query">${input}${runButton}</div>
    ${state.mxError ? `<div class="inline-warning">${icon('alert', 15)}${escapeHtml(state.mxError)}</div>` : ''}
    ${state.mxReason ? `<div class="inline-warning">${icon('alert', 15)}${escapeHtml(state.mxReason)}</div>` : ''}
    ${resultHtml(state)}
    ${historyHtml(state.mxHistory)}
  </section>`;
}
