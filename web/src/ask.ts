import { emptyState, pageHeader } from './components';
import { escapeHtml, fileName, formatDateTime } from './format';
import { icon } from './icons';
import { renderMarkdown } from './markdown';
import { isSplitStockNote, parseStockNote } from './reader';
import { compareStockName, groupStocks } from './stock-index';
import { COMPARE_PAIR_STORE } from './state';
import type { AppState } from './state';
import type { CompareDim, CompareGate, CompareResponse, CompareStock, StockNoteDetail, StockNoteMeta } from './types';

/** 追问线程按股票代码分组存（localStorage）：换报告不影响，同一只股票的对话始终连续 */
export const stockThreadKey = (code: string): string => 'stock:' + String(code || '').toUpperCase();

/** 报告级追问线程按报告路径分组存：与个股线程（stock:代码）互不串台 */
export const reportThreadKey = (path: string): string => 'report:' + String(path || '');

/**
 * 「追问」入口分流（纯函数）：
 *   ① 显式指定标的（标的档案的气泡）→ 这只票的知识库；
 *   ② 报告恰好涉及 1 只 → 这只票的知识库（它汇总了该股全部历史报告）；
 *   ③ 多只 / 无标的 / 索引里查不到 → 就整份报告追问（模型读报告全文）。
 */
export function askEntryForReport(codes: string[], explicitCode = ''): { kind: 'stock'; code: string } | { kind: 'report' } {
  const explicit = String(explicitCode || '').toUpperCase();
  if (explicit) return { kind: 'stock', code: explicit };
  const list = (codes || []).map((code) => String(code || '').toUpperCase()).filter(Boolean);
  return list.length === 1 ? { kind: 'stock', code: list[0] } : { kind: 'report' };
}

/** 预设提问：普通态显示为可点气泡；编辑态可逐条改名/删除/新增/恢复默认（localStorage 持久化） */
function suggestionsHtml(state: AppState): string {
  if (state.askSuggestionsEditing) {
    const rows = state.askSuggestions.map((text, index) => `<div class="ask-suggest-row"><input data-ask-suggestion="${index}" value="${escapeHtml(text)}" aria-label="预设提问 ${index + 1}" /><button class="icon-button small" data-action="ask-suggest-remove" data-index="${index}" title="删除这条" aria-label="删除这条">${icon('close', 13)}</button></div>`).join('');
    return `<div class="ask-suggest-edit">
      <div class="ask-suggest-head"><strong>编辑预设提问</strong><span>改完自动保存 · 最多 12 条 · 留空自动丢弃</span></div>
      ${rows || '<p class="muted compact">当前没有预设提问，可在下方新增。</p>'}
      <div class="ask-suggest-row"><input data-ask-suggestion-new placeholder="新增一条预设提问（回车或点「添加」）" aria-label="新增预设提问" /><button class="button button-secondary" data-action="ask-suggest-add">添加</button></div>
      <div class="ask-suggest-actions"><button class="text-button" data-action="ask-suggest-reset">${icon('refresh', 13)}恢复默认</button><button class="button button-primary" data-action="ask-suggest-edit">完成</button></div>
    </div>`;
  }
  const chips = state.askSuggestions
    .map((text) => `<button class="ask-chip" data-action="ask-ask" data-question="${escapeHtml(text)}">${escapeHtml(text)}</button>`)
    .join('');
  return `<div class="ask-suggestions">${chips}<button class="ask-chip ask-chip-edit" data-action="ask-suggest-edit" title="编辑这些预设提问">${icon('edit', 13)}编辑</button></div>`;
}

function threadHtml(state: AppState, code: string, name: string): string {
  const key = stockThreadKey(code);
  const thread = state.askThreads[key] || [];
  const updated = state.askNote && state.askNote.updated_at ? state.askNote.updated_at : '';
  if (!thread.length) {
    return `<div class="ask-hint">${icon('chat', 18)}<div><strong>就 ${escapeHtml(name || code)} 的整理稿提问</strong><p>回答只依据这份知识库${updated ? `（更新于 ${escapeHtml(formatDateTime(updated, true))}）` : ''}；没写到的会明确说「未涉及」，涉及更晚行情会提示更新。支持连续追问，历史轮次会一起带上。</p></div></div>
      ${suggestionsHtml(state)}`;
  }
  const suggestions = `<details class="kb-suggest-fold" data-field="kb-suggest-${escapeHtml(code)}"><summary><span>${icon('sparkles', 13)}推荐提问<small>${state.askSuggestions.length} 条</small></span></summary>${suggestionsHtml(state)}</details>`;
  return thread.map((turn, index) => `<div class="ask-turn ask-${turn.role}">
      <span class="ask-role">${turn.role === 'user' ? '你' : '助手'}</span>
      <div class="ask-bubble${turn.role === 'assistant' ? ' ask-markdown' : ''}">${turn.role === 'assistant' ? renderMarkdown(turn.text) : escapeHtml(turn.text).replace(/\n/g, '<br/>')}${
        turn.role === 'user'
          ? `<span class="ask-turn-actions"><button class="ask-mini" type="button" data-action="ask-copy" data-turn="${index}" title="复制这条提问">${icon('file', 12)}复制</button><button class="ask-mini" type="button" data-action="ask-edit" data-turn="${index}" title="把这条提问放回输入框改写后重发">${icon('edit', 12)}修改</button></span>`
          : ''}</div>
      </div>`).join('') + suggestions;
}

/** 报告阅读器底部的「就这份报告追问」：线程 + 预设提问 + 吸底的标的入口与输入框（纯渲染） */
export function reportAskHtml(state: AppState): string {
  const thread = state.askThreads[reportThreadKey(state.reportAskPath || '')] || [];
  const nameOf = (code: string): string =>
    state.askStocks.find((item) => item.code === code)?.name || state.index?.codes?.[code]?.name || code;
  const turns = thread.map((turn) => `<div class="ask-turn ask-${turn.role}">
      <span class="ask-role">${turn.role === 'user' ? '你' : '助手'}</span>
      <div class="ask-bubble${turn.role === 'assistant' ? ' ask-markdown' : ''}">${turn.role === 'assistant' ? renderMarkdown(turn.text) : escapeHtml(turn.text).replace(/\n/g, '<br/>')}</div>
    </div>`).join('');
  const presets = state.askSuggestions
    .map((text) => `<button class="ask-chip" data-action="report-ask-preset" data-question="${escapeHtml(text)}">${escapeHtml(text)}</button>`)
    .join('');
  const stockChips = (state.reportAskCodes || [])
    .map((code) => `<button class="ask-chip" data-action="report-ask-open-stock" data-code="${escapeHtml(code)}" title="进 ${escapeHtml(nameOf(code))} 的个股知识库">${escapeHtml(nameOf(code))}</button>`)
    .join('');
  const body = thread.length
    ? turns
    : `<div class="ask-hint">${icon('chat', 20)}<div><strong>就这份报告提问</strong><p>回答只依据上面这份报告的全文，报告里没写的会明说「报告未涉及」。支持连续追问，历史轮次会一起带上。</p></div></div>`;
  return `<div class="report-ask-thread">${body}${presets ? `<div class="ask-suggestions">${presets}</div>` : ''}</div>
    <div class="report-ask-dock">
      ${stockChips ? `<div class="report-ask-codes"><span>涉及标的（点名称进个股知识库）：</span>${stockChips}</div>` : ''}
      ${state.reportAskError ? `<div class="inline-warning">${icon('alert', 15)}${escapeHtml(state.reportAskError)}</div>` : ''}
      <div class="ask-compose">
        <textarea data-field="report-ask-input" rows="2" placeholder="就这份报告提问，例如：这几只里哪只最值得先动手？（Enter 发送，Shift + Enter 换行）">${escapeHtml(state.reportAskDraft || '')}</textarea>
        <button class="button button-primary" data-action="report-ask-send" ${state.reportAskLoading ? 'disabled' : ''}>${state.reportAskLoading ? '<span class="spinner"></span>思考中' : `${icon('play', 15)}发送`}</button>
      </div>
    </div>`;
}

/**
 * 标的档案里的「在管」状态（v0.52.0）
 *
 * 左侧索引按字母排，持仓/观察的票会散落在 192 只里，靠肉眼找很费劲。
 * 这里从 watchlist 读状态，给行加个标记——只认「持有 / 观察」，已清仓/已移除不算在管。
 * watchlist 尚未加载时返回空，页面会在 loadWatchlist 完成后重绘，标记自然出现。
 */
function watchMark(state: AppState, code: string): { cls: string; label: string } {
  const items = state.watchlist?.items || [];
  const hit = items.find((item) => String(item.code || '').toUpperCase() === String(code || '').toUpperCase());
  if (!hit) return { cls: '', label: '' };
  if (hit.state === '持有') return { cls: 'held', label: '持有' };
  if (hit.state === '观察') return { cls: 'watching', label: '观察' };
  return { cls: '', label: '' };
}

/** 距今天数：知识库太久没整理时提示去跑任务 */
function daysSince(stamp: string): number {
  const m = String(stamp || '').match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
  if (!m) return 0;
  const then = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5])).getTime();
  if (!Number.isFinite(then)) return 0;
  return Math.floor((Date.now() - then) / 86400000);
}

function stockBadge(stock: StockNoteMeta): string {
  if (stock.kb_status === 'running' || stock.kb_status === 'queued') {
    return '<span class="ask-stock-flag running" title="知识库整理中">整理中</span>';
  }
  if ((stock.new_entries || 0) > 0) {
    return `<span class="ask-stock-flag new" title="${stock.new_entries} 段新分析待并入">${stock.new_entries}</span>`;
  }
  return `<span class="ask-stock-count" title="${stock.count} 段分析">${stock.count}</span>`;
}

/** 对比模式下左栏行：点一下填 A 槽，再点一只填 B 槽；已入槽的显示 A/B 角标 */
function compareBadge(state: AppState, code: string): string {
  if (state.compareA === code) return '<span class="compare-pick-tag is-a">A</span>';
  if (state.compareB === code) return '<span class="compare-pick-tag is-b">B</span>';
  return '';
}

function stockRow(state: AppState, stock: StockNoteMeta): string {
  const compareMode = state.askMode === 'compare';
  const selected = compareMode
    ? state.compareA === stock.code || state.compareB === stock.code
    : String(state.askStock || '').toUpperCase() === stock.code;
  const mark = watchMark(state, stock.code);
  const stateText = mark.cls === 'held' ? ' · 持仓中' : mark.cls === 'watching' ? ' · 观察中' : '';
  const action = compareMode ? 'compare-pick' : 'ask-stock-select';
  const hint = compareMode ? ' · 点一下放入对比槽' : '';
  return `<button class="ask-stock-row${selected ? ' selected' : ''}${mark.cls ? ' ask-stock-row-' + mark.cls : ''}" data-action="${action}" data-code="${escapeHtml(stock.code)}" aria-pressed="${selected ? 'true' : 'false'}" title="${escapeHtml(stock.name || stock.code)} · ${stock.count} 段分析${stock.curated_at ? ' · 更新于 ' + escapeHtml(formatDateTime(stock.curated_at)) : ' · 尚未整理'}${stateText}${hint}">
    <span class="ask-stock-name">${escapeHtml(stock.name || stock.code)}</span>
    ${mark.label ? `<span class="ask-watch-tag ${mark.cls}">${mark.label}</span>` : ''}
    <span class="ask-stock-code">${escapeHtml(stock.code)}</span>
    ${compareMode ? compareBadge(state, stock.code) : ''}
    ${stockBadge(stock)}
  </button>`;
}

function groupHead(letter: string, count: number, collapsed: boolean): string {
  return `<button class="ask-group-head${collapsed ? ' collapsed' : ''}" data-action="ask-letter-toggle" data-letter="${escapeHtml(letter)}" aria-expanded="${collapsed ? 'false' : 'true'}">
    <span class="ask-group-letter">${escapeHtml(letter)}</span>
    <span class="ask-group-count">${count}</span>
    <span class="ask-group-caret">${icon('chevron', 13)}</span>
  </button>`;
}

function stockListHtml(state: AppState): string {
  const query = state.askQuery.trim().toLowerCase();
  const match = (stock: StockNoteMeta): boolean => (
    !query || `${stock.name} ${stock.code}`.toLowerCase().includes(query)
  );
  const groups = groupStocks(state.askStocks)
    .map((group) => ({ letter: group.letter, items: group.items.filter(match) }))
    .filter((group) => group.items.length);
  const total = state.askStocks.length;
  const segments = state.askStocks.reduce((sum, stock) => sum + stock.count, 0);
  const activeCount = state.askStocks.reduce((n, stock) => n + (watchMark(state, stock.code).cls ? 1 : 0), 0);

  if (!groups.length) {
    return `<div class="ask-report-list"><p class="muted compact">${query ? '没有匹配的标的' : '还没有按个股归集的分析，跑一次任务后再刷新。'}</p></div>`;
  }

  const rail = groups.map((group) => `<button class="ask-letter${state.askLetterCollapsed[group.letter] ? ' collapsed' : ''}" data-action="ask-letter-jump" data-letter="${escapeHtml(group.letter)}" title="${group.letter} 组 ${group.items.length} 只">${escapeHtml(group.letter)}</button>`).join('');

  const body = groups.map((group) => {
    const collapsed = Boolean(state.askLetterCollapsed[group.letter]);
    return `<section class="ask-group" data-letter="${escapeHtml(group.letter)}" id="ask-group-${escapeHtml(group.letter)}">
      ${groupHead(group.letter, group.items.length, collapsed)}
      ${collapsed ? '' : `<div class="ask-group-body">${group.items.map((stock) => stockRow(state, stock)).join('')}</div>`}
    </section>`;
  }).join('');

  return `<div class="ask-list-body">
    <div class="ask-report-list">${body}</div>
    <nav class="ask-letter-rail" aria-label="按首字母跳转">${rail}</nav>
  </div>
  <p class="ask-list-foot"><span>${total} 只标的 · ${segments} 段分析${activeCount ? ` · <span class="ask-foot-active">在管 ${activeCount} 只</span>` : ''}</span><span>${state.askStocksBuiltAt ? `归集于 ${escapeHtml(formatDateTime(state.askStocksBuiltAt))}` : '尚未归集'} · <button class="text-button inline" data-action="ask-stocks-rebuild">重建索引</button></span></p>`;
}

function kbStateBanner(note: StockNoteDetail): string {
  const code = note.code;
  if (note.status === 'running') {
    return `<div class="ask-kb-state running"><span class="spinner"></span><span>正在整理知识库…（首次整理约 10-30 秒，完成后自动刷新）</span></div>`;
  }
  if (note.status === 'queued') {
    return `<div class="ask-kb-state running">${icon('clock', 14)}<span>已排队整理，稍后自动刷新</span></div>`;
  }
  if (note.status === 'error') {
    return `<div class="ask-kb-state error">${icon('alert', 14)}<span>整理失败：${escapeHtml(note.error || '未知错误')}（当前展示上一次结果）</span><button class="text-button" data-action="ask-curate" data-code="${escapeHtml(code)}">重试</button></div>`;
  }
  if (note.status === 'raw') {
    return `<div class="ask-kb-state info">${icon('clock', 14)}<span>尚未二次整理，当前显示由原始记录拼接的初稿。</span><button class="text-button" data-action="ask-curate" data-code="${escapeHtml(code)}">立即整理</button></div>`;
  }
  if ((note.new_entries || 0) > 0) {
    return `<div class="ask-kb-state info">${icon('clock', 14)}<span>有 ${note.new_entries} 段新分析待并入知识库。</span><button class="text-button" data-action="ask-curate" data-code="${escapeHtml(code)}">立即整理</button></div>`;
  }
  if (note.updated_at && daysSince(note.updated_at) >= 3) {
    return `<div class="ask-kb-state info">${icon('clock', 14)}<span>知识库更新于 ${escapeHtml(formatDateTime(note.updated_at))}，行情可能已变化。</span><button class="text-button" data-action="ask-run" data-code="${escapeHtml(code)}">跑一次个股快检</button></div>`;
  }
  return '';
}

type KbTabKey = 'fundamental' | 'technical' | 'timeline';
const KB_TABS: ReadonlyArray<{ key: KbTabKey; label: string }> = [
  { key: 'fundamental', label: '基本面' },
  { key: 'technical', label: '技术面' },
  { key: 'timeline', label: '时间线' },
];
const KB_SUMMARY_TITLES = new Set(['一句话定性', '一句话结论']);

/** 把摘要从正文中提出：新稿是基本面末尾的 H3，旧稿是开头的 H2，展示统一提前。 */
function extractKbSummary(markdown: string): { title: string; summary: string; body: string } {
  const lines = String(markdown || '').replace(/\r\n?/g, '\n').split('\n');
  let start = -1;
  let title = '';
  for (let i = 0; i < lines.length; i += 1) {
    const hit = lines[i].match(/^(#{2,3})\s+(.+?)\s*$/);
    if (hit && KB_SUMMARY_TITLES.has(hit[2].trim())) { start = i; title = hit[2].trim(); break; }
  }
  if (start < 0) return { title: '', summary: '', body: markdown };
  let end = start + 1;
  while (end < lines.length && !/^#{1,6}\s+/.test(lines[end])) end += 1;
  const summary = lines.slice(start + 1, end).join('\n').trim();
  if (!summary) return { title: '', summary: '', body: markdown };
  const body = [...lines.slice(0, start), ...lines.slice(end)].join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return { title, summary, body };
}

/** 旧稿 / 原始时间线：只剥掉文首 H1 与引用元信息（界面另有标题与来源行），正文一行不丢。 */
function splitKbEnvelope(markdown: string): { scope: string; body: string } {
  const lines = String(markdown || '').replace(/\r\n?/g, '\n').split('\n');
  const scope: string[] = [];
  const body: string[] = [];
  let titleRemoved = false;
  let inLead = true;
  for (const line of lines) {
    if (inLead) {
      if (!titleRemoved && /^#\s+\S/.test(line)) { titleRemoved = true; continue; }
      if (/^#{2,6}\s+/.test(line)) { inLead = false; body.push(line); continue; }
      const quote = line.match(/^>\s?(.*)$/);
      if (quote) { if (quote[1].trim()) scope.push(quote[1].trim()); continue; }
      if (!line.trim()) continue;
      inLead = false;
    }
    body.push(line);
  }
  return { scope: scope.join(' ').trim(), body: body.join('\n').trim() };
}

function countSubsections(markdown: string): number {
  return (String(markdown || '').match(/^###\s+\S/gm) || []).length;
}

function countListUnderHeading(markdown: string, title: string): number {
  const lines = String(markdown || '').replace(/\r\n?/g, '\n').split('\n');
  let inside = false;
  let count = 0;
  for (const line of lines) {
    const heading = line.match(/^#{2,4}\s+(.+?)\s*$/);
    if (heading) {
      if (inside) break;
      inside = heading[1].trim() === title;
      continue;
    }
    if (inside && /^\s*(?:[-*+]|\d+[.)])\s+/.test(line)) count += 1;
  }
  return count;
}

function kbChartGallery(charts: string[]): string {
  if (!charts.length) return '';
  const limit = 12;
  const items = charts.slice(0, limit).map((chart) => `<figure class="kb-chart"><img class="report-chart" data-chart-path="${escapeHtml(chart)}" alt="${escapeHtml(fileName(chart))}" title="点击放大" loading="lazy" /><figcaption>${escapeHtml(fileName(chart))}</figcaption></figure>`).join('');
  const count = charts.length > limit ? `最近 ${limit} / 共 ${charts.length} 张` : `${charts.length} 张`;
  return `<section class="kb-charts" aria-label="相关图表"><div class="kb-charts-head"><strong>${icon('chart', 14)}相关图表</strong><small>${escapeHtml(count)} · 点图放大</small></div><div class="kb-chart-grid">${items}</div></section>`;
}

function kbSummaryHtml(title: string, summary: string): string {
  if (!summary) return '';
  return `<section class="kb-summary" aria-label="${escapeHtml(title)}"><div class="kb-summary-label">${icon('sparkles', 14)}<span>${escapeHtml(title)}</span><small>摘自整理稿</small></div><div class="kb-summary-text">${renderMarkdown(summary)}</div></section>`;
}

/** 整理稿正文：沿用 renderMarkdown，只给表格加键盘/窄屏滚动提示，并区分「风险点 / 待核实」标题。 */
function kbArticleHtml(markdown: string): string {
  return renderMarkdown(markdown)
    .replace(/<div class="table-scroll">/g, '<p class="kb-table-hint">左右滑动查看完整表格</p><div class="table-scroll" tabindex="0" role="region" aria-label="可横向滚动的数据表格">')
    .replace(/<h4>风险点<\/h4>/g, '<h4 class="kb-heading-risk">风险点</h4>')
    .replace(/<h3>待核实<\/h3>/g, '<h3 class="kb-heading-verify">待核实</h3>')
    .replace(/<h4>待核实<\/h4>/g, '<h4 class="kb-heading-verify">待核实</h4>');
}

function kbReading(state: AppState, note: StockNoteDetail): string {
  const raw = String(note.markdown || '');
  const charts = state.askCharts || [];
  const emptyPanel = '<p class="kb-panel-empty">这一段暂无内容，可在「重新整理」后补上。</p>';
  if (isSplitStockNote(raw)) {
    const view = parseStockNote(raw);
    const activeKey: KbTabKey = KB_TABS.some((tab) => tab.key === state.askKbTab) ? state.askKbTab : 'fundamental';
    const rawTabs = Object.fromEntries(view.tabs.map((tab) => [tab.key, tab.markdown])) as Record<KbTabKey, string>;
    const fundamental = extractKbSummary(rawTabs.fundamental || '');
    const hintOf = (key: KbTabKey): string => {
      const text = rawTabs[key] || '';
      if (key === 'fundamental') {
        const count = countSubsections(extractKbSummary(text).body);
        return count ? `${count} 个小节` : '核心判断';
      }
      if (key === 'technical') {
        const parts: string[] = [];
        const count = countSubsections(text);
        if (count) parts.push(`${count} 个小节`);
        if (charts.length) parts.push(`${charts.length} 张图`);
        return parts.join(' · ') || '走势与纪律';
      }
      const pending = countListUnderHeading(text, '待核实');
      if (pending > 0) return `待核实 ${pending} 项`;
      if (/^###\s*待核实\s*$/m.test(text)) return '含待核实';
      return '按时间回看';
    };
    const tabsHtml = KB_TABS.map((tab) => {
      const on = tab.key === activeKey;
      return `<button type="button" class="kb-tab${on ? ' is-active' : ''}" role="tab" id="kb-tab-${tab.key}" aria-selected="${on ? 'true' : 'false'}" aria-controls="kb-panel-${tab.key}" tabindex="${on ? '0' : '-1'}" data-action="ask-kb-tab" data-tab="${tab.key}" data-field="ask-kb-tab-${tab.key}"><span class="kb-tab-label">${escapeHtml(tab.label)}</span><span class="kb-tab-hint">${escapeHtml(hintOf(tab.key))}</span></button>`;
    }).join('');
    const panelsHtml = KB_TABS.map((tab) => {
      const on = tab.key === activeKey;
      let html = '';
      if (tab.key === 'fundamental') {
        const bodyHtml = kbArticleHtml(fundamental.body);
        html = kbSummaryHtml(fundamental.title, fundamental.summary)
          + (bodyHtml ? `<div class="markdown-body kb-article">${bodyHtml}</div>` : (!fundamental.summary ? emptyPanel : ''));
      } else if (tab.key === 'technical') {
        const bodyHtml = kbArticleHtml(rawTabs.technical || '');
        html = kbChartGallery(charts) + (bodyHtml ? `<div class="markdown-body kb-article">${bodyHtml}</div>` : (charts.length ? '' : emptyPanel));
      } else {
        const bodyHtml = kbArticleHtml(rawTabs.timeline || '');
        html = bodyHtml ? `<div class="markdown-body kb-article">${bodyHtml}</div>` : emptyPanel;
      }
      return `<section class="kb-panel" id="kb-panel-${tab.key}" role="tabpanel" aria-labelledby="kb-tab-${tab.key}" data-kb-panel="${tab.key}"${on ? '' : ' hidden'}>${html}</section>`;
    }).join('');
    const scope = view.scope ? `<p class="kb-doc-scope">${icon('file', 13)}<span>${escapeHtml(view.scope)}</span></p>` : '';
    return `<article class="panel kb-reading" id="kb-doc" aria-label="整理稿">
      <header class="kb-doc-head"><div class="kb-doc-title">${icon('book', 16)}<span>整理稿</span><span class="kb-doc-kind">结构化整理稿</span></div>${scope}</header>
      <div class="kb-tabs" role="tablist" aria-label="整理稿分栏">${tabsHtml}</div>
      <div class="kb-doc-body">${panelsHtml}</div>
    </article>`;
  }
  const envelope = splitKbEnvelope(raw);
  const extracted = extractKbSummary(envelope.body);
  const bodyHtml = kbArticleHtml(extracted.body);
  const kind = note.status === 'raw' ? '原始时间线' : '完整稿';
  const scope = envelope.scope ? `<p class="kb-doc-scope">${icon('file', 13)}<span>${escapeHtml(envelope.scope)}</span></p>` : '';
  const content = kbSummaryHtml(extracted.title, extracted.summary)
    + (bodyHtml ? `<div class="markdown-body kb-article">${bodyHtml}</div>` : (!extracted.summary && !charts.length ? emptyPanel : ''))
    + kbChartGallery(charts);
  return `<article class="panel kb-reading" id="kb-doc" aria-label="整理稿">
    <header class="kb-doc-head"><div class="kb-doc-title">${icon('book', 16)}<span>整理稿</span><span class="kb-doc-kind">${kind}</span></div>${scope}</header>
    <div class="kb-doc-body">${content}</div>
  </article>`;
}

function kbPicker(state: AppState, selected: string): string {
  const sorted = state.askStocks.slice().sort((a, b) => compareStockName(a.name || a.code, b.name || b.code));
  const known = sorted.some((stock) => String(stock.code).toUpperCase() === selected);
  const options = sorted.map((stock) => {
    const mark = watchMark(state, stock.code);
    return `<option value="${escapeHtml(stock.code)}"${String(stock.code).toUpperCase() === selected ? ' selected' : ''}>${escapeHtml(stock.name || stock.code)} · ${escapeHtml(stock.code)}${mark.label ? ' · ' + mark.label : ''}</option>`;
  }).join('');
  const extra = selected && !known ? `<option value="${escapeHtml(selected)}" selected>${escapeHtml(selected)}</option>` : '';
  return `<label class="kb-mobile-picker"><span>切换标的</span><select data-kb-picker aria-label="切换标的">${options}${extra}</select></label>`;
}

function kbStatusChip(note: StockNoteDetail, stale: boolean): string {
  if (note.status === 'running') return `<span class="kb-chip is-busy"><span class="spinner"></span>整理中</span>`;
  if (note.status === 'queued') return `<span class="kb-chip is-busy">${icon('clock', 12)}排队整理中</span>`;
  if (note.status === 'error') return `<span class="kb-chip is-bad">${icon('alert', 12)}整理失败</span>`;
  if (note.status === 'raw') return `<span class="kb-chip is-neutral">${icon('file', 12)}原始初稿</span>`;
  if ((note.new_entries || 0) > 0) return `<span class="kb-chip is-warn">${icon('clock', 12)}${note.new_entries} 段待并入</span>`;
  if (!note.updated_at) return `<span class="kb-chip is-neutral">尚未整理</span>`;
  if (stale) return `<span class="kb-chip is-warn">${icon('clock', 12)}可能滞后</span>`;
  return `<span class="kb-chip is-good">${icon('check', 12)}已整理</span>`;
}

function kbHero(state: AppState, note: StockNoteDetail, code: string, name: string): string {
  const mark = watchMark(state, code);
  const stale = Boolean(note.updated_at) && daysSince(note.updated_at) >= 3;
  const count = Number.isFinite(Number(note.count)) ? Number(note.count) : (note.entries?.length || 0);
  const charts = state.askCharts || [];
  const focusTitle = `全屏专注阅读整理稿${charts.length ? `与 ${charts.length} 张相关图表` : ''}`;
  return `<section class="panel kb-hero">
    <div class="kb-hero-head">
      <div class="kb-identity">
        <div class="kb-title-row"><h2 class="kb-name">${escapeHtml(name)}</h2><span class="kb-code-pill">${escapeHtml(code)}</span>${mark.label ? `<span class="kb-watch-tag ${mark.cls}">${escapeHtml(mark.label)}</span>` : ''}${kbStatusChip(note, stale)}</div>
        <p class="kb-meta"><span>${icon('clock', 13)}${note.updated_at ? `更新于 ${escapeHtml(formatDateTime(note.updated_at))}` : '尚未整理'}</span><span>${count} 段分析</span><span>整理模型 ${escapeHtml(shortModel(note.model))}</span></p>
      </div>
      <div class="kb-actions">
        <button type="button" class="button button-primary kb-ask-jump" data-action="kb-ask-jump" title="定位到追问区并把光标放进输入框">${icon('chat', 15)}追问知识库</button>
        <button class="button button-secondary" data-action="ask-kb-expand" title="${escapeHtml(focusTitle)}">${icon('book', 15)}专注阅读</button>
        <button class="button button-secondary" data-action="ask-curate" data-code="${escapeHtml(code)}" title="重新生成这份整理稿">${icon('refresh', 15)}重新整理</button>
        <button class="button button-secondary" data-action="ask-run" data-code="${escapeHtml(code)}" title="跑一次个股快检，完成后并入知识库">${icon('sparkles', 15)}更新数据</button>
      </div>
    </div>
    ${kbStateBanner(note)}
  </section>`;
}

function kbAskRail(state: AppState, code: string, name: string): string {
  return `<aside class="panel kb-ask-rail" id="kb-ask-panel" aria-label="追问知识库">
    <header class="kb-ask-head"><div class="kb-ask-heading">${icon('chat', 16)}<h3>追问知识库</h3></div><p>回答只依据当前整理稿；没覆盖的会明说「未涉及」。</p></header>
    <div class="ask-thread kb-ask-thread" id="ask-thread">${threadHtml(state, code, name)}</div>
    ${state.askError ? `<div class="inline-warning">${icon('alert', 15)}${escapeHtml(state.askError)}</div>` : ''}
    <div class="kb-ask-compose">
      <div class="ask-compose">
        <textarea data-field="ask-input" rows="2" aria-label="就这只股票的知识库提问" placeholder="就这只股票的知识库提问…">${escapeHtml(state.askDraft || '')}</textarea>
        <button class="button button-primary" data-action="ask-send" ${state.askLoading ? 'disabled' : ''}>${state.askLoading ? '<span class="spinner"></span>思考中' : `${icon('play', 15)}发送`}</button>
      </div>
      <p class="kb-compose-hint">Enter 发送 · Shift+Enter 换行</p>
    </div>
  </aside>`;
}

function mainPane(state: AppState): string {
  const code = String(state.askStock || '').toUpperCase();
  const stock = state.askStocks.find((item) => String(item.code).toUpperCase() === code);
  const note = state.askNote;
  if (!code) {
    return `<div class="kb-detail"><section class="panel kb-placeholder">${emptyState('选择一只股票', '从左侧按名称或首字母索引找到标的，先读整理稿，再就这份知识库追问。', 'chat')}</section></div>`;
  }
  if (state.askNoteLoading && !note) {
    return `<div class="kb-detail"><section class="panel kb-placeholder"><div class="ask-kb-loading"><span class="spinner"></span><span>正在读取 ${escapeHtml(stock?.name || code)} 的知识库…</span></div></section></div>`;
  }
  if (state.askNoteError && !note) {
    return `<div class="kb-detail">${state.askStocks.length ? kbPicker(state, code) : ''}<section class="panel kb-placeholder">${emptyState('知识库读取失败', state.askNoteError, 'alert')}<button class="button button-secondary" data-action="ask-stock-select" data-code="${escapeHtml(code)}">${icon('refresh', 15)}重新读取</button></section></div>`;
  }
  if (!note) {
    return `<div class="kb-detail">${state.askStocks.length ? kbPicker(state, code) : ''}<section class="panel kb-placeholder">${emptyState('暂无内容', '该标的还没有可展示的知识库。', 'chat')}</section></div>`;
  }
  const name = note.name || stock?.name || code;
  return `<div class="kb-detail">
    ${state.askStocks.length ? kbPicker(state, code) : ''}
    ${kbHero(state, note, code, name)}
    <div class="kb-workspace">${kbReading(state, note)}${kbAskRail(state, code, name)}</div>
  </div>`;
}

function shortModel(model: string): string {
  const raw = String(model || '').trim();
  if (!raw || raw === 'inherit') return '继承宿主';
  const at = raw.lastIndexOf('@');
  const base = at > 0 ? raw.slice(0, at) : raw;
  const effort = at > 0 ? raw.slice(at + 1) : '';
  const parts = base.split('/');
  const tail = parts[parts.length - 1] || base;
  return effort ? `${tail}@${effort}` : tail;
}

// ===== 同口径对比（v0.77.0）=====
// 只排版、不计算：数字全部来自服务端 compare_pack.js（同一 as-of、不复权 daily），
// 胜负由服务端规则判定。前端唯一做的取舍是"缺数据显示 —"，绝不补 0、不估算。

const cmpNum = (v: number | null | undefined, digits = 2): string =>
  (v === null || v === undefined || !Number.isFinite(v)) ? '—' : v.toFixed(digits);

/** 资金用万元，过亿折成亿——读数字是为了抓量级，不是为了精确到个位 */
const cmpWan = (v: number | null | undefined): string => {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  const abs = Math.abs(v);
  if (abs >= 10000) return (v / 10000).toFixed(2) + ' 亿';
  return v.toFixed(0) + ' 万';
};

const DIM_UNIT: Record<string, string> = {
  position: '回撤%', momentum: '超额%', flow: '20日净流入', valuation: 'PE_TTM', quality: 'ROE%', plan: '赔率',
};

const GATE_LABEL: Record<string, string> = {
  H1: '权重上限', H2: '失效条件', H3: '赔率/止损', H4: '目标价', STOP: '止损偏离',
};

/** 胜者代码 → 名称；查不到就退回代码，避免出现 "undefined 领先" */
function cmpName(stocks: CompareStock[], code: string | null): string {
  if (!code) return '不判';
  const hit = stocks.find((s) => s.code === code);
  return hit ? hit.name : code;
}

function dimText(dim: CompareDim, v: number | undefined): string {  if (v === undefined || v === null || !Number.isFinite(v)) return '—';
  if (dim.key === 'flow') return cmpWan(v);
  if (dim.key === 'plan') return v.toFixed(2) + ':1';
  if (dim.key === 'valuation') return v.toFixed(1);
  return v.toFixed(2) + '%';
}

function compareSlot(state: AppState, slot: 'a' | 'b'): string {
  const code = slot === 'a' ? state.compareA : state.compareB;
  const stock = state.askStocks.find((item) => item.code === code);
  const name = stock?.name || (state.compareResult?.stocks || []).find((item) => item.code === code)?.name || '';
  if (!code) {
    return `<div class="compare-slot empty">
      <span class="compare-slot-tag">${slot.toUpperCase()}</span>
      <span class="compare-slot-hint">点左侧标的选择</span>
    </div>`;
  }
  return `<div class="compare-slot filled">
    <span class="compare-slot-tag">${slot.toUpperCase()}</span>
    <span class="compare-slot-name">${escapeHtml(name || code)}<span class="ask-code">${escapeHtml(code)}</span></span>
    <button class="icon-button small" data-action="compare-clear" data-slot="${slot}" title="移出这个槽位" aria-label="移出这个槽位">${icon('close', 13)}</button>
  </div>`;
}

/** 现价时点标签：实时价标「实时 MM-DD HH:MM」，否则标「收盘 YYYYMMDD」——数据滞后就必须写在脸上 */
function priceTag(stock: CompareStock): string {
  if (stock.price_live) {
    const t = String(stock.price_time || '').replace(/\D/g, '');
    if (t.length >= 12) return `实时 ${t.slice(4, 6)}-${t.slice(6, 8)} ${t.slice(8, 10)}:${t.slice(10, 12)}`;
    return '实时';
  }
  return `收盘 ${String(stock.asof || '')}`;
}

function comparePlanCell(stock: CompareStock): string {
  const p = stock.plan;
  const rows = [
    ['现价', `${cmpNum(stock.price, 3)}${stock.price_chg_pct === null || stock.price_chg_pct === undefined ? '' : `（${stock.price_chg_pct > 0 ? '+' : ''}${cmpNum(stock.price_chg_pct, 2)}%）`} · ${priceTag(stock)}`],
    ['生效止损', p.eff_stop === null ? '未设' : `${cmpNum(p.eff_stop, 3)} · ${p.eff_stop_src}`],
    ['目标价', p.target === null ? '未设（赔率不可算）' : cmpNum(p.target, 3)],
    ['赔率', p.odds === null ? '—' : `${cmpNum(p.odds, 2)}:1`],
    ['权重/可加', p.held ? `${cmpNum(p.weight_pct, 2)}% / 还能加 ${cmpNum(p.room_pct, 2)}%` : `空仓 / 最多可建 ${cmpNum(p.room_pct, 2)}%`],
    ['买区', p.buy_low === null && p.buy_high === null ? '—' : `${cmpNum(p.buy_low, 2)}–${cmpNum(p.buy_high, 2)}`],
  ];
  return `<div class="compare-plan">
    <div class="compare-plan-head">${escapeHtml(stock.name)}<span class="ask-code">${escapeHtml(stock.code)}</span></div>
    <dl>${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${escapeHtml(v)}</dd></div>`).join('')}</dl>
    <p class="compare-plan-note">${p.stance ? `立场：${escapeHtml(p.stance)}` : '立场：—'}${p.concl_ts ? ` · 结论 ${escapeHtml(p.concl_ts.slice(0, 16).replace('T', ' '))}` : ''}</p>
  </div>`;
}

function compareResultHtml(state: AppState, result: CompareResponse): string {
  const stocks = result.stocks || [];
  const verdict = result.verdict;
  const leader = stocks
    .slice()
    .sort((a, b) => (verdict.score[b.code] || 0) - (verdict.score[a.code] || 0))[0];
  const winCounts = stocks.map((s) => verdict.score[s.code] || 0);
  const tied = new Set(winCounts).size === 1 && winCounts.length > 1;

  const verdictCard = `<div class="compare-verdict">
    <div class="compare-verdict-main">
      <span class="compare-verdict-label">${tied ? '打平' : '规则判定'}</span>
      <strong>${tied ? '六维打平，看硬约束' : escapeHtml(cmpName(stocks, leader ? leader.code : null)) + ' 领先'}</strong>
      <span class="compare-verdict-score">${stocks.map((s) => `${escapeHtml(s.name)} ${verdict.score[s.code] || 0} 胜`).join(' · ')}</span>
    </div>
    <p class="compare-verdict-hint">${escapeHtml(verdict.summary_hint || '')}</p>
  </div>`;

  const head = `<tr><th>维度</th>${stocks.map((s) => `<th>${escapeHtml(s.name)}</th>`).join('')}<th>判定</th></tr>`;
  const rows = (verdict.dims || []).map((dim) => {
    const cells = stocks.map((s) => {
      const win = dim.winner === s.code;
      return `<td class="compare-cell${win ? ' win' : ''}">${escapeHtml(dimText(dim, dim.values[s.code]))}${win ? ' <span class="compare-win-tag">胜</span>' : ''}</td>`;
    }).join('');
    const winnerName = dim.winner ? cmpName(stocks, dim.winner) : (dim.note || '不判');
    return `<tr><th>${escapeHtml(dim.label)}<span class="compare-dim-unit">${escapeHtml(DIM_UNIT[dim.key] || '')}</span></th>${cells}<td class="compare-dim-note">${escapeHtml(winnerName)}</td></tr>`;
  }).join('');

  const gates = (verdict.gates || []) as CompareGate[];
  const gateHtml = gates.length
    ? `<div class="compare-gates">
        <div class="compare-section-title">先过硬约束<span class="muted compact">（规则判定，模型无权豁免）</span></div>
        ${gates.map((g) => `<div class="compare-gate is-${g.level}">
          <span class="compare-gate-rule">${escapeHtml(GATE_LABEL[g.rule] || g.rule)}</span>
          <span class="compare-gate-name">${escapeHtml(g.name)}</span>
          <span class="compare-gate-text">${escapeHtml(g.text)}</span>
        </div>`).join('')}
      </div>`
    : '<p class="compare-no-gate">没有触发硬约束；剩下的就是估值与节奏的取舍。</p>';

  const charts = result.charts || [];
  const chartsHtml = charts.length
    ? `<div class="compare-charts">
        <div class="compare-section-title">图表<span class="muted compact">（对比柱图 + 每只票 K 线，点图放大）</span></div>
        <div class="compare-chart-grid">${charts.map((c) => `<figure class="compare-chart"><img class="report-chart" data-chart-path="${escapeHtml(c.path)}" data-chart-fresh="1" alt="${escapeHtml(c.code ? c.code + ' K 线' : '多标的对比')}" title="点击放大" loading="lazy" /><figcaption>${escapeHtml(c.code ? c.code + ' · K 线' : '多标的对比')}</figcaption></figure>`).join('')}</div>
      </div>`
    : '';

  const answer = result.answer
    ? `<div class="compare-answer ask-markdown">${result.answerSource === 'rule' ? `<p class="compare-answer-rule">${icon('alert', 15)}规则生成（模型未返回：${escapeHtml(result.answerError || '未知原因')}）</p>` : ''}${renderMarkdown(result.answer)}</div>`
    : `<div class="compare-answer-missing">${icon('alert', 15)}<div><strong>解释没出来</strong><p>${escapeHtml(result.answerError || '模型不可用')}。上面的事实表与规则判定仍然有效，可以先用它们做判断，或稍后重试。</p></div></div>`;

  const thread = state.compareThread.length
    ? `<div class="compare-thread">${state.compareThread.map((turn) => `<div class="ask-turn ask-${turn.role}">
        <span class="ask-role">${turn.role === 'user' ? '你' : '助手'}</span>
        <div class="ask-bubble${turn.role === 'assistant' ? ' ask-markdown' : ''}">${turn.role === 'assistant' ? renderMarkdown(turn.text) : escapeHtml(turn.text).replace(/\n/g, '<br/>')}</div>
      </div>`).join('')}</div>`
    : '';

  const follow = `<div class="compare-follow">
    ${thread}
    <div class="ask-compose">
      <textarea data-field="compare-follow" rows="2" placeholder="继续问这一对：例如「如果我必须今天动手，先做哪一步？」（会带上上一轮结论，数字仍只来自同口径事实）">${escapeHtml(state.compareFollowDraft || '')}</textarea>
      <button class="button button-primary" data-action="compare-send" ${state.compareSending ? 'disabled' : ''}>${state.compareSending ? '<span class="spinner"></span>追问中' : `${icon('play', 15)}追问`}</button>
    </div>
  </div>`;

  const anyLive = stocks.some((s) => s.price_live);
  const footer = `<p class="compare-foot">as-of ${escapeHtml(result.asof)} · 现价 ${anyLive ? '盘中实时（腾讯）' : '日线收盘'} · 价格口径 ${result.price_basis === 'unadj' ? '不复权' : escapeHtml(result.price_basis)} · 数据源 Tushare ${escapeHtml(result.stocks[0]?.fina_end_date ? `（财务截止 ${result.stocks[0].fina_end_date}）` : '')}${result.warnings?.length ? ` · 注意：${escapeHtml(result.warnings.join('；'))}` : ''}</p>`;

  return `${verdictCard}
    <div class="compare-plans">${stocks.map((s) => comparePlanCell(s)).join('')}</div>
    <div class="table-scroll compare-table-wrap"><table class="data-table compare-table"><thead>${head}</thead><tbody>${rows}</tbody></table></div>
    ${gateHtml}
    ${chartsHtml}
    <div class="compare-section-title">让模型读一遍</div>
    ${answer}
    ${follow}
    ${footer}`;
}

function compareHint(state: AppState): string {
  if (state.compareA && state.compareB && state.compareA === state.compareB) {
    return `<div class="inline-warning">${icon('alert', 15)}两侧是同一只标的，换一只再比。</div>`;
  }
  return `<div class="compare-hint">${icon('layers', 20)}<div><strong>怎么比</strong><p>左侧点一只放进 A，再点一只放进 B。对比会先把两只票拉齐到<b>同一个交易日</b>，用同一口径算价格位置、动量、资金、估值、质量、计划与赔率；胜负按规则判，模型只负责把差异讲成人话，不允许改数字。</p><p class="muted compact">常用入口：持仓工作区和标的档案的「加入对比」会把标的直接填进 A 槽。</p></div></div>`;
}

function comparePane(state: AppState): string {
  const ready = Boolean(state.compareA && state.compareB && state.compareA !== state.compareB);
  const result = state.compareResult;
  return `<section class="panel ask-main compare-main">
    <div class="compare-slots">
      ${compareSlot(state, 'a')}
      <button class="icon-button compare-swap" data-action="compare-swap" title="交换 A / B" aria-label="交换 A / B" ${ready ? '' : 'disabled'}>${icon('refresh', 14)}</button>
      ${compareSlot(state, 'b')}
    </div>
    <div class="compare-ask">
      <textarea data-field="compare-question" rows="2" placeholder="默认：结合我当前的持仓、现金与纪律，如果只能选一只买，选谁？先做什么？">${escapeHtml(state.compareQuestion || '')}</textarea>
      <div class="compare-actions">
        <button class="button button-primary" data-action="compare-run" ${ready && !state.compareLoading ? '' : 'disabled'}>${state.compareLoading ? '<span class="spinner"></span>对比中' : `${icon('sparkles', 15)}开始对比`}</button>
        <button class="button button-secondary" data-action="compare-facts" ${ready && !state.compareLoading ? '' : 'disabled'}>${icon('database', 15)}只看数据</button>
        <span class="muted compact">「只看数据」不调模型、0 token；「开始对比」会调一次模型（约 30–90 秒）。</span>
      </div>
      ${result ? `<div class="compare-actions">
        <button class="button button-secondary" data-action="compare-deep" ${state.compareLoading ? 'disabled' : ''}>${icon('layers', 15)}升级为深度对比</button>
        <span class="muted compact">走完整流水线（消息 → 深度 → 总判断），出正式报告并落档；耗时几分钟、消耗额度，适合真要下单前。</span>
      </div>` : ''}
    </div>
    ${state.compareError ? `<div class="inline-warning">${icon('alert', 15)}${escapeHtml(state.compareError)}</div>` : ''}
    ${result ? compareResultHtml(state, result) : compareHint(state)}
  </section>`;
}

/** 页内模式切换：知识库（默认）/ 对比。不新增导航页——两个模式共用左栏标的索引。 */
function modeTabs(state: AppState): string {
  const tab = (mode: 'kb' | 'compare', label: string, hint: string): string => `<button class="ask-mode-tab${state.askMode === mode ? ' active' : ''}" data-action="ask-mode" data-mode="${mode}" title="${escapeHtml(hint)}">${label}</button>`;
  const hint = state.askMode === 'compare'
    ? '点左侧标的填 A 槽，再点一只填 B 槽'
    : '先读整理稿，再就这份知识库追问';
  return `<div class="ask-modes"><div class="ask-mode-group">${tab('kb', '知识库', '按股票归档的知识库答疑')}${tab('compare', '对比', '两只票同口径对比')}</div><span class="ask-mode-hint">${escapeHtml(hint)}</span></div>`;
}

export function renderAsk(state: AppState): string {
  const list = `<aside class="panel ask-list">
    <div class="search-field">${icon('search', 16)}<input data-field="ask-query" value="${escapeHtml(state.askQuery)}" placeholder="搜索股票名称或代码" aria-label="搜索标的" /></div>
    ${state.askStocks.length
      ? stockListHtml(state)
      : `<div class="ask-list-body"><div class="ask-report-list"><p class="muted compact">${state.askStocksLoading ? '正在读取知识库清单…' : '还没有可展示的个股知识库，先跑一次任务。'}</p></div></div>
        ${state.askStocksError ? `<p class="ask-list-foot">知识库不可用：${escapeHtml(state.askStocksError)}</p>` : ''}`}
  </aside>`;
  const head = state.askMode === 'compare'
    ? pageHeader('同口径对比', '两只票拉齐到同一交易日、同一价格口径再比：价格位置、趋势动量、资金、估值、质量、计划与赔率。数字来自 Tushare，胜负按规则判——模型只解读，不许改数。')
    : pageHeader('个股知识库', '按股票归档的整理稿、时间线与待核实事项：先读原文，再就这份知识库追问。持仓/观察标的在索引里高亮。');
  const main = state.askMode === 'compare' ? comparePane(state) : mainPane(state);
  return `<div class="kb-page ${state.askMode === 'compare' ? 'kb-compare-mode' : 'kb-knowledge-mode'}">${head}${modeTabs(state)}<div class="ask-layout">${list}${main}</div></div>`;
}

/** 配对写入 localStorage（main.ts 填槽/清槽后调用） */
export function saveComparePair(a: string, b: string): void {
  try { window.localStorage.setItem(COMPARE_PAIR_STORE, JSON.stringify({ a, b })); } catch { /* 隐私模式忽略 */ }
}
