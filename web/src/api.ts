import type {
  ConclusionRecord, HoldingsConfirmResponse, HoldingsDraftResponse, HoldingsImportInput,
  HoldingsQuotesResponse, HoldingsRefreshQuotesResponse, HoldingsResponse, ThemeExposureResponse, IndexResponse, Job, ModelSettingsResponse, ModelSettingsSaveInput,
  HoldingPosition, HoldingsAccount, StockResolveResponse, TaskTemplate,
  WatchlistResponse, WatchlistUpdateInput, WatchlistRefreshResponse, WatchDailyStatus, WatchlistUpdateResponse,
  DecisionsResponse, DecisionConfirmInput, DecisionConfirmResponse,
  StopReviewsResponse, StopReviewInput, OpportunityResponse,
  StockNotesResponse, StockNoteDetail, StockAskResponse, StockChartsResponse, FundamentalsResponse, BacktestResponse, ConclusionAuditResponse, BackfillResponse, ImportResponse, UpdateCheckResponse, WhatsNewResponse, StrategyHealthResponse, SectorHeatmapResponse, TrialsResponse, RealPerformanceResponse, TrackingReviewResponse,
  LiveWatchResponse, LiveTickResponse, CompareResponse, CompareLogItem,
  DaoPayload, DaoEntry, DaoChatResponse, DaoDistillResponse, DaoKind, DaoRole,
  WechatDailyResponse, WechatIndexResponse, WechatCollectResponse, WechatSummaryResponse, WechatConfigResponse, MxQueryResponse, MxHistoryResponse,
} from './types';

const BASE = '/dsh-invest/api';
const CHART_BASE = '/api/dsh-invest/chart';

/**
 * 请求超时（v0.55.1）
 *
 * 之前所有请求都不带超时：一旦服务端没回（重启中、连接半开、代理吞包），
 * fetch 就会一直挂着，调用方的 loading 标志永远停在 true，界面卡在骨架屏且按钮是灰的，
 * 用户除了刷新页面没有任何出路。现在默认 30 秒兜底，慢接口按需放宽。
 */
const DEFAULT_TIMEOUT_MS = 30_000;

async function request<T>(url: string, init?: RequestInit, timeoutMs = DEFAULT_TIMEOUT_MS, allowErrorField = false): Promise<T> {
  const controller = new AbortController();
  const timer = timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : null;
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      signal: init?.signal ?? controller.signal,
      headers: { Accept: 'application/json', ...init?.headers },
    });
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error(`请求超时（${Math.round(timeoutMs / 1000)} 秒未响应）：${url.replace(location.origin, '')}`);
    }
    throw error;
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new Error(`服务返回了非 JSON 响应（HTTP ${response.status}）`);
  }
  const error = payload && typeof payload === 'object' && 'error' in payload
    ? String((payload as { error: unknown }).error) : '';
  if (!response.ok || (error && !allowErrorField)) throw new Error(error || `请求失败（HTTP ${response.status}）`);
  return payload as T;
}

/** 慢接口用：把超时放宽到指定毫秒（0 = 不设超时） */
function postSlow<T>(url: string, body?: unknown, timeoutMs = 180_000): Promise<T> {
  return request<T>(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }, timeoutMs);
}

function post<T>(url: string, body?: unknown): Promise<T> {
  return request<T>(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

export const api = {
  index: () => request<IndexResponse>(`${BASE}/index`),
  /** 策略健康：只读 LihuQuantify 导出的模拟盘契约（v0.59.0）。
   *  失败时服务端返 200 + ok:false + reason，这里不做异常处理，交给视图渲染失败态。 */
  strategyHealth: () => request<StrategyHealthResponse>(`${BASE}/strategy-health`),
  /** 公众号日报：期次正文先返回；模型总结单独异步刷新。 */
  wechatDaily: (date?: string) => request<WechatDailyResponse>(`${BASE}/wechat/daily${date ? `?date=${encodeURIComponent(date)}` : ''}`),
  wechatIndex: (days = 5) => request<WechatIndexResponse>(`${BASE}/wechat/index?days=${days}`),
  wechatCollect: () => postSlow<WechatCollectResponse>(`${BASE}/wechat/collect`, { force: true }, 240_000),
  wechatSummary: (date: string, force = false) => postSlow<WechatSummaryResponse>(`${BASE}/wechat/summary`, { date, force }, 0),
  wechatSummaryModel: (summaryModel: string) => post<WechatConfigResponse>(`${BASE}/wechat/config`, { summaryModel }),
  /** 行业热力（概览页持仓暴露用）：轻量路由，不加载 80KB 的量化策略契约。 */
  sectorHeatmap: () => request<SectorHeatmapResponse>(`${BASE}/sector-heatmap`),
  /** 影子交易（判断质量页）：只回真正建仓的几笔 + 汇总 */
  strategyTrials: () => request<TrialsResponse>(`${BASE}/strategy-trials`),
  /** 实盘绩效（持仓工作区）：真实交割单重建 */
  realPerformance: () => request<RealPerformanceResponse>(`${BASE}/real-performance`),
  /** 跟踪复盘（判断质量页）：选股结果 → 走势 → 止损止盈 → 实盘对照 */
  trackingReview: (refresh = false) => request<TrackingReviewResponse>(`${BASE}/tracking-review${refresh ? '?refresh=1' : ''}`, undefined, refresh ? 120_000 : 90_000),
  holdings: () => request<HoldingsResponse>(`${BASE}/holdings`),
  /** 主题集中度：只做展示（持仓工作区），不参与任何分析或买入闸门 */
  holdingsThemes: () => request<ThemeExposureResponse>(`${BASE}/holdings/themes`),
  /** 截图 OCR 识别可能要 1–2 分钟，超时放宽到 3 分钟 */
  importHoldings: (input: HoldingsImportInput) => postSlow<HoldingsDraftResponse>(`${BASE}/holdings/import`, input, 180_000),
  holdingsDraft: (id: string) => request<HoldingsDraftResponse>(`${BASE}/holdings/draft?id=${encodeURIComponent(id)}`),
  confirmHoldings: (input: { draftId: string; positions: HoldingPosition[]; account?: HoldingsAccount; sellPrices?: Record<string, number> }) =>
    post<HoldingsConfirmResponse>(`${BASE}/holdings/confirm`, input),
  /** 按代码批量取腾讯实时现价；返回 prices 以完整代码（如 603606.SH）为键 */
  holdingsQuotes: (codes: string[]) => postSlow<HoldingsQuotesResponse>(`${BASE}/holdings/quotes`, { codes }, 60_000),
  /** 直接按行情刷新账本现价（不生成草稿、无需人工确认） */
  holdingsRefreshQuotes: () => postSlow<HoldingsRefreshQuotesResponse>(`${BASE}/holdings/quotes/refresh`, {}, 60_000),
  modelSettings: () => request<ModelSettingsResponse>(`${BASE}/model-settings`),
  saveModelSettings: (input: ModelSettingsSaveInput) =>
    post<{ ok: true; settings?: ModelSettingsResponse } & ModelSettingsSaveInput>(`${BASE}/model-settings`, input),
  templates: () => request<{ templates: TaskTemplate[] }>(`${BASE}/templates`),
  jobs: () => request<{ jobs: Job[]; recent?: Job[]; concurrency?: number; running?: number; queued?: number }>(`${BASE}/jobs`),
  /** 取消任务：排队中的直接摘出队列，运行中的立刻中断（结果不归档） */
  cancelJob: (id: string) => post<{ ok: boolean; status?: string; id?: string; error?: string }>(`${BASE}/job/cancel`, { id }),
  conclusions: (code: string) => request<{ records: ConclusionRecord[] }>(
    `${BASE}/conclusions?code=${encodeURIComponent(code)}`,
  ),
  run: (input: { templateId: string; code?: string; question?: string }) =>
    post<{ jobId: string }>(`${BASE}/run`, input),
  resolveStock: (query: string) => request<StockResolveResponse>(`${BASE}/stock/resolve?query=${encodeURIComponent(query)}`),
  job: (id: string) => request<Job>(`${BASE}/job?id=${encodeURIComponent(id)}`),
  reindex: () => post<{ ok: boolean; stats?: unknown }>(`${BASE}/reindex`),
  /** 针对已归档报告追问（多轮：history 传最近几轮） */
  askReport: (input: { path: string; question: string; history?: Array<{ role: 'user' | 'assistant'; text: string }> }) =>
    // 走 postSlow（180s）：这是一次模型调用，正常 30-120 秒；post 的 30 秒上限会在正常作答途中被判超时
    postSlow<{ ok: true; answer: string; elapsedMs: number }>(`${BASE}/report-ask`, input),
  report: (path: string) => request<{ path: string; text: string }>(
    `${BASE}/report?path=${encodeURIComponent(path)}`,
  ),
  /** 手动对回退态报告重做二次总结（模型调用可能数分钟，不设前端超时） */
  resummarizeReport: (path: string) => postSlow<{ ok: true; path: string; elapsedMs: number; model: string; stages: number }>(
    `${BASE}/report/resummarize`, { path }, 0,
  ),
  // ===== 个股分析知识库（报告按个股切段归集 + 二次整理）=====
  stockNotes: () => request<StockNotesResponse>(`${BASE}/stock-notes`),
  // 整理失败时详情接口仍以 200 返回上一次整理稿，error 只是整理状态说明，不能当整份读取失败丢掉旧稿
  stockNote: (code: string) => request<StockNoteDetail>(`${BASE}/stock-note?code=${encodeURIComponent(code)}`, undefined, DEFAULT_TIMEOUT_MS, true),
  stockNotesRebuild: () => postSlow<StockNotesResponse & { ok: true }>(`${BASE}/stock-notes/rebuild`, {}, 180_000),
  /** 触发某只股票的二次整理（异步，完成后轮询 stockNote 取结果） */
  stockCurate: (input: { code: string; full?: boolean }) =>
    post<{ ok: boolean; queued: boolean; code: string }>(`${BASE}/stock-note/curate`, input),
  /** 针对个股知识库追问 */
  stockAsk: (input: { code: string; question: string; history?: Array<{ role: 'user' | 'assistant'; text: string }> }) =>
    // 走 postSlow（180s）：这是一次模型调用，正常 30-120 秒。原先用 post 的 30 秒上限，
    // 会在模型正常作答途中被判「请求超时（30 秒未响应）」——是超时设太短，不是模型连不上。
    postSlow<StockAskResponse>(`${BASE}/stock-ask`, input),
  /** 图表内容：SVG 返回 svg 文本，PNG 返回 base64（v0.53.0 起支持 PNG） */
  chart: (path: string) => request<{ path: string; svg?: string; png?: string }>(
    `${CHART_BASE}?path=${encodeURIComponent(path)}`,
  ),
  /** 按 6 位代码归集 charts 目录里的图表（个股知识库「相关图表」区） */
  stockCharts: (code: string) => request<StockChartsResponse>(
    `${BASE}/stock-charts?code=${encodeURIComponent(code)}`,
  ),
  /** 基本面评级（v0.58.0）：行业横截面分位 + 风险标记；refresh=true 强制重拉全市场快照 */
  fundamentals: (code: string, refresh = false) => request<FundamentalsResponse>(
    `${BASE}/fundamentals?code=${encodeURIComponent(code)}${refresh ? '&refresh=1' : ''}`,
    undefined,
    120_000,
  ),
  // ===== 判断质量回测（v0.44.0）：结构化结论 × 日线 → 5/20 日命中率 =====
  backtest: () => request<BacktestResponse>(`${BASE}/backtest`, undefined, 120_000),
  /** 结论采集审计（v0.45.0）：哪些运行进库、哪些没进、为什么 */
  conclusionsAudit: () => request<ConclusionAuditResponse>(`${BASE}/conclusions-audit`),
  /** 历史报告回溯补录（默认 dry-run，apply=true 才写盘） */
  conclusionsBackfill: (apply: boolean) => postSlow<BackfillResponse>(`${BASE}/conclusions-backfill`, { apply }, 180_000),
  /** 结论导出（v0.48.0）：下载单文件 jsonl（首行 _manifest），转发即共享 */
  conclusionsExport: async (): Promise<void> => {
    const res = await fetch(`${BASE}/conclusions-export`);
    if (!res.ok) {
      let msg = `导出失败（${res.status}）`;
      try { msg = (await res.json() as { error?: string }).error || msg; } catch { /* keep */ }
      throw new Error(msg);
    }
    const disposition = res.headers.get('content-disposition') || '';
    const m = /filename="([^"]+)"/.exec(disposition);
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = m ? m[1] : 'conclusions.jsonl';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  },
  /** 结论导入（v0.48.0）：他机导出的 jsonl 文本，后端按（callId+标的）去重、只追加 */
  conclusionsImport: (text: string) => post<ImportResponse>(`${BASE}/conclusions-import`, { text }),
  /** 本机实例改名（v0.48.0）：多人共享数据时给分组表一个可读名字 */
  setInstanceName: (name: string) => post<{ ok: true; instance: { id: string; name: string } }>(`${BASE}/instance-name`, { name }),
  /** 更新检查（v0.50.0）：只读，返回是否有新版 + 对应更新命令；force 绕过 30 分钟缓存（v0.51.0） */
  updateCheck: (force = false) => request<UpdateCheckResponse>(`${BASE}/update-check${force ? '?force=1' : ''}`),
  /** 「本次更新」说明（v0.50.0）：由 CHANGELOG.md 生成 */
  whatsNew: () => request<WhatsNewResponse>(`${BASE}/whats-new`),
  // ===== 标的档案（观察 + 持仓统一监控）=====
  watchlist: () => request<WatchlistResponse>(`${BASE}/watchlist`),
  watchlistRefresh: () => post<WatchlistRefreshResponse>(`${BASE}/watchlist/refresh`, {}),
  watchlistUpdate: (input: WatchlistUpdateInput) =>
    post<WatchlistUpdateResponse>(`${BASE}/watchlist/update`, input),
  /** 批量在「观察」与「已移除」之间切换（持有/已清仓必须单只处理，批量会绕过账本结算） */
  watchlistBatchState: (codes: string[], state: '观察' | '已移除') =>
    post<{ ok: boolean; state: string; changed: string[]; skipped: Array<{ code: string; reason: string }> }>(
      `${BASE}/watchlist/batch-state`, { codes, state }),
  // ===== 今日行动卡（P1）：只读判定 + 人工意向（绝不改账本）=====
  decisions: () => request<DecisionsResponse>(`${BASE}/decisions`),
  decisionConfirm: (input: DecisionConfirmInput) =>
    post<DecisionConfirmResponse>(`${BASE}/decisions/confirm`, input),
  // ===== P2：止损人工复核 / 观察类机会成本（只记录与统计，不碰账本）=====
  stopReviews: () => request<StopReviewsResponse>(`${BASE}/stop-reviews`),
  stopReviewCreate: (input: StopReviewInput) => post<StopReviewsResponse>(`${BASE}/stop-reviews`, input),
  stopReviewClose: (code: string, planSignature: string) =>
    post<StopReviewsResponse>(`${BASE}/stop-reviews`, { code, planSignature, closed: true }),
  /** 机会成本要扫结论库 × 日线缓存，慢是正常的：给 3 分钟，不设超时会把页面卡死 */
  opportunity: () => request<OpportunityResponse>(`${BASE}/opportunity`, undefined, 180_000),
  watchlistAlertsRead: (key?: string) =>
    post<{ ok: boolean; marked: number }>(`${BASE}/watchlist/alerts/read`, key ? { key } : {}),
  // ===== 观察仓日检（每日自动）=====
  watchDaily: () => request<WatchDailyStatus>(`${BASE}/watch-daily`),
  watchDailySettings: (input: { enabled?: boolean; at?: string }) =>
    post<WatchDailyStatus & { ok: true }>(`${BASE}/watch-daily/settings`, input),
  watchDailyRun: () => post<{
    ok: boolean; status?: string; skipped?: string; message?: string;
    jobId?: string; triggered?: string[]; watchCount?: number;
  }>(`${BASE}/watch-daily/run`, {}),
  // ===== 盘中盯盘（live-watch）=====
  liveWatch: () => request<LiveWatchResponse>(`${BASE}/live-watch`),
  liveWatchPatch: (input: { enabled?: boolean; preset?: string; sessionOnly?: boolean; llmExplain?: boolean; notifyLevel?: string; intervalSec?: number; broadcastEveryMin?: number; confirmTicks?: number; confirmBandPct?: number; llmDailyCap?: number }) =>
    post<LiveWatchResponse>(`${BASE}/live-watch`, input),
  /** 手动立即抓一次：不受开关/交易时段限制 */
  liveWatchTick: () => post<LiveTickResponse>(`${BASE}/live-watch/tick`, {}),
  /** 盘中快问：只依据快照 + 最新结论 + 今日事件，3 句以内 */
  liveAsk: (input: { code?: string; question?: string }) =>
    postSlow<{ ok: boolean; answer?: string; error?: string; used?: number; cap?: number }>(`${BASE}/live-ask`, input, 120_000),
  // ===== 同口径对比（v0.77.0）=====
  /**
   * 只登记任务、不等结果：工作台是宿主面板里的 iframe，切窗口/切面板会被卸载，
   * 在途请求被掐断。任务留在后端跑完，回来凭 jobId 取（与悟道对话同一口径）。
   */
  compareStart: (input: { codes: string[]; question?: string; history?: Array<{ role: 'user' | 'assistant'; text: string }>; withAnswer?: boolean }) =>
    post<{ ok: boolean; jobId: string; status: string }>(`${BASE}/compare`, { ...input, async: true }),
  /** 查一次对比任务：running / done / error */
  compareJob: (id: string) =>
    request<{ id: string; status: 'running' | 'done' | 'error'; elapsedMs?: number; error?: string; result?: CompareResponse }>(
      `${BASE}/compare/job?id=${encodeURIComponent(id)}`, undefined, 15_000,
    ),
  compareLog: () => request<{ ok: boolean; log: CompareLogItem[] }>(`${BASE}/compare`),
  // ===== 悟道（v0.78.0）=====
  /** 条目库：返回全部条目 + 统计（坏文件后端会降级成空库） */
  dao: () => request<DaoPayload>(`${BASE}/dao`),
  /** 新建或更新条目：带 id 即更新（id 已删会报错，避免把旧条目写回来） */
  daoEntry: (input: { id?: string; kind: DaoKind; title: string; body: string; tags: DaoRole[]; pinned: boolean }) =>
    post<DaoPayload & { item: DaoEntry }>(`${BASE}/dao/entry`, input),
  /** 删除条目：removed 为 0 表示本来就不在（幂等） */
  daoDelete: (id: string) => post<DaoPayload & { removed: number }>(`${BASE}/dao/delete`, { id }),
  /** 悟道对话：教练或某个分析师人格，继承宿主模型 */
  daoChat: (input: { persona: string; messages: Array<{ role: 'user' | 'assistant'; text: string }> }) =>
    postSlow<DaoChatResponse>(`${BASE}/dao/chat`, input, 180_000),
  /**
   * 异步发起一次悟道对话：立刻拿到 jobId。
   * 工作台切走会被卸载、在途请求被掐断，答案留在后端，回来凭 jobId 取。
   */
  daoChatStart: (input: { persona: string; messages: Array<{ role: 'user' | 'assistant'; text: string }> }) =>
    post<{ ok: boolean; jobId: string; status: string }>(`${BASE}/dao/chat`, { ...input, async: true }),
  /** 查一次对话任务：running / done / error */
  daoChatJob: (id: string) =>
    request<{ id: string; status: 'running' | 'done' | 'error'; answer?: string; elapsedMs?: number; persona?: string; error?: string }>(
      `${BASE}/dao/job?id=${encodeURIComponent(id)}`, undefined, 15_000,
    ),
  /** 把一段对话沉淀成条目草稿（用户确认后再走 daoEntry 入库） */
  daoDistill: (input: { persona: string; messages: Array<{ role: 'user' | 'assistant'; text: string }> }) =>
    postSlow<DaoDistillResponse>(`${BASE}/dao/distill`, input, 120_000),
  /** 外部数据源（妙想）试跑：业务级失败回 200 + reason，传输失败才抛错 */
  mxQuery: (input: { capability: string; query: string }) => postSlow<MxQueryResponse>(`${BASE}/mx/query`, input, 60_000),
  mxHistory: (limit = 5) => request<MxHistoryResponse>(`${BASE}/mx/history?limit=${limit}`),
};
