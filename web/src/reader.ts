import { api } from './api';
import { errorState, loadingBlock } from './components';
import { escapeHtml, fileName } from './format';
import { hydrateCharts, renderMarkdown } from './markdown';
import {
  anchorText, applyConclusions, candidateExcerpt, countCandidatesFromSelectStage, formatReportTime,
  parseReportBrief, parseStages, stageAnchors,
} from './report-brief';
import type { CandidateBrief, ReportBrief, ReportStage } from './report-brief';

let requestSerial = 0;
let previousFocus: HTMLElement | null = null;

type RpTab = 'brief' | 'full' | 'charts';
type RpDrawerMode = 'stage' | 'tech' | 'diag';

const rp2: {
  path: string;
  brief: ReportBrief | null;
  tab: RpTab;
  selectedCode: string;
  drawerOpen: boolean;
  drawerMode: RpDrawerMode;
  stageKey: string;
  stageFull: boolean;
  scrollTop: number;
  universe?: number;
  copiedAt?: number;
  retrying?: boolean;
  retryError?: string;
} = {
  path: '', brief: null, tab: 'brief', selectedCode: '', drawerOpen: false, drawerMode: 'stage', stageKey: '', stageFull: false, scrollTop: 0,
};

function readerElement(): HTMLElement {
  return document.getElementById('reader')!;
}

export function closeReader(): void {
  requestSerial += 1;
  const reader = readerElement();
  reader.hidden = true;
  rp2.brief = null; rp2.drawerOpen = false; rp2.path = ''; rp2.retrying = false; rp2.retryError = '';
  reader.querySelector('.reader-panel')?.classList.remove('reader-plan2');
  document.body.classList.remove('reader-open');
  previousFocus?.focus({ preventScroll: true });
  previousFocus = null;
}

/** 图表画廊：报告阅读器与个股知识库放大层共用（v0.53.0） */
function chartGallery(charts: string[], label: string): string {
  if (!charts.length) return '';
  const items = charts.slice(0, 12).map((chart) =>
    `<img class="report-chart" data-chart-path="${escapeHtml(chart)}" alt="${escapeHtml(fileName(chart))}" title="${escapeHtml(fileName(chart))}" loading="lazy" />`,
  ).join('');
  const count = charts.length > 12 ? `最近 12 / 共 ${charts.length} 张` : `${charts.length} 张`;
  return `<section class="reader-chart-gallery"><h3>${escapeHtml(label)} · ${count}</h3><div class="reader-chart-grid">${items}</div></section>`;
}

/** 直接渲染一段 Markdown（不读文件）：用于「放大查看」知识库这类已有内容的场景
 *  charts 为该标的归集到的图表路径，会作为画廊放在知识库正文之前。
 *  v0.58.0 起：两段式知识库（同时有 `## 基本面` 与 `## 技术面`）自动改走页签视图；
 *  存量旧稿（7 段结构与只吐了一半的稿子）照旧原样渲染，不出页签、不报错。 */
export function openMarkdown(title: string, markdown: string, meta = '', charts: string[] = []): void {
  if (isSplitStockNote(markdown)) { openStockNote(title, markdown, meta, charts); return; }
  requestSerial += 1;
  const reader = readerElement();
  const content = document.getElementById('readerContent')!;
  reader.querySelector('.reader-panel')?.classList.remove('reader-plan2');
  previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  document.getElementById('readerTitle')!.textContent = title;
  document.getElementById('readerMeta')!.textContent = meta;
  content.innerHTML = `${chartGallery(charts, '相关图表')}<article class="markdown-body">${renderMarkdown(markdown) || '<p>内容为空。</p>'}</article>`;
  content.scrollTop = 0;
  reader.hidden = false;
  document.body.classList.add('reader-open');
  document.getElementById('readerClose')!.focus({ preventScroll: true });
  void hydrateCharts(content);
}

/** 个股知识库的三个页签：基本面 / 技术面 / 时间线（`## 待核实` 等收尾段并入时间线，保证不丢段） */
const NOTE_TABS: ReadonlyArray<{ key: string; label: string }> = [
  { key: 'fundamental', label: '基本面' },
  { key: 'technical', label: '技术面' },
  { key: 'timeline', label: '时间线' },
];

export interface StockNoteTab { key: string; label: string; markdown: string }
export interface StockNoteView { scope: string; tabs: StockNoteTab[] }

/** 二级标题归一成哪一段（认不出的返回空串，仍归进时间线页签，保证不丢内容） */
function sectionName(title: string): string {
  const clean = String(title || '').replace(/[【】\[\]（）()「」《》\s]/g, '').replace(/^[0-9一二三四五六七八九十]+[、.．：:)）]/, '');
  if (clean.includes('基本面')) return '基本面';
  if (clean.includes('技术面')) return '技术面';
  if (clean.startsWith('时间线')) return '时间线';
  if (clean.startsWith('待核实')) return '待核实';
  return '';
}

/** 二级标题归到哪个页签：认不出的一律进时间线，宁可多收也不丢内容 */
function tabKeyOf(title: string): string {
  const name = sectionName(title);
  if (name === '基本面') return 'fundamental';
  if (name === '技术面') return 'technical';
  return 'timeline';
}

/** 两段式知识库的判定：必须同时存在 `## 基本面` 与 `## 技术面`。
 *  只有一段（模型吐了半截）或旧版 7 段结构都返回 false —— 页签是渐进增强，不是硬切换。 */
export function isSplitStockNote(markdown: string): boolean {
  const text = String(markdown || '');
  return /^##\s*基本面\s*$/m.test(text) && /^##\s*技术面\s*$/m.test(text);
}

/** 按 `##` 二级标题把知识库切成三页签（纯解析，不碰 DOM，便于单测） */
export function parseStockNote(markdown: string): StockNoteView {
  const lines = String(markdown || '').replace(/\r\n?/g, '\n').split('\n');
  const scope: string[] = [];
  const bodies: Record<string, string[]> = { fundamental: [], technical: [], timeline: [] };
  const seen: Record<string, Set<string>> = { fundamental: new Set(), technical: new Set(), timeline: new Set() };
  let current = '';
  for (const line of lines) {
    const section = line.match(/^##\s+(.+?)\s*$/);
    if (section) {
      const key = tabKeyOf(section[1]);
      const title = section[1].trim();
      if (key === current) {
        // 同一页签里的后续二级标题（典型是「时间线」之后的「待核实」）降一级保留，重复标题只留一份
        if (!seen[key].has(title)) { seen[key].add(title); bodies[key].push('### ' + title); }
      } else {
        const label = (NOTE_TABS.find((tab) => tab.key === key) || { label: '' }).label;
        seen[key].add(title);
        current = key;
        // 页签标签与实际标题不一致时（没有「时间线」段、只有「待核实」，或旧稿的「分歧与变化」）
        // 保留标题，别让内容失去出处；一致时标签已经承担了标题，不再重复
        if (sectionName(title) !== label) bodies[key].push('### ' + title);
      }
      continue;
    }
    if (/^#\s+\S/.test(line)) continue; // 一级标题是文档名，阅读器标题区已经显示
    if (!current) {
      const scopeLine = line.replace(/^>\s?/, '').trim();
      if (scopeLine) scope.push(scopeLine);
      continue;
    }
    bodies[current].push(line);
  }
  return {
    scope: scope.join(' '),
    tabs: NOTE_TABS.map((tab) => ({ key: tab.key, label: tab.label, markdown: bodies[tab.key].join('\n').trim() })),
  };
}

/** 个股知识库的放大层：页签 + 各页签正文；归集的图表放在技术面页签里，和价位/趋势一起看 */
function stockNoteHtml(markdown: string, charts: string[]): string {
  const view = parseStockNote(markdown);
  const tabs = view.tabs.map((tab, index) => `<button type="button" class="stock-note-tab${index === 0 ? ' active' : ''}" role="tab" id="stock-tab-${tab.key}" aria-controls="stock-panel-${tab.key}" aria-selected="${index === 0 ? 'true' : 'false'}" tabindex="${index === 0 ? '0' : '-1'}" data-stock-tab="${tab.key}">${escapeHtml(tab.label)}</button>`).join('');
  const panels = view.tabs.map((tab, index) => {
    const body = renderMarkdown(tab.markdown) || '<p class="muted compact">这一段暂无内容，可在「重新整理」后补上。</p>';
    const gallery = tab.key === 'technical' ? chartGallery(charts, '相关图表') : '';
    return `<section class="stock-note-panel" role="tabpanel" id="stock-panel-${tab.key}" aria-labelledby="stock-tab-${tab.key}" data-stock-panel="${tab.key}"${index === 0 ? '' : ' hidden'}>${gallery}<article class="markdown-body">${body}</article></section>`;
  }).join('');
  const scope = view.scope ? `<p class="stock-note-scope">${escapeHtml(view.scope)}</p>` : '';
  return `<div class="stock-note">${scope}<div class="stock-note-tabs" role="tablist" aria-label="个股知识库分页">${tabs}</div>${panels}</div>`;
}

/** 个股知识库放大层：默认停在基本面，图表随技术面页签展示 */
export function openStockNote(title: string, markdown: string, meta = '', charts: string[] = []): void {
  requestSerial += 1;
  const reader = readerElement();
  const content = document.getElementById('readerContent')!;
  reader.querySelector('.reader-panel')?.classList.remove('reader-plan2');
  previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  document.getElementById('readerTitle')!.textContent = title;
  document.getElementById('readerMeta')!.textContent = meta;
  content.innerHTML = stockNoteHtml(markdown, charts);
  content.scrollTop = 0;
  reader.hidden = false;
  document.body.classList.add('reader-open');
  document.getElementById('readerClose')!.focus({ preventScroll: true });
  void hydrateCharts(content);
}

/** 页签切换：只改 hidden / aria 状态，不重绘内容（图表已 hydrate，重绘会重新拉一遍图） */
function activateStockTab(target: HTMLElement): void {
  const key = target.dataset.stockTab || '';
  const root = target.closest('.stock-note');
  if (!root) return;
  root.querySelectorAll<HTMLElement>('[data-stock-tab]').forEach((tab) => {
    const on = tab.dataset.stockTab === key;
    tab.classList.toggle('active', on);
    tab.setAttribute('aria-selected', on ? 'true' : 'false');
    tab.tabIndex = on ? 0 : -1;
  });
  root.querySelectorAll<HTMLElement>('[data-stock-panel]').forEach((panel) => {
    panel.hidden = panel.dataset.stockPanel !== key;
  });
}

// ===== 报告阅读器 · 方案二：单栏阅读 + 按需依据抽屉 =====
// 该区域的类名统一 rp2- 前缀，颜色只走本区域 CSS 变量（深色炭灰 / 浅色中性，不出现绿色：
// 蓝=选中与完成，琥珀=等待/异常，红=风险），并跟随工作台主题。

const rp2State: { stageLoading: boolean; askNode: HTMLElement | null } = { stageLoading: false, askNode: null };
const esc = (v: unknown): string => escapeHtml(String(v === undefined || v === null ? '' : v));
const fmtNum = (n: number | undefined): string => (n === undefined || n === null || !Number.isFinite(n) ? '待补' : String(Math.round(n * 1000) / 1000));
const deltaTone = (display: string): string => (/拒绝|观望|观察/.test(display) ? 'wait' : /看多|买入/.test(display) ? 'done' : 'risk');

function rp2TabsHtml(): string {
  const b = rp2.brief!;
  const tabs: Array<{ tab: RpTab; label: string }> = b.hasSummary
    ? [{ tab: 'brief', label: '决策简报' }, { tab: 'full', label: '完整报告' }, { tab: 'charts', label: '图表' }]
    : [{ tab: 'full', label: '阶段原文' }, { tab: 'charts', label: '图表' }];
  return `<nav class="rp2-tabs" role="tablist" aria-label="报告视图">${tabs.map((t) =>
    `<button type="button" role="tab" class="rp2-tab${rp2.tab === t.tab ? ' active' : ''}" aria-selected="${rp2.tab === t.tab ? 'true' : 'false'}" tabindex="${rp2.tab === t.tab ? '0' : '-1'}" data-rp2="tab" data-tab="${t.tab}">${t.label}${t.tab === 'charts' && b.charts.length ? `<span class="rp2-tab-count">${b.charts.length}</span>` : ''}</button>`).join('')}</nav>`;
}

function rp2StagesExpected(): number {
  const b = rp2.brief!;
  return Math.max(b.meta.models.length, b.stages.length, b.hasSummary ? 0 : 0);
}

function rp2WarnHtml(): string {
  const b = rp2.brief!;
  const block = (text: string, kind: 'fail' | 'warn' = 'warn') =>
    `<div class="rp2-warn ${kind}"><span class="rp2-warn-mark" aria-hidden="true">!</span><div><strong>${kind === 'fail' ? '二次总结未生效' : '运行提示'}</strong><p>${esc(text)}</p></div>${kind === 'fail' ? '<button type="button" class="rp2-btn" data-rp2="open-diag">查看诊断</button>' : ''}</div>`;
  if (b.meta.summaryStatus === 'failed-fallback') {
    const retryLabel = rp2.retrying ? '正在二次总结…' : '手动执行二次总结';
    return block((b.meta.summaryError || '二次总结子代理失败').replace(/^Error:\s*/, ''), 'fail')
      + `<div class="rp2-fallback-actions"><button type="button" class="rp2-btn primary" data-rp2="resummarize" ${rp2.retrying ? 'disabled' : ''}>${retryLabel}</button><span>${rp2.retrying ? '正在读取阶段原文并调用模型，通常需要 1–3 分钟；可继续阅读原文，成功后自动刷新。' : '基于已归档的各阶段原文重新生成，只读原文、不重新取数。'}</span></div>`
      + (rp2.retryError ? `<p class="rp2-fallback-note rp2-retry-error" role="alert">上次重试失败：${esc(rp2.retryError)}</p>` : '')
      + `<p class="rp2-fallback-note">已回退宿主模型重试仍未成功。当前展示各阶段原文，数据未丢失；报告头保留完整诊断。${b.stages.length ? '' : ' 原文与诊断中可查看阶段明细。'}</p>`;
  }
  if (b.meta.degradeNotes.length) return block(b.meta.degradeNotes.join('；'));
  return '';
}

function rp2LadderHtml(c: CandidateBrief): string {
  const vals = [c.stop, c.buyLow, c.buyHigh, c.price, c.target].filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0);
  if (!vals.length) return `<div class="rp2-ladder-empty">该标的未给出可绘制的价位（待补）</div>`;
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (lo === hi) { lo -= 1; hi += 1; }
  const pad = (hi - lo) * 0.09;
  const domainLo = Math.max(0, lo - pad), domainHi = hi + pad;
  const span = domainHi - domainLo || 1;
  const pos = (v: number): number => Math.min(97, Math.max(3, ((v - domainLo) / span) * 100));
  const tags: string[] = [];
  const add = (cls: string, value: number, label: string, sub: string, lane: string) =>
    tags.push(`<span class="rp2-lad-tag ${cls} ${lane}" style="left:${pos(value).toFixed(2)}%"><small>${esc(label)}</small><b>${esc(sub)}</b></span>`);
  if (typeof c.stop === 'number') add('stop', c.stop, '止损', fmtNum(c.stop), 'lane-a');
  if (typeof c.target === 'number') add('target', c.target, '主目标', fmtNum(c.target), 'lane-a');
  if (typeof c.price === 'number') add('price', c.price, c.priceLabel || '现价', fmtNum(c.price), 'lane-b');
  const zone = (typeof c.buyLow === 'number' && typeof c.buyHigh === 'number')
    ? `<span class="rp2-lad-zone" style="left:${pos(c.buyLow).toFixed(2)}%;width:${Math.max(1.5, pos(c.buyHigh) - pos(c.buyLow)).toFixed(2)}%"></span>`
    : '';
  const zoneLabel = typeof c.buyLow === 'number'
    ? `<span class="rp2-lad-zlabel" style="left:${typeof c.buyHigh === 'number' ? ((pos(c.buyLow) + pos(c.buyHigh)) / 2).toFixed(2) : pos(c.buyLow).toFixed(2)}%">计划买区 <b>${esc(fmtNum(c.buyLow))}${typeof c.buyHigh === 'number' ? '–' + esc(fmtNum(c.buyHigh)) : ''}</b></span>`
    : '';
  const dots = [
    typeof c.stop === 'number' ? `<i class="rp2-lad-dot stop" style="left:${pos(c.stop).toFixed(2)}%" title="止损 ${esc(fmtNum(c.stop))}"></i>` : '',
    typeof c.price === 'number' ? `<i class="rp2-lad-dot price" style="left:${pos(c.price).toFixed(2)}%" title="现价 ${esc(fmtNum(c.price))}"></i>` : '',
    typeof c.target === 'number' ? `<i class="rp2-lad-dot target" style="left:${pos(c.target).toFixed(2)}%" title="主目标 ${esc(fmtNum(c.target))}"></i>` : '',
  ].join('');
  return `<div class="rp2-ladder" role="img" aria-label="价格位置示意：止损 ${esc(fmtNum(c.stop))}，计划买区 ${esc(fmtNum(c.buyLow))}–${esc(fmtNum(c.buyHigh))}，现价 ${esc(fmtNum(c.price))}，主目标 ${esc(fmtNum(c.target))}">
    <div class="rp2-lad-track">
      <div class="rp2-lad-lanes">${tags.join('')}</div>
      <div class="rp2-lad-line">${zone}${dots}</div>
      ${zoneLabel}
    </div>
  </div>`;
}

function rp2BriefHtml(): string {
  const b = rp2.brief!;
  const h = b.hero;
  const selected = b.candidates.find((c) => c.code === rp2.selectedCode) || b.candidates[0];
  const hero = `<section class="rp2-hero">
    <div class="rp2-verdict-row"><span class="rp2-verdict">${esc(h.verdict)}</span>${b.meta.degradeNotes.length ? '<span class="rp2-verdict-note">含降级提示，详见诊断</span>' : ''}</div>
    <h1>${esc(h.headline)}</h1>
    ${h.detail ? `<p class="rp2-detail-lead">${esc(h.detail)}</p>` : ''}
    ${h.metrics.length ? `<div class="rp2-metrics">${h.metrics.map((m) => `<div class="rp2-metric"><small>${esc(m.label)}</small><div><strong class="tone-${m.tone || 'neutral'}">${esc(m.value)}</strong>${m.note ? `<em>${esc(m.note)}</em>` : ''}</div></div>`).join('')}</div>` : ''}
    <div class="rp2-next"><span>下一步</span><p>${esc(h.nextStep)}</p><button type="button" class="rp2-link" data-rp2="jump-actions">动作清单 ↓</button></div>
  </section>`;

  let candSection = '';
  if (b.candidates.length) {
    const rows = b.candidates.map((c) => {
      const on = selected && c.code === selected.code;
      return `<tr class="rp2-cand-row${on ? ' active' : ''}" data-rp2="select" data-code="${esc(c.code)}" tabindex="0" aria-selected="${on ? 'true' : 'false'}">
        <td class="rp2-cand-rank" data-label="优先级">${esc(c.rank)}</td>
        <td data-label="标的"><b>${esc(c.name)}</b><small>${esc(c.code)}</small></td>
        <td data-label="当前立场"><span class="rp2-stance ${deltaTone(c.displayStance)}">${esc(c.displayStance)}</span></td>
        <td class="num" data-label="计划买区">${typeof c.buyLow === 'number' && typeof c.buyHigh === 'number' ? `${esc(fmtNum(c.buyLow))}–${esc(fmtNum(c.buyHigh))}` : esc(fmtNum(c.buyLow)) || '待补'}</td>
        <td class="num" data-label="止损">${esc(fmtNum(c.stop))}</td>
        <td class="num" data-label="主目标">${esc(fmtNum(c.target))}</td>
        <td class="num" data-label="试仓上限">${esc(c.maxPosition || '待补')}</td>
      </tr>`;
    }).join('');
    const uni = rp2.universe !== undefined ? `初筛 ${rp2.universe} 只` : '按观点速览';
    candSection = `<section class="rp2-section" id="rp2-candidates">
      <div class="rp2-sec-head"><h2>候选比较</h2><span>${esc(uni)} / 最终判断 ${b.candidates.length} 只</span></div>
      <div class="rp2-table-wrap"><table class="rp2-cand-table" aria-label="候选比较">
        <thead><tr><th>优先级</th><th>标的</th><th>当前立场</th><th>计划买区</th><th>止损</th><th>主目标</th><th>试仓上限</th></tr></thead>
        <tbody>${rows}</tbody></table></div>
      ${selected ? rp2CandidateDetailHtml(selected) : ''}
    </section>`;
  } else if (b.hasSummary) {
    candSection = `<section class="rp2-section"><div class="rp2-sec-head"><h2>候选比较</h2></div><p class="rp2-empty">未在「观点速览」中识别到带代码的候选；可切换「完整报告」查看二次总结原文。</p></section>`;
  }

  const actionsHtml = b.actions.length
    ? `<section class="rp2-section" id="rp2-actions"><div class="rp2-sec-head"><h2>动作清单</h2><span>按顺序执行</span></div>
       <ol class="rp2-action-list">${b.actions.map((a, i) => `<li><span class="rp2-act-no">${String(i + 1).padStart(2, '0')}</span><div class="rp2-act-text">${renderMarkdown(a)}</div></li>`).join('')}</ol></section>`
    : '';

  const extra: string[] = [];
  if (b.risksMarkdown) extra.push(`<details class="rp2-fold"><summary>风险与失效条件</summary><div class="markdown-body">${renderMarkdown(b.risksMarkdown)}</div></details>`);
  if (b.diffMarkdown) extra.push(`<details class="rp2-fold"><summary>与上次结论的差异</summary><div class="markdown-body">${renderMarkdown(b.diffMarkdown)}</div></details>`);
  if (b.pendingMarkdown) extra.push(`<details class="rp2-fold"><summary>待核实事项</summary><div class="markdown-body">${renderMarkdown(b.pendingMarkdown)}</div></details>`);
  const extras = extra.length ? `<section class="rp2-section rp2-extra">${extra.join('')}</section>` : '';

  return `${rp2WarnHtml()}${hero}${candSection}${actionsHtml}${extras}<footer class="rp2-foot">仅供参考，不构成投资建议。 · 报告归档：${esc(fileName(rp2.path))}</footer>`;
}

function rp2CandidateDetailHtml(c: CandidateBrief): string {
  const hasLevels = [c.stop, c.buyLow, c.buyHigh, c.price, c.target].some((v) => typeof v === 'number');
  const watch = c.watchUntil ? `观察至 ${c.watchUntil}` : '';
  const basisTarget = c.basis?.target ? `<span class="rp2-basis"><b>止盈依据</b>${esc(c.basis.target)}</span>` : '';
  const basisStop = c.basis?.stop ? `<span class="rp2-basis"><b>止损依据</b>${esc(c.basis.stop)}</span>` : '';
  const trigger = c.actionNote || c.triggerText || '';
  return `<div class="rp2-cand-detail" id="rp2-candidate-detail">
    <div class="rp2-cand-head">
      <div><h3><span class="rp2-rank">${esc(c.rank)}</span>${esc(c.name)}</h3><p class="rp2-code">${esc(c.code)} · 当前立场 <span class="rp2-stance ${deltaTone(c.displayStance)}">${esc(c.displayStance)}</span>${watch ? ` · ${esc(watch)}` : ''}</p></div>
      <button type="button" class="rp2-link" data-rp2="open-drawer" data-mode="stage">查看判断依据 ↗</button>
    </div>
    ${c.thesis ? `<p class="rp2-thesis">${esc(c.thesis)}</p>` : ''}
    ${trigger ? `<p class="rp2-action-note">${esc(trigger)}</p>` : ''}
    ${hasLevels ? `<div class="rp2-lad-wrap">${rp2LadderHtml(c)}</div>` : ''}
    <div class="rp2-cond-grid">
      <div><small class="rp2-cond-label done">触发条件</small><p>${c.triggerText ? esc(c.triggerText) : (c.buyLow !== undefined ? `回踩 ${esc(fmtNum(c.buyLow))}–${esc(fmtNum(c.buyHigh))} 缩量企稳，且满足报告列出的开仓条件` : '以报告「动作清单」为准')}</p></div>
      <div><small class="rp2-cond-label risk">失效条件</small><p>${c.invalidation ? esc(c.invalidation) : '报告未给出明确失效条件（待核实）'}</p></div>
    </div>
    ${(basisTarget || basisStop) ? `<div class="rp2-basis-row">${basisTarget}${basisStop}</div>` : ''}
  </div>`;
}

function rp2DrawerStageList(): ReportStage[] {
  const b = rp2.brief;
  if (!b) return [];
  const order: Record<string, number> = { deep: 1, final: 2, news: 3, select: 4, other: 5 };
  return b.stages.slice().sort((a, c) => (order[a.key] || 9) - (order[c.key] || 9));
}

function rp2DrawerHtml(): string {
  if (!rp2.drawerOpen || !rp2.brief) return '';
  const b = rp2.brief;
  const stages = rp2DrawerStageList();
  const sel = b.candidates.find((c) => c.code === rp2.selectedCode) || b.candidates[0];
  const activeStage = stages.find((s) => s.key === rp2.stageKey) || stages[0];
  const mode = rp2.drawerMode;
  const stageTabs = stages.map((s) => `<button type="button" class="rp2-dtab${mode === 'stage' && activeStage && s.key === activeStage.key ? ' active' : ''}" data-rp2="drawer-stage" data-key="${esc(s.key)}">${esc(s.label)}${s.ok ? '' : ' !'}</button>`).join('');
  const techTab = b.technicalMarkdown ? `<button type="button" class="rp2-dtab${mode === 'tech' ? ' active' : ''}" data-rp2="drawer-tech">技术详版</button>` : '';
  const diagTab = `<button type="button" class="rp2-dtab${mode === 'diag' ? ' active' : ''}" data-rp2="drawer-diag">运行诊断</button>`;
  let content = '';
  if (mode === 'stage') {
    if (!stages.length) {
      content = rp2State.stageLoading
        ? `<p class="rp2-empty">正在载入阶段原文归档…</p>`
        : `<p class="rp2-empty">未找到阶段原文归档（_raw 或 invest-outputs 下的各阶段原文）；如为旧报告，只能查看主报告正文。</p>`;
    } else if (activeStage) {
      const excerpt = sel ? candidateExcerpt(activeStage, sel) : '';
      const showFull = rp2.stageFull || !excerpt;
      const body = showFull ? activeStage.markdown : excerpt;
      const canToggle = !!excerpt && activeStage.markdown.trim() !== excerpt.trim();
      content = `<div class="rp2-dmeta"><span>${activeStage.ok ? '✓ 阶段已完成' : '! 阶段失败'}</span><span>${esc(activeStage.route)}${activeStage.elapsedSec !== null ? ` · ${activeStage.elapsedSec} 秒` : ''}</span></div>
        <div class="rp2-dsection-head"><h3>${esc(sel ? sel.name + ' / 判断依据' : activeStage.label)}</h3>${canToggle ? `<button type="button" class="rp2-link" data-rp2="stage-full">${showFull ? '返回节选' : '完整原文 ↗'}</button>` : ''}</div>
        ${showFull ? '' : `<p class="rp2-dlead">「${esc(activeStage.label)}」中与 ${esc(sel?.name || '')} 相关的判断依据节选；完整阶段原文可另行展开。</p>`}
        <article class="markdown-body rp2-dmd">${renderMarkdown(body) || '<p class="rp2-empty">（原文为空）</p>'}</article>
        ${showFull ? '' : `<details class="rp2-dfull"><summary>展开 ${esc(activeStage.label)} 完整原文</summary><article class="markdown-body">${renderMarkdown(activeStage.markdown)}</article></details>`}`;
    }
  } else if (mode === 'tech') {
    content = `<div class="rp2-dsection-head"><h3>技术详版</h3></div><article class="markdown-body rp2-dmd">${renderMarkdown(b.technicalMarkdown) || '<p class="rp2-empty">（暂无内容）</p>'}</article>`;
  } else {
    const statusText = b.meta.summaryStatus === 'ok' ? '二次总结已完成' : b.meta.summaryStatus === 'failed-fallback' ? '二次总结未生效，已回退各阶段原文' : '二次总结已按配置关闭';
    const missing = Math.max(0, rp2StagesExpected() - b.stages.filter((s) => s.ok).length);
    content = `<div class="rp2-dsection-head"><h3>运行诊断</h3></div>
      <div class="rp2-diag-grid">
        <div><small>总结状态</small><b class="tone-${b.meta.summaryStatus === 'ok' ? 'done' : 'wait'}">${esc(statusText)}</b></div>
        <div><small>阶段原文</small><b>${stages.length ? `${stages.filter((s) => s.ok).length} / ${rp2StagesExpected() || stages.length} 已完成` : '归档不可用或未载入'}</b></div>
        <div><small>日线锚定</small><b>${esc(b.meta.anchorDate || '待确认')}</b></div>
        <div><small>实时参考</small><b>${esc(b.meta.realtimeTime || '未标注')}</b></div>
      </div>
      ${b.meta.summaryError ? `<div class="rp2-diag-error"><b>二次总结失败诊断</b><p>${esc(b.meta.summaryError)}</p></div>` : ''}
      ${missing > 0 && stages.length ? `<div class="rp2-diag-error"><b>证据缺口</b><p>有 ${missing} 个阶段未完成或未收到，决策简报只按报告提供的内容展示，不补造缺失阶段。</p></div>` : ''}
      ${b.meta.degradeNotes.length ? `<div class="rp2-diag-error"><b>降级与提示</b><ul>${b.meta.degradeNotes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul></div>` : ''}
      <div class="rp2-diag-model"><b>模型路由</b><ul>${b.meta.models.map((m) => `<li><span>${esc(m.role)}</span><em>${esc(m.route)}</em></li>`).join('') || '<li>继承宿主</li>'}</ul></div>
      ${stages.length ? `<div class="rp2-diag-model"><b>阶段明细</b><ul>${stages.map((s) => `<li><span>${esc(s.name)}</span><em>${s.ok ? '已完成' : '失败'} · ${esc(s.route)}${s.elapsedSec !== null ? ` · ${s.elapsedSec}s` : ''}</em></li>`).join('')}</ul></div>` : ''}
      ${b.meta.summaryStatus === 'failed-fallback' ? `<p class="rp2-empty">${rp2.retrying ? '正在重新总结，请稍候…' : '可基于阶段原文重新生成二次总结；只读取已归档原文，不重新取数。'}</p>${rp2.retryError ? `<p class="rp2-empty rp2-retry-error" role="alert">上次重试失败：${esc(rp2.retryError)}</p>` : ''}<button type="button" class="rp2-btn primary" data-rp2="resummarize" ${rp2.retrying ? 'disabled' : ''}>${rp2.retrying ? '正在二次总结…' : '手动执行二次总结'}</button>` : ''}`;
  }
  const subtitle = sel && mode === 'stage' ? `${sel.name} / 判断依据` : (mode === 'tech' ? '深度分析 · 技术详版' : mode === 'diag' ? '本次运行的状态、路由与缺口' : '各阶段原文归档');
  return `<div class="rp2-drawer-backdrop" data-rp2="drawer-backdrop"></div>
    <aside class="rp2-drawer" role="dialog" aria-modal="true" aria-label="原文与诊断">
      <header class="rp2-dhead"><div><h2>原文与诊断</h2><p>${esc(subtitle)}</p></div><button type="button" class="rp2-icon" data-rp2="drawer-close" aria-label="关闭原文与诊断">✕</button></header>
      <div class="rp2-dtabs" role="tablist" aria-label="依据分类">${stageTabs || '<span class="rp2-dtab disabled">阶段原文不可用</span>'}${techTab}${diagTab}</div>
      <div class="rp2-dbody">${content}</div>
      <footer class="rp2-dfoot">${mode === 'stage' ? '内容来自阶段原文，独立阅读；关闭后回到报告当前位置。' : '关闭后回到报告当前位置。'}</footer>
    </aside>`;
}

function rp2FullHtml(): string {
  const b = rp2.brief!;
  if (b.hasSummary) {
    return `<div class="rp2-plain"><div class="rp2-sec-head"><h2>完整报告 · 二次总结</h2><span>主报告原文</span></div><article class="markdown-body rp2-md">${renderMarkdown(b.summaryMarkdown) || '<p class="rp2-empty">（报告内容为空）</p>'}</article></div>`;
  }
  return `<div class="rp2-plain">${rp2WarnHtml()}<div class="rp2-sec-head"><h2>完整报告 · 各阶段原文</h2><span>未做二次总结</span></div><article class="markdown-body rp2-md">${renderMarkdown(b.fullMarkdown) || '<p class="rp2-empty">（报告内容为空）</p>'}</article></div>`;
}

/** 回退态主视图：保留各阶段原文，用阶段页签组织，不把报告头的元信息清单直接铺在正文里。 */
function rp2FallbackHtml(): string {
  const b = rp2.brief!;
  const stages = rp2DrawerStageList();
  let body = '';
  if (!stages.length) {
    body = `<article class="markdown-body rp2-md">${renderMarkdown(b.fullMarkdown) || '<p class="rp2-empty">（报告内容为空）</p>'}</article>`;
  } else {
    const active = stages.find((s) => s.key === rp2.stageKey) || stages[0];
    const pills = stages.map((s) => `<button type="button" class="rp2-fstage${active && s.key === active.key ? ' active' : ''}" data-rp2="main-stage" data-key="${esc(s.key)}">${esc(s.label)}${s.ok ? '' : ' !'}</button>`).join('');
    body = `<div class="rp2-fstage-tabs" role="tablist" aria-label="阶段原文">${pills}</div>
      <div class="rp2-fstage-meta"><span>${active.ok ? '✓ 阶段已完成' : '! 阶段失败'}</span><span>${esc(active.name)} · ${esc(active.route)}${active.elapsedSec !== null ? ` · ${active.elapsedSec} 秒` : ''}</span><button type="button" class="rp2-link" data-rp2="open-diag">查看诊断 ↗</button></div>
      <article class="markdown-body rp2-md">${renderMarkdown(active.markdown) || '<p class="rp2-empty">（该阶段原文为空）</p>'}</article>`;
  }
  return `<div class="rp2-plain">${rp2WarnHtml()}<div class="rp2-sec-head"><h2>各阶段原文</h2><span>未做二次总结 · 共 ${stages.length} 个阶段</span></div>${body}</div>`;
}

function rp2ChartsHtml(): string {
  const b = rp2.brief!;
  if (!b.charts.length) return `<div class="rp2-plain"><div class="rp2-sec-head"><h2>图表</h2></div><p class="rp2-empty">这份报告没有内联或归档图表。</p></div>`;
  return `<div class="rp2-plain rp2-charts"><div class="rp2-sec-head"><h2>图表</h2><span>共 ${b.charts.length} 张${b.charts.length > 12 ? ' · 显示最近 12 张' : ''}</span></div><div class="reader-chart-grid">${b.charts.slice(0, 12).map((ch) => `<img class="report-chart" data-chart-path="${esc(ch)}" alt="${esc(fileName(ch))}" title="${esc(fileName(ch))}" loading="lazy" />`).join('')}</div></div>`;
}

function renderPlan2(resetScroll = false): void {
  const b = rp2.brief;
  if (!b) return;
  const reader = readerElement();
  reader.querySelector('.reader-panel')?.classList.add('reader-plan2');
  const content = document.getElementById('readerContent')!;
  const keep = content.scrollTop;
  // 报告追问区由 main.ts 在 openReport 之后追加到 #readerContent；重绘页签时把它挪进主栏，不能丢。
  let askNode = document.getElementById('reportAsk');
  const activeInAsk = askNode && document.activeElement instanceof HTMLElement && askNode.contains(document.activeElement)
    ? document.activeElement : null;
  if (askNode) askNode.remove();
  else askNode = rp2State.askNode;
  if (askNode) rp2State.askNode = askNode;
  const stages = b.stages;
  const okCount = stages.filter((s) => s.ok).length;
  const expected = rp2StagesExpected();
  const now = b.meta.time ? formatReportTime(b.meta.time) : '';
  const anchor = anchorText(b.meta.anchorDate);
  const statusChip = b.meta.summaryStatus === 'ok'
    ? `<span class="rp2-status done">✓ 总结已完成</span>`
    : b.meta.summaryStatus === 'failed-fallback'
      ? `<span class="rp2-status wait">! 二次总结未生效</span>`
      : `<span class="rp2-status neutral">总结已关闭</span>`;
  const stageChip = stages.length || !b.hasSummary
    ? `<span class="rp2-status neutral">${okCount} / ${expected || stages.length} 阶段已收到</span>`
    : rp2State.stageLoading ? `<span class="rp2-status neutral">阶段原文载入中…</span>` : '';
  const head = `<header class="rp2-head">
    <div class="rp2-topbar">
      <div class="rp2-brand"><strong>衡知</strong><i></i><span>${esc(b.title)}</span></div>
      <div class="rp2-actions">
        <button type="button" class="rp2-link" data-rp2="copy">复制</button>
        <button type="button" class="rp2-btn primary" data-rp2="ask">↗ 追问</button>
        <button type="button" class="rp2-icon" data-action="close-reader" aria-label="关闭报告">✕</button>
      </div>
    </div>
    <div class="rp2-tabsrow">${rp2TabsHtml()}<button type="button" class="rp2-link rp2-diag-link" data-rp2="open-diag">原文与诊断 ↗</button></div>
    <div class="rp2-metarow"><span class="rp2-meta-left"><span>${esc(now || b.meta.time || '时间待确认')}</span><span>/</span><span>${esc(b.meta.mode || '投研')}模式</span><span>/</span><span>日线锚定 ${esc(anchor || '待确认')}</span>${b.meta.realtimeTime ? `<span>/</span><span>实时参考 ${esc(b.meta.realtimeTime)}</span>` : ''}</span><span class="rp2-meta-right">${statusChip}<span class="rp2-dot-sep">·</span>${stageChip || '<span class="rp2-status neutral">阶段原文见诊断</span>'}</span></div>
  </header>`;
  let main = '';
  if (rp2.tab === 'charts') main = rp2ChartsHtml();
  else if (!b.hasSummary) main = rp2FallbackHtml();
  else if (rp2.tab === 'full') main = rp2FullHtml();
  else main = rp2BriefHtml();
  content.innerHTML = `<div class="rp2${rp2.tab === 'charts' ? ' is-charts' : ''}"><div class="rp2-scroll">${head}<main class="rp2-main">${main}</main></div>${rp2DrawerHtml()}</div>`;
  if (askNode) {
    const mainEl = content.querySelector<HTMLElement>('.rp2-main');
    if (mainEl) mainEl.appendChild(askNode);
    if (activeInAsk && activeInAsk.isConnected) activeInAsk.focus({ preventScroll: true });
  }
  const scroller = content.querySelector<HTMLElement>('.rp2-scroll');
  if (scroller) scroller.scrollTop = resetScroll ? 0 : keep;
  if (resetScroll) content.scrollTop = 0;
  void hydrateCharts(content);
}

async function loadPlan2Stages(serial: number, brief: ReportBrief, rawPath: string): Promise<void> {
  const base = rawPath.replace(/\\/g, '/');
  const file = base.split('/').pop() || '';
  const candidates: string[] = [];
  const invM = base.match(/^(.*)\/invest-outputs\/[^/]+\/[^/]+\.md$/);
  if (invM) candidates.push(`${invM[1]}/invest-outputs/${base.split('/invest-outputs/')[1].split('/')[0]}/各阶段原文.md`);
  if (base.includes('/.dsh-invest/reports/')) candidates.push(`${base.slice(0, base.lastIndexOf('/'))}/_raw/${file}`);
  if (invM) candidates.push(`${invM[1]}/.dsh-invest/reports/_raw/${file}`);
  rp2State.stageLoading = true;
  try {
    for (const p of candidates) {
      try {
        const r = await api.report(p);
        if (serial !== requestSerial) return;
        const stages = parseStages(String(r.text || ''));
        if (!stages.length) continue;
        const selectStage = stages.find((s) => s.key === 'select');
        const anchors = stageAnchors(stages);
        rp2.brief = {
          ...brief, stages,
          meta: {
            ...brief.meta,
            anchorDate: brief.meta.anchorDate || anchors.anchorDate,
            realtimeTime: brief.meta.realtimeTime || anchors.realtimeTime,
          },
        };
        if (rp2.brief.meta.summaryStatus === 'ok') rp2.universe = countCandidatesFromSelectStage(selectStage);
        rp2.stageKey = (rp2DrawerStageList()[0] || stages[0]).key;
        rp2State.stageLoading = false;
        renderPlan2(false);
        return;
      } catch { /* 该路径没有归档原文，试下一个 */ }
    }
  } finally {
    rp2State.stageLoading = false;
  }
  if (serial === requestSerial) renderPlan2(false);
}

/** 打开归档报告全文（方案二）；返回是否真的渲染出来了（被更新的请求顶掉 / 已关闭 / 读取失败都是 false） */
export async function openReport(path: string, charts: string[] = []): Promise<boolean> {
  const serial = ++requestSerial;
  const reader = readerElement();
  const content = document.getElementById('readerContent')!;
  previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  rp2State.askNode = null;
  rp2.retrying = false; rp2.retryError = '';
  document.getElementById('readerTitle')!.textContent = fileName(path);
  document.getElementById('readerMeta')!.textContent = path;
  content.innerHTML = loadingBlock('正在读取报告与整理视图');
  content.scrollTop = 0;
  reader.hidden = false;
  document.body.classList.add('reader-open');
  document.getElementById('readerClose')!.focus({ preventScroll: true });

  try {
    const report = await api.report(path);
    if (serial !== requestSerial) return false;
    const text = String(report.text || '');
    const actualPath = report.path || path;
    const parsed = parseReportBrief(text, actualPath, charts);
    let brief = parsed;
    if (parsed.hasSummary && parsed.candidates.length) {
      const results = await Promise.all(parsed.candidates.map((c) =>
        api.conclusions(c.code).then((r) => r.records || []).catch(() => [] as never[])));
      if (serial !== requestSerial) return false;
      brief = applyConclusions(parsed, results.flat() as unknown as Array<Record<string, unknown>>);
    }
    // 回退版报告：阶段原文就在主报告正文里，直接解析作为抽屉内容；成功版走 _raw / 各阶段原文异步载入
    if (!brief.hasSummary) {
      const stages = parseStages(text);
      brief = { ...brief, stages };
      rp2.universe = countCandidatesFromSelectStage(stages.find((s) => s.key === 'select'));
    }
    const prevPath = rp2.path;
    rp2.path = actualPath;
    rp2.brief = brief;
    rp2.tab = brief.hasSummary ? 'brief' : 'full';
    const keepSelected = prevPath === actualPath && brief.candidates.some((c) => c.code === rp2.selectedCode);
    rp2.selectedCode = keepSelected ? rp2.selectedCode : (brief.candidates[0]?.code || '');
    rp2.drawerOpen = false; rp2.drawerMode = 'stage';
    rp2.stageKey = !brief.hasSummary
      ? (brief.stages.find((s) => s.key === 'final')?.key || brief.stages[0]?.key || '')
      : (brief.stages[0]?.key || '');
    rp2.stageFull = false;
    rp2State.stageLoading = false;
    renderPlan2(true);
    if (brief.hasSummary) void loadPlan2Stages(serial, brief, actualPath);
    return true;
  } catch (error) {
    if (serial !== requestSerial) return false;
    reader.querySelector('.reader-panel')?.classList.remove('reader-plan2');
    content.innerHTML = errorState('报告读取失败', error instanceof Error ? error.message : String(error));
    return false;
  }
}

function plan2TabsActivate(tab: RpTab): void {
  if (!rp2.brief) return;
  rp2.tab = tab;
  renderPlan2(true);
  const active = document.querySelector<HTMLElement>('#readerContent .rp2-tab.active');
  active?.focus({ preventScroll: true });
}

/** 回退态报告手动重做二次总结：成功后重读同一报告，失败保留原文并显示原因 */
async function runResummarize(path: string): Promise<void> {
  if (!rp2.brief || rp2.retrying || rp2.path !== path) return;
  rp2.retrying = true; rp2.retryError = '';
  renderPlan2(false);
  try {
    await api.resummarizeReport(path);
    if (rp2.path !== path) return;
    rp2.retrying = false;
    await openReport(path);
  } catch (error) {
    if (rp2.path !== path) return;
    rp2.retrying = false;
    rp2.retryError = error instanceof Error ? error.message : String(error);
    renderPlan2(false);
  }
}

export function initialiseReader(): void {
  const reader = readerElement();
  reader.addEventListener('click', (event) => {
    if (!(event.target instanceof Element)) return;
    if (event.target === reader) { closeReader(); return; }
    const stockTab = event.target.closest<HTMLElement>('[data-stock-tab]');
    if (stockTab) { activateStockTab(stockTab); return; }
    const el = event.target.closest<HTMLElement>('[data-rp2]');
    if (!el || !rp2.brief) return;
    const op = el.dataset.rp2;
    const content = document.getElementById('readerContent');
    if (op === 'tab' && el.dataset.tab) plan2TabsActivate(el.dataset.tab as RpTab);
    else if (op === 'select' && el.dataset.code) {
      rp2.selectedCode = el.dataset.code;
      renderPlan2(false);
      const row = Array.from(document.querySelectorAll<HTMLElement>('#readerContent [data-rp2="select"]')).find((r) => r.dataset.code === el.dataset.code);
      row?.focus({ preventScroll: true });
    }
    else if (op === 'jump-actions') document.getElementById('rp2-actions')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    else if (op === 'open-drawer') { rp2.drawerOpen = true; rp2.drawerMode = 'stage'; rp2.stageFull = false; if (!rp2.stageKey && rp2DrawerStageList()[0]) rp2.stageKey = rp2DrawerStageList()[0].key; renderPlan2(false); }
    else if (op === 'open-diag') { rp2.drawerOpen = true; rp2.drawerMode = 'diag'; renderPlan2(false); }
    else if (op === 'drawer-close' || op === 'drawer-backdrop') { rp2.drawerOpen = false; renderPlan2(false); }
    else if (op === 'drawer-stage' && el.dataset.key) { rp2.drawerMode = 'stage'; rp2.stageKey = el.dataset.key; rp2.stageFull = false; renderPlan2(false); }
    else if (op === 'drawer-tech') { rp2.drawerMode = 'tech'; renderPlan2(false); }
    else if (op === 'drawer-diag') { rp2.drawerMode = 'diag'; renderPlan2(false); }
    else if (op === 'stage-full') { rp2.stageFull = !rp2.stageFull; renderPlan2(false); }
    else if (op === 'main-stage' && el.dataset.key) { rp2.stageKey = el.dataset.key; renderPlan2(true); }
    else if (op === 'copy') {
      const b = rp2.brief;
      const copyText = b.hasSummary && rp2.tab !== 'full' ? b.summaryMarkdown : b.fullMarkdown;
      const btn = el;
      const done = (ok: boolean) => { btn.textContent = ok ? '已复制' : '复制失败'; setTimeout(() => { if (btn.isConnected) btn.textContent = '复制'; }, 1600); };
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(copyText).then(() => done(true), () => done(false));
        else done(false);
      } catch { done(false); }
    }
    else if (op === 'resummarize') { void runResummarize(rp2.path); }
    else if (op === 'ask') {
      const ask = document.getElementById('reportAsk');
      if (ask) { ask.scrollIntoView({ behavior: 'smooth', block: 'start' }); ask.querySelector<HTMLTextAreaElement>('textarea')?.focus({ preventScroll: true }); }
      else document.dispatchEvent(new CustomEvent('dsh-invest:open-report-ask', { detail: { path: rp2.path } }));
      // 确保主栏可见（图表页签下点追问仍能看到追问区）
      if (content && rp2.tab === 'charts') { rp2.tab = rp2.brief.hasSummary ? 'brief' : 'full'; renderPlan2(false); }
    }
  });
  document.addEventListener('keydown', (event) => {
    if (reader.hidden) return;
    // 图表放大层打开时，Esc 与 Tab 由放大层接管；不能一条 Esc 连阅读器一起关掉
    if (document.querySelector('.chart-lightbox')) return;
    const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (event.key === 'Escape') {
      event.preventDefault();
      if (rp2.brief && rp2.drawerOpen) { rp2.drawerOpen = false; renderPlan2(false); }
      else closeReader();
      return;
    }
    if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && focused && focused.dataset.stockTab) {
      const group = Array.from(focused.parentElement?.querySelectorAll<HTMLElement>('[data-stock-tab]') || []);
      const index = group.indexOf(focused);
      const next = index < 0 ? null : group[(index + (event.key === 'ArrowRight' ? 1 : group.length - 1)) % group.length];
      if (next) { event.preventDefault(); next.focus(); activateStockTab(next); }
      return;
    }
    if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && focused && focused.classList.contains('rp2-tab') && rp2.brief) {
      const group = Array.from(focused.parentElement?.querySelectorAll<HTMLElement>('.rp2-tab') || []);
      const index = group.indexOf(focused);
      const next = group[(index + (event.key === 'ArrowRight' ? 1 : group.length - 1)) % group.length] as HTMLElement | undefined;
      if (next) { event.preventDefault(); next.focus(); if (next.dataset.tab) plan2TabsActivate(next.dataset.tab as RpTab); }
      return;
    }
    if (event.key === 'Enter' && focused && focused.dataset.rp2 === 'select') { event.preventDefault(); focused.click(); return; }
    if (event.key !== 'Tab') return;
    const focusable = Array.from(reader.querySelectorAll<HTMLElement>('button, textarea, a[href], [tabindex]:not([tabindex="-1"])')).filter((element) => !element.hasAttribute('disabled') && !element.closest('[hidden]'));
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  });
}
