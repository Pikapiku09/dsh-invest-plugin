// P2 前端三块（市场节奏 / 止损人工复核 / 观察类机会成本）的纯渲染函数。
// 只做「把服务端事实摆出来」：不改动作、不改账本、缺数据就写待补/未校验，绝不补编。
// 与 format.ts 同规则的转义；本文件要能被 node --test 直接导入，保持零本地依赖（同 decision.ts）
function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] || char);
}
import type {
  MarketRegime, OpportunityResponse, OpportunityScope, OpportunitySummary,
  StopReviewDraft, StopReviewRecord, StopReviewsResponse,
} from './types';

const val = (v: unknown): string => (v === null || v === undefined || v === '') ? '—' : String(v);

/** 不带正号的百分比：执行率这类「已经是比例」的数不该看起来像涨跌 */
function rate(v: number | null | undefined, digits = 1): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  return (v * 100).toFixed(digits) + '%';
}

/** 带正负号的百分比：超额收益要看得出方向 */
function signedPct(v: number | null | undefined, digits = 2): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  return (v > 0 ? '+' : '') + (v * 100).toFixed(digits) + '%';
}

/**
 * 市场节奏条（概览行动卡顶部）：只作辅助，不改任何动作。
 * degraded 必须直说「未校验」——把「未知」当默认中性，等于替市场做了判断。
 */
export function renderMarketStrip(market?: MarketRegime | null): string {
  const m = market && typeof market === 'object' ? market : null;
  const state = String(m?.state || '未知');
  const degraded = m?.degraded === true || state === '未知';
  const rhythm = m?.rhythm || null;
  const freq = rhythm ? val(rhythm.frequency) : '—';
  const allow = rhythm && typeof rhythm.allowAdd === 'boolean' ? (rhythm.allowAdd ? '是' : '否') : '—';
  const date = m?.lastDate ? escapeHtml(String(m.lastDate)) : '—';
  const body = degraded
    ? '<span class="market-strip-state is-degraded">未校验</span>'
      + '<span>上证节奏数据不可用或已陈旧：只按既有计划与止损执行，不新增加仓。</span>'
    : '<span class="market-strip-state">' + escapeHtml(state) + '</span>'
      + '<span>操作频率 <b>' + escapeHtml(freq) + '</b> · 允许加仓：' + allow + ' · 上证 ' + date + '</span>';
  return '<div class="market-strip' + (degraded ? ' is-degraded' : '') + '">'
    + '<span class="market-strip-label">市场节奏</span>' + body
    + '<small>只调节频率与加仓，不改变单票计划与止损</small></div>';
}

/** 止损复核记录的状态文案：剩几天 / 逾期几天 / 已复核 / 未知 */
export function stopReviewStatusText(item?: StopReviewRecord | null): string {
  const st = item?.status && typeof item.status === 'object' ? item.status : null;
  if (item?.closed === true && (!st || !st.status)) return '已复核';
  if (!st || !st.status) return '未知';
  const status = String(st.status);
  const days = st.days_left;
  if (status === '待复核' && typeof days === 'number' && Number.isFinite(days)) return '待复核 · 剩 ' + days + ' 天';
  if (status === '已逾期' && typeof days === 'number' && Number.isFinite(days)) return '已逾期 ' + Math.abs(days) + ' 天';
  return status;
}

/** 真实日历日：2026-02-30 / 2026-13-01 一律拒绝，不靠 Date 自动进位 */
function realYmd(value: unknown): boolean {
  const s = String(value || '').trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

/** 表单校验：三项必填；返回第一条错误，全部通过返回 null（与服务端 createStopReview 口径一致） */
export function stopReviewFormError(draft?: StopReviewDraft | null): string | null {
  const d = draft && typeof draft === 'object' ? draft : {};
  if (!String(d.reason || '').trim()) return '缺少人工复核理由：这次为什么不按机械止损必须有据可查';
  if (!String(d.newInvalidCondition || '').trim()) return '缺少新失效条件：改后什么条件下必须回头复核';
  const until = String(d.reviewUntil || '').trim();
  if (!until) return '缺少复核日：什么时候必须回头看';
  if (!realYmd(until)) return '复核日期不是真实日历日：' + until;
  return null;
}

function stopReviewRow(item: StopReviewRecord, code: string): string {
  const closed = item.closed === true;
  const tone = closed ? 'muted' : item.status?.overdue ? 'bad' : 'warn';
  const markButton = closed ? ''
    : '<button class="text-button" data-action="stop-review-close" data-code="' + escapeHtml(code)
      + '" data-signature="' + escapeHtml(String(item.plan_signature || '')) + '">标记已复核</button>';
  return '<div class="stop-review-item stop-review-' + tone + '">'
    + '<div class="stop-review-head"><span class="stop-review-status">' + escapeHtml(stopReviewStatusText(item)) + '</span>'
    + '<small>复核日 ' + escapeHtml(val(item.review_until)) + ' · 计划 ' + escapeHtml(String(item.plan_signature || '')) + '</small>' + markButton + '</div>'
    + '<p>理由：' + escapeHtml(String(item.reason || '')) + '</p>'
    + '<p class="muted">新失效条件：' + escapeHtml(String(item.new_invalid_condition || '')) + '</p>'
    + '</div>';
}

/**
 * 标的档案里的「止损人工复核」：只记录「为什么不按机械止损」，绝不修改 position.stop。
 * signature 来自服务端的行动判定（/decisions，与原今日行动卡同一公式）；拿不到就不给提交入口，免得落一条对不上计划的记录。
 */
export function renderStopReviewBlock(
  items: StopReviewRecord[] | null | undefined,
  code: string,
  opts: { signature?: string; draft?: StopReviewDraft | null; saving?: boolean; error?: string; notice?: string } = {},
): string {
  const list = (Array.isArray(items) ? items : []).filter((x) => x && x.code === code);
  const signature = String(opts.signature || '').trim();
  const draft = opts.draft || {};
  const listHtml = list.length
    ? '<div class="stop-review-list">' + list.map((x) => stopReviewRow(x, code)).join('') + '</div>'
    : '<p class="muted compact">该标的暂无人工复核记录。</p>';
  const formError = opts.error || '';
  const form = signature
    ? '<div class="stop-review-form">'
      + '<label class="watch-field wide"><span>人工复核理由（必填）</span><input data-field="stop-review-reason" data-code="' + escapeHtml(code) + '" data-stop-review-field="reason" type="text" value="' + escapeHtml(String(draft.reason || '')) + '" placeholder="这次为什么不按机械止损，例如：趋势未破、放量假跌破" /></label>'
      + '<label class="watch-field wide"><span>新失效条件（必填）</span><input data-field="stop-review-new-invalid" data-code="' + escapeHtml(code) + '" data-stop-review-field="newInvalidCondition" type="text" value="' + escapeHtml(String(draft.newInvalidCondition || '')) + '" placeholder="改后什么条件下必须回头复核，例如：收盘跌破 1400" /></label>'
      + '<label class="watch-field"><span>复核日（必填）</span><input data-field="stop-review-until" data-code="' + escapeHtml(code) + '" data-stop-review-field="reviewUntil" type="text" inputmode="numeric" value="' + escapeHtml(String(draft.reviewUntil || '')) + '" placeholder="YYYY-MM-DD" /></label>'
      + '<div class="stop-review-actions"><button class="button button-primary" data-action="stop-review-create" data-code="' + escapeHtml(code) + '"' + (opts.saving ? ' disabled' : '') + '>' + (opts.saving ? '提交中…' : '记录人工复核') + '</button>'
      + '<small class="muted">只记录复核理由与新失效条件；止损价仍由你手动改，系统不会自动改档案。</small></div></div>'
    : '<p class="muted compact">该标的今日没有计划标识（签名），先点右上角「刷新数据」（或重新打开工作台）再回来记录；不伪造计划标识。</p>';
  const notice = opts.notice ? '<div class="inline-note">' + escapeHtml(opts.notice) + '</div>' : '';
  const error = formError ? '<div class="inline-warning">' + escapeHtml(formError) + '</div>' : '';
  return '<section class="panel stop-review-panel">'
    + '<div class="archive-section-title"><h3>止损人工复核</h3><span>不按机械止损时留痕</span></div>'
    + listHtml + notice + error + form + '</section>';
}

/** 概览到期提醒：复核日已过仍挂着就必须回到档案重估；只提示，不自动清仓、不改止损价。 */
export function renderStopReviewDue(doc?: StopReviewsResponse | null): string {
  const due = Array.isArray(doc?.due) ? doc.due.filter((x) => x && x.code) : [];
  if (!due.length) return '';
  return '<section class="panel stop-due-panel" id="overview-stop-due">'
    + '<div class="archive-section-title"><h3>止损复核已到期</h3><span>' + due.length + ' 只需要再次决策</span></div>'
    + '<div class="stop-due-list">' + due.map((x) => '<button class="button button-secondary" data-action="select-code" data-code="'
      + escapeHtml(x.code) + '">' + escapeHtml(x.code) + ' · 复核日 ' + escapeHtml(x.review_until) + '</button>').join('') + '</div>'
    + '<p class="muted compact">到期不等于自动清仓：先看现价是否已破新失效条件，再决定离场或延期；系统不会自动改止损价。</p>'
    + '</section>';
}

type Metric = { label: string; value: string; hint: string };

/** 观察类机会成本指标卡：口径必须露出来（错过≠错误、资金受限单列、缺日线看 noBars） */
export function opportunityMetrics(summary?: OpportunitySummary | null, scope?: OpportunityScope | null): Metric[] {
  const s = summary || {};
  const sc = scope || {};
  const total = typeof sc.total === 'number' ? sc.total : null;
  const noBars = typeof sc.noBars === 'number' ? sc.noBars : null;
  const scanned = typeof sc.scanned === 'number' ? sc.scanned : null;
  return [
    { label: '样本', value: total === null ? '—' : String(total), hint: '扫描 ' + val(scanned) + ' · 无日线 ' + val(noBars) + ' · 指数日线 ' + val(sc.indexBars) },
    { label: '可评估', value: val(s.evaluable), hint: '总样本 ' + val(s.total) + '（未到期/不可评估不计命中）' },
    { label: '执行率', value: rate(s.executionRate), hint: '触发 ' + val(s.filled) + ' 笔 · 分母已排除未到期与资金受限' },
    { label: '待收益', value: val(s.pendingReturn), hint: '已触发但 5 日窗口未走完' },
    { label: '资金受限', value: val(s.capitalBlocked), hint: '买不起一手/仓位已满，单列不计入没执行' },
    { label: '5 日超额', value: signedPct(s.avgExcess5), hint: '相对上证 · 胜率 ' + rate(s.winRate5) },
    { label: '20 日超额', value: signedPct(s.avgExcess20), hint: '相对上证 · 样本少时仅供参考' },
  ];
}

/** 判断质量页的「观察类机会成本」整卡 */
export function renderOpportunityCost(
  data?: OpportunityResponse | null,
  opts: { loading?: boolean; error?: string } = {},
): string {
  const head = '<div class="archive-section-title"><h3>观察类机会成本</h3><span>把「没买的」也按同一口径算一遍</span></div>';
  if (opts.loading && !data) return '<section class="panel opportunity-panel">' + head + '<p class="muted compact">正在计算观察类机会成本…</p></section>';
  if (opts.error && !data) return '<section class="panel opportunity-panel">' + head + '<div class="inline-warning">' + escapeHtml(opts.error) + '</div></section>';
  const summary = data?.summary || null;
  if (!summary || summary.total === 0) {
    return '<section class="panel opportunity-panel">' + head
      + '<p class="muted compact">没有可评估样本：结论日志里还没有带观察/回避立场的记录，或对应日线尚未缓存。</p></section>';
  }
  const scope = data?.scope || null;
  const cards = opportunityMetrics(summary, scope);
  const grid = '<div class="metric-grid">' + cards.map((c) => '<div class="metric-cell"><span>' + escapeHtml(c.label) + '</span>'
    + '<strong>' + escapeHtml(c.value) + '</strong><small>' + escapeHtml(c.hint) + '</small></div>').join('') + '</div>';
  const abandoned = summary.abandoned;
  const abandonedHtml = abandoned && (abandoned.count || 0) > 0
    ? '<p class="muted">放弃类（回避/拒绝）' + escapeHtml(String(abandoned.count)) + ' 条，可测 ' + escapeHtml(String(abandoned.measured ?? '—'))
      + ' 条：5 日超额均值 ' + signedPct(abandoned.avgExcess5) + '，20 日 ' + signedPct(abandoned.avgExcess20) + '。</p>'
    : '';
  const basis = summary.opportunityCostBasis ? '<p class="muted">口径：' + escapeHtml(String(summary.opportunityCostBasis)) + '。</p>' : '';
  return '<section class="panel opportunity-panel">' + head + grid + abandonedHtml + basis
    + '<div class="inline-note">错过≠错误：没执行的观察仓按同样的日线口径记账，只回答「不买到底错过了什么」，不构成追买理由。'
    + '资金受限单列（买不起/仓位已满不算「没执行」）。仅缓存日线，缺缓存看 noBars，不用空值冒充收益。</div>'
    + (data?.generatedAt ? '<p class="decision-meta">计算于 ' + escapeHtml(String(data.generatedAt)) + '</p>' : '')
    + '</section>';
}