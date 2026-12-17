import './style.css';
import './page-updates.css';
import './dao.css';
import './skins.css';
import './report-plan2.css';
import { api } from './api';
import { renderArchive } from './archive';
import { ruleCompareModel } from './rule-compare';
import { askEntryForReport, renderAsk, reportAskHtml, reportThreadKey, saveComparePair, stockThreadKey } from './ask';
import { renderDao } from './dao';
import { isDaoDraftDirty, daoDraftFingerprint } from './dao-draft';
import { escapeHtml, formatBytes, formatDateTime } from './format';
import { hydrateStaticIcons, icon } from './icons';
import { renderOverview } from './overview';
import { buildConfirmPayload, intentLabel } from './decision';
import { describeFocus } from './focus';
import { stopReviewFormError } from './p2-view';
import { closeReader, initialiseReader, openMarkdown, openReport } from './reader';
import { hydrateCharts } from './markdown';
import { recordsForCode, reportForRun } from './selectors';
import { isEditingFormControl } from './render-guard';
import { allRunRows } from './run-history';
import { emptyManualPosition, daoDraftFromEntry, emptyDaoDraft, DEFAULT_ASK_SUGGESTIONS, persistAskSuggestions, persistAskThreads, persistDaoThread, state, TEMPLATE_ORDER_STORE, DAO_KINDS } from './state';
import { normalizeDistillPayload } from './dao-distill';
import type { TaskDraft } from './state';
import { NAME_INPUT_TEMPLATES, movedTemplateIds, primaryJobReport, renderTasks, visibleTaskTemplates } from './tasks';
import { renderRuns } from './runs';
import { renderBacktest } from './backtest';
import { renderStrategyHealth } from './strategy-health';
import { renderWechat } from './wechat';
import { renderModelSettings, modelRouteFor, modelPresetFor, nextRoleRoute, isValidModelRoute, serverHostValue, modelStockKb, modelStockKbAuto, modelStockKbConcurrency, splitStockKbRoute, modelDaoModel, modelDaoEffort, modelDaoMaxTokens, modelDaoTimeout } from './model-settings';
import { mxNeedsQuery } from './mx-sources';
import { ensureNotifyPermission, notifyEnabled, notifyPermission, pushAlertsToSystem, setNotifyEnabled } from './notify';
import type { SystemNotice } from './notify';
import { fileToBase64, positionsForConfirm, prepareScreenshotForUpload, renderHoldings, validateHoldingsDraft } from './holdings';
import type { PreparedScreenshot } from './holdings';
import { LEDGER_DEFAULT_COLUMNS } from './types';
import { APP_VERSION } from './version';
import { handbookIndexForView, renderHandbookPanel } from './handbook';
import { markOnboardingDone, onboardingDone, onboardingStepsForView, renderOnboarding } from './onboarding';
import { lastPromptedVersion, lastSeenVersion, markVersionPrompted, markVersionSeen, renderUpdateDialog, renderWhatsNew, shouldPromptUpdate, unseenReleases } from './whats-new';
import { compareStockName } from './stock-index';
import type { ConclusionRecord, CompareResponse, HoldingPosition, HoldingsImportInput, Job, LiveWatchResponse, ModelSettingsSaveInput, ReportRecord, SettlementRow, TaskTemplate, UpdateCheckResponse, WatchAlert, WorkbenchView, WatchlistUpdateInput, LedgerColKey, DaoRole } from './types';

const viewElement = document.getElementById('view')!;
const pollingJobs = new Set<string>();
const localJobMetadata = new Map<string, Partial<Job>>();
let archiveRequestSerial = 0;
/** 账本读取的请求序号（v0.55.1）：并发/重入时只让最后一次请求写状态，防止旧响应覆盖新结果 */
let holdingsSerial = 0;
/** 基本面评级的请求序号（v0.58.0）：切换标的时旧响应不得覆盖新结果 */
let fundamentalsSerial = 0;
/** 全量重绘时需要保持滚动位置的滚动容器（标的档案左侧栏、标的索引列表、账本列设置、追问会话与报告列表） */
const SCROLL_KEEP_SELECTOR = '.archive-browser, .code-list, .ledger-col-list, .ask-thread, .ask-report-list, .dao-thread, .dao-list-body';
/** 上一次渲染的视图：同视图重绘保持滚动位置，切换视图回到顶部 */
let lastRenderedView: WorkbenchView | null = null;
/** 档案页带 data-field 的折叠块展开态：同标的重新加载结论链的短暂缺失期间不清空；其余页面沿用即时快照 */
let retainedOpenFields: { view: WorkbenchView | null; code: string | null; fields: Set<string> } = { view: null, code: null, fields: new Set() };
/** 页面暂时变矮（如档案详情先显示加载态）没恢复成功的窗口滚动位置，留到下一次渲染再试 */
let pendingWindowScroll: number | null = null;
/** 显式跳转意图：有效期内 render() 一律回到该锚点，而不是恢复旧滚动位置 */
let scrollIntent: { targetId: string; block: ScrollLogicalPosition; until: number; applied?: boolean } | null = null;
/** 用户最近一次主动滚动的时间：期间的重绘不再「恢复旧位置」，否则会与任务轮询的重绘来回拉扯 */
let lastUserScrollAt = 0;
/** 程序化滚动标记：避免自己触发的 scroll 事件被当成用户滚动 */
let programmaticScroll = false;

function setWindowScroll(top: number): void {
  const scroller = document.scrollingElement;
  if (!scroller) return;
  programmaticScroll = true;
  scroller.scrollTop = top;
  window.requestAnimationFrame(() => { programmaticScroll = false; });
}

function scrollToIntentTarget(): void {
  const intent = scrollIntent;
  if (!intent) return;
  const element = document.getElementById(intent.targetId);
  if (!element || intent.applied) return;
  // 收起的运行记录等折叠区只在跳转那一次展开；之后用户手动收起，轮询重绘不能再次弹开
  const fold = element.closest('details');
  if (fold) fold.open = true;
  element.scrollIntoView({ behavior: 'auto', block: intent.block });
  intent.applied = true;
}

/** 跳到页面锚点：用跳转意图压住重绘的滚动恢复，保证落点稳定（1.6s 内有效） */
function jumpToSection(targetId: string, block: ScrollLogicalPosition = 'start'): void {
  scrollIntent = { targetId, block, until: Date.now() + 1600 };
  window.requestAnimationFrame(() => { scrollToIntentTarget(); });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toast(message: string, tone: 'success' | 'error' | 'info' | 'warn' = 'info'): void {
  const region = document.getElementById('toastRegion')!;
  const element = document.createElement('div');
  element.className = `toast toast-${tone}`;
  element.innerHTML = `<span>${icon(tone === 'success' ? 'check' : tone === 'error' || tone === 'warn' ? 'alert' : 'sparkles', 17)}</span><p>${escapeHtml(message)}</p>`;
  region.appendChild(element);
  window.setTimeout(() => { element.classList.add('leaving'); window.setTimeout(() => element.remove(), 180); }, 4200);
}

const THEME_KEY = 'workbench-theme';
const SKIN_KEY = 'workbench-skin';
type ThemeMode = 'light' | 'dark';

/** 皮肤清单：前两套是基础深/浅（沿用 style.css 的 :root 与 .theme-light），后三套见 skins.css */
const SKINS = [
  { id: 'base-dark', label: '基础深色', light: false },
  { id: 'base-light', label: '基础浅色', light: true },
  { id: 'linear', label: '极简深色', light: false },
  { id: 'anthropic', label: '暖纸浅色', light: true },
  { id: 'palantir', label: '数据终端', light: false },
] as const;
type SkinId = (typeof SKINS)[number]['id'];

function systemTheme(): ThemeMode {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

function storedSkin(): SkinId | null {
  try {
    const value = window.localStorage.getItem(SKIN_KEY);
    if (SKINS.some((skin) => skin.id === value)) return value as SkinId;
    // 旧版本只存过明暗：迁移成基础深/浅，不丢用户的选择
    const legacy = window.localStorage.getItem(THEME_KEY);
    if (legacy === 'light' || legacy === 'dark') return legacy === 'light' ? 'base-light' : 'base-dark';
    return null;
  } catch { return null; }
}

function activeSkin(): SkinId {
  const id = document.documentElement.getAttribute('data-skin');
  return (SKINS.find((skin) => skin.id === id)?.id ?? (document.documentElement.classList.contains('theme-light') ? 'base-light' : 'base-dark')) as SkinId;
}

function applySkin(id: SkinId): void {
  const skin = SKINS.find((item) => item.id === id) || SKINS[0];
  const root = document.documentElement;
  root.classList.toggle('theme-light', skin.light);
  root.classList.toggle('theme-dark', !skin.light);
  // 基础两套不带 data-skin（走 :root / .theme-light），个性皮肤才挂属性
  if (skin.id === 'base-dark' || skin.id === 'base-light') root.removeAttribute('data-skin');
  else root.setAttribute('data-skin', skin.id);
  const button = document.getElementById('themeToggle');
  if (button) {
    button.innerHTML = icon(skin.light ? 'moon' : 'sun', 16);
    const label = `当前皮肤：${skin.label}（点击切换下一个）`;
    button.setAttribute('aria-label', label);
    button.setAttribute('title', label);
  }
}

/** 顶栏按钮：按清单循环切换皮肤（基础深 → 基础浅 → 极简深 → 暖纸浅 → 数据终端 → 基础深） */
function toggleTheme(): void {
  const index = SKINS.findIndex((skin) => skin.id === activeSkin());
  const next = SKINS[(index + 1) % SKINS.length];
  try { window.localStorage.setItem(SKIN_KEY, next.id); } catch { /* 无法持久化时仅本次生效 */ }
  applySkin(next.id);
  toast(`已切换到「${next.label}」皮肤。`, 'info');
}

function initialiseTheme(): void {
  applySkin(storedSkin() ?? (systemTheme() === 'light' ? 'base-light' : 'base-dark'));
  if (typeof window.matchMedia === 'function') {
    const media = window.matchMedia('(prefers-color-scheme: light)');
    // 只有用户没手动选过皮肤时才跟随系统
    media.addEventListener('change', () => { if (!storedSkin()) applySkin(systemTheme() === 'light' ? 'base-light' : 'base-dark'); });
  }
}

function hasActiveAnalysisJobs(): boolean {
  return state.jobs.some((job) => job.status === 'queued' || job.status === 'running');
}

interface WatchEditSnapshot { fields: Array<[string, string]>; notify: boolean | null }

/** 抓取标的档案「编辑规则」表单中未保存的输入值，供重绘后回填，后台刷新不再吞掉正在编辑的内容 */
function captureWatchEditSnapshot(): WatchEditSnapshot | null {
  if (state.view !== 'archive' || !state.watchEditOpen) return null;
  // 触发类型是 select：和输入框一起快照，否则后台刷新重绘会丢掉未保存的选择
  const fields = Array.from(viewElement.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-watch-field]'))
    .map((el) => [el.dataset.watchField || '', el.value] as [string, string]);
  const notifyEl = viewElement.querySelector<HTMLInputElement>('[data-watch-notify]');
  return { fields, notify: notifyEl ? notifyEl.checked : null };
}

function applyWatchEditSnapshot(snapshot: WatchEditSnapshot | null): void {
  if (!snapshot) return;
  snapshot.fields.forEach(([field, value]) => {
    const el = viewElement.querySelector<HTMLInputElement | HTMLSelectElement>(`[data-watch-field="${field}"]`);
    if (el) el.value = value;
  });
  if (snapshot.notify !== null) {
    const el = viewElement.querySelector<HTMLInputElement>('[data-watch-notify]');
    if (el) el.checked = snapshot.notify;
  }
}

function render(): void {
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  // 输入法组合输入期间不重绘：重绘会替换正在输入的节点、打断候选窗并丢失未上屏内容；
  // compositionend 处理器会立即补一次重绘（与持仓草稿输入的处理策略一致）
  if (active?.dataset.imeComposing === 'true') return;
  // 层叠卡过渡动画播放期间不重绘：整页 innerHTML 重绘会换掉正在播放的节点，动画被硬切
  if (Date.now() < stackAnimatingUntil) {
    deferredRender = true;
    window.setTimeout(flushDeferredRender, stackAnimatingUntil - Date.now() + 40);
    return;
  }
  // 选择器要带上卡的身份：行动卡的理由框、悟道草稿框在每张卡里都叫同一个 data-field
  const focusSelector = active ? describeFocus(active) : null;
  const selectionStart = active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement ? active.selectionStart : null;
  const selectionEnd = active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement ? active.selectionEnd : null;

  let openDetails: string[];
  if (state.view === 'archive') {
    const openFieldsSameContext = retainedOpenFields.view === state.view && retainedOpenFields.code === state.selectedCode;
    if (!openFieldsSameContext) retainedOpenFields = { view: state.view, code: state.selectedCode, fields: new Set() };
    else {
      viewElement.querySelectorAll<HTMLDetailsElement>('details[data-field]').forEach((d) => {
        const field = d.dataset.field!;
        if (d.open) retainedOpenFields.fields.add(field); else retainedOpenFields.fields.delete(field);
      });
    }
    openDetails = Array.from(retainedOpenFields.fields);
  } else {
    retainedOpenFields = { view: null, code: null, fields: new Set() };
    openDetails = Array.from(viewElement.querySelectorAll<HTMLDetailsElement>('details[data-field]')).filter((d) => d.open).map((d) => d.dataset.field!);
  }
  const watchEditSnapshot = captureWatchEditSnapshot();
  // 同视图重绘保持滚动位置；切换视图回到顶部
  const sameView = lastRenderedView === state.view;
  const savedWindowScroll = sameView ? window.scrollY : 0;
  const savedContainerScrolls: number[] = [];
  if (sameView) {
    viewElement.querySelectorAll<HTMLElement>(SCROLL_KEEP_SELECTOR).forEach((el) => { savedContainerScrolls.push(el.scrollTop); });
  }
  viewElement.innerHTML = state.view === 'overview' ? renderOverview(state)
    : state.view === 'archive' ? renderArchive(state)
      : state.view === 'runs' ? renderRuns(state)
: state.view === 'ask' ? renderAsk(state)
        : state.view === 'tasks' ? renderTasks(state)
          : state.view === 'model-settings' ? renderModelSettings(state)
          : state.view === 'backtest' ? renderBacktest(state)
: state.view === 'strategy-health' ? renderStrategyHealth(state)
: state.view === 'dao' ? renderDao(state)
: state.view === 'wechat' ? renderWechat(state)
: renderHoldings(state);
  // 追问回答以 Markdown 渲染，若回答里引用了 .svg 图表路径，需要按需加载成 data URL
  if (state.view === 'ask') void hydrateCharts(viewElement);
  const labels: Record<WorkbenchView, string> = {
    overview: '投研概览', archive: '标的档案', runs: '运行记录', tasks: '一键任务',
    ask: '个股知识库', 'model-settings': '模型与数据源', holdings: '持仓工作区', backtest: '判断质量',
    'strategy-health': '量化策略（模拟盘）', dao: '悟道', wechat: '公众号日报',
  };
  document.getElementById('topbarContext')!.textContent = labels[state.view];
  // 左上角品牌区：版本号 + 「检测更新」（v0.51.0）
  renderUpdateBadge();
  document.querySelectorAll<HTMLElement>('.nav-item').forEach((item) => {
    const selected = item.dataset.view === state.view;
    item.classList.toggle('active', selected);
    if (selected) item.setAttribute('aria-current', 'page'); else item.removeAttribute('aria-current');
  });
  const builtAt = document.getElementById('indexBuiltAt')!;
  builtAt.textContent = state.index?.built_at ? formatDateTime(state.index.built_at)
    : state.indexLoading ? '读取中' : state.indexError ? '连接失败' : '尚未构建';
  const indexMeta = document.querySelector<HTMLElement>('.index-meta');
  const storage = state.index?.storage;
  if (indexMeta) indexMeta.title = storage?.sqlite ? `SQLite：${storage.sqlite}\n投影：${storage.projection || '—'}\n索引构建时间` : '主库索引构建时间';
  // 左下角：累计运行环形进度 + 分类统计（已取代原「SQLite 主库」控件）
  renderSidebarRuns();
  const refreshMeta = document.getElementById('refreshMeta');
  if (refreshMeta) refreshMeta.textContent = state.lastRefreshAt ? `上次刷新 ${formatDateTime(state.lastRefreshAt, true)}` : '尚未刷新';
  syncRefreshButton();
  document.getElementById('navBackdrop')!.hidden = !state.sidebarOpen;
  document.body.classList.toggle('sidebar-open', state.sidebarOpen);
  const runBadge = document.getElementById('topbarRunBadge');
  const runBadgeCount = document.getElementById('topbarRunBadgeCount');
  const activeJobs = state.jobs.filter((job) => job.status === 'queued' || job.status === 'running').length;
  if (runBadge && runBadgeCount) {
    runBadge.hidden = activeJobs === 0;
    runBadgeCount.textContent = String(activeJobs);
    runBadge.classList.toggle('active', activeJobs > 0);
  }

  // 先回填编辑表单未保存的值，再恢复焦点与光标（focus 恢复会把光标放回原处）
  applyWatchEditSnapshot(watchEditSnapshot);
  // 先还原展开的折叠块，再恢复焦点：否则折叠块里的输入框（如手动新增持仓）聚焦时仍不可见，轮询重绘会丢焦点
  openDetails.forEach((field) => {
    const el = Array.from(viewElement.querySelectorAll<HTMLDetailsElement>('details[data-field]')).find((d) => d.dataset.field === field);
    if (el) el.open = true;
  });
  if (focusSelector) {
    const replacement = viewElement.querySelector<HTMLElement>(focusSelector);
    if (replacement) {
      replacement.focus({ preventScroll: true });
      if ((replacement instanceof HTMLInputElement || replacement instanceof HTMLTextAreaElement) && selectionStart !== null) {
        replacement.setSelectionRange(selectionStart, selectionEnd);
      }
    }
  }
  // 滚动位置保持：点击观察仓/标的索引选择标的后无需重新下滑，可直接继续点击下一只
  // 但显式跳转（顶栏运行徽标 / 最近任务 / 运行记录）优先——否则任务轮询每 1.2s 一次的重绘
  // 会把平滑滚动打断，落点被拉回页面顶部（表现为「跳到模板卡片上」）
  const intentActive = scrollIntent !== null && Date.now() < scrollIntent.until;
  // 用户刚滚动过（600ms 内）：宁可不动，也不要把人拽回旧位置。
  // 追加：pendingWindowScroll 只该在「内容暂时变矮」的当下生效，用户一滚动就必须作废，
  // 否则任务轮询每 1.2s 一次重绘会反复把它应用回来（表现为下拉被弹回）。
  const userScrolling = Date.now() - lastUserScrollAt < 600;
  if (intentActive) {
    pendingWindowScroll = null;
    scrollToIntentTarget();
  } else if (sameView) {
    if (userScrolling) {
      pendingWindowScroll = null;
    } else {
      const scroller = document.scrollingElement;
      const target = pendingWindowScroll ?? savedWindowScroll;
      if (scroller) {
        programmaticScroll = true;
        scroller.scrollTop = target;
        window.requestAnimationFrame(() => { programmaticScroll = false; });
        // 页面暂短被夹住时记录目标位置，下一次渲染（详情回填后）再恢复
        pendingWindowScroll = Math.abs(scroller.scrollTop - target) > 1 ? target : null;
      }
      const containers = viewElement.querySelectorAll<HTMLElement>(SCROLL_KEEP_SELECTOR);
      savedContainerScrolls.forEach((top, index) => {
        const el = containers[index];
        if (el && top > 0) el.scrollTop = top;
      });
    }
  } else {
    pendingWindowScroll = null;
    setWindowScroll(0);
  }
  lastRenderedView = state.view;
}

async function loadIndex(): Promise<void> {
  state.indexLoading = true; state.indexError = ''; render();
  try { state.index = await api.index(); }
  catch (error) { state.indexError = errorMessage(error); }
  finally { state.indexLoading = false; render(); }
}

/**
 * 读账本。withFeedback=true 时给用户明确反馈（右下角 toast + 按钮加载态）。
 *
 * v0.54.1：之前这个函数是纯静默的——本地接口几十毫秒就返回，按钮的 disabled 一闪而过，
 * 用户点「刷新账本」观感上就是「按了没反应」。现在按钮会先显示「刷新中…」，
 * 完成后 toast 报出持仓只数与账本更新时间。
 *
 * v0.55.1：**去掉了 `if (state.holdingsLoading) return;` 的入口闸门**。
 * 那行闸门 + 按钮 disabled 凑成了死锁：只要某次请求没返回（服务重启中、连接半开），
 * loading 标志就永远停在 true，按钮是灰的点不动，再进来又被闸门挡掉，
 * 页面只能靠刷新才能恢复（2026-11-16 实测踩到）。
 * 现在允许并发/重入——后到的请求直接覆盖前者结果，配合 api 层 30 秒超时，永远不会卡死。
 */
async function loadHoldings(withFeedback = false): Promise<void> {
  const serial = ++holdingsSerial;
  state.holdingsLoading = true; state.holdingsError = '';
  if (withFeedback) render();
  try {
    const data = await api.holdings();
    if (serial !== holdingsSerial) return; // 已有更新的请求在跑，丢弃这次结果
    state.holdings = data;
    // 集中度只做展示：拿不到就留 null，面板自己说明「未获取」，绝不影响账本本身
    try { state.holdingsThemes = await api.holdingsThemes(); } catch { state.holdingsThemes = null; }
    if (withFeedback) {
      const count = data?.positions?.length || 0;
      const stamp = data?.updated_at ? formatDateTime(data.updated_at, true) : '未知';
      toast(`账本已刷新：${count} 只持仓 · 账本更新于 ${stamp}`, 'success');
    }
  } catch (error) {
    if (serial !== holdingsSerial) return;
    state.holdingsError = errorMessage(error);
    if (withFeedback) toast(`账本刷新失败：${state.holdingsError}`, 'error');
  } finally {
    // 只有最后一次请求有资格清理加载态，避免先返回的请求把后来者的转圈关掉
    if (serial === holdingsSerial) { state.holdingsLoading = false; render(); }
  }
}

/**
 * 读当前标的的基本面评级（v0.58.0）。
 *
 * - 带请求序号：切换标的时旧响应直接丢弃，不许把 A 的评级画到 B 的档案上；
 * - force=true 强制重拉全市场快照（刷新按钮 / 重试），force=false 走服务端快照缓存；
 * - 失败只写 fundamentalsError 并留在卡片里显示，不抛异常、不影响结论链与监控卡渲染。
 */
async function loadFundamentals(code: string, force = false): Promise<void> {
  const serial = ++fundamentalsSerial;
  state.fundamentalsLoading = true;
  state.fundamentalsError = '';
  render();
  try {
    const data = await api.fundamentals(code, force);
    if (serial !== fundamentalsSerial) return;
    if (state.selectedCode && state.selectedCode !== code) return;
    state.fundamentals = data;
    if (force) {
      const totalText = typeof data.total === 'number' && Number.isFinite(data.total) ? `${data.total} 分` : '数据不足';
      toast(`基本面已重算：${data.grade || '—'} ${data.gradeLabel || ''} · 综合 ${totalText}`.trim(), 'success');
    }
  } catch (error) {
    if (serial !== fundamentalsSerial) return;
    if (state.selectedCode && state.selectedCode !== code) return;
    state.fundamentalsError = errorMessage(error);
    if (force) toast(`基本面刷新失败：${state.fundamentalsError}`, 'error');
  } finally {
    // 只有最后一次请求有资格清理加载态（与 loadHoldings 同一套路）
    if (serial === fundamentalsSerial) { state.fundamentalsLoading = false; render(); }
  }
}

// ===== 标的档案（观察 + 持仓统一监控）=====
const ALERT_KIND_LABEL: Record<string, string> = {
  buy: '买入提醒', invalidate: '观察失效', stop: '止损提醒', target: '止盈提醒', add: '加仓提醒', trim: '减仓提醒',
};

/** 未读提醒 → Windows 系统通知（同一 key 只弹一次；页面内 toast 由事件兜底） */
function dispatchAlertNotifications(alerts: WatchAlert[]): void {
  const pending = alerts
    .filter((alert) => !alert.read)
    .map((alert) => ({
      key: alert.key,
      title: `${ALERT_KIND_LABEL[alert.kind] || '提醒'} · ${alert.name || alert.code}`,
      body: alert.message,
    }));
  if (!pending.length) return;
  void pushAlertsToSystem(pending);
}

// 判断质量回测（v0.44.0）：结论库 × 日线 → 命中率。force=false 时有缓存直接渲染，不重复跑。
// v0.45.0 起同时拉「采集审计」：让用户看得见数据从哪来、有没有漏。
/** 影子交易（v0.68.0）：判断质量页，轻量路由。 */
let strategyTrialsInFlight: Promise<void> | null = null;
async function loadStrategyTrials(force: boolean): Promise<void> {
  if (strategyTrialsInFlight) {
    await strategyTrialsInFlight;
    if (!force) return;
  }
  if (!force && state.strategyTrials) { render(); return; }
  state.strategyTrialsLoading = true;
  state.strategyTrialsError = '';
  render();
  const task = (async () => {
    try {
      state.strategyTrials = await api.strategyTrials();
    } catch (error) {
      state.strategyTrialsError = errorMessage(error);
      if (force) state.strategyTrials = null;
    } finally {
      state.strategyTrialsLoading = false;
      render();
    }
  })();
  strategyTrialsInFlight = task;
  try { await task; } finally { if (strategyTrialsInFlight === task) strategyTrialsInFlight = null; }
}

/** 实盘绩效（v0.68.0）：持仓工作区，轻量路由。 */
async function loadRealPerformance(force: boolean): Promise<void> {
  if (state.realPerformanceLoading) return;
  if (!force && state.realPerformance) { render(); return; }
  state.realPerformanceLoading = true;
  state.realPerformanceError = '';
  render();
  try {
    state.realPerformance = await api.realPerformance();
  } catch (error) {
    state.realPerformanceError = errorMessage(error);
    if (force) state.realPerformance = null;
  } finally {
    state.realPerformanceLoading = false;
    render();
  }
}

/**
 * 盘中盯盘（live-watch）：概览页第一屏的数据源。
 *
 * 后端每 intervalSec 自己抓一次价；这里只是「把最近一次结果拿过来」，
 * 不做任何价格计算（快照里的权重/浮盈/距止损都由后端用实时价重算）。
 * silent=true 用于 60 秒轮询：失败不弹 toast、不清空旧数据，避免盘中反复打扰。
 */
/**
 * 盘中事件推系统通知：只发「规则层触发的事件」，不发例行播报（30 分钟一条会把人吵死）。
 * 去重交给 pushAlertsToSystem 的 localStorage 键（key 带 ts），所以 60 秒轮询重复扫同一条日志不会重复弹。
 */
function dispatchLiveNotifications(doc: LiveWatchResponse): void {
  const s = doc.settings;
  if (!s.enabled) return;
  const rank: Record<string, number> = { good: 0, info: 0, warn: 1, bad: 2 };
  const need = rank[String(s.notifyLevel || 'bad')] ?? 2;
  const notices: SystemNotice[] = (doc.log || [])
    .filter((e) => e && e.kind === 'event' && (rank[String(e.level || 'info')] ?? 0) >= need)
    .map((e) => ({
      key: 'live|' + e.ts + '|' + (e.code || '') + '|' + (e.eventKind || ''),
      title: '盘中盯盘 · ' + (e.name || e.code || '事件'),
      body: String(e.message || e.text || ''),
    }));
  if (notices.length) void pushAlertsToSystem(notices);
}

async function loadLiveWatch(silent = false): Promise<void> {
  if (state.liveWatchLoading) return;
  state.liveWatchLoading = true;
  if (!silent) state.liveWatchError = '';
  render();
  try {
    const doc = await api.liveWatch();
    state.liveWatch = doc;
    state.liveWatchError = '';
    dispatchLiveNotifications(doc);
  } catch (error) {
    state.liveWatchError = errorMessage(error);
    if (!silent) state.liveWatch = null;
  } finally {
    state.liveWatchLoading = false;
    render();
  }
}

/** 今日行动卡：只读拉取。失败不静默清空已有卡片（接口重启中不该闪空） */
async function loadDecisions(silent = false): Promise<void> {
  if (state.decisionsLoading) return;
  state.decisionsLoading = true;
  if (!silent) state.decisionsError = '';
  render();
  try {
    state.decisions = await api.decisions();
    state.decisionsError = '';
  } catch (error) {
    state.decisionsError = errorMessage(error);
    if (!silent) state.decisions = null;
  } finally {
    state.decisionsLoading = false;
    render();
  }
}

/** 记录人工意向：只提交 code/signature/decision，绝不带数量金额等账本字段 */
async function confirmDecision(code: string, signature: string, decision: string, reason: string): Promise<void> {
  const key = code + '|' + signature;
  if (state.decisionSaving) return;
  let payload: { code: string; signature: string; decision: '接受' | '放弃' | '延后复核'; reason: string };
  try {
    payload = buildConfirmPayload({ code, signature }, decision, reason);
  } catch (error) {
    toast(errorMessage(error), 'error');
    // 理由没写时把光标送到该卡的输入框，别让人自己猜哪里错了
    const input = viewElement.querySelector<HTMLInputElement>('[data-field="decision-reason"][data-code="' + CSS.escape(code) + '"][data-signature="' + CSS.escape(signature) + '"]');
    input?.focus();
    return;
  }
  state.decisionSaving = key;
  render();
  try {
    await api.decisionConfirm(payload);
    delete state.decisionReasons[key];
    toast('已记录意向：' + intentLabel(payload.decision) + '（仅记录，不代表成交）。', 'success');
    await loadDecisions(true);
  } catch (error) {
    toast('记录意向失败：' + errorMessage(error), 'error');
  } finally {
    state.decisionSaving = '';
    render();
  }
}

/** 计划签名：止损复核必须挂在今日行动卡同一签名上，取不到就不提交 */
function planSignatureFor(code: string): string {
  return String(state.decisions?.items?.find((item) => item.code === code)?.signature || '');
}

/** 止损人工复核（P2）：只读记录与到期状态，档案止损价始终由人手动改 */
async function loadStopReviews(silent = false): Promise<void> {
  if (state.stopReviewsLoading) return;
  state.stopReviewsLoading = true;
  if (!silent) state.stopReviewError = '';
  render();
  try {
    state.stopReviews = await api.stopReviews();
    state.stopReviewError = '';
  } catch (error) {
    state.stopReviewError = errorMessage(error);
    if (!silent) state.stopReviews = null;
  } finally {
    state.stopReviewsLoading = false;
    render();
  }
}

async function createStopReview(code: string): Promise<void> {
  if (state.stopReviewSaving) return;
  const signature = planSignatureFor(code);
  if (!signature) { toast('该标的今日行动卡没有计划签名，先刷新行动卡再提交复核。', 'error'); return; }
  const draft = state.stopReviewDrafts[code] || {};
  const invalid = stopReviewFormError(draft);
  if (invalid) { state.stopReviewError = invalid; state.stopReviewNotice = ''; render(); toast(invalid, 'error'); return; }
  state.stopReviewSaving = true;
  state.stopReviewError = '';
  state.stopReviewNotice = '';
  render();
  try {
    await api.stopReviewCreate({
      code,
      planSignature: signature,
      reason: String(draft.reason || ''),
      newInvalidCondition: String(draft.newInvalidCondition || ''),
      reviewUntil: String(draft.reviewUntil || ''),
    });
    delete state.stopReviewDrafts[code];
    state.stopReviewNotice = '已记录人工复核（未改动档案止损价）。';
    await loadStopReviews(true);
  } catch (error) {
    state.stopReviewError = errorMessage(error);
  } finally {
    state.stopReviewSaving = false;
    render();
  }
}

async function closeStopReview(code: string, signature: string): Promise<void> {
  if (state.stopReviewSaving || !signature) return;
  state.stopReviewSaving = true;
  state.stopReviewError = '';
  state.stopReviewNotice = '';
  render();
  try {
    await api.stopReviewClose(code, signature);
    state.stopReviewNotice = '已标记复核完成。';
    await loadStopReviews(true);
  } catch (error) {
    state.stopReviewError = errorMessage(error);
  } finally {
    state.stopReviewSaving = false;
    render();
  }
}

/** 观察类机会成本（P2）：慢接口，按需加载，不跟其他轮询抢 */
let opportunityInFlight: Promise<void> | null = null;
async function loadOpportunity(force: boolean): Promise<void> {
  if (opportunityInFlight) {
    await opportunityInFlight;
    if (!force) return;
  }
  if (!force && state.opportunity) { render(); return; }
  state.opportunityLoading = true;
  state.opportunityError = '';
  render();
  const task = (async () => {
    try {
      state.opportunity = await api.opportunity();
    } catch (error) {
      state.opportunityError = errorMessage(error);
      if (force) state.opportunity = null;
    } finally {
      state.opportunityLoading = false;
      render();
    }
  })();
  opportunityInFlight = task;
  try { await task; } finally { if (opportunityInFlight === task) opportunityInFlight = null; }
}

/** 开关盯盘：写盘后后端下一轮 15 秒内就会生效，不用重启 */
async function toggleLiveWatch(): Promise<void> {
  const cur = state.liveWatch?.settings;
  if (!cur || state.liveWatchSaving) return;
  state.liveWatchSaving = true;
  render();
  try {
    const next = await api.liveWatchPatch({ enabled: !cur.enabled });
    // 写设置的响应不带 log（只有 GET 带），合并回内存里的旧时间线，避免切开关把播报记录清空
    state.liveWatch = { ...next, log: next.log ?? state.liveWatch?.log ?? [] };
    // 刚开启就立刻抓一次：否则要等后端下一轮 tick（最多 15 秒）+ 前端 60 秒轮询才看到价
    if (next.settings.enabled) {
      toast('盯盘已开启，正在抓第一帧…', 'info');
      state.liveWatchSaving = false;
      render();
      await tickLiveWatch();
      return;
    }
    toast('盯盘已暂停：不再自动抓价，手动「立即刷新」仍可用。', 'success');
  } catch (error) {
    toast(`保存失败：${errorMessage(error)}`, 'error');
  } finally {
    state.liveWatchSaving = false;
    render();
  }
}

/** 三档预设：只改节奏，不改开关。切档后立刻反映在下一轮 tick 上。 */
async function setLivePreset(preset: string): Promise<void> {
  if (state.liveWatchSaving) return;
  state.liveWatchSaving = true;
  render();
  try {
    const next = await api.liveWatchPatch({ preset });
    state.liveWatch = { ...next, log: next.log ?? state.liveWatch?.log ?? [] };
    const p = next.presets?.[preset];
    toast(`已切到「${preset}」：${p ? '每 ' + p.intervalSec + ' 秒判定、' + (p.broadcastEveryMin ? '每 ' + p.broadcastEveryMin + ' 分钟播报' : '只在事件时播报') : '节拍已保存'}。`, 'success');
  } catch (error) {
    toast(`切换失败：${errorMessage(error)}`, 'error');
  } finally {
    state.liveWatchSaving = false;
    render();
  }
}

/** 立即抓一次：不受开关/交易时段限制（用户点了就是要看现在的数） */
async function tickLiveWatch(): Promise<void> {
  if (state.liveWatchTicking) return;
  state.liveWatchTicking = true;
  render();
  try {
    const r = await api.liveWatchTick();
    if (!r.ok) { toast(`抓取失败：${r.error || r.skipped || '未知原因'}`, 'error'); return; }
    await loadLiveWatch(true);
    const fired = (r.fired || []).length;
    toast(fired ? `已刷新现价，触发 ${fired} 条提醒。` : '已刷新现价，本次无触发。', 'success');
  } catch (error) {
    toast(`抓取失败：${errorMessage(error)}`, 'error');
  } finally {
    state.liveWatchTicking = false;
    render();
  }
}

/** 盘中快问：只依据后端快照 + 最新结论 + 今日事件，3 句以内 */
async function askLive(code: string): Promise<void> {
  if (state.liveAsking) return;
  state.liveAsking = code;
  state.liveAnswer = null;
  render();
  try {
    const r = await api.liveAsk({ code, question: code + ' 现在偏离计划多远？如果破线了，下一步该看什么？' });
    state.liveAnswer = r.ok
      ? { code, text: r.answer || '（模型没有返回内容）' }
      : { code, text: '', error: r.error || '解释失败' };
  } catch (error) {
    state.liveAnswer = { code, text: '', error: errorMessage(error) };
  } finally {
    state.liveAsking = '';
    render();
  }
}

/** 策略健康（v0.59.0）：只读 LihuQuantify 模拟盘契约。失败态由视图渲染，不在这里抛。 */
let strategyHealthSerial = 0;
async function loadStrategyHealth(force: boolean): Promise<void> {
  if (!force && state.strategyHealth) { render(); return; }
  const serial = ++strategyHealthSerial;
  state.strategyHealthLoading = true;
  state.strategyHealthError = '';
  render();
  try {
    const res = await api.strategyHealth();
    if (serial !== strategyHealthSerial) return;
    if (!res.ok || !res.data) {
      // HTTP 200 + ok:false 也是失败：保留上一份有效快照并把原因写入错误态，刷新汇总不能报成功
      const detail = [res.hint, res.reason ? `原因 ${res.reason}` : '', res.path ? `路径 ${res.path}` : ''].filter(Boolean).join(' · ');
      state.strategyHealthError = detail || '快照不可用';
      const hadValid = !!state.strategyHealth?.ok && !!state.strategyHealth?.data;
      if (!hadValid) state.strategyHealth = res;
    } else {
      state.strategyHealth = res;
    }
  } catch (error) {
    if (serial !== strategyHealthSerial) return;
    state.strategyHealthError = errorMessage(error);
  } finally {
    if (serial === strategyHealthSerial) {
      state.strategyHealthLoading = false;
      render();
    }
  }
}
let wechatRequestSerial = 0;
/** 先取五期索引，再取正文；最新期缺总结时单独异步请求，不挡住主图。 */
async function loadWechat(force: boolean, date?: string, autoSummary = true): Promise<void> {
  if (!force && !date && state.wechatDaily) { render(); return; }
  // 期次切换允许抢占：旧请求回来后发现序号过期就整包丢弃，不能把旧日期盖回新选期
  const serial = ++wechatRequestSerial;
  state.wechatDailyLoading = true;
  state.wechatDailyError = '';
  render();
  let latest = false;
  try {
    const index = await api.wechatIndex(5).catch(() => null);
    if (serial !== wechatRequestSerial) return;
    if (index) state.wechatIndex = index.issues || [];
    const target = date || index?.issues?.[0]?.date;
    const daily = await api.wechatDaily(target);
    if (serial !== wechatRequestSerial) return;
    state.wechatDaily = daily;
    latest = index?.issues?.length ? daily.date === index.issues[0].date : !date;
  } catch (error) {
    if (serial !== wechatRequestSerial) return;
    state.wechatDailyError = errorMessage(error);
    if (force) state.wechatDaily = null;
  } finally {
    if (serial === wechatRequestSerial) {
      state.wechatDailyLoading = false;
      render();
    }
  }
  if (serial === wechatRequestSerial && latest && autoSummary) maybeAutoWechatSummary();
}

function maybeAutoWechatSummary(): void {
  const daily = state.wechatDaily;
  const summary = daily?.summary;
  if (!daily || !summary || state.wechatSummarizing) return;
  const needsWork = Object.values(summary.boards).some((board) => board.status !== 'ok' && board.status !== 'running');
  const key = `${daily.date}:${summary.sourceHash}`;
  if (!needsWork || state.wechatSummaryAutoKey === key) return;
  state.wechatSummaryAutoKey = key;
  void generateWechatSummary(false);
}

async function generateWechatSummary(force: boolean): Promise<void> {
  const daily = state.wechatDaily;
  if (!daily) return;
  if (state.wechatSummarizing) {
    if (force && state.wechatSummarizingDate && state.wechatSummarizingDate !== daily.date) {
      toast(`上一期（${state.wechatSummarizingDate}）总结仍在生成，请稍候再试。`, 'info');
    }
    return;
  }
  const date = daily.date;
  const serial = wechatRequestSerial;
  state.wechatSummarizing = true;
  state.wechatSummarizingDate = date;
  render();
  try {
    const res = await api.wechatSummary(date, force);
    const applied = serial === wechatRequestSerial && state.wechatDaily?.date === date;
    if (applied && state.wechatDaily) state.wechatDaily.summary = res.summary;
    const failed = Object.values(res.summary.boards).filter((board) => board.status === 'error' || board.status === 'pending');
    if (failed.length) toast(failed.map((board) => board.error || '等待活跃宿主会话').join('；'), 'info');
    else toast(applied ? '双板块总结已更新。' : `${date} 期双板块总结已更新。`, 'success');
  } catch (error) {
    toast(`总结生成失败：${errorMessage(error)}`, 'error');
  } finally {
    state.wechatSummarizing = false;
    state.wechatSummarizingDate = '';
    render();
  }
}

async function saveWechatSummaryModel(summaryModel: string): Promise<void> {
  if (state.wechatModelSaving) return;
  const date = state.wechatDaily?.date || '';
  const serial = wechatRequestSerial;
  state.wechatModelSaving = true;
  render();
  try {
    await api.wechatSummaryModel(summaryModel);
    toast('总结模型已保存；点击「重新生成总结」后生效。', 'success');
    if (date && !state.wechatDailyLoading && serial === wechatRequestSerial && state.wechatDaily?.date === date) {
      const daily = await api.wechatDaily(date);
      if (serial === wechatRequestSerial && state.wechatDaily?.date === date) {
        state.wechatDaily = daily;
        // 切模型只把旧总结标 stale，不因下拉选择自动消耗模型。
        state.wechatSummaryAutoKey = `${date}:${daily.summary?.sourceHash || ''}`;
      }
    }
  } catch (error) {
    toast(`模型保存失败：${errorMessage(error)}`, 'error');
  } finally {
    state.wechatModelSaving = false;
    render();
  }
}

/** 手动采集：抓回两号最新文章并落盘，完成后重读大屏。 */
async function collectWechat(): Promise<void> {
  if (state.wechatCollecting) return;
  state.wechatCollecting = true;
  render();
  try {
    const res = await api.wechatCollect();
    if (!res.ok) toast(`采集失败：${res.error || '通道无响应'}`, 'error');
    else if (res.status?.lastError) toast(`部分账号未抓到：${res.status.lastError}`, 'error');
    else if (!res.saved.length) toast('采集完成：没有新文章（通道正常）', 'info');
    else toast(`采集完成：${res.saved.map((x) => x.account).join('、')}，${res.saved.reduce((n, x) => n + x.images, 0)} 张图`, 'success');
    await loadWechat(true);
  } catch (error) {
    toast(`采集失败：${errorMessage(error)}`, 'error');
  } finally {
    state.wechatCollecting = false;
    render();
  }
}

let backtestInFlight: Promise<void> | null = null;
let auditInFlight: Promise<void> | null = null;
async function loadBacktest(force: boolean): Promise<void> {
  if (backtestInFlight) {
    await backtestInFlight;
    if (!force) return;
  }
  if (!force && state.backtest) { render(); return; }
  state.backtestLoading = true; state.backtestError = '';
  const auditJob = loadAudit();
  render();
  const task = (async () => {
    try {
      state.backtest = await api.backtest();
    } catch (error) {
      state.backtestError = errorMessage(error);
      if (force) state.backtest = null;
    } finally {
      // 审计也是这轮刷新的一部分：等它落定后再清 loading，避免顶栏刷新在旁边重新触发一轮
      await auditJob;
      state.backtestLoading = false;
      render();
    }
  })();
  backtestInFlight = task;
  try { await task; } finally { if (backtestInFlight === task) backtestInFlight = null; }
}

async function loadAudit(): Promise<void> {
  if (auditInFlight) { await auditInFlight; return; }
  state.auditLoading = true; state.auditError = '';
  const task = (async () => {
    try {
      state.audit = await api.conclusionsAudit();
    } catch (error) {
      state.auditError = errorMessage(error);
    } finally {
      state.auditLoading = false;
      if (state.view === 'backtest') render();
    }
  })();
  auditInFlight = task;
  try { await task; } finally { if (auditInFlight === task) auditInFlight = null; }
}

// 跟踪复盘（v1.0.0）：判断质量页主视图。失败保留上一次成功结果，页内给错误条。
let trackingInFlight: Promise<void> | null = null;
async function loadTracking(force: boolean): Promise<void> {
  if (trackingInFlight) {
    await trackingInFlight;
    if (!force) return;
  }
  if (!force && state.tracking) { render(); return; }
  state.trackingLoading = true; state.trackingError = '';
  render();
  const task = (async () => {
    try {
      // force=true（页内「刷新跟踪」/顶栏「刷新数据」）→ 服务端 refresh=1：强制重拉实时行情并补拉落后日线
      const data = await api.trackingReview(force);
      if (!data || !data.ok) throw new Error('跟踪接口未返回成功状态');
      state.tracking = data;
    } catch (error) {
      state.trackingError = errorMessage(error);
    } finally {
      state.trackingLoading = false;
      render();
    }
  })();
  trackingInFlight = task;
  try { await task; } finally { if (trackingInFlight === task) trackingInFlight = null; }
}

/** 一键把本次复盘结论存入悟道（复盘类条目，通用标签），下一次流水线与悟道自动带上 */
async function saveReviewNote(): Promise<void> {
  if (state.trackingSaving) return;
  const draft = state.tracking?.noteDraft;
  if (!draft) { toast('还没有可保存的复盘结论。', 'info'); return; }
  state.trackingSaving = true;
  render();
  try {
    await api.daoEntry({ kind: draft.kind, title: draft.title, body: draft.body, tags: draft.tags, pinned: false });
    toast(`已存入悟道（复盘）：${draft.title}`, 'success');
  } catch (error) {
    toast(`存入悟道失败：${errorMessage(error)}`, 'error');
  } finally {
    state.trackingSaving = false;
    render();
  }
}

/** 回溯补录：先 dry-run 拿到候选，确认后再写盘，避免误操作 */
async function backfillConclusions(): Promise<void> {
  if (state.backfillRunning) return;
  state.backfillRunning = true;
  render();
  try {
    const preview = await api.conclusionsBackfill(false);
    if (!preview.ok) throw new Error(preview.error || '扫描失败');
    if (!preview.candidates) {
      toast('没有可补录的历史结论——归档报告里的结构化行都已入库。', 'info');
      return;
    }
    const ok = window.confirm(
      `扫描到 ${preview.candidates} 条可补录结论（来自 ${(preview.reports || []).length} 份历史报告）。\n\n`
      + `补录只会写入报告里确实存在的【结论结构化】行，不会推断或编造；按（报告+标的）去重，可反复执行。\n\n`
      + `确认写入结论库？`,
    );
    if (!ok) { toast('已取消补录。', 'info'); return; }
    const applied = await api.conclusionsBackfill(true);
    if (!applied.ok) throw new Error(applied.error || '补录失败');
    toast(`补录完成：新增 ${applied.added} 条结论。`, 'success');
    await loadBacktest(true);
  } catch (error) {
    toast(`补录失败：${errorMessage(error)}`, 'error');
  } finally {
    state.backfillRunning = false;
    render();
  }
}

/** 导出结论（v0.48.0）：单文件 jsonl 下载，转发即共享 */
async function exportConclusions(): Promise<void> {
  try {
    await api.conclusionsExport();
    toast('已导出：浏览器下载列表里找 conclusions-*.jsonl。', 'success');
  } catch (error) {
    toast(`导出失败：${errorMessage(error)}`, 'error');
  }
}

/** 导入结论（v0.48.0）：选文件 → 读文本 → 后端去重追加；只合并他机数据，不覆盖任何本机记录 */
function openImportFilePicker(): void {
  const input = document.getElementById('conclusions-import-file');
  if (!(input instanceof HTMLInputElement)) return;
  input.value = '';
  input.click();
}

async function importConclusionsFile(file: File): Promise<void> {
  if (state.importRunning) return;
  state.importRunning = true;
  render();
  try {
    const text = await file.text();
    const result = await api.conclusionsImport(text);
    const src = result.source?.name || result.source?.instance?.slice(0, 8) || '未知来源';
    if (result.imported === 0) {
      toast(`没有新数据：${result.skippedDup} 条与库内重复，${result.skippedInvalid} 条无效。同一份文件重复导入无副作用。`, 'info');
    } else {
      toast(`导入完成：来自「${src}」新增 ${result.imported} 条（跳过重复 ${result.skippedDup} 条）。`, 'success');
    }
    await loadBacktest(true);
  } catch (error) {
    toast(`导入失败：${errorMessage(error)}`, 'error');
  } finally {
    state.importRunning = false;
    render();
  }
}

/** 本机实例改名（v0.48.0）：多人共享数据时的来源显示名 */
async function saveInstanceName(name: string): Promise<void> {
  try {
    await api.setInstanceName(name);
    toast('本机标识已更新。', 'success');
    await loadBacktest(true);
  } catch (error) {
    toast(`改名失败：${errorMessage(error)}`, 'error');
  }
}

// ===== 更新检测（v0.50.0 起；v0.51.0 拆成「手动按钮 + 红点」与「启动静默检测」两条路径）=====

/** 手动检测进行中（只用于按钮 disabled 态；不进 AppState，避免无谓的全局重绘） */
let updateChecking = false;

/** 版本徽标 + 「检测更新」按钮状态：有新版时按钮转琥珀并在右上角挂红点 */
function renderUpdateBadge(): void {
  const versionEl = document.getElementById('appVersion');
  if (versionEl) {
    versionEl.textContent = 'v' + APP_VERSION;
    versionEl.title = `插件版本 v${APP_VERSION}（来源 packages/dsh-invest/package.json）。点击查看本版本更新说明`;
  }
  const info = state.updateInfo;
  const has = !!(info && info.ok && info.updateAvailable && info.latest);
  const btn = document.getElementById('updateCheckBtn');
  if (btn) {
    btn.classList.toggle('has-update', has);
    btn.toggleAttribute('disabled', updateChecking);
    btn.title = updateChecking ? '正在检测…'
      : has ? `有新版本 v${info && info.latest}（当前 v${APP_VERSION}）。点击查看更新方式。`
        : `已是最新版本 v${APP_VERSION}。点击重新检测。`;
  }
  const dot = document.getElementById('updateDot');
  if (dot) dot.hidden = !has;
}

/** 弹层挂载点：两个弹层各有独立容器，互斥显示，便于分别清理 */

/** 使用说明面板：全局按钮打开，定位到当前页，可循环翻页。 */

/** 取第 index 条「用户」提问的原文（v0.73.0） */
function askTurnText(index: number): string {
  const thread = state.askThreads[stockThreadKey(state.askStock || '')] || [];
  const turn = thread[index];
  return turn && turn.role === 'user' ? String(turn.text || '') : '';
}

async function copyAskTurn(index: number): Promise<void> {
  const text = askTurnText(index);
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    toast('已复制这条提问', 'success');
  } catch {
    toast('复制失败，请手动选中文本复制', 'error');
  }
}

/** 把历史提问放回输入框，便于改写后重发 */
function editAskTurn(index: number): void {
  const text = askTurnText(index);
  if (!text) return;
  state.askDraft = text;
  render();
  const input = document.querySelector<HTMLTextAreaElement>('[data-field="ask-input"]');
  if (input) {
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }
}

/**
 * 图表放大（v0.73.0）：报告与知识库里的图缩略图太小，看不清均线与刻度。
 * 点图开浮层，点任意处或 Esc 关闭。
 */
let chartLightboxReturnFocus: HTMLElement | null = null;
function openChartLightbox(src: string, alt: string): void {
  chartLightboxReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const appShell = document.querySelector<HTMLElement>('.app-shell');
  const reader = document.getElementById('reader');
  if (appShell) appShell.inert = true;
  if (reader) reader.inert = true;
  const root = modalRoot('chartLightboxRoot');
  root.innerHTML = `<div class="chart-lightbox" role="dialog" aria-modal="true" aria-label="${escapeHtml(alt || '图表')}">
    <img class="chart-lightbox-img" src="${escapeHtml(src)}" alt="${escapeHtml(alt || '')}" />
    <button class="chart-lightbox-x" type="button" data-action="chart-lightbox-close" aria-label="关闭">×</button>
  </div>`;
  requestAnimationFrame(() => root.querySelector<HTMLElement>('.chart-lightbox-x')?.focus({ preventScroll: true }));
}

function closeChartLightbox(): void {
  const root = document.getElementById('chartLightboxRoot');
  if (root) root.innerHTML = '';
  const back = chartLightboxReturnFocus;
  chartLightboxReturnFocus = null;
  const appShell = document.querySelector<HTMLElement>('.app-shell');
  const reader = document.getElementById('reader');
  if (appShell) appShell.inert = false;
  if (reader) reader.inert = false;
  if (back && document.contains(back)) back.focus({ preventScroll: true });
}

function renderHandbook(): void {
  const root = modalRoot('handbookRoot');
  root.innerHTML = state.handbookIndex === null ? '' : renderHandbookPanel(state.handbookIndex);
}

function openHandbook(): void {
  state.handbookIndex = handbookIndexForView(state.view);
  renderHandbook();
}

function shiftHandbook(delta: number): void {
  if (state.handbookIndex === null) return;
  state.handbookIndex += delta;
  renderHandbook();
}

function closeHandbook(): void {
  state.handbookIndex = null;
  renderHandbook();
}

let onboardingOpen = false;
let onboardingStep = 0;
let onboardingView = 'overview';

function onboardingSteps() {
  return onboardingStepsForView(onboardingView);
}

let onboardingFrame = 0;

function onboardingTargetElement(): HTMLElement | null {
  const step = onboardingSteps()[onboardingStep];
  if (!step) return null;
  for (const selector of step.targets) {
    const el = document.querySelector<HTMLElement>(selector);
    if (!el) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width < 8 || rect.height < 8) continue;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') continue;
    return el;
  }
  return null;
}

/** 自动滚动到当前步骤对应区块：常规区块居中；高于可视区的区块贴顶（避开吸顶栏）。 */
function scrollOnboardingTarget(): void {
  const target = onboardingTargetElement();
  if (!target) return;
  const rect = target.getBoundingClientRect();
  const vh = window.innerHeight;
  const topbar = document.querySelector<HTMLElement>('.topbar');
  const stickyBottom = topbar ? Math.max(0, topbar.getBoundingClientRect().bottom) : 0;
  const topBound = stickyBottom + 18;
  const bottomBound = vh - 18;
  if (rect.top >= topBound && rect.bottom <= bottomBound) return;
  const fits = rect.height <= bottomBound - topBound;
  const offset = fits ? Math.max(topBound, (vh - rect.height) / 2) : topBound;
  const top = Math.max(0, window.scrollY + rect.top - offset);
  const smooth = !(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  window.scrollTo({ top, behavior: smooth ? 'smooth' : 'auto' });
}

/** 蒙层高亮当前步骤的目标区块，提示卡避开目标置于空位；目标不可见时回退为全屏遮罩居中。 */
function positionOnboarding(): void {
  const layer = document.querySelector<HTMLElement>('.onboarding-layer');
  if (!layer) return;
  const spot = layer.querySelector<HTMLElement>('.onboarding-spot');
  const card = layer.querySelector<HTMLElement>('.onboarding-card');
  if (!spot || !card) return;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const margin = 16;
  const pad = 6;
  const cw = card.offsetWidth;
  const ch = card.offsetHeight;
  const centerLeft = Math.max(margin, Math.round((vw - cw) / 2));
  const centerTop = Math.max(margin, Math.round((vh - ch) / 2));
  const target = onboardingTargetElement();
  const rect = target ? target.getBoundingClientRect() : null;
  if (!rect || rect.width < 8 || rect.height < 8) {
    layer.classList.add('is-blind');
    spot.style.display = 'none';
    card.style.left = `${centerLeft}px`;
    card.style.top = `${centerTop}px`;
    return;
  }
  layer.classList.remove('is-blind');
  spot.style.display = 'block';
  const sx = Math.max(margin, rect.left - pad);
  const sy = Math.max(margin, rect.top - pad);
  spot.style.left = `${sx}px`;
  spot.style.top = `${sy}px`;
  spot.style.width = `${Math.max(0, Math.min(vw - margin - sx, rect.right + pad - sx))}px`;
  spot.style.height = `${Math.max(0, Math.min(vh - margin - sy, rect.bottom + pad - sy))}px`;
  const clampX = (v: number): number => Math.min(Math.max(margin, v), Math.max(margin, vw - cw - margin));
  const clampY = (v: number): number => Math.min(Math.max(margin, v), Math.max(margin, vh - ch - margin));
  const gap = 14;
  let left = centerLeft;
  let top = centerTop;
  if (rect.bottom + gap + ch <= vh - margin) {
    left = clampX(rect.left + (rect.width - cw) / 2);
    top = clampY(rect.bottom + gap);
  } else if (rect.top - gap - ch >= margin) {
    left = clampX(rect.left + (rect.width - cw) / 2);
    top = clampY(rect.top - gap - ch);
  } else if (rect.right + gap + cw <= vw - margin) {
    left = clampX(rect.right + gap);
    top = clampY(rect.top + (rect.height - ch) / 2);
  } else if (rect.left - gap - cw >= margin) {
    left = clampX(rect.left - gap - cw);
    top = clampY(rect.top + (rect.height - ch) / 2);
  }
  card.style.left = `${left}px`;
  card.style.top = `${top}px`;
}

function scheduleOnboardingPosition(): void {
  if (!onboardingOpen || onboardingFrame) return;
  onboardingFrame = requestAnimationFrame(() => {
    onboardingFrame = 0;
    if (onboardingOpen) positionOnboarding();
  });
}

function renderOnboardingModal(): void {
  const root = modalRoot('onboardingRoot');
  if (!onboardingOpen) { root.innerHTML = ''; return; }
  root.innerHTML = renderOnboarding(onboardingView, onboardingStep);
  positionOnboarding();
  requestAnimationFrame(() => {
    if (!onboardingOpen) return;
    scrollOnboardingTarget();
    positionOnboarding();
    root.querySelector<HTMLElement>('[data-action="onboarding-next"]')?.focus({ preventScroll: true });
  });
}

function startOnboarding(): void {
  if (onboardingOpen) return;
  onboardingOpen = true;
  onboardingView = state.view;
  onboardingStep = 0;
  const shell = document.querySelector<HTMLElement>('.app-shell');
  if (shell) shell.inert = true;
  renderOnboardingModal();
}

function finishOnboarding(): void {
  if (!onboardingOpen) return;
  onboardingOpen = false;
  markOnboardingDone();
  const root = document.getElementById('onboardingRoot');
  if (root) root.innerHTML = '';
  const shell = document.querySelector<HTMLElement>('.app-shell');
  if (shell) shell.inert = false;
  openHandbook();
  requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-modal="handbook"] .whatsnew-x')?.focus({ preventScroll: true }));
}

function shiftOnboarding(delta: number): void {
  if (!onboardingOpen) return;
  const next = onboardingStep + delta;
  if (next < 0) return;
  if (next >= onboardingSteps().length) { finishOnboarding(); return; }
  onboardingStep = next;
  renderOnboardingModal();
}

function maybeStartOnboarding(): void {
  if (onboardingDone() || onboardingOpen) return;
  startOnboarding();
}

function modalRoot(id: string): HTMLElement {
  let root = document.getElementById(id);
  if (!root) {
    root = document.createElement('div');
    root.id = id;
    document.body.appendChild(root);
  }
  return root;
}

/** 打开「发现新版本」 */
function openUpdateDialog(info: UpdateCheckResponse | null): void {
  if (!info || !info.latest) return;
  modalRoot('whatsNewRoot').innerHTML = '';   // 不与「本次更新」叠加
  modalRoot('updateRoot').innerHTML = renderUpdateDialog(info);
}

/** 关闭「发现新版本」。关闭即视为「已告知过这个版本」，下次启动不再主动弹——红点仍在，随时可点开 */
function closeUpdateDialog(): void {
  const latest = state.updateInfo && state.updateInfo.latest ? state.updateInfo.latest : '';
  modalRoot('updateRoot').innerHTML = '';
  if (latest) markVersionPrompted(latest);
}

/** 手动「检测更新」：绕过 30 分钟缓存，必须实时；成功失败都有明确反馈 */
async function runUpdateCheck(): Promise<void> {
  if (updateChecking) return;
  updateChecking = true;
  renderUpdateBadge();
  try {
    const info = await api.updateCheck(true);
    if (!info || !info.ok) {
      toast(`检测更新失败：${(info && info.error) || '网络不可用或仓库不可达'}`, 'error');
      return;
    }
    state.updateInfo = info;
    if (info.updateAvailable) {
      openUpdateDialog(info);
    } else {
      closeUpdateDialog();
      toast(`已是最新版本 v${info.current}。`, 'success');
    }
  } catch (error) {
    toast(`检测更新失败：${errorMessage(error)}`, 'error');
  } finally {
    updateChecking = false;
    renderUpdateBadge();
  }
}

/** 启动时静默检测：有新版且是第一次见 → 弹一次询问；否则只留红点，绝不打断 */
async function bootUpdateCheck(): Promise<void> {
  try {
    const info = await api.updateCheck(false);
    if (!info || !info.ok) return;
    state.updateInfo = info;
    renderUpdateBadge();
    if (info.updateAvailable && shouldPromptUpdate(info.current, info.latest, lastPromptedVersion())) {
      // 等首屏渲染完再弹，避免和正在加载的数据抢注意力
      window.setTimeout(() => {
        // 用户已经自己点开了，或者正在读「本次更新」——都不去打断
        if (document.getElementById('updateRoot')?.innerHTML) return;
        if (document.getElementById('whatsNewRoot')?.innerHTML) return;
        openUpdateDialog(info);
      }, 1500);
    }
  } catch { /* 静默：检测不到更新不影响任何功能 */ }
}

/** 点版本号回看「本次更新」：不依赖「已读」状态，随时能再读一遍 */
async function showWhatsNewAgain(): Promise<void> {
  try {
    const r = await api.whatsNew();
    if (!r || !r.ok || !Array.isArray(r.releases)) { toast('更新说明读取失败。', 'error'); return; }
    const self = r.releases.filter((x) => x.version === APP_VERSION);
    // 缺当前版本条目就直说，不能拿别的版本顶替：以前退到 slice(-1)，取到的是最老的一段
    if (!self.length) { toast(`v${APP_VERSION} 还没有更新说明。`, 'info'); return; }
    modalRoot('updateRoot').innerHTML = '';
    modalRoot('whatsNewRoot').innerHTML = renderWhatsNew(self, APP_VERSION);
  } catch (error) {
    toast(`更新说明读取失败：${errorMessage(error)}`, 'error');
  }
}

/** 复制更新命令：DSH 插件无法热更新（宿主半部进程内加载），只能复制命令由用户自己执行 */
async function copyUpdateCommand(): Promise<void> {
  const command = (state.updateInfo && state.updateInfo.command) || '';
  if (!command) { toast('没有识别出安装方式，请按仓库 README 手动更新。', 'info'); return; }
  try {
    await navigator.clipboard.writeText(command);
    toast(`命令已复制，粘贴到终端执行，完成后重启 DSH 即可生效。`, 'success');
  } catch {
    toast(`请手动执行：${command}`, 'info');
  }
}

/** 「本次更新」：只在版本变化时弹一次（v0.50.0）；失败静默，不打扰 */
async function loadWhatsNew(): Promise<void> {
  try {
    const r = await api.whatsNew();
    if (!r || !r.ok || !Array.isArray(r.releases)) return;
    const seen = lastSeenVersion();
    const list = unseenReleases(r.releases, APP_VERSION, seen);
    if (!list.length) { markVersionSeen(APP_VERSION); return; }
    modalRoot('updateRoot').innerHTML = '';
    modalRoot('whatsNewRoot').innerHTML = renderWhatsNew(list, APP_VERSION);
  } catch { /* 静默 */ }
}

/** 关闭「本次更新」并把当前版本记为已读（同一版本不再自动弹；点版本号仍可回看） */
function closeWhatsNew(): void {
  modalRoot('whatsNewRoot').innerHTML = '';
  markVersionSeen(APP_VERSION);
}

async function loadWatchlist(): Promise<void> {
  state.watchlistLoading = true; state.watchlistError = '';
  try {
    state.watchlist = await api.watchlist();
    lastAlertSignature = (state.watchlist?.alerts || []).map((alert) => alert.key).join('|');
    dispatchAlertNotifications(state.watchlist?.alerts || []);
  }
  catch (error) { state.watchlist = null; state.watchlistError = errorMessage(error); }
  finally { state.watchlistLoading = false; render(); }
}

// 主动推送：页面打开期间每 60 秒轻量轮询提醒（每日脚本/后台任务产生的提醒无需手动刷新即可弹出）
let lastAlertSignature = '';
async function pollWatchAlerts(): Promise<void> {
  if (document.hidden) return;
  try {
    const doc = await api.watchlist();
    const signature = (doc.alerts || []).map((alert) => alert.key).join('|');
    if (signature === lastAlertSignature) return;
    lastAlertSignature = signature;
    state.watchlist = doc;
    dispatchAlertNotifications(doc.alerts || []);
    render();
  } catch { /* 轮询失败静默：不打断当前操作 */ }
}

/** 开关系统通知：权限申请必须发生在用户手势里（浏览器要求） */
async function toggleSystemNotify(): Promise<void> {
  const enabled = notifyEnabled();
  // 已开启但尚未授权：这一次点击只申请权限，不把开关关掉（否则「点一下反而关闭」很反直觉）
  if (enabled && notifyPermission() !== 'granted') {
    const permission = await ensureNotifyPermission();
    if (permission === 'granted') {
      toast('系统通知已授权：触发止盈/止损/买入提醒时会弹出 Windows 通知。', 'success');
      dispatchAlertNotifications(state.watchlist?.alerts || []);
    } else if (permission === 'denied') {
      toast('浏览器已拒绝通知权限：请在地址栏站点设置里允许通知；页面内提醒仍然生效。', 'error');
    } else {
      toast('尚未授权：请在浏览器弹出的提示中允许通知。', 'info');
    }
    render();
    return;
  }
  if (enabled) {
    setNotifyEnabled(false);
    toast('系统通知已关闭，仅保留页面内提醒。', 'info');
    render();
    return;
  }
  setNotifyEnabled(true);
  const permission = await ensureNotifyPermission();
  if (permission === 'granted') {
    toast('系统通知已开启：触发止盈/止损/买入提醒时会弹出 Windows 通知。', 'success');
    dispatchAlertNotifications(state.watchlist?.alerts || []);
  } else if (permission === 'denied') {
    toast('浏览器已拒绝通知权限：请在地址栏站点设置里允许通知；页面内提醒仍然生效。', 'error');
  } else {
    toast('已开启系统通知，但浏览器尚未授权，请在弹出的提示中允许。', 'info');
  }
  render();
}

async function refreshWatchlist(): Promise<void> {
  if (state.watchlistRefreshing) return;
  state.watchlistRefreshing = true; render();
  try {
    const r = await api.watchlistRefresh();
    const synced = (r.watchSync || []).length ? `；同时对账 ${r.watchSync!.length} 项（${r.watchSync!.slice(0, 3).join('、')}）` : '';
    toast(`已刷新 ${r.refreshed} 只标的现价，触发 ${r.alerts.length} 条提醒${synced}。`, 'success');
    await Promise.all([loadWatchlist(), loadHoldings()]);
  } catch (error) { toast(`刷新失败：${errorMessage(error)}`, 'error'); }
  finally { state.watchlistRefreshing = false; render(); }
}

// ===== 观察仓日检（每日自动）=====
async function loadWatchDaily(): Promise<void> {
  state.watchDailyLoading = true;
  try { state.watchDaily = await api.watchDaily(); }
  catch { /* 后端未重载时静默：不打断页面其它区域 */ }
  finally { state.watchDailyLoading = false; render(); }
}

async function toggleWatchDaily(): Promise<void> {
  const current = state.watchDaily;
  if (!current || state.watchDailySaving) return;
  state.watchDailySaving = true; render();
  try {
    const next = await api.watchDailySettings({ enabled: !current.enabled });
    state.watchDaily = next;
    toast(next.enabled
      ? `观察仓日检已开启：开机补跑 + 每天 ${next.at} 收盘后各跑一次。`
      : '观察仓日检已关闭（仍可随时手动运行）。', 'success');
  } catch (error) { toast(`保存失败：${errorMessage(error)}`, 'error'); }
  finally { state.watchDailySaving = false; render(); }
}

async function saveWatchDailyAt(value: string): Promise<void> {
  if (state.watchDailySaving) return;
  state.watchDailySaving = true; render();
  try {
    const next = await api.watchDailySettings({ at: value });
    state.watchDaily = next;
    toast(`收盘后定时已改为 ${next.at}。`, 'success');
  } catch (error) { toast(`保存失败：${errorMessage(error)}`, 'error'); }
  finally { state.watchDailySaving = false; render(); }
}

async function runWatchDaily(): Promise<void> {
  if (state.watchDailyRunning) return;
  state.watchDailyRunning = true; render();
  try {
    const result = await api.watchDailyRun();
    if (result.status === 'fired') {
      toast(`日检触发 ${result.triggered?.length || 0} 只（${(result.triggered || []).join('、')}），已排队深度判断。`, 'success');
      await loadJobs();
    } else if (result.status === 'no-trigger') {
      toast(`日检完成：观察 ${result.watchCount || 0} 只，本次无触发。`, 'info');
      await loadWatchlist();
    } else {
      toast(result.message || '已有日检任务在跑，本次跳过。', 'info');
    }
    await loadWatchDaily();
  } catch (error) { toast(`日检失败：${errorMessage(error)}`, 'error'); }
  finally { state.watchDailyRunning = false; render(); }
}

/** 保存监控规则：一次性从 DOM 读取编辑表单，避免输入过程中重绘丢焦点 */
async function saveWatchItem(code: string): Promise<void> {
  if (state.watchlistSaving) return;
  const body: Record<string, unknown> = { code };
  const watchPatch: Record<string, unknown> = {};
  const posPatch: Record<string, unknown> = {};
  // 触发条件是嵌套对象：先按子键收集，再一次性组装；缺 kind 时整条置 null，不伪造半个触发
  const triggerPatch: Record<string, unknown> = {};
  let hasTrigger = false;
  const notifyEl = document.querySelector<HTMLInputElement>('[data-watch-notify]');
  if (notifyEl) body.notify = notifyEl.checked;
  document.querySelectorAll<HTMLInputElement>('[data-watch-field]').forEach((el) => {
    const f = el.dataset.watchField || '';
    const raw = el.value.trim();
    if (f === 'name') { if (raw) body.name = raw; return; }
    if (f === 'invalidate_if') { watchPatch.invalidate_if = el.value; return; }
    if (f === 'watch_until') { watchPatch.watch_until = raw === '' ? null : raw; return; }
    if (f.startsWith('trigger.')) {
      hasTrigger = true;
      const key = f.slice('trigger.'.length);
      if (key === 'kind') { triggerPatch.kind = raw || ''; return; }
      const n = raw === '' ? null : Number(raw);
      triggerPatch[key] = (n !== null && Number.isFinite(n)) ? n : null;
      return;
    }
    // 触发口径是字符串枚举，不能走下面的 Number()：Number('close') 是 NaN，会被写成 null
    if (f === 'pos.stop_basis_type' || f === 'pos.target_basis_type') {
      posPatch[f.slice(4)] = raw === '' ? null : raw;
      return;
    }
    const n = raw === '' ? null : Number(raw);
    const num = (n !== null && Number.isFinite(n)) ? n : null;
    if (f.startsWith('pos.')) posPatch[f.slice(4)] = num;
    else if (f) watchPatch[f] = num;
  });
  if (hasTrigger) {
    const kind = String(triggerPatch.kind || '');
    watchPatch.trigger = kind
      ? { kind, low: triggerPatch.low ?? null, high: triggerPatch.high ?? null, reference: triggerPatch.reference ?? null }
      : null;
  }
  body.watch = watchPatch;
  body.position = posPatch;
  // 减仓也要结算现金：股数变少时先问成交价（留空按现价），否则账本不知道该退多少钱
  if (posPatch.shares !== undefined && posPatch.shares !== null) {
    const item = (state.watchlist?.items || []).find((x) => x.code === code);
    const before = Number(item?.position?.shares ?? 0);
    const after = Number(posPatch.shares);
    if (Number.isFinite(before) && Number.isFinite(after) && after < before) {
      body.sell_price = askSellPrice(code, item?.name || '', before - after, item?.monitor?.current_price != null ? String(item.monitor.current_price) : '');
    }
  }
  state.watchlistSaving = true;
  try {
    const result = await api.watchlistUpdate(body as unknown as WatchlistUpdateInput);
    state.watchEditOpen = false;
    const sync = result.holdingSync;
    if (result.holdingSyncError) toast(`规则已保存，但持仓账本同步失败：${result.holdingSyncError}`, 'error');
    else if (sync?.changed) toast(`监控规则已保存，持仓账本已同步（${sync.action}）。${settlementNote(sync.settlements, sync.cashDelta)}`, 'success');
    else toast('监控规则已保存。', 'success');
    const warning = sync?.warnings?.[0];
    if (warning) toast(warning, 'info');
    await Promise.all([loadWatchlist(), loadHoldings()]);
  } catch (error) { toast(`保存失败：${errorMessage(error)}`, 'error'); }
  finally { state.watchlistSaving = false; render(); }
}

/** 应用复核提案：把研究价算成表单草稿填进去，打开编辑态。
 *  这里刻意不发任何请求——用户必须再点「保存监控规则」，提醒和账本才会动。 */
async function applyProposal(code: string): Promise<void> {
  const item = (state.watchlist?.items || []).find((x) => x.code === code);
  if (!item) { toast('找不到这只标的的档案。', 'error'); return; }
  const records = (state.archiveRecords || []).filter((r) => r.code === code);
  const latest = records.length ? records[0] : null;
  const proposal = ruleCompareModel(item, latest).proposal;
  if (!proposal.ready) { toast(proposal.blocked || '这份结论没有可应用的价格。', 'error'); return; }
  state.watchEditOpen = true;
  render();
  // 重绘后表单才存在，直接写 value；data-watch-field 与 saveWatchItem 收集的键一一对应
  const setField = (field: string, value: string): void => {
    if (!value) return;
    const el = viewElement.querySelector<HTMLInputElement | HTMLSelectElement>(`[data-watch-field="${field}"]`);
    if (el) el.value = value;
  };
  setField('pos.target', proposal.target);
  setField('pos.stop', proposal.stop);
  setField('pos.target_qty', proposal.targetQty);
  setField('pos.stop_qty', proposal.stopQty);
  toast('已把研究价填进表单（还没保存）：核对后再点「保存监控规则」。', 'info');
}

async function createWatch(code: string): Promise<void> {
  try {
    await api.watchlistUpdate({ code });
    state.watchEditOpen = true;
    toast('已建立观察档案，请补录买入区间。', 'success');
    await loadWatchlist();
  } catch (error) { toast(`建档失败：${errorMessage(error)}`, 'error'); }
}

async function markAlertsRead(): Promise<void> {
  try {
    await api.watchlistAlertsRead();
    await loadWatchlist();
    toast('提醒已全部标记为已读。', 'success');
  } catch (error) { toast(`标记失败：${errorMessage(error)}`, 'error'); }
}

/** 卖出价弹窗：清仓/减仓必须让用户填实际成交价，账本才知道该退多少现金。
 *  留空或取消 = 按现价（再退成本）结算；输入非法数字同样退回现价。 */
function askSellPrice(code: string, name: string, shares: number, currentPrice: string): number | null {
  const hint = currentPrice ? `（留空按现价 ${currentPrice} 结算）` : '（留空按现价结算）';
  const raw = window.prompt(`「${name || code}」卖出 ${shares} 股，请输入实际成交价（元）${hint}`, '');
  if (raw === null || raw.trim() === '') return null;
  const n = Number(raw.trim());
  if (!Number.isFinite(n) || n <= 0) { toast('成交价不是有效数字，已改为按现价结算。', 'info'); return null; }
  return n;
}

/** 结算结果提示：把后端算出来的现金变动讲清楚，避免用户以为总资产凭空变了 */
function settlementNote(rows: SettlementRow[] | undefined, cashDelta: number | null | undefined): string {
  if (!rows || !rows.length) return '';
  const detail = rows.slice(0, 3).map((r) => `${r.code} ${r.side === 'sell' ? '卖出' : '买入'} ${r.shares} 股 × ${r.price}（${r.price_source === 'user' ? '成交价' : r.price_source === 'current' ? '现价' : '成本'}）`).join('；');
  const delta = typeof cashDelta === 'number' ? `，现金 ${cashDelta > 0 ? '+' : ''}${cashDelta}` : '';
  return ` 已结算：${detail}${rows.length > 3 ? ' 等' : ''}${delta}。`;
}

async function changeWatchState(code: string, next: string): Promise<void> {
  const valid = ['观察', '持有', '已清仓', '已移除'];
  if (!valid.includes(next)) return;
  let sellPrice: number | null = null;
  if (next === '已清仓') {
    const item = (state.watchlist?.items || []).find((x) => x.code === code);
    const shares = Number(item?.position?.shares ?? 0);
    if (Number.isFinite(shares) && shares > 0) {
      sellPrice = askSellPrice(code, item?.name || '', shares, item?.monitor?.current_price != null ? String(item.monitor.current_price) : '');
    }
  }
  try {
    const result = await api.watchlistUpdate({ code, state: next as WatchlistUpdateInput['state'], sell_price: sellPrice });
    const sync = result.holdingSync;
    if (result.holdingSyncError) toast(`档案已更新，但持仓账本同步失败：${result.holdingSyncError}`, 'error');
    else if (sync?.changed) toast(`档案状态「${next}」，持仓账本已同步（${sync.action}）。${settlementNote(sync.settlements, sync.cashDelta)}`, 'success');
    else toast('档案状态已更新为「' + next + '」。', 'success');
    const warning = sync?.warnings?.[0];
    if (warning) toast(warning, 'info');
    // 档案与账本是同一份事实：一边改了，另一边立即跟上
    await Promise.all([loadWatchlist(), loadHoldings()]);
  } catch (error) {
    toast(`状态更新失败：${errorMessage(error)}`, 'error');
    await loadWatchlist();
  }
}

/** 观察标的「移出观察」：单只或一键全部（只处理已被日检打标的待清理项） */
async function removeWatchItems(codes: string[]): Promise<void> {
  const list = codes.filter(Boolean);
  if (!list.length) return;
  try {
    const result = await api.watchlistBatchState(list, '已移除');
    const skipped = result.skipped?.length ? `；跳过 ${result.skipped.length} 只（${result.skipped[0].code}：${result.skipped[0].reason}）` : '';
    toast(`已移出观察 ${result.changed.length} 只${skipped}。可随时在档案里改回「观察」。`, 'success');
    await loadWatchlist();
  } catch (error) { toast(`移出观察失败：${errorMessage(error)}`, 'error'); }
}

async function loadTemplates(): Promise<void> {
  if (state.templatesLoading) return;
  state.templatesLoading = true; state.templatesError = ''; render();
  try { state.templates = (await api.templates()).templates || []; }
  catch (error) { state.templatesError = errorMessage(error); }
  finally { state.templatesLoading = false; render(); }
}


/** 外部数据源：读最近查询 + key 是否已配置（进页面时调一次） */
async function loadMxHistory(): Promise<void> {
  try {
    const response = await api.mxHistory(5);
    state.mxConfigured = response.configured;
    state.mxHistory = response.items || [];
  } catch (error) {
    state.mxConfigured = false;
    state.mxHistory = [];
    state.mxError = errorMessage(error);
  } finally {
    state.mxHistoryLoaded = true;
    render();
  }
}

/** 外部数据源：发一次妙想查询；结果留痕由后端落盘 */
async function runMxQuery(): Promise<void> {
  if (state.mxLoading) return;
  if (mxNeedsQuery(state.mxCapability) && !state.mxQuery.trim()) {
    toast('请先输入问句。', 'info');
    return;
  }
  state.mxLoading = true; state.mxError = ''; state.mxReason = ''; state.mxResult = null;
  render();
  try {
    const response = await api.mxQuery({ capability: state.mxCapability, query: state.mxQuery });
    if (response.ok && response.result) state.mxResult = response.result;
    else state.mxReason = response.reason || '妙想未返回结果';
  } catch (error) {
    state.mxError = errorMessage(error);
    // 鉴权类失败要把「未配置」亮出来，别让人以为只是网络抖了一下
    if (/MX_APIKEY/.test(state.mxError)) state.mxConfigured = false;
  } finally {
    state.mxLoading = false;
    void loadMxHistory();
  }
}

async function loadModelSettings(): Promise<void> {
  if (state.modelSettingsLoading) return;
  state.modelSettingsLoading = true;
  state.modelSettingsError = '';
  render();
  const previous = state.modelSettings;
  try {
    const response = await api.modelSettings();
    state.modelSettings = response;
    // 宿主模型草稿：服务器值变了（或首次加载）才覆盖，避免刷新吞掉未保存的选择
    const previousHost = previous ? serverHostValue(previous) : undefined;
    const nextHost = serverHostValue(response);
    if (!previous || !state.modelHostDraft || state.modelHostDraft === previousHost) {
      state.modelHostDraft = nextHost;
    }
    // 知识库整理模型草稿：同理，服务器值变化或首次加载才覆盖
    const previousKb = previous?.stockKb?.model;
    const nextKb = response.stockKb?.model || '';
    if (!previous || !state.modelStockKbDraft || state.modelStockKbDraft === previousKb) {
      state.modelStockKbDraft = nextKb;
    }
    const previousAuto = previous?.stockKb?.auto !== false;
    const nextAuto = response.stockKb?.auto !== false;
    if (!previous || state.modelStockKbAutoDraft === null || state.modelStockKbAutoDraft === previousAuto) {
      state.modelStockKbAutoDraft = nextAuto;
    }
    const previousConcurrency = previous?.stockKb?.concurrency || 3;
    const nextConcurrency = response.stockKb?.concurrency || 3;
    if (!previous || state.modelStockKbConcurrencyDraft === null || state.modelStockKbConcurrencyDraft === previousConcurrency) {
      state.modelStockKbConcurrencyDraft = nextConcurrency;
    }
    (response.roles || []).forEach((role) => {
      const old = previous?.roles.find((item) => item.code === role.code);
      const draft = state.modelRoleRoutes[role.code];
      if (!old || draft === undefined || draft.trim() === (old.route || 'inherit')) {
        state.modelRoleRoutes[role.code] = role.route || 'inherit';
      }
    });
    (response.templates || []).forEach((template) => {
      const old = previous?.templates.find((item) => item.id === template.id);
      const draft = state.modelTemplatePresets[template.id];
      if (!old || draft === undefined || draft === (old.preset || 'inherit')) {
        state.modelTemplatePresets[template.id] = template.preset || 'inherit';
      }
    });
  } catch (error) {
    state.modelSettingsError = errorMessage(error);
  } finally {
    state.modelSettingsLoading = false;
    render();
    // 草稿同步完成后再触发：首次拿到清单且没有推荐时自动生成一次，
    // 之后按清单指纹复用缓存，不再调用模型
    if (!state.modelSettingsError) ensureRecommendations();
  }
}

async function saveModelSettings(): Promise<void> {
  const settings = state.modelSettings;
  if (!settings || state.modelSettingsSaving) return;
  const invalidRole = settings.roles.find((role) => !isValidModelRoute(modelRouteFor(role, state)));
  if (invalidRole) {
    toast(`「${invalidRole.name}」的路由格式不正确，请修正后再保存。`, 'error');
    document.querySelector<HTMLInputElement>(`[data-role-route="${invalidRole.code}"]`)?.focus();
    return;
  }
  const updates: ModelSettingsSaveInput[] = [];
  settings.roles.forEach((role) => {
    const route = modelRouteFor(role, state).trim();
    if (route !== (role.route || 'inherit')) updates.push({ scope: 'role', role: role.code, route });
  });
  settings.templates.forEach((template) => {
    const preset = modelPresetFor(template, state);
    if (preset !== (template.preset || 'inherit')) updates.push({ scope: 'template', templateId: template.id, preset });
  });
  // 宿主模型：草稿与服务器值不同才提交
  const hostValue = state.modelHostDraft || 'inherit';
  if (hostValue !== serverHostValue(settings)) updates.push({ scope: 'host', value: hostValue });
  // 知识库整理：模型/推理强度 + 并发数 + 后台自动整理开关
  const kbModel = modelStockKb(state);
  const kbAuto = modelStockKbAuto(state);
  const kbConcurrency = modelStockKbConcurrency(state);
  if (kbModel !== (settings.stockKb?.model || '')
    || kbAuto !== (settings.stockKb?.auto !== false)
    || kbConcurrency !== (settings.stockKb?.concurrency || 3)) {
    if (kbModel !== 'inherit' && !isValidModelRoute(kbModel)) {
      toast('知识库整理模型的格式不正确（应为 provider/model，可选 @effort）。', 'error');
      return;
    }
    updates.push({ scope: 'stockKb', model: kbModel, auto: kbAuto, concurrency: kbConcurrency });
  }
  // 悟道对话：模型 / 思考程度 / 输出上限 / 超时
  const daoModel = modelDaoModel(state);
  const daoEffort = modelDaoEffort(state);
  const daoMaxTokens = modelDaoMaxTokens(state);
  const daoTimeout = modelDaoTimeout(state);
  if (daoModel !== (settings.dao?.model || 'inherit')
    || daoEffort !== (settings.dao?.effort || 'default')
    || daoMaxTokens !== (settings.dao?.maxTokens || 2000)
    || daoTimeout !== (settings.dao?.timeoutMs || 180000)) {
    if (daoModel !== 'inherit' && !isValidModelRoute(daoModel)) {
      toast('悟道模型的格式不正确（应为 provider/model，可选 @effort）。', 'error');
      return;
    }
    updates.push({ scope: 'dao', model: daoModel, effort: daoEffort, maxTokens: daoMaxTokens, timeoutMs: daoTimeout });
  }
  if (!updates.length) { toast('当前没有需要保存的修改。', 'info'); return; }

  state.modelSettingsSaving = true;
  render();
  let completed = 0;
  try {
    for (const input of updates) {
      const response = await api.saveModelSettings(input);
      completed += 1;
      if (input.scope === 'role') {
        const role = settings.roles.find((item) => item.code === input.role);
        if (role) role.route = input.route;
        state.modelRoleRoutes[input.role] = input.route;
      } else if (input.scope === 'host') {
        state.modelHostDraft = input.value;
        // 后端回传整份最新设置：直接用服务器值刷新（预设描述内嵌宿主模型名，避免本地拼装失同步）
        if (response.settings) state.modelSettings = response.settings;
      } else if (input.scope === 'stockKb') {
        state.modelStockKbDraft = input.model;
        if (typeof input.auto === 'boolean') state.modelStockKbAutoDraft = input.auto;
        if (typeof input.concurrency === 'number') state.modelStockKbConcurrencyDraft = input.concurrency;
        if (response.settings) state.modelSettings = response.settings;
      } else if (input.scope === 'dao') {
        if (input.model !== undefined) state.modelDaoModelDraft = input.model;
        if (input.effort !== undefined) state.modelDaoEffortDraft = input.effort;
        if (typeof input.maxTokens === 'number') state.modelDaoMaxTokensDraft = input.maxTokens;
        if (typeof input.timeoutMs === 'number') state.modelDaoTimeoutDraft = input.timeoutMs;
        if (response.settings) state.modelSettings = response.settings;
      } else if (input.scope === 'template') {
        const template = settings.templates.find((item) => item.id === input.templateId);
        if (template) template.preset = input.preset;
        state.modelTemplatePresets[input.templateId] = input.preset;
      }
      render();
    }
    toast(`模型设置已保存，共更新 ${completed} 项。`, 'success');
  } catch (error) {
    toast(`保存中断：${errorMessage(error)}。已提交 ${completed}/${updates.length} 项，其余修改仍保留，请重试。`, 'error');
  } finally {
    state.modelSettingsSaving = false;
    render();
  }
}

/**
 * 重新生成模型推荐。会真实调用一次宿主模型（十几秒到一分钟），
 * 后端在调用失败时自动退回本地规则推断，所以这里只需要区分提示语。
 */
async function regenerateRecommendations(): Promise<void> {
  if (state.modelRecommendationsLoading) return;
  state.modelRecommendationsLoading = true;
  render();
  try {
    const response = await api.saveModelSettings({ scope: 'recommendations' });
    if (response.settings) state.modelSettings = response.settings;
    if (state.modelSettings?.recommendations?.source === 'fallback') {
      toast('模型生成推荐没成功，已改用规则推断（看面板上的说明）。', 'info');
    } else {
      toast('模型推荐已更新。', 'success');
    }
  } catch (error) {
    toast(`生成推荐失败：${errorMessage(error)}`, 'error');
  } finally {
    state.modelRecommendationsLoading = false;
    render();
  }
}

/** 首次进入设置页且还没生成过推荐时自动生成一次；失败留给用户手动重试 */
function ensureRecommendations(): void {
  const payload = state.modelSettings?.recommendations;
  if (!payload || payload.status !== 'missing' || state.modelRecommendationsLoading) return;
  void regenerateRecommendations();
}

/** 把某个角色的推荐填进草稿（不落盘，仍需用户点保存设置） */
function applyRoleRecommendation(code: string): void {
  if (state.modelSettingsSaving) return;
  const rec = state.modelSettings?.recommendations?.data?.roles?.[code];
  if (!rec) { toast('这个角色还没有推荐结果。', 'info'); return; }
  const effort = rec.effort && rec.effort !== 'default' ? '@' + rec.effort : '';
  // 没有草稿时取服务器上的原路由：默认继承会把已保存的模型/强度丢掉
  const role = state.modelSettings?.roles.find((item) => item.code === code);
  const previous = state.modelRoleRoutes[code] || role?.route || 'inherit';
  // 只覆盖主路由，用户手工配的 '|' 备选链保留
  const fallback = rec.route !== 'inherit' && previous.includes('|') ? previous.slice(previous.indexOf('|')) : '';
  state.modelRoleRoutes[code] = rec.route === 'inherit' ? 'inherit' : rec.route + effort + fallback;
  render();
  toast(`已填入「${code}」的推荐值，确认后点保存设置。`, 'success');
}

/** 把某个一键任务的推荐预设填进草稿 */
function applyTemplateRecommendation(id: string): void {
  if (state.modelSettingsSaving) return;
  const rec = state.modelSettings?.recommendations?.data?.templates?.[id];
  if (!rec) { toast('这个模板还没有推荐结果。', 'info'); return; }
  state.modelTemplatePresets[id] = rec.preset;
  render();
  toast('已填入模板推荐预设，确认后点保存设置。', 'success');
}

function mergeJob(incoming: Job): Job {
  const metadata = localJobMetadata.get(incoming.id) || {};
  const merged = { ...metadata, ...incoming };
  localJobMetadata.set(incoming.id, merged);
  state.jobs = [merged, ...state.jobs.filter((job) => job.id !== incoming.id)];
  return merged;
}

/** 最近任务本地缓存：即使后端重启/换浏览器，也能保留最近 5 个任务入口 */
const RECENT_JOBS_CACHE = 'dsh-invest.recentJobs';

function readRecentJobsCache(): Job[] {
  try {
    const raw = window.localStorage.getItem(RECENT_JOBS_CACHE);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list.filter((item): item is Job => Boolean(item && item.id)) : [];
  } catch { return []; }
}

function cacheRecentJobs(jobs: Job[]): void {
  try {
    const snapshot = jobs
      .filter((job) => job.status === 'done' || job.status === 'failed')
      .slice(0, 5)
      .map((job) => ({
        id: job.id, templateId: job.templateId, name: job.name, mode: job.mode,
        question: job.question, status: job.status, createdAt: job.createdAt,
        elapsedMs: job.elapsedMs, error: job.error,
        reportPath: job.result?.reports?.[0] || job.reportPath || '',
      }));
    window.localStorage.setItem(RECENT_JOBS_CACHE, JSON.stringify(snapshot));
  } catch { /* 无法持久化时忽略 */ }
}

async function loadJobs(): Promise<void> {
  if (state.jobsLoading) return;
  state.jobsLoading = true; state.jobsError = ''; render();
  try {
    const response = await api.jobs();
    const serverJobs = response.jobs || [];
    state.jobsMeta = {
      concurrency: response.concurrency ?? 0,
      running: response.running ?? 0,
      queued: response.queued ?? 0,
    };
    const serverIds = new Set(serverJobs.map((job) => job.id));
    const localActive = state.jobs.filter((job) => !serverIds.has(job.id) && (job.status === 'queued' || job.status === 'running'));
    state.jobs = [];
    serverJobs.forEach(mergeJob);
    state.jobs.push(...localActive);
    // 持久化的最近任务（后端 recent + 本地缓存，跨 web 关闭/DSH 重启保留 5 个）
    const known = new Set(state.jobs.map((job) => job.id));
    const persistedSource = [...(response.recent || []), ...readRecentJobsCache()];
    const historical = persistedSource
      .filter((item) => item && item.id && !known.has(item.id))
      .filter((item, index, list) => list.findIndex((other) => other.id === item.id) === index)
      .slice(0, 5)
      .map((item) => ({
        ...item,
        persisted: true,
        createdAt: Number(item.createdAt) || Date.now(),
        result: item.reportPath ? { reports: [item.reportPath] } : undefined,
      } as Job));
    state.jobs.push(...historical);
    state.jobs.sort((a, b) => Number(b.createdAt) - Number(a.createdAt));
    cacheRecentJobs(state.jobs);
    serverJobs.filter((job) => job.status === 'queued' || job.status === 'running').forEach((job) => { void pollJob(job.id); });
  } catch (error) { state.jobsError = errorMessage(error); }
  finally { state.jobsLoading = false; render(); }
}

/** 只重读当前标的的结论链（任务完成后的静默同步用）：不改选中、不关编辑表单 */
async function reloadArchiveConclusions(code: string): Promise<void> {
  const serial = ++archiveRequestSerial;
  state.archiveRecords = []; state.archiveError = ''; state.archiveNotice = ''; state.archiveLoading = true;
  render();
  const fallback = state.index ? recordsForCode(state.index, code) : [];
  try {
    const response = await api.conclusions(code);
    if (serial !== archiveRequestSerial) return;
    const unique = new Map<string, ConclusionRecord>();
    [...(response.records || []), ...fallback].forEach((record) => {
      const key = record.id !== undefined ? String(record.id) : `${record.asof}-${record.stance}-${record.run_id}`;
      if (!unique.has(key)) unique.set(key, record);
    });
    state.archiveRecords = Array.from(unique.values());
  } catch (error) {
    if (serial !== archiveRequestSerial) return;
    state.archiveRecords = fallback;
    state.archiveError = errorMessage(error);
    state.archiveNotice = fallback.length
      ? `结论链接口暂不可用，当前展示 ${fallback.length} 条历史索引回填记录。`
      : `结论链接口暂不可用：${state.archiveError}`;
  } finally {
    if (serial === archiveRequestSerial) { state.archiveLoading = false; render(); }
  }
}

async function selectCode(code: string, navigateToArchive = true): Promise<void> {
  const switched = state.selectedCode !== code;
  state.selectedCode = code;
  if (navigateToArchive) state.view = 'archive';
  state.sidebarOpen = false;
  state.watchEditOpen = false;
  // 基本面：换标的立即作废旧评级（防串码）；同一标的已有数据就不重复拉取
  if (switched || !state.fundamentals || state.fundamentals.code !== code) {
    state.fundamentals = null;
    state.fundamentalsError = '';
    void loadFundamentals(code);
  }
  await reloadArchiveConclusions(code);
}

function openRun(id: string): void {
  const run = state.index?.runs.find((item) => String(item.id) === id);
  if (!run) { toast('未找到该运行记录，请刷新索引后重试。', 'error'); return; }
  const report = reportForRun(state.index, run);
  if (!report) { toast(run.ok === false ? `运行失败：${run.error || '未归档报告'}` : '该运行暂无归档报告。', 'info'); return; }
  void openReport(report.path, report.charts);
}

function openReportById(id: string): void {
  const report = state.index?.reports.find((item) => String(item.id) === id);
  if (!report) { toast('未在索引中找到对应报告。', 'error'); return; }
  void openReport(report.path, report.charts || []);
}

function openJobReport(id: string): void {
  const job = state.jobs.find((item) => item.id === id);
  const report = job ? primaryJobReport(job) : null;
  const conclusionIssue = job?.result?.conclusions?.error || job?.result?.conclusions?.syncError;
  if (conclusionIssue) toast(`分析有报告，但结论未落库：${conclusionIssue}`, 'warn');
  if (report) void openReport(report.path, report.charts);
  else toast('该任务尚未返回可阅读的报告。', 'info');
}

// ===== 悟道（v0.78.0）：条目库 + 对话 + 沉淀 =====

/** 首屏读取条目库；后端坏文件会降级成空库，这里只处理网络错误 */
async function loadDao(): Promise<void> {
  if (state.daoLoading) return;
  state.daoLoading = true; state.daoError = '';
  render();
  try {
    applyDaoPayload(await api.dao());
  } catch (error) {
    state.daoError = errorMessage(error);
  } finally {
    state.daoLoading = false;
    render();
  }
}

function applyDaoPayload(payload: { items: typeof state.daoEntries; stats: typeof state.daoStats; updated_at: string }): void {
  state.daoEntries = payload.items || [];
  state.daoStats = payload.stats || null;
  state.daoUpdatedAt = payload.updated_at || '';
}

function daoDraftDirty(): boolean {
  const draft = state.daoDraft;
  return isDaoDraftDirty(draft, draft.id ? state.daoEntries.find((entry) => entry.id === draft.id) : null, state.daoNewDraft);
}

/** 切到别的条目前先拦一次，未保存的修改不能被静默覆盖 */
function canLeaveDaoDraft(): boolean {
  return !daoDraftDirty() || confirm('当前条目的修改还没保存，切换后会丢失。继续？');
}

/** 手机端条目库是上下堆叠的：选中或新建后把编辑器滚进视口；新建直接聚焦标题，编辑聚焦表单容器（不弹键盘） */
function revealDaoEditor(focusTitle = false): void {
  requestAnimationFrame(() => {
    const editor = viewElement.querySelector<HTMLElement>('.dao-editor');
    if (!editor) return;
    editor.scrollIntoView({ block: 'nearest' });
    const target = focusTitle ? editor.querySelector<HTMLElement>('[data-field="dao-title"]') : editor;
    target?.focus({ preventScroll: true });
  });
}

/** 编辑器关闭后把键盘焦点还给对应卡片，找不到就落到新建按钮 / 抽屉把手 */
function focusDaoAfterEditor(entryId = ''): void {
  requestAnimationFrame(() => {
    let target: HTMLElement | null = null;
    if (entryId) {
      target = Array.from(viewElement.querySelectorAll<HTMLElement>('.dao-dock .dao-card-main')).find((el) => el.dataset.id === entryId) || null;
    }
    if (!target) target = viewElement.querySelector<HTMLElement>('.dao-dock-empty [data-action="dao-new"], .dao-dock .dao-list-actions [data-action="dao-new"]');
    if (!target) target = viewElement.querySelector<HTMLElement>('.dao-dock-handle');
    if (!target) return;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'nearest' });
  });
}

function startNewDaoEntry(): void {
  if (!canLeaveDaoDraft()) return;
  state.daoNewDraft = true;
  state.daoDockOpen = true;
  state.daoDraft = emptyDaoDraft();
  state.daoNotice = '';
  render();
  revealDaoEditor(true);
}

function editDaoEntry(id: string): void {
  if (!state.daoNewDraft && state.daoDraft.id === id) return;
  if (!canLeaveDaoDraft()) return;
  const item = state.daoEntries.find((entry) => entry.id === id);
  if (!item) { toast('条目已不存在，列表将刷新。', 'info'); void loadDao(); return; }
  state.daoNewDraft = false;
  state.daoDockOpen = true;
  state.daoDraft = daoDraftFromEntry(item);
  state.daoNotice = '';
  render();
  revealDaoEditor();
}

function toggleDaoTag(tag: DaoRole): void {
  const tags = state.daoDraft.tags;
  if (tags.includes(tag)) state.daoDraft.tags = tags.filter((item) => item !== tag);
  else if (tags.length >= 2) { state.daoNotice = '最多选两个角色；要全角色注入就不选。'; render(); return; }
  else state.daoDraft.tags = [...tags, tag];
  state.daoNotice = '';
  render();
}

async function saveDaoEntry(): Promise<void> {
  if (state.daoSaving) return;
  const draft = state.daoDraft;
  if (!draft.body.trim()) { state.daoNotice = '正文不能为空。'; render(); return; }
  const submitted = daoDraftFingerprint(draft);
  state.daoSaving = true; state.daoNotice = '';
  render();
  let focusTarget: { id: string } | { editor: true } | null = null;
  try {
    const payload = await api.daoEntry({ id: draft.id || undefined, kind: draft.kind, title: draft.title, body: draft.body, tags: draft.tags.slice(0, 2), pinned: draft.pinned });
    applyDaoPayload(payload);
    const savedId = payload.item?.id || draft.id;
    if (state.daoDraft === draft && daoDraftFingerprint(draft) === submitted) {
      state.daoDraft = emptyDaoDraft();
      state.daoNewDraft = false;
      state.daoNotice = payload.item ? `已保存「${payload.item.title}」，下一次跑流水线会按新内容注入。` : '已保存。';
      focusTarget = { id: savedId };
    } else if (state.daoDraft === draft) {
      // 保存期间又继续改了同一份草稿：保留续写内容，改指向已经落盘的条目
      if (payload.item?.id) { draft.id = payload.item.id; state.daoNewDraft = false; }
      state.daoNotice = '已保存刚才提交的版本；你继续改的内容还在，可再次保存。';
      focusTarget = { editor: true };
    }
    toast('已入库，下一次跑流水线会带上。', 'success');
  } catch (error) {
    const message = errorMessage(error);
    if (state.daoDraft === draft) {
      state.daoNotice = `保存失败：${message}`;
      focusTarget = { editor: true };
    } else {
      toast(`上一个条目的保存失败：${message}`, 'error');
    }
  } finally {
    state.daoSaving = false;
    render();
    if (focusTarget && 'editor' in focusTarget) revealDaoEditor(false);
    else if (focusTarget) focusDaoAfterEditor(focusTarget.id);
  }
}

async function removeDaoEntry(id: string): Promise<void> {
  const item = state.daoEntries.find((entry) => entry.id === id);
  if (!confirm(`删除「${item ? item.title : '这条条目'}」？删除后不会再有备份，除非手动恢复 dao.bak.json。`)) return;
  try {
    const payload = await api.daoDelete(id);
    applyDaoPayload(payload);
    if (state.daoDraft.id === id) { state.daoDraft = emptyDaoDraft(); state.daoNewDraft = false; }
    state.daoNotice = payload.removed ? '已删除。' : '这条本来就不在了。';
    toast(payload.removed ? '条目已删除。' : '条目不存在。', payload.removed ? 'success' : 'info');
  } catch (error) {
    state.daoNotice = `删除失败：${errorMessage(error)}`;
    toast(`删除失败：${errorMessage(error)}`, 'error');
  }
  render();
}

/** 发给后端的对话：只带角色与文本，不带本地时间戳 */
function daoMessagesForApi(): Array<{ role: 'user' | 'assistant'; text: string }> {
  return state.daoThread.map((turn) => ({ role: turn.role, text: turn.text }));
}

function appendDaoTurn(role: 'user' | 'assistant', text: string, elapsedMs?: number, persona?: string): void {
  const last = state.daoThread[state.daoThread.length - 1];
  // 上一条是同一句话、又没等到回答：那是重发，不要把同一句问话叠两遍
  if (role === 'user' && last && last.role === 'user' && last.text.trim() === text.trim()) return;
  const turn = { role, text, ts: Date.now(), ...(elapsedMs && elapsedMs > 0 ? { elapsedMs } : {}), ...(persona ? { persona } : {}) };
  state.daoThread = [...state.daoThread, turn].slice(-40);
  persistDaoThread(state.daoPersona, state.daoThread);
}

/** 撤掉最后一条提问：问句没换回回答，就不该留在对话里 */
function dropLastDaoTurn(): void {
  if (!state.daoThread.length) return;
  state.daoThread = state.daoThread.slice(0, -1);
  persistDaoThread(state.daoPersona, state.daoThread);
}

// 等模型时在气泡里走一个秒表：慢可以接受，「不知道它在不在干活」不可以
let daoWaitTimer: number | null = null;
function startDaoWaitTimer(from = Date.now()): void {
  stopDaoWaitTimer();
  // 从「这句话是什么时候发出去的」算起：切走再回来，秒表接着走，不会装作刚发出去
  const started = from;
  daoWaitTimer = window.setInterval(() => {
    const node = document.querySelector('[data-dao-wait]');
    if (!node) return;
    node.textContent = ((Date.now() - started) / 1000).toFixed(1) + 's';
  }, 120);
}
function stopDaoWaitTimer(): void {
  if (daoWaitTimer !== null) { window.clearInterval(daoWaitTimer); daoWaitTimer = null; }
}

// ── 对话框「滑到底部」的过渡 ─────────────────────────────────
// 用 FLIP：重绘前量一次输入条位置，重绘后先用 transform 把它拉回旧位置，
// 再放开过渡滑到 0。全程只动 transform，不触发布局，也不会带出滚动条。
let daoSlideFrom: number | null = null;

function captureDaoComposer(): void {
  const node = viewElement.querySelector<HTMLElement>('.dao-composer-wrap');
  daoSlideFrom = node ? node.getBoundingClientRect().top : null;
}

function playDaoComposerSlide(): void {
  const from = daoSlideFrom;
  daoSlideFrom = null;
  if (from === null) return;
  const node = viewElement.querySelector<HTMLElement>('.dao-composer-wrap');
  if (!node) return;
  const delta = from - node.getBoundingClientRect().top;
  if (Math.abs(delta) < 1) return;
  node.style.transition = 'none';
  node.style.transform = `translateY(${delta}px)`;
  void node.offsetHeight;   // 强制回流，否则下面这行会被合并成一次、动画不触发
  // 760ms + Material 标准曲线（先缓起、再走、最后长尾落定）。
  // 早先 520ms 配偏线性的曲线，看着是「啪一下掉下去」；换成缓出曲线后前段仍然过快，
  // 一眨眼就走掉八成的路，尾巴那点距离慢慢蹭，反而更像卡了一下。这条曲线起手是软的。
  node.style.willChange = 'transform';
  node.style.transition = 'transform 760ms cubic-bezier(.4, 0, .2, 1)';
  node.style.transform = 'translateY(0)';
  node.addEventListener('transitionend', () => {
    node.style.transition = '';
    node.style.transform = '';
    node.style.willChange = '';
  }, { once: true });
}

function scrollDaoThreadToBottom(): void {
  const thread = viewElement.querySelector<HTMLElement>('.dao-thread');
  if (thread) thread.scrollTop = thread.scrollHeight;
}

/** 把某一条对话滚到可视区顶部：回答来了就从上往下读，不要停在提问那一行 */
function scrollDaoTurnToTop(index: number): void {
  const thread = viewElement.querySelector<HTMLElement>('.dao-thread');
  const node = viewElement.querySelector<HTMLElement>(`[data-dao-turn="${index}"]`);
  if (!thread || !node) return;
  const delta = node.getBoundingClientRect().top - thread.getBoundingClientRect().top;
  thread.scrollTop += delta - 10;
}

/** 从「居中待命」切到「对话态」：对话框滑下去，对话区让出上方整块空间 */
function openDaoThread(): void {
  if (state.daoThreadOpen) { render(); scrollDaoThreadToBottom(); return; }
  captureDaoComposer();
  state.daoThreadOpen = true;
  state.daoSlideIn = true;
  render();
  playDaoComposerSlide();
  scrollDaoThreadToBottom();
  // 入场动画只放一次：等滑行（720ms）走完再撤标记，否则会中途把还没落位的对话掐断
  // 等 760ms 的滑行彻底走完再摘标记，否则动画中途换类会把元素拽回终点
  window.setTimeout(() => { state.daoSlideIn = false; }, 980);
}

/** 删掉工作区里的提示词覆盖副本，回到插件内置的那份 */
async function resetDaoPrompt(): Promise<void> {
  try {
    const response = await api.saveModelSettings({ scope: 'dao', resetPrompt: true });
    if (response.settings) state.modelSettings = response.settings;
    toast('已恢复内置提示词。', 'success');
  } catch (error) {
    toast(`恢复失败：${errorMessage(error)}。`, 'error');
  }
  render();
}

// ── 悟道对话任务：切走再回来，答案还在 ───────────────────────
// 工作台是宿主主面板里的 iframe：切到 DSH 对话时这块会被卸载，在途请求随之断掉，
// 而模型那头其实还在算。所以对话改成「后端登记任务 + 前端轮询」：
// 任务号存 localStorage，页面重载或切回来之后接着取答案，聊到一半不会白聊。
const DAO_JOB_KEY = 'dsh-invest.daoJob';
const DAO_JOB_MAX_AGE_MS = 10 * 60 * 1000;

function saveDaoJob(jobId: string): void {
  try { window.localStorage.setItem(DAO_JOB_KEY, JSON.stringify({ id: jobId, at: Date.now() })); } catch { /* 隐私模式写不进，就当没存 */ }
}

function clearDaoJob(): void {
  try { window.localStorage.removeItem(DAO_JOB_KEY); } catch { /* 同上 */ }
}

function readDaoJob(): { id: string; startedAt: number } | null {
  try {
    const raw = window.localStorage.getItem(DAO_JOB_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { id?: unknown; at?: unknown };
    const id = typeof parsed?.id === 'string' ? parsed.id : '';
    const startedAt = Number(parsed?.at) || 0;
    // 太老的任务不必再追：后端只保留 30 分钟，追回来也没意义
    if (!id || !startedAt || Date.now() - startedAt > DAO_JOB_MAX_AGE_MS) { clearDaoJob(); return null; }
    return { id, startedAt };
  } catch {
    clearDaoJob();
    return null;
  }
}

function daoJobSleep(ms: number): Promise<void> {
  return new Promise((resolve) => { window.setTimeout(resolve, ms); });
}

/** 盯住一个对话任务直到出结果：600ms 一问，最长 6 分钟 */
async function waitDaoJob(jobId: string): Promise<{ answer: string; elapsedMs: number; persona?: string }> {
  const deadline = Date.now() + 6 * 60 * 1000;
  while (Date.now() < deadline) {
    await daoJobSleep(600);
    const job = await api.daoChatJob(jobId);
    if (job.status === 'done') return { answer: String(job.answer || ''), elapsedMs: Number(job.elapsedMs) || 0, persona: job.persona ? String(job.persona) : undefined };
    if (job.status === 'error') throw new Error(job.error || '对话失败');
  }
  throw new Error('等太久了：答案可能还在算，过一会儿刷新页面再看。');
}

/** 页面重新载入后，把上次没跑完的对话接回来（切走/刷新都不再丢答案） */
async function resumeDaoJob(): Promise<void> {
  if (state.daoChatLoading) return;
  const job = readDaoJob();
  if (!job) return;
  state.daoChatLoading = true;
  state.daoThreadOpen = true;   // 上次正聊到一半，回来直接把对话展开
  startDaoWaitTimer(job.startedAt);
  render();
  try {
    const result = await waitDaoJob(job.id);
    clearDaoJob();
    appendDaoTurn('assistant', result.answer, result.elapsedMs, result.persona);
  } catch (error) {
    clearDaoJob();
    state.daoChatError = errorMessage(error);
    // 上次的提问没等到回答，就不该留在对话里：否则刷新后被当成新一轮历史喂给模型
    dropLastDaoTurn();
  } finally {
    stopDaoWaitTimer();
    state.daoChatLoading = false;
    const answerIndex = state.daoThread.length - 1;
    render();
    if (!state.daoChatError) requestAnimationFrame(() => scrollDaoTurnToTop(answerIndex));
  }
}

async function sendDaoMessage(): Promise<void> {
  if (state.daoChatLoading) return;
  const question = String(state.daoChatDraft || '').trim();
  if (!question) { state.daoChatError = '先输入要聊的内容。'; render(); return; }
  appendDaoTurn('user', question);
  state.daoChatDraft = ''; state.daoChatError = ''; state.daoChatLoading = true;
  // 发出去的那一刻就滑到底部：先让人看见自己说的话，再看它怎么接
  openDaoThread();
  startDaoWaitTimer();
  try {
    // 只登记任务、不等答案：这样切走被卸载也不会把请求连同答案一起丢掉
    const started = await api.daoChatStart({ persona: state.daoPersona, messages: daoMessagesForApi() });
    saveDaoJob(started.jobId);
    const result = await waitDaoJob(started.jobId);
    clearDaoJob();
    appendDaoTurn('assistant', result.answer, result.elapsedMs, result.persona);
  } catch (error) {
    clearDaoJob();
    state.daoChatError = errorMessage(error);
    // 没换回回答就把这句提问撤掉，否则重发一次对话里就多一条一模一样的问题
    dropLastDaoTurn();
  } finally {
    stopDaoWaitTimer();
    state.daoChatLoading = false;
    const answerIndex = state.daoThread.length - 1;
    render();
    // 回答抵达：把它滚到可视区顶部，让人从第一行读起
    if (!state.daoChatError) requestAnimationFrame(() => scrollDaoTurnToTop(answerIndex));
  }
}

async function distillDao(): Promise<void> {
  if (state.daoDistilling || state.daoThread.length < 2) return;
  // 已改了半天的草稿不能被一次重新提炼静默覆盖：先问一句，取消就原样留着
  if (state.daoDrafts.length && !confirm('还有 ' + state.daoDrafts.length + ' 条草稿没确认，重新提炼会覆盖它们的修改。继续？')) return;
  state.daoDistilling = true; state.daoChatError = '';
  render();
  try {
    const result = await api.daoDistill({ persona: state.daoPersona, messages: daoMessagesForApi() });
    const drafts = normalizeDistillPayload(result);
    if (!drafts.length) {
      state.daoDrafts = [];
      state.daoChatError = '这段对话没提炼出可入库的条目：先把结论讲清楚，再试一次。';
      return;
    }
    state.daoDrafts = drafts;
    state.daoNotice = `提炼出 ${drafts.length} 条：逐条看正文、改好标签再确认，确认哪条才存哪条。`;
    toast(`提炼出 ${drafts.length} 条草稿，确认后入库。`, 'success');
  } catch (error) {
    state.daoChatError = errorMessage(error);
  } finally {
    state.daoDistilling = false;
    render();
  }
}

function toggleDaoDraftKind(index: number, kind: string): void {
  const draft = state.daoDrafts[index];
  if (!draft || !DAO_KINDS.includes(kind as typeof draft.kind)) return;
  draft.kind = kind as typeof draft.kind;
  render();
}

function toggleDaoDraftTag(index: number, tag: DaoRole): void {
  const draft = state.daoDrafts[index];
  if (!draft) return;
  if (draft.tags.includes(tag)) {
    draft.tags = draft.tags.filter((item) => item !== tag);
  } else if (draft.tags.length >= 2) {
    // 超过两个角色的条目等于「通用」，别让人以为限定了其实没限定
    state.daoNotice = '最多选两个角色；要全角色注入就不选。';
    render();
    return;
  } else {
    draft.tags = [...draft.tags, tag];
  }
  state.daoNotice = '';
  render();
}

function removeDaoDraft(index: number): void {
  state.daoDrafts = state.daoDrafts.filter((_, i) => i !== index);
  state.daoNotice = '';
  render();
}

/** 逐条确认：只有走到这里才真正写条目库，其余修改都只留在页面上 */
async function confirmDaoDraft(index: number): Promise<void> {
  if (state.daoDraftSavingIndex >= 0) return;
  const draft = state.daoDrafts[index];
  if (!draft) return;
  const body = draft.body.trim();
  if (!body) { state.daoNotice = `第 ${index + 1} 条正文是空的，写完再入库。`; render(); return; }
  state.daoDraftSavingIndex = index; state.daoNotice = ''; render();
  try {
    // 标签只送前两个：超出部分后端也留不住，别让人以为选了三个
    const payload = await api.daoEntry({ kind: draft.kind, title: draft.title.trim() || body.slice(0, 20), body, tags: draft.tags.slice(0, 2), pinned: false });
    applyDaoPayload(payload);
    state.daoDrafts = state.daoDrafts.filter((_, i) => i !== index);
    state.daoNotice = `已入库「${payload.item ? payload.item.title : draft.title}」，下一次跑流水线会带上。`;
    toast('已入库，下一次跑流水线会带上。', 'success');
  } catch (error) {
    state.daoNotice = `入库失败：${errorMessage(error)}`;
  } finally {
    state.daoDraftSavingIndex = -1;
    render();
  }
}

function clearDaoThread(): void {
  if (!state.daoThread.length) return;
  if (!confirm('清空这段对话？已入库的条目不受影响。')) return;
  state.daoThread = [];
  state.daoChatError = '';
  // 对话没了就回到「居中待命」：下次开口还得再滑一次，不能直接跳到对话态
  state.daoThreadOpen = false;
  persistDaoThread(state.daoPersona, state.daoThread);
  render();
}

function navigate(view: WorkbenchView): void {
  state.view = view; state.sidebarOpen = false;
  // 记住停在哪一页：切到 DSH 对话再切回来，iframe 会重载，至少别让人从「概览」重新找一遍
  try { window.localStorage.setItem('dsh-invest.view', view); } catch { /* 隐私模式写不进就算了 */ }
  // 每次进悟道都从「居中待命」开始：上次的对话收起来，画面是干净的
  if (view === 'dao') { state.daoThreadOpen = false; state.daoSlideIn = false; }
  render();
  if (view === 'dao' && !state.daoStats && !state.daoLoading) void loadDao();
  if (view === 'tasks') {
    if (!state.templates.length && !state.templatesLoading) void loadTemplates();
    void loadJobs();
  }
  if (view === 'model-settings' && !state.modelSettings && !state.modelSettingsLoading) void loadModelSettings();
  if (view === 'model-settings' && !state.mxHistoryLoaded) void loadMxHistory();
  if (view === 'ask' && !state.index && !state.indexLoading) void loadIndex();
  if (view === 'ask') void loadAskStocks();
  if (view === 'backtest') {
    if (state.qualityTab === 'stats') { if (!state.backtest && !state.backtestLoading) void loadBacktest(false); }
    else if (!state.tracking && !state.trackingLoading) void loadTracking(false);
  }
  if (view === 'strategy-health' && !state.strategyHealth && !state.strategyHealthLoading) void loadStrategyHealth(false);
  if (view === 'wechat' && !state.wechatDaily && !state.wechatDailyLoading) void loadWechat(false);
  if (view === 'wechat' && !state.modelSettings && !state.modelSettingsLoading) void loadModelSettings();
  if (view === 'overview' && !state.liveWatch && !state.liveWatchLoading) void loadLiveWatch();
  if (view === 'overview' && !state.decisions && !state.decisionsLoading) void loadDecisions();
  if (view === 'backtest' && state.qualityTab === 'stats' && !state.strategyTrials && !state.strategyTrialsLoading) void loadStrategyTrials(false);
  if (view === 'holdings' && !state.realPerformance && !state.realPerformanceLoading) void loadRealPerformance(false);
  if (view === 'archive' && !state.stopReviews && !state.stopReviewsLoading) void loadStopReviews();
  if (view === 'backtest' && state.qualityTab === 'stats' && !state.opportunity && !state.opportunityLoading) void loadOpportunity(false);
  if (view === 'holdings') {
    // v0.55.1：不再因为「正在加载」就跳过——之前一旦卡在 loading=true 就永远进不来
    if (!state.holdings) void loadHoldings();
    void loadJobs();
    void restoreRememberedHoldingsDraft();
  }
}

/** 任务类型配色：环形分段与下方图例共用（颜色即类型，避免只凭文字辨认） */
const RUN_CATEGORY_COLORS: Record<string, string> = {
  个股: '#6f9ff8',
  选股: '#42c8a0',
  组合: '#b78cf8',
  消息: '#f0b447',
  其他: '#8b93a7',
};
const RUN_CATEGORY_ORDER = ['个股', '选股', '组合', '消息', '其他'];

/** 左下角「累计运行」环形进度：按任务类型分段着色 + 图例显示次数与占比 */
function renderSidebarRuns(): void {
  const totalEl = document.getElementById('sidebarRunTotal');
  const segLayer = document.getElementById('runsRingSegments');
  const breakdown = document.getElementById('sidebarRunBreakdown');
  if (!totalEl || !segLayer || !breakdown) return;
  const rows = allRunRows(state.index);
  const total = rows.length;
  const groups: Array<[string, RegExp]> = [
    ['个股', /个股|体检|快诊|诊断/],
    ['选股', /选股|海选/],
    ['组合', /组合|复盘|持仓|总判断|调仓/],
    ['消息', /消息|异动|盘中/],
  ];
  const counts = new Map<string, number>();
  for (const row of rows) {
    const mode = String(row.mode || '');
    // 「报告归档」回填行没有原始 mode，用问题标题推断分类
    const text = mode === '报告归档' ? String(row.question || '') : mode;
    const hit = groups.find(([, pattern]) => pattern.test(text));
    const key = hit ? hit[0] : '其他';
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const categories = RUN_CATEGORY_ORDER.map((label) => ({
    label,
    count: counts.get(label) || 0,
    color: RUN_CATEGORY_COLORS[label] || '#8b93a7',
    percent: total ? ((counts.get(label) || 0) / total) * 100 : 0,
  }));
  totalEl.textContent = String(total);

  // 多色分段环：每类任务一段，长度按占比，段间留小空隙便于区分
  const radius = 26;
  const circumference = 2 * Math.PI * radius;
  const gap = total > 0 ? Math.min(2.5, (circumference / total) * 0.18) : 0;
  let cursor = 0;
  segLayer.innerHTML = categories.filter((item) => item.count > 0).map((item) => {
    const sweep = circumference * (item.count / total);
    const length = Math.max(sweep - gap, 0.8);
    const markup = `<circle class="runs-ring-seg" cx="32" cy="32" r="${radius}" stroke="${item.color}" stroke-dasharray="${length.toFixed(2)} ${(circumference - length).toFixed(2)}" stroke-dashoffset="${(-cursor).toFixed(2)}"><title>${item.label} ${item.count} 次 · ${item.percent.toFixed(1)}%</title></circle>`;
    cursor += sweep;
    return markup;
  }).join('');

  breakdown.innerHTML = total
    ? categories.map((item) => `<span class="runs-legend-item" title="${item.label} ${item.count} 次 · 占 ${item.percent.toFixed(1)}%"><i style="background:${item.color}"></i><b>${item.label}</b><em>${item.count}</em><small>${item.percent.toFixed(0)}%</small></span>`).join('')
    : '<span class="muted">暂无运行</span>';

  const nextMilestone = total > 0 ? (Math.floor(total / 50) + 1) * 50 : 50;
  const wrapper = document.getElementById('sidebarRuns');
  if (wrapper) wrapper.title = total ? `累计运行 ${total} 次 · 距第 ${nextMilestone} 次还差 ${nextMilestone - total} 次` : '还没有运行记录';
}

/** 刷新按钮旁的「上次刷新数据时间」：本地持久化，重开页面仍显示 */
const LAST_REFRESH_KEY = 'dsh-invest.lastRefreshAt';

function readLastRefreshAt(): string {
  try { return window.localStorage.getItem(LAST_REFRESH_KEY) || ''; } catch { return ''; }
}

function markRefreshed(): void {
  const stamp = new Date().toISOString();
  state.lastRefreshAt = stamp;
  try { window.localStorage.setItem(LAST_REFRESH_KEY, stamp); } catch { /* 无法持久化时忽略 */ }
}

/** 「刷新数据」按钮状态：刷新中 → 旋转器 + 「刷新中」文案 + 禁用（防重复触发） */
function syncRefreshButton(): void {
  const button = document.getElementById('refreshButton') as HTMLButtonElement | null;
  if (!button) return;
  button.disabled = state.refreshing;
  button.classList.toggle('is-loading', state.refreshing);
  button.setAttribute('aria-busy', state.refreshing ? 'true' : 'false');
  const label = document.getElementById('refreshLabel');
  if (label) label.textContent = state.refreshing ? '刷新中' : '刷新数据';
}

async function refreshAll(): Promise<void> {
  // 防重入：刷新进行中直接忽略，避免并发刷新互相覆盖导致冲突/失败
  if (state.refreshing) return;
  state.refreshing = true;
  render();
  const jobs: Promise<void>[] = [loadIndex(), loadHoldings(), loadWatchlist(), loadWatchDaily(), loadDecisions(true)];
  if (state.view === 'tasks') { jobs.push(loadTemplates(), loadJobs()); }
  if (state.view === 'model-settings') jobs.push(loadModelSettings());
  if (state.view === 'strategy-health') jobs.push(loadStrategyHealth(true));
  if (state.view === 'wechat') jobs.push(loadWechat(true));
  if (state.view === 'overview') jobs.push(loadLiveWatch());
  if (state.view === 'backtest') {
    if (state.qualityTab === 'stats') jobs.push(loadBacktest(true), loadStrategyTrials(true), loadOpportunity(true));
    else jobs.push(loadTracking(true));
  }
  if (state.view === 'holdings') jobs.push(loadRealPerformance(true));
  // 只重读结论链，不重置选中与编辑表单：刷新期间用户正在填的监控规则不被打断
  if (state.selectedCode) jobs.push(reloadArchiveConclusions(state.selectedCode));
  try {
    await Promise.all(jobs);
    const qualityFailure = state.view === 'backtest' ? (state.backtestError || state.auditError || state.strategyTrialsError || state.opportunityError || state.trackingError) : '';
    const healthFailure = state.view === 'strategy-health' ? state.strategyHealthError : '';
    const failure = state.indexError || state.holdingsError || state.watchlistError || state.jobsError || state.templatesError || qualityFailure || healthFailure;
    if (failure) toast(`刷新完成，但部分数据异常：${failure}`, 'error');
    else { markRefreshed(); toast(`数据刷新成功（${new Date().toLocaleTimeString('zh-CN', { hour12: false })}）。`, 'success'); }
  } catch (error) {
    toast(`刷新失败：${errorMessage(error)}`, 'error');
  } finally {
    state.refreshing = false;
    render();
  }
}

// ===== 每日自动刷新：每天首次打开/跨天时自动执行一次「刷新数据」+ 现价刷新 =====
const AUTO_REFRESH_DAY_KEY = 'dsh-invest.lastAutoRefreshDay';

function localDayKey(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** 每日一次的自动数据刷新：与右上角「刷新数据」同源，另加现价刷新与信号比对（当天只执行一次） */
async function autoDailyRefresh(): Promise<void> {
  let last = '';
  try { last = window.localStorage.getItem(AUTO_REFRESH_DAY_KEY) || ''; }
  catch { return; }   // 本地存储不可用时跳过，避免同一天反复刷新
  const today = localDayKey();
  if (last === today) return;
  try { window.localStorage.setItem(AUTO_REFRESH_DAY_KEY, today); } catch { /* 忽略 */ }
  try {
    await refreshAll();
    try { await api.watchlistRefresh(); } catch { /* 行情拉取失败不影响本地数据刷新 */ }
    await loadWatchlist();
    toast('已自动刷新当日数据与现价。', 'info');
  } catch (error) { toast(`每日自动刷新失败：${errorMessage(error)}`, 'error'); }
}

function startDraft(template: TaskTemplate): TaskDraft {
  return state.taskDrafts[template.id] || { code: '', question: '' };
}

const STOCK_CODE_PATTERN = /^\d{6}(\.(SH|SZ|BJ))?$/i;

async function resolveTemplateCode(template: TaskTemplate, draft: TaskDraft): Promise<string | null> {
  const text = draft.code.trim();
  if (STOCK_CODE_PATTERN.test(text)) return text;
  if (!NAME_INPUT_TEMPLATES.has(template.id)) return text;
  if (draft.resolvedCode && text === (draft.name || '')) return draft.resolvedCode;
  const focusInput = () => document.querySelector<HTMLInputElement>(`[data-field="template-code-${template.id}"]`)?.focus();
  try {
    const resolved = await api.resolveStock(text);
    if (!resolved || resolved.found === false || !resolved.code) {
      toast('未找到该股票名，请改用代码', 'error');
      focusInput();
      return null;
    }
    const name = (resolved.name || '').trim() || text;
    draft.name = name;
    draft.resolvedCode = resolved.code;
    draft.code = name;
    render();
    return resolved.code;
  } catch (error) {
    toast(`股票名解析失败：${errorMessage(error)}，请改用代码输入`, 'error');
    focusInput();
    return null;
  }
}

/** 一键任务模板排序：↑↓ 调整并存到本机；后端新增的模板自动排在末尾 */
function moveTemplate(id: string, dir: number): void {
  if (!dir) return;
  // 只在可见模板里换邻居：日检/深度对比等隐藏项不能吃掉一次移动
  const ordered = visibleTaskTemplates(state.templates, state.templateOrder).map((template) => template.id);
  const next = movedTemplateIds(ordered, id, dir);
  if (next === ordered) return;
  state.templateOrder = next;
  try { window.localStorage.setItem(TEMPLATE_ORDER_STORE, JSON.stringify(next)); }
  catch { /* 无法持久化时仅本次生效 */ }
  render();
}

/** 个股知识库追问：把本轮问题追加进线程，带上最近几轮历史请求后端（只依据整理稿回答） */
async function askAboutStock(code: string, presetQuestion?: string): Promise<void> {
  const target = String(code || state.askStock || '').toUpperCase();
  const question = String(presetQuestion ?? state.askDraft ?? '').trim();
  if (!target || !question || state.askLoading) return;
  const key = stockThreadKey(target);
  const history = (state.askThreads[key] || []).slice(-6).map((turn) => ({ role: turn.role, text: turn.text }));
  state.askThreads[key] = [...(state.askThreads[key] || []), { role: 'user', text: question, ts: Date.now() }];
  persistAskThreads(state.askThreads);
  state.askDraft = '';
  state.askLoading = true;
  state.askError = '';
  render();
  try {
    const response = await api.stockAsk({ code: target, question, history });
    const answer = String(response.answer || '').trim() || '（模型没有返回内容，请重试）';
    state.askThreads[key] = [...(state.askThreads[key] || []), { role: 'assistant', text: answer, ts: Date.now() }];
    persistAskThreads(state.askThreads);
  } catch (error) {
    state.askError = `追问失败：${errorMessage(error)}`;
  } finally {
    state.askLoading = false;
    render();
    scrollAskThreadToBottom();
  }
}

/** 追问会话滚到最新一轮（切换标的 / 刚收到回答时用；普通重绘不调用，避免打断阅读位置） */
function scrollAskThreadToBottom(): void {
  window.requestAnimationFrame(() => {
    const thread = document.getElementById('ask-thread');
    if (thread) thread.scrollTop = thread.scrollHeight;
  });
}

// ===== 报告级追问（v0.90.1）：多标的报告的「追问」打开报告，就整份报告提问 =====

/** 追问区在组合输入期间被跳过的那次重绘（答案到了），等 compositionend 补上 */
let reportAskPendingRender = false;

/** 只重绘阅读器里的追问区：报告正文与已加载的图表不动。返回是否真的重绘了 */
function renderReportAsk(): boolean {
  const node = document.getElementById('reportAsk');
  if (!node) return false;
  const active = document.activeElement;
  // 输入法组合输入期间不重绘：会把正在输入的节点换掉、丢掉未上屏内容（与整页 render 同一策略）
  if (active instanceof HTMLElement && node.contains(active) && active.dataset.imeComposing === 'true') {
    reportAskPendingRender = true;
    return false;
  }
  reportAskPendingRender = false;
  node.innerHTML = reportAskHtml(state);
  void hydrateCharts(node); // 回答里引用的 .svg 图表路径按需加载成图片
  return true;
}

/** 把焦点放回追问输入框（不滚视野） */
function focusReportAskInput(): void {
  document.querySelector<HTMLTextAreaElement>('#reportAsk [data-field="report-ask-input"]')?.focus({ preventScroll: true });
}

/** 打开报告并在末尾挂上「就这份报告追问」；报告没渲染出来（已关闭 / 读取失败）就不挂 */
async function openReportAsk(path: string, codes: string[], charts: string[]): Promise<void> {
  state.reportAskPath = path;
  state.reportAskCodes = codes;
  state.reportAskDraft = '';
  state.reportAskError = '';
  if (!(await openReport(path, charts)) || state.reportAskPath !== path) return;
  const content = document.getElementById('readerContent');
  if (!content) return;
  const section = document.createElement('section');
  section.id = 'reportAsk';
  section.className = 'report-ask';
  section.innerHTML = reportAskHtml(state);
  const askHost = content.querySelector<HTMLElement>('.rp2-main') || content;
  askHost.appendChild(section);
  focusReportAskInput();
}

/** 报告级追问：把本轮问题追加进「按报告路径分组」的线程，带最近几轮历史请求后端（只依据报告全文回答） */
async function askAboutReport(presetQuestion?: string): Promise<void> {
  const path = state.reportAskPath;
  const question = String(presetQuestion ?? state.reportAskDraft ?? '').trim();
  if (!path || !question || state.reportAskLoading) return;
  const key = reportThreadKey(path);
  const history = (state.askThreads[key] || []).slice(-6).map((turn) => ({ role: turn.role, text: turn.text }));
  state.askThreads[key] = [...(state.askThreads[key] || []), { role: 'user', text: question, ts: Date.now() }];
  persistAskThreads(state.askThreads);
  state.reportAskDraft = '';
  state.reportAskLoading = true;
  state.reportAskError = '';
  renderReportAsk();
  focusReportAskInput(); // 发送后输入框被换掉：焦点还回去，等待期间可以接着打字
  let rendered = true;
  try {
    const response = await api.askReport({ path, question, history });
    const answer = String(response.answer || '').trim() || '（模型没有返回内容，请重试）';
    state.askThreads[key] = [...(state.askThreads[key] || []), { role: 'assistant', text: answer, ts: Date.now() }];
    persistAskThreads(state.askThreads);
  } catch (error) {
    const message = `追问失败：${errorMessage(error)}`;
    // 期间换了报告：错误不能写进当前这份的追问区，否则用户以为是这份报告失败
    if (state.reportAskPath === path) state.reportAskError = message;
    else toast(message, 'error');
  } finally {
    state.reportAskLoading = false;
    const hadFocus = !!document.getElementById('reportAsk')?.contains(document.activeElement);
    rendered = renderReportAsk();
    if (rendered && hadFocus) focusReportAskInput(); // 用户正打字时答案到了：焦点不能丢；点去别处的不抢
  }
  // 换了报告：答案已按路径落线程，不再动视野；用户正在打字（未重绘）也不挪
  if (state.reportAskPath !== path || !rendered || state.reportAskError) return;
  // 只有回答真到了才定位到答案开头；发送中与失败都不挪视野
  const turns = document.getElementById('reportAsk')?.querySelectorAll('.ask-turn.ask-assistant');
  turns?.[turns.length - 1]?.scrollIntoView({ block: 'start' });
}

// ===== 个股知识库（按股票归集 + 二次整理，追问直接对着知识库）=====
let askStocksAt = 0;
let askNotePolling = 0;
let askNotePollTimer = 0;

/** 索引里按路径找报告记录：运行记录/概览/任务卡的「追问」按钮只带报告路径 */
function reportForPath(reportPath: string): ReportRecord | undefined {
  const key = String(reportPath || '').replace(/\\/g, '/').toLowerCase();
  return (state.index?.reports || []).find((item) => String(item.path || '').replace(/\\/g, '/').toLowerCase() === key);
}

/** 知识库页：没有选中标的时自动选第一只（按名称排序），避免右侧空白。
 *  必须在确认「当前确实在知识库页」后调用，否则会触发 navigate('ask') 覆盖默认首页。 */

/** 上次追问的标的（v0.73.0）：切走再回来不该跳回字母序第一只。 */
const LAST_ASK_KEY = 'dsh-invest:last-ask-code';

function readLastAskCode(): string {
  try { return String(localStorage.getItem(LAST_ASK_KEY) || '').toUpperCase(); } catch { return ''; }
}

function writeLastAskCode(code: string): void {
  try { localStorage.setItem(LAST_ASK_KEY, String(code || '').toUpperCase()); } catch { /* 隐私模式下写入失败不阻塞 */ }
}

function ensureAskSelection(): void {
  if (state.view !== 'ask' || state.askStock || !state.askStocks.length) return;
  const remembered = readLastAskCode();
  const resumed = remembered
    ? state.askStocks.find((x) => String(x.code).toUpperCase() === remembered)
    : undefined;
  const first = resumed || [...state.askStocks].sort((a, b) => compareStockName(a.name || a.code, b.name || b.code))[0];
  // 只为知识库补默认选中；不要吞掉「加入对比」刚切到的对比模式
  if (first) void selectAskStock(first.code, false);
}

async function loadAskStocks(force = false): Promise<void> {
  if (state.askStocksLoading) return;
  if (!force && state.askStocks.length && Date.now() - askStocksAt < 60_000) {
    // 命中缓存：不重新拉取，但仍要保证当前页有选中标的（否则右侧空白）
    ensureAskSelection();
    return;
  }
  state.askStocksLoading = true; state.askStocksError = ''; render();
  try {
    const data = await api.stockNotes();
    state.askStocks = data.stocks || [];
    state.askStocksBuiltAt = data.built_at || '';
    askStocksAt = Date.now();
    ensureAskSelection();
  } catch (error) {
    state.askStocksError = errorMessage(error);
  } finally {
    state.askStocksLoading = false; render();
  }
}

async function rebuildAskStocks(): Promise<void> {
  if (state.askStocksLoading) return;
  state.askStocksLoading = true; render();
  try {
    const data = await api.stockNotesRebuild();
    state.askStocks = data.stocks || [];
    state.askStocksBuiltAt = data.built_at || '';
    askStocksAt = Date.now();
    const stats = data.stats || {};
    toast(`个股知识库已重建：${stats.stocks ?? state.askStocks.length} 只标的 / ${stats.entries ?? '—'} 段分析`, 'info');
    if (state.askStock) await loadAskNote(state.askStock, true);
  } catch (error) {
    toast(`重建个股知识库失败：${errorMessage(error)}`, 'error');
  } finally {
    state.askStocksLoading = false; render();
  }
}

/** 读取某只股票的知识库；整理中/排队时自动轮询，完成后刷新 */
async function loadAskNote(code: string, silent = false): Promise<void> {
  if (!code) return;
  if (!silent) { state.askNoteLoading = true; state.askNoteError = ''; render(); }
  try {
    const note = await api.stockNote(code);
    if (String(state.askStock || '').toUpperCase() !== String(code).toUpperCase()) return;
    state.askNote = note;
    state.askNoteError = '';
    if (note.status === 'running' || note.status === 'queued') scheduleAskNotePoll(code);
    else askNotePolling = 0;
  } catch (error) {
    if (!silent) state.askNoteError = errorMessage(error);
  } finally {
    state.askNoteLoading = false; render();
  }
}

/** 整理是异步的：每 2.5 秒轮询一次，最多 80 次（200 秒）；同一时刻只留一个定时器 */
function scheduleAskNotePoll(code: string): void {
  if (askNotePollTimer || askNotePolling >= 80) return;
  askNotePolling += 1;
  askNotePollTimer = window.setTimeout(() => {
    askNotePollTimer = 0;
    if (state.view !== 'ask' || String(state.askStock || '').toUpperCase() !== String(code).toUpperCase()) return;
    void loadAskNote(code, true).then(() => {
      if (state.askNote && (state.askNote.status === 'running' || state.askNote.status === 'queued')) scheduleAskNotePoll(code);
      else if (state.askNote) void refreshAskStocksQuietly();
    });
  }, 2500);
}

/** 列表里的整理状态要跟着更新，但不打断右侧阅读（静默刷新） */
async function refreshAskStocksQuietly(): Promise<void> {
  try {
    const data = await api.stockNotes();
    state.askStocks = data.stocks || [];
    state.askStocksBuiltAt = data.built_at || '';
    askStocksAt = Date.now();
    render();
  } catch { /* 静默失败 */ }
}

/** 图表按标的归集（v0.53.0）：切换股票时一起取，失败静默降级，不挡知识库正文 */
async function loadAskCharts(code: string): Promise<void> {
  try {
    const data = await api.stockCharts(code);
    if (String(state.askStock || '').toUpperCase() !== String(code).toUpperCase()) return;
    state.askCharts = (data.charts || []).map((item) => item.path);
  } catch {
    if (String(state.askStock || '').toUpperCase() === String(code).toUpperCase()) state.askCharts = [];
  }
  render();
}

/** 放大查看当前个股的知识库全文 + 归集图表（右上角按钮与「标的档案」直达共用） */
function openAskKb(): void {
  const note = state.askNote;
  if (!note) return;
  openMarkdown(`${note.name || note.code} · 知识库`, note.markdown,
    `更新于 ${note.updated_at ? formatDateTime(note.updated_at) : '尚未整理'} ｜ ${note.count} 段分析 ｜ 相关图表 ${state.askCharts.length} 张 ｜ 整理模型 ${note.model || '继承宿主'}`,
    state.askCharts);
}

/** 从索引 / 档案 / 运行记录进入某只股票：整理稿与追问工作台同页呈现，不再自动叠一层全文弹窗。 */
async function selectAskStock(code: string, toKb = true): Promise<void> {
  const target = String(code || '').toUpperCase();
  if (!target) return;
  askNotePolling = 0;
  if (askNotePollTimer) { window.clearTimeout(askNotePollTimer); askNotePollTimer = 0; }
  state.askStock = target;
  state.askKbTab = 'fundamental';
  // 从档案 / 报告 / 索引进入总是看知识库；仅后台补默认选中（toKb=false）时不抢模式
  if (toKb) state.askMode = 'kb';
  writeLastAskCode(target);
  state.askNote = null;
  state.askCharts = [];
  state.askNoteError = '';
  state.askDraft = '';
  state.askError = '';
  state.askSuggestionsEditing = false;
  if (state.view !== 'ask') navigate('ask');
  else render();
  await Promise.all([loadAskCharts(target), loadAskNote(target)]);
  scrollAskThreadToBottom();
}

/** 手动触发二次整理（后端异步跑，前端轮询状态） */
async function curateAskStock(code: string): Promise<void> {
  const target = String(code || state.askStock || '').toUpperCase();
  if (!target) return;
  try {
    await api.stockCurate({ code: target });
    if (state.askNote) state.askNote = { ...state.askNote, status: 'queued', error: '' };
    render();
    toast('已提交知识库整理，完成后自动刷新。', 'info');
    window.setTimeout(() => { void loadAskNote(target, true); }, 1200);
  } catch (error) {
    toast(`提交整理失败：${errorMessage(error)}`, 'error');
  }
}

/** 知识库需要更新：直接发起个股快诊任务（完成后后端会自动二次整理） */
async function updateAskStock(code: string): Promise<void> {
  const target = String(code || state.askStock || '').toUpperCase();
  if (!target) return;
  await runQuickCheck(target);
  navigate('tasks');
  void loadJobs();
}

function toggleAskLetter(letter: string): void {
  if (!letter) return;
  state.askLetterCollapsed = { ...state.askLetterCollapsed, [letter]: !state.askLetterCollapsed[letter] };
  render();
}

/** 首字母索引导航：把对应分组滚到列表顶部（分组被折叠时先展开） */
function jumpToAskLetter(letter: string): void {
  if (!letter) return;
  if (state.askLetterCollapsed[letter]) {
    state.askLetterCollapsed = { ...state.askLetterCollapsed, [letter]: false };
    render();
  }
  window.requestAnimationFrame(() => {
    const list = document.querySelector<HTMLElement>('.ask-report-list');
    const target = document.getElementById(`ask-group-${letter}`);
    if (!list || !target) return;
    const top = target.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop;
    list.scrollTop = Math.max(0, top - 2);
  });
}

// ===== 同口径对比（v0.77.0）=====
// 交互约定（与用户确认过）：不新增导航页，对比是个股知识库页的第二模式；
// 左栏点行填 A→B，两槽满时再点替换 A（B 保留，换整对要点叉）；配对存 localStorage。
function setAskMode(mode: 'kb' | 'compare'): void {
  if (state.askMode === mode) return;
  state.askMode = mode;
  render();
}

function pickCompareStock(code: string): void {
  const target = String(code || '').toUpperCase();
  if (!target) return;
  if (state.compareA === target) state.compareA = '';
  else if (state.compareB === target) state.compareB = '';
  else if (!state.compareA) state.compareA = target;
  else if (!state.compareB) state.compareB = target;
  else state.compareA = target;
  // 事实表是按上一对算的，换了人就作废——否则会出现"A 槽是新的、表里是旧的"
  state.compareResult = null;
  state.compareThread = [];
  state.compareError = '';
  saveComparePair(state.compareA, state.compareB);
  render();
}

function clearCompareSlot(slot: 'a' | 'b'): void {
  if (slot === 'a') state.compareA = '';
  else state.compareB = '';
  state.compareResult = null;
  state.compareThread = [];
  state.compareError = '';
  saveComparePair(state.compareA, state.compareB);
  render();
}

function swapCompare(): void {
  if (!state.compareA || !state.compareB) return;
  const a = state.compareA;
  state.compareA = state.compareB;
  state.compareB = a;
  state.compareResult = null;
  state.compareThread = [];
  saveComparePair(state.compareA, state.compareB);
  render();
}

/** 从别的页「加入对比」进来：A 空则填 A，否则填 B（同票不重复占两个槽） */
function addToCompare(code: string): void {
  const target = String(code || '').toUpperCase();
  if (!target) return;
  if (state.compareA !== target && state.compareB !== target) {
    if (!state.compareA) state.compareA = target;
    else if (!state.compareB) state.compareB = target;
    else state.compareB = target;
  }
  state.askMode = 'compare';
  state.compareResult = null;
  state.compareThread = [];
  state.compareError = '';
  saveComparePair(state.compareA, state.compareB);
  if (state.view !== 'ask') navigate('ask');
  else render();
  if (!state.askStocks.length) void loadAskStocks();
  toast('已加入对比槽', 'info');
}

// ── 对比任务：切窗口/切面板都不丢 ───────────────────────────
// 工作台是宿主主面板里的 iframe：切走时这块会被卸载，在途请求被掐断，
// 而取数与模型那头其实还在跑——用户看到的就是「切一下对比就断了」。
// 所以对比改成「后端登记任务 + 前端轮询」：任务号存 localStorage，
// 页面重载或切回来之后接着取结果，任务在服务端一定会跑完。
const COMPARE_JOB_KEY = 'dsh-invest.compareJob';
const COMPARE_JOB_MAX_AGE_MS = 30 * 60 * 1000;

type CompareJobMeta = { id: string; at: number; codes: string[]; withAnswer: boolean; follow: boolean; question: string };

function saveCompareJob(meta: Omit<CompareJobMeta, 'at'>): void {
  try { window.localStorage.setItem(COMPARE_JOB_KEY, JSON.stringify({ ...meta, at: Date.now() })); } catch { /* 隐私模式写不进，就当没存 */ }
}

function clearCompareJob(): void {
  try { window.localStorage.removeItem(COMPARE_JOB_KEY); } catch { /* 同上 */ }
}

function readCompareJob(): CompareJobMeta | null {
  try {
    const raw = window.localStorage.getItem(COMPARE_JOB_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CompareJobMeta>;
    const id = typeof parsed?.id === 'string' ? parsed.id : '';
    const at = Number(parsed?.at) || 0;
    // 太老的任务不必再追：后端只保留 30 分钟，追回来也没意义
    if (!id || !at || Date.now() - at > COMPARE_JOB_MAX_AGE_MS) { clearCompareJob(); return null; }
    return {
      id, at,
      codes: Array.isArray(parsed?.codes) ? parsed.codes.map((c) => String(c)) : [],
      withAnswer: parsed?.withAnswer !== false,
      follow: parsed?.follow === true,
      question: typeof parsed?.question === 'string' ? parsed.question : '',
    };
  } catch {
    clearCompareJob();
    return null;
  }
}

/** 盯住一个对比任务直到出结果：1.2 秒一问，最长 15 分钟（服务端任务不会因为切走而中断） */
async function waitCompareJob(jobId: string): Promise<CompareResponse> {
  const deadline = Date.now() + 15 * 60 * 1000;
  while (Date.now() < deadline) {
    await daoJobSleep(1200);
    const job = await api.compareJob(jobId);
    if (job.status === 'done' && job.result) return job.result;
    if (job.status === 'error') throw new Error(job.error || '对比失败');
  }
  throw new Error('等太久了：对比可能还在跑，过一会儿回到这个页面再看。');
}

/** 页面重载/切回来之后，把上次没跑完的对比接回来 */
async function resumeCompareJob(): Promise<void> {
  if (state.compareLoading || state.compareSending) return;
  const job = readCompareJob();
  if (!job) return;
  if (job.codes.length >= 2) {
    state.compareA = job.codes[0];
    state.compareB = job.codes[1];
    saveComparePair(state.compareA, state.compareB);
  }
  state.askMode = 'compare';
  if (job.follow) {
    // 追问的提问原文随任务一起存着：重载后对话里补回这一问，答案回来时成对出现
    if (!state.compareThread.some((turn) => turn.role === 'user' && turn.text === job.question)) {
      state.compareThread = [...state.compareThread, { role: 'user', text: job.question, ts: Date.now() }];
    }
    state.compareSending = true;
  } else {
    state.compareLoading = true;
  }
  render();
  try {
    const result = await waitCompareJob(job.id);
    clearCompareJob();
    state.compareResult = result;
    state.compareError = '';
    if (job.follow) {
      state.compareThread = [...state.compareThread, { role: 'assistant', text: result.answer || '（解释没出来：' + (result.answerError || '模型不可用') + '）', ts: Date.now() }];
    }
  } catch (error) {
    clearCompareJob();
    state.compareError = errorMessage(error);
  } finally {
    state.compareLoading = false;
    state.compareSending = false;
    render();
  }
}

async function runCompare(withAnswer: boolean): Promise<void> {
  const codes = [state.compareA, state.compareB].filter(Boolean);
  if (codes.length < 2) { toast('先选两只标的再对比', 'error'); return; }
  if (codes[0] === codes[1]) { toast('两侧是同一只标的，换一只再比', 'error'); return; }
  if (state.compareLoading) return;
  state.compareLoading = true;
  state.compareError = '';
  if (withAnswer) state.compareThread = [];
  render();
  try {
    // 只登记任务、不等结果：切窗口被卸载也不会把请求连同结果一起丢掉
    const question = state.compareQuestion.trim() || undefined;
    const started = await api.compareStart({ codes, question, withAnswer });
    saveCompareJob({ id: started.jobId, codes, withAnswer, follow: false, question: question || '' });
    const result = await waitCompareJob(started.jobId);
    clearCompareJob();
    state.compareResult = result;
  } catch (error) {
    clearCompareJob();
    state.compareError = errorMessage(error);
  } finally {
    state.compareLoading = false;
    render();
  }
}

async function sendCompareFollow(): Promise<void> {
  const text = state.compareFollowDraft.trim();
  const codes = [state.compareA, state.compareB].filter(Boolean);
  if (!text) return;
  if (codes.length < 2) { toast('两只票都选上才能追问', 'error'); return; }
  if (state.compareSending) return;
  const history = state.compareThread.map((turn) => ({ role: turn.role, text: turn.text }));
  state.compareThread = [...state.compareThread, { role: 'user', text, ts: Date.now() }];
  state.compareFollowDraft = '';
  state.compareSending = true;
  render();
  try {
    // 追问同样走任务制：切走不会把这一问连同答案一起丢掉
    const started = await api.compareStart({ codes, question: text, history, withAnswer: true });
    saveCompareJob({ id: started.jobId, codes, withAnswer: true, follow: true, question: text });
    const result = await waitCompareJob(started.jobId);
    clearCompareJob();
    const answer = result.answer || '（解释没出来：' + (result.answerError || '模型不可用') + '）';
    state.compareThread = [...state.compareThread, { role: 'assistant', text: answer, ts: Date.now() }];
    state.compareResult = result;
  } catch (error) {
    clearCompareJob();
    state.compareThread = [...state.compareThread, { role: 'assistant', text: '追问失败：' + errorMessage(error), ts: Date.now() }];
  } finally {
    state.compareSending = false;
    render();
    window.requestAnimationFrame(() => {
      const thread = document.querySelector<HTMLElement>('.compare-follow');
      if (thread) thread.scrollIntoView({ block: 'nearest' });
    });
  }
}

/** 升级为深度对比：走 compare-deep 模板（消息 → 深度 → 总判断），出正式报告并落档 */
async function startCompareDeep(): Promise<void> {
  const codes = [state.compareA, state.compareB].filter(Boolean);
  if (codes.length < 2) { toast('先选两只标的再升级', 'error'); return; }
  if (codes[0] === codes[1]) { toast('两侧是同一只标的，换一只再比', 'error'); return; }
  if (state.compareLoading) return;
  const templateId = 'compare-deep';
  const templateName = '深度对比';
  const names = codes.map((code) => state.askStocks.find((item) => item.code === code)?.name || code);
  const question = `${names[0]}（${codes[0]}）对 ${names[1]}（${codes[1]}）：${state.compareQuestion.trim() || '结合我当前的持仓、现金与纪律，如果只能选一只买，选谁？先做什么？'}`;
  state.compareLoading = true;
  render();
  try {
    const response = await api.run({ templateId, question });
    if (!response.jobId) throw new Error('任务接口未返回 jobId');
    localJobMetadata.set(response.jobId, { name: `${templateName} · ${codes.join(' vs ')}`, templateId, templateName, question });
    mergeJob({ id: response.jobId, status: 'queued', createdAt: new Date().toISOString(), elapsedMs: 0, templateId, templateName, question });
    toast('已提交深度对比，可在「一键任务」查看进度；跑完会把结论写进标的档案。', 'success');
    void pollJob(response.jobId);
    navigate('tasks');
  } catch (error) { toast(`深度对比提交失败：${errorMessage(error)}`, 'error'); }
  finally { state.compareLoading = false; render(); }
}

/** 一键任务页内跳转：先保证在任务页，再滚动到锚点 */
function gotoTaskSection(targetId: string): void {
  if (state.view !== 'tasks') navigate('tasks');
  jumpToSection(targetId);
}

// ===== 追问预设提问：可增删改（localStorage 持久化）=====
const ASK_SUGGESTION_LIMIT = 12;

function persistAskSuggestionList(): void {
  persistAskSuggestions(state.askSuggestions.map((item) => item.trim()).filter(Boolean).slice(0, ASK_SUGGESTION_LIMIT));
}

function addAskSuggestion(): void {
  const input = document.querySelector<HTMLInputElement>('[data-ask-suggestion-new]');
  const text = (input?.value || '').trim();
  if (!text) { input?.focus(); return; }
  if (state.askSuggestions.filter((item) => item.trim()).length >= ASK_SUGGESTION_LIMIT) {
    toast(`预设提问最多 ${ASK_SUGGESTION_LIMIT} 条，先删掉一条再添加。`, 'error');
    return;
  }
  state.askSuggestions = [...state.askSuggestions, text];
  persistAskSuggestionList();
  render();
  window.requestAnimationFrame(() => document.querySelector<HTMLInputElement>('[data-ask-suggestion-new]')?.focus());
}

/** 退出编辑态时收敛：去空、去重、截断上限 */
function finishAskSuggestionEdit(): void {
  const clean: string[] = [];
  state.askSuggestions.forEach((item) => {
    const text = String(item || '').trim();
    if (text && !clean.includes(text) && clean.length < ASK_SUGGESTION_LIMIT) clean.push(text);
  });
  state.askSuggestions = clean;
  persistAskSuggestions(clean);
  state.askSuggestionsEditing = false;
  render();
}

/** 全局「回到顶部」按钮显隐 */
function syncBackToTop(): void {
  const button = document.getElementById('backToTop');
  if (button) button.hidden = window.scrollY < 320;
}

async function startTemplate(id: string): Promise<void> {
  const template = state.templates.find((item) => item.id === id);
  if (!template || state.startingTemplates[id]) return;
  const draft = startDraft(template);
  const question = draft.question.trim();
  const rawCode = draft.code.trim();
  if (template.needsCode && !rawCode) {
    toast(NAME_INPUT_TEMPLATES.has(template.id) ? '请先填写代码或股票名，再开始分析。' : '请先填写标的代码，再开始分析。', 'error');
    document.querySelector<HTMLInputElement>(`[data-field="template-code-${id}"]`)?.focus();
    return;
  }
  state.startingTemplates[id] = true; render();
  try {
    let code = '';
    if (template.needsCode) {
      const resolvedCode = await resolveTemplateCode(template, draft);
      if (resolvedCode === null) return;
      code = resolvedCode;
    }
    const response = await api.run({ templateId: id, ...(code ? { code } : {}), ...(question ? { question } : {}) });
    if (!response.jobId) throw new Error('任务接口未返回 jobId');
    localJobMetadata.set(response.jobId, { name: template.name, templateId: id, templateName: template.name, code, question });
    mergeJob({ id: response.jobId, status: 'queued', createdAt: new Date().toISOString(), elapsedMs: 0, templateId: id, templateName: template.name, code, question });
    toast(`「${template.name}」已提交，正在跟踪执行进度。`, 'success');
    render();
    void pollJob(response.jobId);
  } catch (error) { toast(`任务提交失败：${errorMessage(error)}`, 'error'); }
  finally { state.startingTemplates[id] = false; render(); }
}


const HOLDINGS_DRAFT_KEY = 'dsh-invest.holdingsDraftId';

function storedHoldingsDraftId(): string {
  try { return window.sessionStorage.getItem(HOLDINGS_DRAFT_KEY) || ''; }
  catch { return ''; }
}

function rememberHoldingsDraft(id: string): void {
  try { window.sessionStorage.setItem(HOLDINGS_DRAFT_KEY, id); }
  catch { /* Draft recovery is optional when browser storage is unavailable. */ }
}

function clearRememberedHoldingsDraft(): void {
  try { window.sessionStorage.removeItem(HOLDINGS_DRAFT_KEY); }
  catch { /* No persistent state to clear. */ }
}

function acceptHoldingsDraft(draft: Awaited<ReturnType<typeof api.importHoldings>>): void {
  if (!draft || !draft.draftId || !Array.isArray(draft.positions)) {
    throw new Error('草稿接口返回不完整：缺少 draftId 或 positions。');
  }
  state.holdingsDraft = draft;
  state.holdingsActionError = '';
  rememberHoldingsDraft(draft.draftId);
}

async function loadHoldingsDraft(draftId: string, force = false): Promise<void> {
  if (!draftId || state.holdingsDraftLoading || (!force && state.holdingsDraft)) return;
  state.holdingsDraftLoading = true;
  state.holdingsActionError = '';
  render();
  try {
    acceptHoldingsDraft(await api.holdingsDraft(draftId));
    toast('已恢复服务器草稿，请继续核对；账本尚未修改。', 'info');
  } catch (error) {
    state.holdingsActionError = `草稿恢复失败：${errorMessage(error)}`;
    toast(state.holdingsActionError, 'error');
  } finally {
    state.holdingsDraftLoading = false;
    render();
  }
}

async function restoreRememberedHoldingsDraft(): Promise<void> {
  const id = storedHoldingsDraftId();
  if (id && !state.holdingsDraft) await loadHoldingsDraft(id);
}

async function beginHoldingsImport(
  source: string,
  loadInput: () => HoldingsImportInput | Promise<HoldingsImportInput>,
  focusCode = '',
): Promise<boolean> {
  if (state.holdingsImporting || state.holdingsConfirming) return false;
  state.holdingsImporting = source;
  state.holdingsActionError = '';
  render();
  let accepted = false;
  try {
    const input = await loadInput();
    acceptHoldingsDraft(await api.importHoldings(input));
    accepted = true;
    // 切到差异确认页时先回到顶部；手动新增随后用 focusCode 定位到新行（保留原有逐行核对习惯）
    pendingWindowScroll = null;
    setWindowScroll(0);
    toast('草稿已生成，请核对差异并人工确认；当前账本尚未修改。', 'success');
  } catch (error) {
    state.holdingsActionError = `草稿生成失败：${errorMessage(error)}`;
    toast(state.holdingsActionError, 'error');
  } finally {
    state.holdingsImporting = '';
    render();
  }
  if (accepted && focusCode) {
    const input = Array.from(viewElement.querySelectorAll<HTMLInputElement>('[data-position-field="code"]'))
      .find((element) => element.value.trim().toUpperCase() === focusCode.toUpperCase());
    input?.focus({ preventScroll: false });
  }
  return accepted;
}

async function handleHoldingsFile(kind: 'csv' | 'screenshot', file: File): Promise<void> {
  if (kind === 'screenshot' && hasActiveAnalysisJobs()) {
    toast('分析任务进行中，模型暂不可用，请稍后再导入截图', 'info');
    return;
  }
  if (!file.size) { toast('所选文件为空，请重新选择。', 'error'); return; }
  if (kind === 'screenshot' && !['image/png', 'image/jpeg', 'image/webp'].includes(file.type.toLowerCase())) {
    toast('截图仅支持 PNG、JPEG 或 WebP 格式。', 'error');
    return;
  }
  let prepared: PreparedScreenshot | null = null;
  if (kind === 'screenshot') {
    try { prepared = await prepareScreenshotForUpload(file); }
    catch (error) { toast('截图预处理失败：' + errorMessage(error), 'error'); return; }
    if (prepared.compressed) toast('截图较大（' + formatBytes(prepared.originalBytes) + '），已压缩为 ' + formatBytes(prepared.finalBytes) + ' 后识别', 'info');
  }
  await beginHoldingsImport(kind, async () => {
    if (kind === 'csv') return { source: 'csv', contentBase64: await fileToBase64(file) };
    return { source: 'screenshot', imageBase64: prepared!.base64, mimeType: prepared!.mimeType };
  });
}

async function editCurrentHoldings(focusCode = ''): Promise<void> {
  if (!state.holdings) { toast('请先成功读取当前账本，再手动编辑。', 'error'); return; }
  await beginHoldingsImport('manual', () => ({ source: 'manual' }), focusCode);
}

async function addManualPosition(): Promise<void> {
  if (!state.holdings) { toast('请先成功读取当前账本，避免新增时遗漏已有持仓。', 'error'); return; }
  const draft = state.manualPosition;
  const code = draft.code.trim();
  if (!code) {
    toast('请填写证券代码。', 'error');
    document.querySelector<HTMLInputElement>('[data-manual-field="code"]')?.focus();
    return;
  }
  if ((state.holdings.positions || []).some((position) => position.code.trim().toUpperCase() === code.toUpperCase())) {
    toast('该代码已在账本中，请使用“编辑现有表格”修改，避免产生重复行。', 'error');
    return;
  }
  for (const [field, label] of [
    ['shares', '股数'], ['cost', '成本'], ['available_shares', '可用数量'], ['current_price', '现价'],
  ] as const) {
    const raw = draft[field].trim();
    if (raw && (!Number.isFinite(Number(raw)) || Number(raw) < 0)) {
      toast(`${label}需为不小于 0 的数字。`, 'error');
      document.querySelector<HTMLInputElement>(`[data-manual-field="${field}"]`)?.focus();
      return;
    }
  }
  const position: HoldingPosition = {
    code,
    name: draft.name.trim(),
    shares: draft.shares.trim(),
    available_shares: draft.available_shares.trim(),
    cost: draft.cost.trim(),
    current_price: draft.current_price.trim(),
    status: draft.status.trim(),
    note: draft.note.trim(),
  };
  const positions = [...(state.holdings.positions || []).map((item) => ({ ...item })), position];
  const accepted = await beginHoldingsImport('manual', () => ({ source: 'manual', positions }), code);
  if (accepted) {
    state.manualPosition = emptyManualPosition();
    render();
  }
}

function discardHoldingsDraft(): void {
  if (state.holdingsConfirming) return;
  state.holdingsDraft = null;
  state.holdingsActionError = '';
  clearRememberedHoldingsDraft();
  pendingWindowScroll = null;
  setWindowScroll(0);
  render();
  toast('已放弃整单草稿，账本未发生任何修改。', 'info');
}

function deleteDraftPosition(index: number): void {
  const draft = state.holdingsDraft;
  if (!draft || state.holdingsConfirming || !Number.isInteger(index)) return;
  if (index < 0 || index >= draft.positions.length) return;
  draft.positions.splice(index, 1);
  state.holdingsActionError = '';
  render();
}

function restoreDraftPosition(code: string): void {
  const draft = state.holdingsDraft;
  if (!draft || state.holdingsConfirming) return;
  if (draft.positions.some((position) => position.code.trim().toUpperCase() === code.trim().toUpperCase())) return;
  const current = (state.holdings?.positions || []).find((position) => position.code.trim().toUpperCase() === code.trim().toUpperCase());
  const original = current || (draft.diff?.removed || []).find((position) => position.code.trim().toUpperCase() === code.trim().toUpperCase());
  if (!original) { toast('未找到可恢复的原始持仓，请刷新账本后重试。', 'error'); return; }
  draft.positions.push({ ...original });
  render();
}

function addDraftRow(): void {
  const draft = state.holdingsDraft;
  if (!draft || state.holdingsConfirming) return;
  draft.positions.push({ code: '', name: '', shares: '', available_shares: '', cost: '', current_price: '', status: '持有', note: '' });
  render();
  const index = draft.positions.length - 1;
  document.querySelector<HTMLInputElement>(`[data-field="draft-${index}-code"]`)?.focus();
}

/** 手工草稿里将被卖出的持仓（整只删掉或股数变少）：确认前必须逐只填成交价，账本才知道退多少现金 */
function settlementRows(ledger: HoldingPosition[], next: HoldingPosition[]): Array<{ code: string; name: string; shares: number; currentPrice: string }> {
  const byCode = new Map(next.map((p) => [String(p.code || '').trim().toUpperCase(), p]));
  const rows: Array<{ code: string; name: string; shares: number; currentPrice: string }> = [];
  for (const p of ledger) {
    const code = String(p.code || '').trim().toUpperCase();
    const before = Number(p.shares);
    if (!code || !Number.isFinite(before) || before <= 0) continue;
    const after = byCode.get(code);
    const afterShares = after ? Number(after.shares) : 0;
    if (!Number.isFinite(afterShares)) continue;
    const sold = before - afterShares;
    if (sold > 0) rows.push({ code, name: String(p.name || ''), shares: sold, currentPrice: p.current_price != null ? String(p.current_price) : '' });
  }
  return rows;
}

/** 卖出结算汇总表：返回 { 代码: 成交价 }（留空的代码不返回，后端按现价结算）；取消返回 null */
function askSettlementPrices(rows: Array<{ code: string; name: string; shares: number; currentPrice: string }>): Promise<Record<string, number> | null> {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;z-index:9999;';
    const box = document.createElement('div');
    box.style.cssText = 'background:var(--panel,#1c1f24);color:inherit;border-radius:10px;padding:18px 20px;min-width:460px;max-width:760px;box-shadow:0 12px 40px rgba(0,0,0,.45);';
    box.innerHTML = '<h3 style="margin:0 0 6px">卖出结算</h3>'
      + '<p style="margin:0 0 12px;opacity:.8;font-size:13px">下面这些持仓将被卖出。请填实际成交价，现金按「股数 × 成交价」退回，总资产在清仓前后保持不变；留空则按现价结算。</p>'
      + '<table style="width:100%;border-collapse:collapse;font-size:13px"><thead><tr>'
      + '<th style="text-align:left;padding:4px">标的</th><th style="text-align:right;padding:4px">卖出股数</th>'
      + '<th style="text-align:right;padding:4px">现价</th><th style="text-align:right;padding:4px">成交价</th></tr></thead><tbody>'
      + rows.map((r, i) => '<tr>'
        + `<td style="padding:4px">${escapeHtml(r.name ? r.name + ' ' : '')}${escapeHtml(r.code)}</td>`
        + `<td style="text-align:right;padding:4px">${r.shares}</td>`
        + `<td style="text-align:right;padding:4px">${escapeHtml(r.currentPrice || '—')}</td>`
        + `<td style="text-align:right;padding:4px"><input data-settle-index="${i}" type="text" inputmode="decimal" placeholder="${escapeHtml(r.currentPrice || '现价')}" style="width:96px;text-align:right" /></td>`
        + '</tr>').join('')
      + '</tbody></table>'
      + '<div style="display:flex;justify-content:flex-end;gap:8px;margin-top:14px">'
      + '<button data-settle-cancel class="button button-secondary">取消</button>'
      + '<button data-settle-ok class="button button-primary">确认并写入账本</button></div>';
    overlay.appendChild(box);
    document.body.appendChild(overlay);
    const close = (value: Record<string, number> | null): void => { overlay.remove(); resolve(value); };
    box.querySelector('[data-settle-cancel]')?.addEventListener('click', () => close(null));
    box.querySelector('[data-settle-ok]')?.addEventListener('click', () => {
      const prices: Record<string, number> = {};
      box.querySelectorAll<HTMLInputElement>('[data-settle-index]').forEach((el) => {
        const row = rows[Number(el.dataset.settleIndex)];
        const raw = el.value.trim();
        if (!row || raw === '') return;
        const n = Number(raw);
        if (Number.isFinite(n) && n > 0) prices[row.code] = n;
      });
      close(prices);
    });
  });
}

async function confirmHoldingsDraft(): Promise<void> {
  const draft = state.holdingsDraft;
  if (!draft || state.holdingsConfirming) return;
  const errors = validateHoldingsDraft(draft);
  if (errors.length) { toast(`请先修正草稿中的 ${errors.length} 项问题。`, 'error'); return; }
  const nextPositions = positionsForConfirm(draft.positions, draft.account);
  // 券商导入快照（csv/截图）以导入现金为准，不叠加结算；手工编辑才逐只问成交价
  const imported = draft.source === 'csv' || draft.source === 'screenshot';
  let sellPrices: Record<string, number> | undefined;
  if (!imported) {
    const rows = settlementRows(state.holdings?.positions || [], nextPositions);
    if (rows.length) {
      const picked = await askSettlementPrices(rows);
      if (picked === null) { toast('已取消，账本未发生任何修改。', 'info'); return; }
      sellPrices = picked;
    }
  }
  state.holdingsConfirming = true;
  state.holdingsActionError = '';
  render();
  try {
    const response = await api.confirmHoldings({
      draftId: draft.draftId,
      positions: nextPositions,
      account: draft.account ? { ...draft.account } : undefined,
      sellPrices,
    });
    if (!response.ok) throw new Error('确认接口未返回成功状态。');
    state.holdingsDraft = null;
    state.holdingsQuotesInfo = '';
    clearRememberedHoldingsDraft();
    pendingWindowScroll = null;
    setWindowScroll(0);
    // 账本 → 标的档案同步结果提示（股数/成本已随账本回写，状态机变化在此说明）
    const synced = Array.isArray(response.watchSync) ? response.watchSync : [];
    const syncNote = synced.length
      ? ` 标的档案已同步 ${synced.length} 项（${synced.slice(0, 3).join('、')}${synced.length > 3 ? ' 等' : ''}）。`
      : '';
    const syncError = response.watchSyncError ? ` 标的档案同步失败：${response.watchSyncError}` : '';
    const settleNote = settlementNote(response.settlements, response.cashDelta);
    toast(`账本已确认写入。${settleNote}${response.backup ? ` 原账本备份：${response.backup}` : ''}${syncNote}${syncError}`, syncError ? 'error' : 'success');
    if (response.warnings?.length) toast(response.warnings[0], 'info');
    // 同步重载：持仓工作区数据 + 标的档案（股数/成本/状态机立即一致）
    await Promise.all([loadHoldings(), loadWatchlist()]);
  } catch (error) {
    state.holdingsActionError = `确认写入失败：${errorMessage(error)}。草稿与您的修改仍保留，可修正后重试。`;
    toast(state.holdingsActionError, 'error');
  } finally {
    state.holdingsConfirming = false;
    render();
  }
}

/** 一键刷新现价：账本态直接写账本（无需草稿确认）；编辑草稿时只更新草稿，避免覆盖正在改的内容 */
async function refreshHoldingsQuotes(): Promise<void> {
  if (state.holdingsQuotesLoading || state.holdingsConfirming || state.holdingsImporting) return;
  // 没有草稿 = 账本态：直接刷新并落账本，不再要求人工确认账本信息
  if (!state.holdingsDraft) {
    state.holdingsQuotesLoading = true;
    state.holdingsActionError = '';
    render();
    try {
      const result = await api.holdingsRefreshQuotes();
      const stamp = String(result.fetched_at || '').replace('T', ' ').slice(0, 16);
      const missing = result.missing?.length ? `（未取到：${result.missing.join('、')}）` : '';
      state.holdingsQuotesInfo = `账本现价已刷新 ${result.updated}/${result.total} 只 · ${stamp}${missing}`;
      await Promise.all([loadHoldings(), loadWatchlist()]);
      toast(`已直接刷新 ${result.updated}/${result.total} 只现价并写入账本${missing}`, 'success');
    } catch (error) {
      state.holdingsActionError = `刷新现价失败：${errorMessage(error)}`;
      toast(state.holdingsActionError, 'error');
    } finally {
      state.holdingsQuotesLoading = false;
      render();
    }
    return;
  }
  const source = state.holdingsDraft.positions || [];
  const codes = Array.from(new Set(source
    .map((p) => String(p.code || '').trim().toUpperCase())
    .filter((code) => /^\d{6}\.(SH|SZ|BJ)$/.test(code))));
  if (!codes.length) { toast('当前没有可刷新的有效证券代码。', 'error'); return; }
  state.holdingsQuotesLoading = true;
  state.holdingsActionError = '';
  render();
  try {
    const result = await api.holdingsQuotes(codes);
    const prices = result.prices || {};
    const hit = codes.filter((code) => typeof prices[code] === 'number' && Number.isFinite(prices[code]));
    if (!hit.length) {
      toast('行情接口未返回任何有效现价，请稍后重试或手工录入。', 'error');
      return;
    }
    const stamp = String(result.fetched_at || '').replace('T', ' ').slice(0, 16);
    const missing = result.missing?.length ? `（未取到：${result.missing.join('、')}）` : '';
    const info = `现价已更新 ${hit.length}/${codes.length} 只 · ${result.source || '腾讯'} ${stamp}${missing}`;
    const applyPrices = (p: HoldingPosition): HoldingPosition => {
      const code = String(p.code || '').trim().toUpperCase();
      return typeof prices[code] === 'number' ? { ...p, current_price: prices[code] } : { ...p };
    };
    if (state.holdingsDraft) {
      state.holdingsDraft.positions = (state.holdingsDraft.positions || []).map(applyPrices);
      state.holdingsQuotesInfo = info;
      toast('已按实时行情更新草稿现价，市值／盈亏／权重已自动重算；请核对后确认写入。', 'success');
    }
  } catch (error) {
    state.holdingsActionError = `现价刷新失败：${errorMessage(error)}`;
    toast(state.holdingsActionError, 'error');
  } finally {
    state.holdingsQuotesLoading = false;
    render();
  }
}

/** 当前账本的列顺序 / 排序偏好持久化到本机浏览器 */
function persistLedgerPrefs(): void {
  try {
    window.localStorage.setItem('dsh-invest.ledgerColumns', JSON.stringify(state.ledgerColumns));
    window.localStorage.setItem('dsh-invest.ledgerSort', JSON.stringify(state.ledgerSort));
  } catch { /* 无法持久化时仅本次生效 */ }
}

/** 个股快检：从「实时持仓」/「观察」栏一键发起 stock-quick 任务，无需切到一键任务页 */
async function runQuickCheck(code: string): Promise<void> {
  const templateId = 'stock-quick';
  const templateName = '个股快诊';
  try {
    const response = await api.run({ templateId, code });
    if (!response.jobId) throw new Error('任务接口未返回 jobId');
    localJobMetadata.set(response.jobId, { name: '个股快检 · ' + code, templateId, templateName, code });
    mergeJob({ id: response.jobId, status: 'queued', createdAt: new Date().toISOString(), elapsedMs: 0, templateId, templateName, code });
    toast(`已对 ${code} 发起个股快检，可在「一键任务」查看进度。`, 'success');
    void pollJob(response.jobId);
  } catch (error) { toast(`快检发起失败：${errorMessage(error)}`, 'error'); }
}

function delay(ms: number): Promise<void> { return new Promise((resolve) => window.setTimeout(resolve, ms)); }

let postJobSyncChain: Promise<void> = Promise.resolve();

/** 任务完成后的数据同步（串行链：多任务同时完成时排队执行，避免并发重建索引/写档案）：
 *  重建标的索引 + 刷新标的档案现价与监控规则（含信号比对）+ 重读当前档案的结论链 */
function syncAfterJobDone(): Promise<void> {
  postJobSyncChain = postJobSyncChain.then(async () => {
    try {
      try { await api.reindex(); }
      catch (error) { toast(`任务已完成，但索引重建失败：${errorMessage(error)}`, 'error'); }
      const syncs: Promise<void>[] = [
        loadIndex(),
        (async () => {
          try { await api.watchlistRefresh(); } catch { /* 行情拉取失败静默处理，档案仍照常重载 */ }
          await loadWatchlist();
        })(),
      ];
      // 个股知识库：报告更新后清单会变；若用户正开着某只股票，重读它的整理状态
      if (state.view === 'ask') {
        syncs.push(loadAskStocks(true));
        if (state.askStock) syncs.push(loadAskNote(state.askStock, true));
      }
      if (state.selectedCode) syncs.push(reloadArchiveConclusions(state.selectedCode));
      await Promise.all(syncs);
    } catch (error) { toast(`任务完成后的数据同步失败：${errorMessage(error)}`, 'error'); }
  });
  return postJobSyncChain;
}

// 任务轮询期间不打断正在操作的表单：render() 是整页 innerHTML 重绘，会把打开着的下拉框/
// 输入框整个换掉，选中的值还没触发 change 就被销毁——模型设置页因此表现为「改不了模型、
// 页面一直在刷新」。焦点在表单控件上时只更新数据，等焦点离开再补一次重绘。
/** 层叠卡过渡动画时长（毫秒）：与 CSS 的 900ms 一致，淡入 + 轻微上浮 */
const STACK_ANIM_MS = 900;
/** 动画播放窗口：期间不整页重绘，否则正在播放的节点被换掉、动画被硬切 */
let stackAnimatingUntil = 0;
let deferredRender = false;
/** 层叠卡直达切换：与「下一个」共用同一套 900ms 动画窗口，避免整页重绘把动画硬切 */
function switchModelStack(index: number): void {
  const next = ((index % 3) + 3) % 3;
  if (next === ((Number(state.modelStackIndex) % 3) + 3) % 3) return;
  state.modelStackIndex = next;
  stackAnimatingUntil = 0;
  state.modelStackCycling = true;
  render();
  state.modelStackCycling = false;
  stackAnimatingUntil = Date.now() + STACK_ANIM_MS;
}
function editingFormControl(): boolean {
  return isEditingFormControl(document.activeElement, viewElement);
}

async function pollJob(id: string): Promise<void> {
  if (pollingJobs.has(id)) return;
  pollingJobs.add(id);
  let failures = 0;
  try {
    while (true) {
      await delay(1200);
      try {
        const job = await api.job(id);
        failures = 0;
        mergeJob(job);
        if (editingFormControl()) deferredRender = true; else render();
        if (job.status === 'done') {
          toast('分析已完成，正在重建索引并归档报告。', 'success');
          cacheRecentJobs(state.jobs);
          // 同步监控规则现价、结论链与标的索引，档案页数据随之更新
          void syncAfterJobDone();
          void loadJobs();
          break;
        }
        if (job.status === 'failed') { toast(`任务执行失败：${job.error || '请查看任务详情'}`, 'error'); cacheRecentJobs(state.jobs); void loadJobs(); break; }
        if (job.status === 'cancelled') { toast('任务已取消。', 'info'); cacheRecentJobs(state.jobs); void loadJobs(); break; }
      } catch (error) {
        failures += 1;
        if (failures >= 3) { toast(`任务进度连接中断：${errorMessage(error)}`, 'error'); break; }
      }
    }
  } finally { pollingJobs.delete(id); }
}

// 焦点离开表单后补上被推迟的重绘（focusout 时 activeElement 可能仍是旧节点，等一拍再判断）
function flushDeferredRender(): void {
  if (!deferredRender || editingFormControl()) return;
  deferredRender = false;
  render();
}
document.addEventListener('focusout', () => {
  if (!deferredRender) return;
  window.setTimeout(flushDeferredRender, 0);
});

/** 取消任务：排队中的摘出队列，运行中的立刻中断（当前阶段终止，结果不归档） */
async function cancelJob(id: string): Promise<void> {
  const current = state.jobs.find((item) => item.id === id);
  const running = current?.status === 'running';
  const ok = window.confirm(
    running
      ? `立即中断这个任务？\n\n正在执行的分析阶段会被终止，本次结果不会归档成报告。\n\n确认取消任务 ${id}？`
      : `把这个排队中的任务从队列取出？\n\n任务尚未开始，取消后不会消耗模型调用。\n\n确认取消任务 ${id}？`,
  );
  if (!ok) { toast('已取消操作。', 'info'); return; }
  try {
    const response = await api.cancelJob(id);
    if (!response.ok) throw new Error(response.error || '取消接口未返回成功状态。');
    toast(running ? '任务已中断。' : '任务已从队列移除。', 'success');
    mergeJob(await api.job(id));
    render();
    void loadJobs();
  } catch (error) {
    toast(`取消失败：${errorMessage(error)}`, 'error');
  }
}

document.addEventListener('click', (event) => {
  const target = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-action]') : null;
  if (!target) return;
  const action = target.dataset.action;
  if (action === 'navigate' && target.dataset.view) navigate(target.dataset.view as WorkbenchView);
  else if (action === 'quant-tab' && target.dataset.tab) {
    const tab = target.dataset.tab as 'overview' | 'swing' | 'backtest';
    state.quantTab = tab;
    render();
    requestAnimationFrame(() => Array.from(viewElement.querySelectorAll<HTMLElement>('[data-action="quant-tab"]')).find((el) => el.dataset.tab === tab)?.focus({ preventScroll: true }));
  }
  else if (action === 'quality-tab' && target.dataset.tab) {
    const tab = target.dataset.tab === 'stats' ? 'stats' : 'tracking';
    state.qualityTab = tab;
    render();
    if (tab === 'stats' && !state.backtest && !state.backtestLoading) void loadBacktest(false);
    if (tab === 'tracking' && !state.tracking && !state.trackingLoading) void loadTracking(false);
    requestAnimationFrame(() => Array.from(viewElement.querySelectorAll<HTMLElement>('[data-action="quality-tab"]')).find((el) => el.dataset.tab === tab)?.focus({ preventScroll: true }));
  }
  else if (action === 'tracking-filter' && target.dataset.filter) {
    const filter = target.dataset.filter as typeof state.trackingFilter;
    if (['all', 'bought', 'unbought', 'watching', 'exited'].includes(filter)) {
      state.trackingFilter = filter;
      render();
      requestAnimationFrame(() => Array.from(viewElement.querySelectorAll<HTMLElement>('[data-action="tracking-filter"]')).find((el) => el.dataset.filter === filter)?.focus({ preventScroll: true }));
    }
  }
  else if (action === 'tracking-refresh') void loadTracking(true);
  else if (action === 'save-review-note') void saveReviewNote();
  else if (action === 'backtest-refresh') { void loadBacktest(true); void loadStrategyTrials(true); void loadOpportunity(true); }
  else if (action === 'backtest-dim' && target.dataset.dim) {
    const dim = target.dataset.dim as typeof state.qualityDim;
    state.qualityDim = dim;
    render();
    requestAnimationFrame(() => Array.from(viewElement.querySelectorAll<HTMLElement>('[data-action="backtest-dim"]')).find((el) => el.dataset.dim === dim)?.focus({ preventScroll: true }));
  }
  else if (action === 'stop-review-create' && target.dataset.code) void createStopReview(target.dataset.code);
  else if (action === 'stop-review-close' && target.dataset.code) void closeStopReview(target.dataset.code, String(target.dataset.signature || ''));
  else if (action === 'conclusions-backfill') void backfillConclusions();
  else if (action === 'conclusions-export') void exportConclusions();
  else if (action === 'conclusions-import') openImportFilePicker();
  else if (action === 'whatsnew-close') closeWhatsNew();
  else if (action === 'show-whats-new') void showWhatsNewAgain();
    else if (action === 'ask-copy') void copyAskTurn(Number(target.dataset.turn));
    else if (action === 'ask-edit') editAskTurn(Number(target.dataset.turn));
    else if (action === 'chart-lightbox-close') closeChartLightbox();
    else if (action === 'handbook-open') startOnboarding();
    else if (action === 'handbook-close') closeHandbook();
    else if (action === 'handbook-prev') shiftHandbook(-1);
    else if (action === 'handbook-next') shiftHandbook(1);
    else if (action === 'onboarding-start') { closeHandbook(); startOnboarding(); }
    else if (action === 'onboarding-prev') shiftOnboarding(-1);
    else if (action === 'onboarding-next') shiftOnboarding(1);
    else if (action === 'onboarding-skip') finishOnboarding();
  else if (action === 'check-update') void runUpdateCheck();
  else if (action === 'update-close') closeUpdateDialog();
  else if (action === 'update-later') closeUpdateDialog();
  else if (action === 'update-copy') void copyUpdateCommand();
  else if (action === 'back-to-top') window.scrollTo({ top: 0, behavior: 'smooth' });
  else if (action === 'ask-latest-report' && target.dataset.code) {
    // 标的档案的「个股知识库」：进这只股票；整理稿直接在主栏展开，不再二次点击或叠弹窗
    void selectAskStock(target.dataset.code);
  }
  else if (action === 'ask-report' && target.dataset.path) {
    // 追问入口分流：标的档案气泡带 data-code（进这只票的知识库）；报告恰好 1 只 → 知识库并展开全文；
    // 多只 / 无标的 / 索引里查不到 → 打开报告，就整份报告追问
    const path = target.dataset.path;
    const report = reportForPath(path);
    const entry = askEntryForReport(report?.codes || [], target.dataset.code);
    if (entry.kind === 'stock') { void selectAskStock(entry.code); return; }
    if (!/\.md$/i.test(path)) { toast('该报告没有个股归属，无法进入个股知识库。', 'info'); return; }
    void openReportAsk(path, report?.codes || [], report?.charts || []);
  }
  else if (action === 'report-ask-send') void askAboutReport();
  else if (action === 'report-ask-preset' && target.dataset.question) void askAboutReport(target.dataset.question);
  else if (action === 'report-ask-open-stock' && target.dataset.code) {
    closeReader();
    void selectAskStock(target.dataset.code);
  }
  else if (action === 'ask-stock-select' && target.dataset.code) void selectAskStock(target.dataset.code);
  else if (action === 'ask-letter-toggle' && target.dataset.letter) toggleAskLetter(target.dataset.letter);
  else if (action === 'ask-letter-jump' && target.dataset.letter) jumpToAskLetter(target.dataset.letter);
  else if (action === 'ask-stocks-rebuild') void rebuildAskStocks();
  else if (action === 'ask-curate' && target.dataset.code) void curateAskStock(target.dataset.code);
  else if (action === 'ask-run' && target.dataset.code) void updateAskStock(target.dataset.code);
  else if (action === 'ask-kb-expand') openAskKb();
  else if (action === 'kb-ask-jump') {
    document.getElementById('kb-ask-panel')?.scrollIntoView({ block: 'start' });
    document.querySelector<HTMLTextAreaElement>('.kb-ask-compose [data-field="ask-input"]')?.focus({ preventScroll: true });
  }
  else if (action === 'ask-kb-tab' && (target.dataset.tab === 'fundamental' || target.dataset.tab === 'technical' || target.dataset.tab === 'timeline')) {
    state.askKbTab = target.dataset.tab;
    render();
  }
  else if (action === 'ask-ask' && target.dataset.question) void askAboutStock(state.askStock, target.dataset.question);
  else if (action === 'ask-send') void askAboutStock(state.askStock);
  else if (action === 'ask-mode' && (target.dataset.mode === 'kb' || target.dataset.mode === 'compare')) setAskMode(target.dataset.mode);
  else if (action === 'compare-pick' && target.dataset.code) pickCompareStock(target.dataset.code);
  else if (action === 'compare-clear' && (target.dataset.slot === 'a' || target.dataset.slot === 'b')) clearCompareSlot(target.dataset.slot);
  else if (action === 'compare-swap') swapCompare();
  else if (action === 'compare-run') void runCompare(true);
  else if (action === 'compare-facts') void runCompare(false);
  else if (action === 'compare-send') void sendCompareFollow();
  else if (action === 'compare-add' && target.dataset.code) addToCompare(target.dataset.code);
  else if (action === 'compare-deep') void startCompareDeep();
  else if (action === 'ask-suggest-edit') {
    if (state.askSuggestionsEditing) finishAskSuggestionEdit();
    else { state.askSuggestionsEditing = true; render(); }
  }
  else if (action === 'ask-suggest-remove' && target.dataset.index !== undefined) {
    const index = Number(target.dataset.index);
    if (Number.isInteger(index) && index >= 0) {
      state.askSuggestions = state.askSuggestions.filter((_, i) => i !== index);
      persistAskSuggestionList();
      render();
    }
  }
  else if (action === 'ask-suggest-add') addAskSuggestion();
  // ===== 悟道（v0.78.0）=====
  else if (action === 'dao-new') startNewDaoEntry();
  else if (action === 'dao-edit' && target.dataset.id) editDaoEntry(target.dataset.id);
  else if (action === 'dao-cancel') {
    const returnId = state.daoDraft.id;
    state.daoDraft = emptyDaoDraft();
    state.daoNewDraft = false;
    state.daoNotice = '';
    render();
    focusDaoAfterEditor(returnId);
  }
  else if (action === 'dao-draft-remove' && target.dataset.index !== undefined) removeDaoDraft(Number(target.dataset.index));
  else if (action === 'dao-draft-kind' && target.dataset.index !== undefined && target.dataset.kind) toggleDaoDraftKind(Number(target.dataset.index), target.dataset.kind);
  else if (action === 'dao-draft-tag' && target.dataset.index !== undefined && target.dataset.tag) toggleDaoDraftTag(Number(target.dataset.index), target.dataset.tag as DaoRole);
  else if (action === 'dao-draft-confirm' && target.dataset.index !== undefined) void confirmDaoDraft(Number(target.dataset.index));
  else if (action === 'dao-save') void saveDaoEntry();
  else if (action === 'dao-delete' && target.dataset.id) void removeDaoEntry(target.dataset.id);
  else if (action === 'dao-kind' && target.dataset.kind) {
    state.daoDraft.kind = target.dataset.kind as typeof state.daoDraft.kind;
    render();
  }
  else if (action === 'dao-tag' && target.dataset.tag) toggleDaoTag(target.dataset.tag as DaoRole);
  else if (action === 'dao-pin') { state.daoDraft.pinned = !state.daoDraft.pinned; render(); }
  else if (action === 'dao-filter-kind' && target.dataset.kind) {
    state.daoKindFilter = target.dataset.kind as typeof state.daoKindFilter;
    render();
  }
  else if (action === 'dao-filter-role' && target.dataset.role) {
    state.daoRoleFilter = target.dataset.role as typeof state.daoRoleFilter;
    render();
  }
  else if (action === 'dao-send') void sendDaoMessage();
  else if (action === 'dao-reveal-thread') openDaoThread();
  else if (action === 'dao-distill') void distillDao();
  else if (action === 'dao-clear-thread') clearDaoThread();
  else if (action === 'dao-dock-toggle') { state.daoDockOpen = !state.daoDockOpen; render(); }
  else if (action === 'dao-reset-prompt') { void resetDaoPrompt(); }
  else if (action === 'ask-suggest-reset') {
    state.askSuggestions = [...DEFAULT_ASK_SUGGESTIONS];
    persistAskSuggestionList();
    toast('预设提问已恢复默认。', 'info');
    render();
  }
  else if (action === 'toggle-theme') toggleTheme();
  else if (action === 'toggle-sidebar') { state.sidebarOpen = !state.sidebarOpen; render(); }
  else if (action === 'close-sidebar') { state.sidebarOpen = false; render(); }
  else if (action === 'open-active-tasks') { gotoTaskSection('jobs-panel'); }
  else if (action === 'scroll-to' && target.dataset.target) {
    jumpToSection(target.dataset.target);
  }
  else if (action === 'goto-runs') gotoTaskSection('runs-panel');
  else if (action === 'goto-jobs') gotoTaskSection('jobs-panel');
  else if (action === 'select-template' && target.dataset.id) {
    if (state.taskTemplateId !== target.dataset.id) { state.taskTemplateId = target.dataset.id; render(); }
  }
  else if (action === 'wechat-collect') void collectWechat();
  else if (action === 'wechat-day' && target.dataset.date) void loadWechat(true, target.dataset.date);
  else if (action === 'wechat-summary') void generateWechatSummary(true);
  else if (action === 'refresh') void refreshAll();
  else if (action === 'select-code' && target.dataset.code) void selectCode(target.dataset.code);
  else if (action === 'open-run' && target.dataset.id !== undefined) openRun(target.dataset.id);
  else if (action === 'open-report-id' && target.dataset.id !== undefined) openReportById(target.dataset.id);
  else if (action === 'open-report-path' && target.dataset.path) void openReport(target.dataset.path, []);
  else if (action === 'open-job-report' && target.dataset.id) openJobReport(target.dataset.id);
  else if (action === 'start-template' && target.dataset.id) void startTemplate(target.dataset.id);
  else if (action === 'template-move' && target.dataset.id) moveTemplate(target.dataset.id, Number(target.dataset.dir || 0));
  else if (action === 'refresh-jobs') void loadJobs();
  else if (action === 'cancel-job' && target.dataset.id) void cancelJob(target.dataset.id);
  else if (action === 'clear-run-filters') { state.runQuery = ''; state.runTaskType = 'all'; state.runStatus = 'all'; state.runHideBackfill = false; render(); }
  else if (action === 'save-model-settings') void saveModelSettings();
  else if (action === 'mx-capability' && target.dataset.capability) {
    state.mxCapability = target.dataset.capability;
    state.mxError = ''; state.mxReason = '';
    render();
  }
  else if (action === 'mx-run') void runMxQuery();
  else if (action === 'model-stack-next') {
    switchModelStack(state.modelStackIndex + 1);
  }
  else if (action === 'model-stack-go' && target.dataset.index !== undefined) {
    switchModelStack(Number(target.dataset.index));
  }
  else if (action === 'discard-model-drafts' && state.modelSettings && !state.modelSettingsSaving) {
    state.modelHostDraft = serverHostValue(state.modelSettings);
    state.modelRoleRoutes = {};
    state.modelTemplatePresets = {};
    state.modelStockKbDraft = '';
    state.modelStockKbAutoDraft = null;
    state.modelStockKbConcurrencyDraft = null;
    state.modelDaoModelDraft = '';
    state.modelDaoEffortDraft = '';
    state.modelDaoMaxTokensDraft = null;
    state.modelDaoTimeoutDraft = null;
    render();
  }
  else if (action === 'reset-role-draft' && target.dataset.code && !state.modelSettingsSaving) {
    delete state.modelRoleRoutes[target.dataset.code];
    render();
  }
  else if (action === 'reset-template-draft' && target.dataset.id && !state.modelSettingsSaving) {
    delete state.modelTemplatePresets[target.dataset.id];
    render();
  }
  else if (action === 'regen-recommendations') void regenerateRecommendations();
  else if (action === 'apply-role-rec' && target.dataset.code) applyRoleRecommendation(target.dataset.code);
  else if (action === 'apply-template-rec' && target.dataset.template) applyTemplateRecommendation(target.dataset.template);
  else if (action === 'refresh-holdings') void loadHoldings(true);
  else if (action === 'edit-holdings') void editCurrentHoldings(target.dataset.code || '');
  else if (action === 'add-manual-position') void addManualPosition();
  else if (action === 'discard-holdings-draft') discardHoldingsDraft();
  else if (action === 'reload-holdings-draft' && state.holdingsDraft) {
    if (window.confirm('将丢弃确认页中尚未提交的修改，并恢复服务器草稿。是否继续？')) {
      void loadHoldingsDraft(state.holdingsDraft.draftId, true);
    }
  }
  else if (action === 'delete-draft-position') deleteDraftPosition(Number(target.dataset.index));
  else if (action === 'restore-draft-position' && target.dataset.code) restoreDraftPosition(target.dataset.code);
  else if (action === 'add-draft-row') addDraftRow();
  else if (action === 'confirm-holdings') void confirmHoldingsDraft();
  else if (action === 'refresh-holdings-quotes') void refreshHoldingsQuotes();
  else if (action === 'refresh-watchlist') void refreshWatchlist();
  else if (action === 'fundamentals-refresh' && target.dataset.code) void loadFundamentals(target.dataset.code, true);
  else if (action === 'watch-daily-toggle') void toggleWatchDaily();
  else if (action === 'watch-daily-run') void runWatchDaily();
  else if (action === 'toggle-notify') void toggleSystemNotify();
  else if (action === 'watch-alerts-read') void markAlertsRead();
  else if (action === 'decision-refresh') void loadDecisions();
  // 展开态存状态而不是原生 details：轮询重绘会替换整页 DOM，details 的 open 会丢
  else if (action === 'decision-toggle-expanded') { state.decisionsExpanded = !state.decisionsExpanded; render(); }
  else if (action === 'decision-toggle-handled') { state.decisionsHandledOpen = !state.decisionsHandledOpen; render(); }
  else if (action === 'decision-confirm' && target.dataset.code && target.dataset.signature && target.dataset.decision) {
    void confirmDecision(target.dataset.code, target.dataset.signature, target.dataset.decision,
      state.decisionReasons[target.dataset.code + '|' + target.dataset.signature] || '');
  }
  else if (action === 'watch-toggle-edit') { state.watchEditOpen = !state.watchEditOpen; render(); }
  // 对照块只负责把研究建议摆出来；点「复核规则」只是打开既有表单，未保存前不改任何提醒
  else if (action === 'watch-open-edit') { state.watchEditOpen = true; render(); }
  // 应用提案：只把研究价回填进表单并打开编辑态，一个请求都不发；落盘仍要用户点「保存监控规则」
  else if (action === 'watch-apply-proposal' && target.dataset.code) void applyProposal(target.dataset.code);
  else if (action === 'watch-save' && target.dataset.code) void saveWatchItem(target.dataset.code);
  else if (action === 'watch-create' && target.dataset.code) void createWatch(target.dataset.code);
  else if (action === 'watch-remove' && target.dataset.code) void removeWatchItems([target.dataset.code]);
  else if (action === 'watch-remove-stale') {
    void removeWatchItems((state.watchlist?.items || [])
      .filter((it) => it.state === '观察' && (it.monitor?.stale?.length || 0) > 0)
      .map((it) => it.code));
  }
  else if (action === 'quick-check' && target.dataset.code) void runQuickCheck(target.dataset.code);
  else if (action === 'watch-dist-mode' && target.dataset.mode) {
    state.watchDistMode = target.dataset.mode === 'stop' ? 'stop' : 'target';
    render();
  }
  else if (action === 'ledger-sort' && target.dataset.key) {
    const key = target.dataset.key as LedgerColKey;
    const cur = state.ledgerSort;
    if (!cur || cur.key !== key) state.ledgerSort = { key, dir: 'asc' };
    else if (cur.dir === 'asc') state.ledgerSort = { key, dir: 'desc' };
    else state.ledgerSort = null;
    persistLedgerPrefs();
    render();
  }
  else if (action === 'ledger-col-move' && target.dataset.key) {
    const key = target.dataset.key as LedgerColKey;
    const dir = Number(target.dataset.dir || 0);
    const arr = [...state.ledgerColumns];
    const i = arr.indexOf(key), j = i + dir;
    if (i >= 0 && j >= 0 && j < arr.length) {
      [arr[i], arr[j]] = [arr[j], arr[i]];
      state.ledgerColumns = arr;
      persistLedgerPrefs();
      render();
    }
  }
  else if (action === 'ledger-col-reset') {
    state.ledgerColumns = [...LEDGER_DEFAULT_COLUMNS];
    persistLedgerPrefs();
    render();
  }
  // ===== 盘中盯盘 =====
  else if (action === 'live-toggle') { void toggleLiveWatch(); }
  else if (action === 'live-preset' && target.dataset.preset) { void setLivePreset(target.dataset.preset); }
  else if (action === 'live-tick') { void tickLiveWatch(); }
  else if (action === 'live-ask' && target.dataset.code) { void askLive(target.dataset.code); }
  else if (action === 'close-reader') closeReader();
});

document.addEventListener('input', (event) => {
  const target = event.target;
  if (!(target instanceof HTMLInputElement) && !(target instanceof HTMLTextAreaElement)) return;
  if (target.dataset.roleRoute) {
    state.modelRoleRoutes[target.dataset.roleRoute] = target.value;
    render();
  }
  else if (target.dataset.manualField) {
    const field = target.dataset.manualField as keyof typeof state.manualPosition;
    if (['code', 'name', 'shares', 'available_shares', 'cost', 'current_price', 'status', 'note'].includes(field)) {
      state.manualPosition[field] = target.value;
    }
  }
  else if (target.dataset.positionIndex !== undefined && target.dataset.positionField) {
    const draft = state.holdingsDraft;
    const index = Number(target.dataset.positionIndex);
    const allowed = ['code', 'name', 'shares', 'available_shares', 'cost', 'current_price', 'status', 'note'];
    const field = target.dataset.positionField as 'code' | 'name' | 'shares' | 'available_shares' | 'cost' | 'current_price' | 'status' | 'note';
    if (draft && Number.isInteger(index) && draft.positions[index] && allowed.includes(field)) {
      draft.positions[index][field] = target.value;
      state.holdingsActionError = '';
      const composing = (event as InputEvent).isComposing || target.dataset.imeComposing === 'true';
      if (!composing) render();
    }
  }
  else if (target.dataset.accountField && state.holdingsDraft) {
    const field = target.dataset.accountField;
    if (field === 'total_asset' || field === 'available_cash') {
      state.holdingsDraft.account = { ...state.holdingsDraft.account, [field]: target.value };
      state.holdingsActionError = '';
      const composing = (event as InputEvent).isComposing || target.dataset.imeComposing === 'true';
      if (!composing) render();
    }
  }
  else if (target.dataset.field === 'archive-query') { state.archiveQuery = target.value; render(); }
  else if (target.dataset.field === 'run-query') { state.runQuery = target.value; render(); }
  else if (target.dataset.field === 'ask-query') { state.askQuery = target.value; render(); }
  else if (target.dataset.field === 'ask-input') { state.askDraft = target.value; }
  else if (target.dataset.field === 'report-ask-input') { state.reportAskDraft = target.value; }
  else if (target.dataset.field === 'mx-query') { state.mxQuery = target.value; }
  else if (target.dataset.field === 'decision-reason' && target.dataset.code !== undefined && target.dataset.signature !== undefined) {
    // 只改状态不重绘：整页重绘会把光标顶掉，理由在下一次轮询重绘时按状态回填
    state.decisionReasons[target.dataset.code + '|' + target.dataset.signature] = target.value;
  }
  else if (target.dataset.stopReviewField && target.dataset.code) {
    // 同理由：只写状态不重绘，避免光标被轮询重绘顶掉
    const key = target.dataset.code;
    const draft = state.stopReviewDrafts[key] || (state.stopReviewDrafts[key] = {});
    const field = target.dataset.stopReviewField;
    if (field === 'reason' || field === 'newInvalidCondition' || field === 'reviewUntil') draft[field] = target.value;
  }
  else if (target.dataset.field === 'dao-query') { state.daoQuery = target.value; render(); }
  else if (target.dataset.field === 'dao-draft-title' && target.dataset.index !== undefined) {
    const draft = state.daoDrafts[Number(target.dataset.index)];
    if (draft) draft.title = target.value;
  }
  else if (target.dataset.field === 'dao-draft-body' && target.dataset.index !== undefined) {
    const draft = state.daoDrafts[Number(target.dataset.index)];
    if (draft) draft.body = target.value;
  }
  else if (target.dataset.field === 'dao-title') { state.daoDraft.title = target.value; }
  else if (target.dataset.field === 'dao-body') {
    state.daoDraft.body = target.value;
    // 字数提示就地更新：body 每次输入都整页重绘会把光标顶掉，这里只改计数节点
    const counter = viewElement.querySelector<HTMLElement>('[data-dao-body-count]');
    if (counter) counter.textContent = `${target.value.length} / 4000 字；进提示词只取前 160 字摘要`;
  }
  else if (target.dataset.field === 'dao-chat') {
    state.daoChatDraft = target.value;
    // 长条输入随内容长高：空态像一条线，多行时最多到 168px 再内部滚动
    target.style.height = 'auto';
    target.style.height = `${Math.min(target.scrollHeight, 168)}px`;
  }
  else if (target.dataset.field === 'compare-question') { state.compareQuestion = target.value; }
  else if (target.dataset.field === 'compare-follow') { state.compareFollowDraft = target.value; }
  if (target.dataset.templateId && target.dataset.draft) {
    const id = target.dataset.templateId;
    const draft = state.taskDrafts[id] || { code: '', question: '' };
    draft[target.dataset.draft === 'code' ? 'code' : 'question'] = target.value;
    state.taskDrafts[id] = draft;
  }
});


/**
 * 重绘后恢复焦点与光标位置（v0.73.0；v0.87.1 修「焦点跳到下一张卡」）
 *
 * 根因：中文输入法每次 compositionend 都会走一次整页 render()，输入框 DOM 节点被整体替换，
 * 于是「打完一段字光标就没了，要继续输入得再点一下」。这不是某个页面的问题，是所有输入框的共性。
 *
 * 做法：重绘前记下当前焦点元素的定位标识与选区，重绘后按同一标识找回来并复位选区。
 * 标识由 describeFocus 生成，它会把 code / signature / index 一起带上——同一个 data-field
 * 在多张卡里重复时，只按 field 找会命中第一张，焦点就跳到别的卡上。
 */

function renderPreservingFocus(): void {
  const active = document.activeElement;
  const selector = describeFocus(active);
  const el = active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement ? active : null;
  const start = el && el.selectionStart !== null ? el.selectionStart : null;
  const end = el && el.selectionEnd !== null ? el.selectionEnd : null;
  render();
  if (!selector) return;
  const next = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector);
  if (!next) return;
  next.focus();
  if (start !== null && end !== null) {
    try { next.setSelectionRange(start, end); } catch { /* 部分 input 类型不支持选区 */ }
  }
}

document.addEventListener('compositionstart', (event) => {
  if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) event.target.dataset.imeComposing = 'true';
});
document.addEventListener('compositionend', (event) => {
  if (!(event.target instanceof HTMLInputElement) && !(event.target instanceof HTMLTextAreaElement)) return;
  delete event.target.dataset.imeComposing;
  // 组合输入期间仅更新 state，结束后一次性重绘，避免中文候选被替换节点打断。
  // 必须保焦点：否则打完一段中文，输入框被替换，光标消失（用户实测的「要继续输入还得再点」）。
  renderPreservingFocus();
  // 报告追问区在组合输入期间被跳过的那次重绘（答案到了），现在补上
  if (reportAskPendingRender) { renderReportAsk(); focusReportAskInput(); }
});

document.addEventListener('change', (event) => {
  const target = event.target;
  // 判断质量：导入他机导出的结论文件（v0.48.0）
  if (target instanceof HTMLInputElement && target.id === 'conclusions-import-file') {
    const file = target.files?.[0];
    target.value = '';
    if (file) void importConclusionsFile(file);
    return;
  }
  // 判断质量：本机标识改名——失焦提交（回车在 keydown 里处理）
  if (target instanceof HTMLInputElement && target.dataset.instanceName !== undefined) {
    if (state.backtest?.localInstance?.name !== target.value) void saveInstanceName(target.value);
    return;
  }
  // 悟道：人格切换只影响下一轮，历史对话保留
  if (target instanceof HTMLSelectElement && target.dataset.field === 'wechat-summary-model') {
    void saveWechatSummaryModel(target.value);
    return;
  }
  if (target instanceof HTMLInputElement && target.dataset.holdingsFile) {
    const kind = target.dataset.holdingsFile;
    const file = target.files?.[0];
    target.value = '';
    if (file && (kind === 'csv' || kind === 'screenshot')) void handleHoldingsFile(kind, file);
    return;
  }
  // 运行记录：隐藏「报告归档」回填条目
  if (target instanceof HTMLInputElement && target.dataset.field === 'run-hide-backfill') {
    state.runHideBackfill = target.checked;
    render();
    return;
  }
  // 模型设置保存进行中：不接收新的草稿改动，避免与逐项提交后的回写互相覆盖
  const modelControl = (target instanceof HTMLInputElement
    && (target.dataset.stockkbAuto !== undefined || target.dataset.daoMaxTokens !== undefined || target.dataset.daoTimeout !== undefined))
    || (target instanceof HTMLSelectElement
      && (target.dataset.stockkbConcurrency !== undefined || target.hasAttribute('data-host-model')
        || target.hasAttribute('data-dao-model') || target.hasAttribute('data-dao-effort')
        || Boolean(target.dataset.roleModel) || Boolean(target.dataset.roleEffort) || Boolean(target.dataset.templatePreset)));
  if (state.modelSettingsSaving && modelControl) { render(); return; }
  // 知识库：后台自动整理开关（只改草稿，保存后生效）
  if (target instanceof HTMLInputElement && target.dataset.stockkbAuto !== undefined) {
    state.modelStockKbAutoDraft = target.checked;
    render();
    return;
  }
  if (target instanceof HTMLInputElement && target.dataset.watchDailyAt !== undefined) {
    void saveWatchDailyAt(target.value);
    return;
  }
  // 悟道：输出上限 / 超时（秒），只改草稿
  if (target instanceof HTMLInputElement && target.dataset.daoMaxTokens !== undefined) {
    const value = Number(target.value);
    state.modelDaoMaxTokensDraft = Number.isFinite(value) ? Math.round(value) : null;
    render();
    return;
  }
  if (target instanceof HTMLInputElement && target.dataset.daoTimeout !== undefined) {
    const value = Number(target.value);
    state.modelDaoTimeoutDraft = Number.isFinite(value) && value > 0 ? Math.round(value * 1000) : null;
    render();
    return;
  }
  // 追问预设：改文字即时落盘（不重绘，避免输入框失焦；空行在「完成」时收敛掉）
  if (target instanceof HTMLInputElement && target.dataset.askSuggestion !== undefined) {
    const index = Number(target.dataset.askSuggestion);
    if (Number.isInteger(index) && index >= 0 && index < state.askSuggestions.length) {
      const next = [...state.askSuggestions];
      next[index] = target.value;
      state.askSuggestions = next;
      persistAskSuggestionList();
    }
    return;
  }
  if (!(target instanceof HTMLSelectElement)) return;
  if (target.dataset.stockkbConcurrency !== undefined) {
    state.modelStockKbConcurrencyDraft = Number(target.value) || 3;
    render();
    return;
  }
  if (target.hasAttribute('data-archive-picker')) {
    if (target.value) void selectCode(target.value);
    return;
  }
  if (target.hasAttribute('data-kb-picker')) {
    if (target.value) void selectAskStock(target.value);
    return;
  }
  if (target.hasAttribute('data-watch-state') && target.dataset.code) {
    void changeWatchState(target.dataset.code, target.value);
    return;
  }
  // 宿主模型选择：只改草稿，点「保存设置」才提交
  if (target.hasAttribute('data-host-model')) {
    state.modelHostDraft = target.value;
    render();
    return;
  }
  // 悟道对话模型 / 思考程度：同样只改草稿
  if (target.hasAttribute('data-dao-model')) {
    state.modelDaoModelDraft = target.value;
    render();
    return;
  }
  if (target.hasAttribute('data-dao-effort')) {
    state.modelDaoEffortDraft = target.value;
    render();
    return;
  }
  if (target.dataset.roleModel === 'stockKb' || target.dataset.roleEffort === 'stockKb') {
    const current = splitStockKbRoute(state.modelStockKbDraft || state.modelSettings?.stockKb?.model || '');
    const model = target.dataset.roleModel ? target.value : current.model;
    const effort = target.dataset.roleEffort ? target.value : current.effort;
    state.modelStockKbDraft = model === 'inherit' ? 'inherit' : model + (effort === 'default' ? '' : '@' + effort);
    render();
    return;
  }
  if (target.dataset.roleModel || target.dataset.roleEffort) {
    const code = target.dataset.roleModel || target.dataset.roleEffort || '';
    // 没有草稿时以服务器原路由为基（不能默认 inherit）；撤销草稿后也走这条回退
    const role = state.modelSettings?.roles.find((item) => item.code === code);
    const previous = state.modelRoleRoutes[code] || role?.route || 'inherit';
    state.modelRoleRoutes[code] = nextRoleRoute(previous, target.dataset.roleModel ? 'model' : 'effort', target.value);
    render();
    return;
  }
  if (target.dataset.templatePreset) {
    state.modelTemplatePresets[target.dataset.templatePreset] = target.value;
    render();
  }
  else if (target.dataset.field === 'run-task-type') { state.runTaskType = target.value; render(); }
  else if (target.dataset.field === 'run-status') { state.runStatus = target.value as typeof state.runStatus; render(); }
});

// 图表放大：委托绑定——图是 hydrateCharts 异步填的 src，逐图绑定会漏掉后加载的
document.addEventListener('click', (event) => {
  const img = event.target instanceof Element ? event.target.closest<HTMLImageElement>('img.report-chart') : null;
  if (img && img.src) { event.preventDefault(); openChartLightbox(img.src, img.alt || ''); return; }
  // 点浮层空白处关闭
  if (event.target instanceof Element && event.target.closest('.chart-lightbox') && !event.target.closest('img')) {
    closeChartLightbox();
  }
});

// ── 粘贴 ─────────────────────────────────────────────────────
// 工作台是塞在宿主面板里的 iframe，原生粘贴在壳子里不一定到达我们（有人先 preventDefault、
// 或者 Ctrl+V 被外层快捷键吃掉）。所以自己接管：paste 事件里手工插入，不再指望默认行为；
// 连 paste 事件都没收到时（150ms 内没动静），退到 navigator.clipboard.readText() 读一次。
type PasteTarget = HTMLTextAreaElement | HTMLInputElement;

const PASTE_INPUT_TYPES = new Set(['text', 'search', 'url', 'tel', 'password', 'email', 'number']);

function isPasteTarget(node: EventTarget | null): node is PasteTarget {
  if (node instanceof HTMLTextAreaElement) return true;
  if (!(node instanceof HTMLInputElement)) return false;
  // 只接文本类输入框：勾选框、日期、文件那些交给浏览器，别自作主张
  return PASTE_INPUT_TYPES.has((node.type || 'text').toLowerCase());
}

/** 在光标处插入文本；用 input 事件走一遍既有监听，草稿同步、自动长高都不会漏 */
function insertTextAtCaret(target: PasteTarget, text: string): void {
  let start = target.value.length;
  let end = start;
  try { start = target.selectionStart ?? start; end = target.selectionEnd ?? start; } catch { /* number 输入框没有选区 */ }
  target.value = target.value.slice(0, start) + text + target.value.slice(end);
  try { target.selectionStart = target.selectionEnd = start + text.length; } catch { /* 同上 */ }
  target.dispatchEvent(new Event('input', { bubbles: true }));
}

let pasteFallbackTimer: number | null = null;

document.addEventListener('paste', (event) => {
  // 收到 paste 就撤掉兜底计时器
  if (pasteFallbackTimer !== null) { window.clearTimeout(pasteFallbackTimer); pasteFallbackTimer = null; }
  if (!isPasteTarget(event.target)) return;
  const text = event.clipboardData ? event.clipboardData.getData('text/plain') : '';
  if (!text) return;   // 读不到内容就让浏览器按默认来，别把人家的粘贴吞掉
  // 自己插：上游万一 preventDefault 过，默认插入已经没了，这里补上；同时避免插两次
  event.preventDefault();
  insertTextAtCaret(event.target, text);
}, true);

document.addEventListener('keydown', (event) => {
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
  if (String(event.key).toLowerCase() !== 'v') return;
  if (!isPasteTarget(event.target)) return;
  // 记下这次 Ctrl+V：150ms 内没有 paste 事件，说明按键被外层吃掉了，自己读剪贴板
  if (pasteFallbackTimer !== null) window.clearTimeout(pasteFallbackTimer);
  const target = event.target;
  pasteFallbackTimer = window.setTimeout(() => {
    pasteFallbackTimer = null;
    void (async () => {
      let text = '';
      try { text = await navigator.clipboard.readText(); } catch { return; }   // 没授权就安静收工
      if (text && document.contains(target)) insertTextAtCaret(target, text);
    })();
  }, 150);
}, true);

document.addEventListener('keydown', (event) => {
  if (document.querySelector('.onboarding-layer')) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      finishOnboarding();
      return;
    }
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault();
      event.stopImmediatePropagation();
      shiftOnboarding(event.key === 'ArrowRight' ? 1 : -1);
      return;
    }
    if (event.key === 'Tab') {
      const buttons = Array.from(document.querySelectorAll<HTMLElement>('.onboarding-layer button:not([disabled])'));
      if (!buttons.length) return;
      if (event.shiftKey && document.activeElement === buttons[0]) {
        event.preventDefault();
        buttons[buttons.length - 1].focus();
      } else if (!event.shiftKey && document.activeElement === buttons[buttons.length - 1]) {
        event.preventDefault();
        buttons[0].focus();
      }
    }
    return;
  }
  // 图表放大层是全屏模态：Esc / Tab 都先在这里处理，别让同一按键接着关掉底下的阅读器
  if (document.querySelector('.chart-lightbox')) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      closeChartLightbox();
      return;
    }
    if (event.key === 'Tab') {
      event.preventDefault();
      document.querySelector<HTMLElement>('.chart-lightbox-x')?.focus({ preventScroll: true });
      return;
    }
    return;
  }
  if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && state.view === 'ask') {
    const tab = event.target instanceof HTMLElement ? event.target.closest<HTMLElement>('[data-action="ask-kb-tab"]') : null;
    if (tab) {
      const tabs = Array.from(viewElement.querySelectorAll<HTMLElement>('[data-action="ask-kb-tab"]'));
      const index = tabs.indexOf(tab);
      const next = tabs[(index + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
      const key = next?.dataset.tab;
      if (next && (key === 'fundamental' || key === 'technical' || key === 'timeline')) {
        event.preventDefault();
        state.askKbTab = key;
        render();
        document.getElementById(`kb-tab-${key}`)?.focus({ preventScroll: true });
      }
      return;
    }
  }
  if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'Home' || event.key === 'End') && state.view === 'backtest') {
    const qtab = event.target instanceof HTMLElement ? event.target.closest<HTMLElement>('[data-action="quality-tab"]') : null;
    if (qtab) {
      const tabs = Array.from(viewElement.querySelectorAll<HTMLElement>('[data-action="quality-tab"]'));
      const index = tabs.indexOf(qtab);
      const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length;
      const nextTab = tabs[nextIndex];
      const key = nextTab?.dataset.tab === 'stats' ? 'stats' : 'tracking';
      if (nextTab) {
        event.preventDefault();
        state.qualityTab = key;
        render();
        if (key === 'stats' && !state.backtest && !state.backtestLoading) void loadBacktest(false);
        if (key === 'tracking' && !state.tracking && !state.trackingLoading) void loadTracking(false);
        viewElement.querySelector<HTMLElement>(`[data-action="quality-tab"][data-tab="${key}"]`)?.focus({ preventScroll: true });
      }
      return;
    }
  }
  if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'Home' || event.key === 'End') && state.view === 'strategy-health') {
    const tab = event.target instanceof HTMLElement ? event.target.closest<HTMLElement>('[data-action="quant-tab"]') : null;
    if (tab) {
      const tabs = Array.from(viewElement.querySelectorAll<HTMLElement>('[data-action="quant-tab"]'));
      const index = tabs.indexOf(tab);
      const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length;
      const next = tabs[nextIndex];
      const key = next?.dataset.tab;
      if (next && (key === 'overview' || key === 'swing' || key === 'backtest')) {
        event.preventDefault();
        state.quantTab = key;
        render();
        viewElement.querySelector<HTMLElement>(`[data-action="quant-tab"][data-tab="${key}"]`)?.focus({ preventScroll: true });
      }
      return;
    }
  }
  // 报告追问：Ctrl/⌘ + Enter 发送
  // 知识库追问：Enter 直接发送，Shift+Enter 换行（Ctrl/⌘+Enter 一并保留）
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    const askInput = event.target instanceof HTMLElement ? event.target.closest<HTMLTextAreaElement>('[data-field="ask-input"]') : null;
    if (askInput) {
      event.preventDefault();
      state.askDraft = askInput.value;
      void askAboutStock(state.askStock);
      return;
    }
    const reportAskInput = event.target instanceof HTMLElement ? event.target.closest<HTMLTextAreaElement>('[data-field="report-ask-input"]') : null;
    if (reportAskInput) {
      event.preventDefault();
      state.reportAskDraft = reportAskInput.value;
      void askAboutReport();
      return;
    }
    const followInput = event.target instanceof HTMLElement ? event.target.closest<HTMLTextAreaElement>('[data-field="compare-follow"]') : null;
    if (followInput) {
      event.preventDefault();
      state.compareFollowDraft = followInput.value;
      void sendCompareFollow();
      return;
    }
    const daoChatInput = event.target instanceof HTMLElement ? event.target.closest<HTMLTextAreaElement>('[data-field="dao-chat"]') : null;
    if (daoChatInput) {
      event.preventDefault();
      state.daoChatDraft = daoChatInput.value;
      void sendDaoMessage();
      return;
    }
    const compareQuestion = event.target instanceof HTMLElement ? event.target.closest<HTMLTextAreaElement>('[data-field="compare-question"]') : null;
    if (compareQuestion) {
      // 问题框回车 = 直接开始对比（与追问框保持一致的键位习惯）
      event.preventDefault();
      state.compareQuestion = compareQuestion.value;
      void runCompare(true);
      return;
    }
  }
  // 追问预设：在新增输入框里回车 = 添加
  if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey) {
    const newSuggestion = event.target instanceof HTMLElement ? event.target.closest<HTMLInputElement>('[data-ask-suggestion-new]') : null;
    if (newSuggestion) { event.preventDefault(); addAskSuggestion(); return; }
    // 本机标识改名：回车提交（v0.48.0）
    const instanceInput = event.target instanceof HTMLElement ? event.target.closest<HTMLInputElement>('[data-instance-name]') : null;
    if (instanceInput) { event.preventDefault(); instanceInput.blur(); void saveInstanceName(instanceInput.value); return; }
    // 外部数据源：在问句输入框里回车直接查询（输入法组合态不接管）
    const mxInput = event.target instanceof HTMLElement ? event.target.closest<HTMLInputElement>('[data-field="mx-query"]') : null;
    if (mxInput && !event.isComposing) {
      event.preventDefault();
      state.mxQuery = mxInput.value;
      void runMxQuery();
      return;
    }
  }
  if (event.key !== 'Enter' && event.key !== ' ') return;
  const target = event.target instanceof Element ? event.target.closest<HTMLTableRowElement>('tr[data-action="open-run"]') : null;
  if (!target || event.target !== target || !target.dataset.id) return;
  event.preventDefault(); openRun(target.dataset.id);
});

// 系统通知的页面内兜底：无论浏览器是否授权，都弹一条 toast，保证提醒「更明显」
window.addEventListener('dsh-invest:system-notify', (event) => {
  const detail = (event as CustomEvent<SystemNotice>).detail;
  if (detail && detail.body) toast(detail.body, 'info');
});
// 提醒主动推送轮询：60 秒一次（标签页可见时）
window.setInterval(() => { void pollWatchAlerts(); }, 60 * 1000);
// 盘中盯盘：后端自己每 intervalSec 抓价，前端只是 60 秒把快照取回来。
// 只在概览页且已开启时轮询 —— 不开启就一次请求都不发，静默失败不清旧数据。
window.setInterval(() => {
  if (state.view === 'overview' && state.liveWatch?.settings.enabled) void loadLiveWatch(true);
}, 60 * 1000);
// 全局「回到顶部」按钮 + 用户滚动感知：手动滚过就作废待恢复的滚动目标
window.addEventListener('scroll', (event) => {
  if (!programmaticScroll && (event.target === document || event.target === document.scrollingElement)) {
    lastUserScrollAt = Date.now();
    pendingWindowScroll = null;
  }
  syncBackToTop();
}, { passive: true });
window.addEventListener('scroll', () => { if (onboardingOpen) scheduleOnboardingPosition(); }, { passive: true });
window.addEventListener('resize', () => { if (onboardingOpen) { scrollOnboardingTarget(); positionOnboarding(); } });
syncBackToTop();

hydrateStaticIcons();
initialiseTheme();
  initialiseReader();
  document.addEventListener('dsh-invest:open-report-ask', (event) => {
    const path = (event as CustomEvent<{ path?: string }>).detail?.path || '';
    if (!path) return;
    const report = reportForPath(path);
    void openReportAsk(path, report?.codes || [], report?.charts || []);
  });
state.lastRefreshAt = readLastRefreshAt();
// 恢复上次停留的页面：切到 DSH 对话再切回来，iframe 会重载，别让人又从「概览」找一遍
(() => {
  let saved = '';
  try { saved = window.localStorage.getItem('dsh-invest.view') || ''; } catch { saved = ''; }
  const views: WorkbenchView[] = ['overview', 'archive', 'wechat', 'runs', 'tasks', 'ask', 'dao', 'model-settings', 'holdings', 'backtest', 'strategy-health'];
  if (saved && (views as string[]).includes(saved)) state.view = saved as WorkbenchView;
})();
render();
maybeStartOnboarding();
if (state.view === 'dao' && !state.daoStats && !state.daoLoading) void loadDao();
// 刷新后直接停在一键任务页时走不到 navigate()，模板需要在这里补拉，否则只剩「暂无可用模板」
if (state.view === 'tasks' && !state.templates.length && !state.templatesLoading) void loadTemplates();
// 刷新后直接停在判断质量页：不走 navigate()，四个数据源都要补拉（否则首屏只剩空态）
if (state.view === 'backtest') {
  if (state.qualityTab === 'stats') { void loadBacktest(false); void loadStrategyTrials(false); void loadOpportunity(false); }
  else if (!state.tracking && !state.trackingLoading) void loadTracking(false);
}
// 同理：刷新或重启直接停在公众号日报 / 量化策略 / 模型与数据源时补拉各自数据，不让页面只剩空壳
if (state.view === 'wechat') { void loadWechat(false); void loadModelSettings(); }
if (state.view === 'strategy-health') void loadStrategyHealth(false);
if (state.view === 'model-settings') { void loadModelSettings(); if (!state.mxHistoryLoaded) void loadMxHistory(); }
const bootLoaded = Promise.all([loadIndex(), loadHoldings(), loadJobs(), loadWatchlist(), loadWatchDaily(), loadAskStocks(), loadLiveWatch(true), loadDecisions(), loadStopReviews(true)]);
// 更新检测（v0.51.0）：启动时静默查一次，有新版只在左上角挂红点；
// 首次见到某个新版本会弹一次询问，之后交给用户自己点「检测更新」。
void bootUpdateCheck();
// 「本次更新」弹层（v0.50.0）：只在版本变化时出现一次
void loadWhatsNew();
// 上次没跑完的悟道对话：切走/刷新后回来接着取答案（v0.81.0）
void resumeDaoJob();
// 上次没跑完的对比：切窗口/切面板后回来接着取结果（任务在服务端跑完，不会中断）
void resumeCompareJob();
// 每天首次打开自动刷新（含现价与信号比对）
void bootLoaded.then(() => autoDailyRefresh());
// 页面跨天整晚开着由定时器触发；睡眠唤醒/切回标签页由可见性变化触发
window.setInterval(() => { void autoDailyRefresh(); }, 30 * 60 * 1000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) void autoDailyRefresh(); });
// 后台标签页的定时器会被节流，切回来时补一次「有没有算完的回答」
document.addEventListener('visibilitychange', () => { if (!document.hidden) void resumeDaoJob(); });
// 同理：切回来时把没跑完的对比接回来
document.addEventListener('visibilitychange', () => { if (!document.hidden) void resumeCompareJob(); });
