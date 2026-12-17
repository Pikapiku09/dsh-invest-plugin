// 公众号日报 v2：五个真实期次、一张主预测图、双板块总结；原文默认折叠。
import { emptyState, loadingBlock, pageHeader } from './components';
import { escapeHtml, formatDateTime } from './format';
import { icon } from './icons';
import { renderMarkdown } from './markdown';
import type { AppState } from './state';
import type { TrendView, WechatArticle, WechatDailyResponse, WechatIssueIndex, WechatSummaryBoard, WechatSummaryStatus } from './types';

const STATUS_TEXT: Record<WechatSummaryStatus, string> = {
  missing: '尚未生成', running: '生成中', ok: '已生成',
  stale: '内容或模型已变化，需重新生成', error: '生成失败', pending: '等待活跃宿主会话',
};
const ROLE_TEXT: Record<string, string> = {
  primaryPrediction: '主预测', qmReview: '收盘复盘', xmStrategy: '操作策略', xmReview: '当日复盘',
  supplementForward: '补充观点', supplementDisplay: '公开展示',
};
function sourceName(article: WechatArticle): string {
  return article.sourceLabel || (article.source?.startsWith('sina-') ? '作者公开同源' : '公众号原文');
}
function statusBanner(res: WechatDailyResponse | null, error: string): string {
  if (error) return `<div class="wc-banner wc-banner-warn">${icon('alert', 16)}<span>读取失败：${escapeHtml(error)}</span></div>`;
  const s = res?.status;
  if (!s) return '';
  const last = s.lastCollectAt ? formatDateTime(s.lastCollectAt) : '从未采集';
  if (!s.configured) return `<div class="wc-banner wc-banner-warn">${icon('alert', 16)}<span>公开同源或微信通道尚未配置。</span></div>`;
  if (!s.healthy) return `<div class="wc-banner wc-banner-warn">${icon('alert', 16)}<span>最近采集 ${escapeHtml(last)} 未完整成功：${escapeHtml(s.lastError || '通道无响应')}</span></div>`;
  return `<div class="wc-banner wc-banner-ok">${icon('check', 16)}<span>每天 08:45 自动采集 · 最近采集 ${escapeHtml(last)}</span></div>`;
}
function issueStrip(issues: WechatIssueIndex[], current: string): string {
  if (!issues.length) return '';
  const buttons = issues.slice(0, 5).map((issue) => {
    const active = issue.date === current ? ' wc-day-active' : '';
    const publish = issue.publishDate && issue.publishDate !== issue.date ? ` · ${issue.publishDate.slice(5)} 发布` : '';
    const label = `${issue.date.slice(5)} 期${publish}，${issue.imageCount} 图`;
    return `<button class="wc-day${active}" type="button" aria-pressed="${issue.date === current ? 'true' : 'false'}" data-action="wechat-day" data-date="${escapeHtml(issue.date)}" title="${escapeHtml(issue.title)}" aria-label="${escapeHtml(label)}：${escapeHtml(issue.title)}">
      <span class="wc-day-date">${escapeHtml(issue.date.slice(5))} 期</span>${publish ? `<span class="wc-day-meta">${escapeHtml(publish.slice(3))}</span>` : ''}<em>${issue.imageCount} 图</em>
    </button>`;
  }).join('');
  return `<nav class="wc-days" aria-label="最近预测期次">${buttons}</nav>`;
}
function bodyWithoutImages(markdown: string): string {
  return String(markdown || '').replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\n{3,}/g, '\n\n');
}
function originalDetails(article: WechatArticle, scope = 'board'): string {
  const meta = [article.account, ROLE_TEXT[article.role || ''] || '核心原文', sourceName(article), article.publishedAt].filter(Boolean).join(' · ');
  return `<details class="wc-original" data-field="wechat-original-${escapeHtml(scope)}-${escapeHtml(article.sn)}"><summary><span>${escapeHtml(article.title || '（无标题）')}</span><small>${escapeHtml(meta)}</small></summary>
    <div class="wc-original-body">${renderMarkdown(bodyWithoutImages(article.markdown))}</div>
    ${article.url ? `<a class="wc-source-link" href="${escapeHtml(article.url)}" target="_blank" rel="noreferrer">${icon('external', 13)}查看${article.source?.startsWith('sina-') ? '公开同源' : '公众号'}原文</a>` : ''}
  </details>`;
}
function hero(article: WechatArticle | null): string {
  const image = article?.images?.[0];
  if (!article || !image) return '';
  return `<figure class="wc-hero wc-hero-main"><a href="${escapeHtml(image.url)}" target="_blank" rel="noreferrer" title="点击看原图"><img src="${escapeHtml(image.url)}" alt="${escapeHtml(article.title)}" loading="eager" decoding="async"></a>
    <figcaption><span class="wc-hero-kicker">主预测图</span><strong>${escapeHtml(article.title)}</strong><span class="wc-hero-meta">${escapeHtml(sourceName(article))} · ${escapeHtml(article.publishedAt)} · 点击图片看原图</span></figcaption>
  </figure>`;
}
const TREND_STATUS_TEXT: Record<string, string> = { active: '已生效', inactive: '未形成确认', empty: '暂无合格信号', disabled: '趋势调整已停用' };
const CONFIRM_TEXT: Record<string, string> = { up: '上涨', down: '下跌', flat: '持平' };
/** 趋势日期、来源、验证状态与影响：放在预测图、操作策略和复盘旁；旧响应缺字段时整块不渲染 */
function trendSection(trend: TrendView | null | undefined): string {
  if (!trend || !trend.effects) return '';
  const scopes = Object.values(trend.effects).map((e) => {
    const tone = e.applied ? (e.level === '偏弱' ? 'wc-trend-weak' : 'wc-trend-strong') : 'wc-trend-none';
    const text = e.applied ? e.level : '未加权';
    return `<li class="wc-trend-scope ${tone}"><b>${escapeHtml(e.scope)}</b><span>${escapeHtml(text)}</span><small>${escapeHtml(e.applied ? '两位作者同向且行情确认' : e.reasonLabel || e.reason)}</small></li>`;
  }).join('');
  const confirmation = (trend.confirmation || []).map((c) => {
    const verdict = c.result === 'valid' ? `${CONFIRM_TEXT[c.direction || ''] || '—'}（有效）` : (c.reasonLabel || c.reason || '待验证');
    return `<li><b>${escapeHtml(c.scope)}</b> ${escapeHtml(verdict)}${c.source ? `<small>${escapeHtml(c.source)}</small>` : ''}</li>`;
  }).join('');
  const signals = (trend.signals || []).slice(0, 8).map((s) => `<li class="${s.weighted ? '' : 'wc-trend-off'}"><b>${escapeHtml(s.author)}</b> ${escapeHtml(s.scope)}/${escapeHtml(s.horizon)} ${escapeHtml(s.direction)}
    <small>${escapeHtml(s.weighted ? '计票' : `未加权：${s.unweightedLabel || s.unweightedReason}`)} · 发布 ${escapeHtml(s.publishedAt)}${s.targetTradeDate ? ` · 目标日 ${escapeHtml(s.targetTradeDate)}` : ''} · 来源 ${escapeHtml(s.sourceId)}</small>
    <q>${escapeHtml(s.evidence?.quote || '')}</q></li>`).join('');
  const degraded = trend.calendar?.degraded ? '<p class="wc-trend-note">交易日历未同步，暂按「仅周末休市」判断，节假日可能误判。</p>' : '';
  return `<section class="wc-trend panel"><header class="wc-trend-head"><div><h2>当期趋势</h2><p>${escapeHtml(trend.tradeDate)} 期 · 版本 v${trend.version} · 截至 ${escapeHtml(trend.asOf.replace('T', ' ').slice(0, 16))}</p></div><span class="wc-trend-status wc-trend-${escapeHtml(trend.status)}">${escapeHtml(TREND_STATUS_TEXT[trend.status] || trend.status)}</span></header>
    <ul class="wc-trend-scopes">${scopes}</ul>
    <div class="wc-trend-cols"><div><h3>行情验证</h3><ul>${confirmation || '<li class="muted">暂无</li>'}</ul></div><div><h3>作者信号</h3><ul>${signals || '<li class="muted">当期没有合格的前瞻文字信号</li>'}</ul></div></div>
    ${degraded}<p class="wc-trend-note">只影响复核标注与展示排序：偏弱时已触发的加仓标「待复核」、止盈标「优先复核」，偏强时同档候选按赔率排序；止损、档案价位、股数和账本不受影响。</p></section>`;
}
function boardSection(key: 'forecast' | 'review', title: string, subtitle: string, res: WechatDailyResponse): string {
  const summary: WechatSummaryBoard | undefined = res.summary?.boards?.[key];
  const sns = res.boards?.[key]?.articleSns || [];
  const articles = sns.map((sn) => res.accounts.find((article) => article.sn === sn)).filter((article): article is WechatArticle => Boolean(article));
  const status: WechatSummaryStatus = summary?.status || 'missing';
  const text = summary?.text || (articles.length ? '总结尚未生成。原文已折叠在下方，可先直接阅读。' : '当期没有足够的同源文章，未生成总结。');
  const error = summary?.error ? `<p class="wc-summary-error">${escapeHtml(summary.error)}</p>` : '';
  return `<section class="wc-board panel wc-board-${key}"><header class="wc-board-head"><div><span class="wc-board-index">${key === 'forecast' ? '01' : '02'}</span><h2>${title}</h2><p>${subtitle}</p></div><span class="wc-summary-status wc-status-${status}">${STATUS_TEXT[status]}</span></header>
    <div class="wc-summary-text">${renderMarkdown(text)}</div>${error}
    ${articles.length ? `<div class="wc-originals"><h3>核心原文 <small>${articles.length} 篇 · 点开回看</small></h3>${articles.map((article) => originalDetails(article, key)).join('')}</div>` : ''}
  </section>`;
}
function supplements(res: WechatDailyResponse): string {
  const list = res.supplements || [];
  if (!list.length) return '';
  return `<section class="wc-supplements panel"><header><h2>公开补充 <small>${list.length} 篇</small></h2><p>只补充当期公开内容；「补充观点」进入板块一，纯展示与预测成绩回顾不猜点位。</p></header>
    <div class="wc-supplement-grid">${list.map((article) => {
      const image = article.images?.[0];
      return `<article class="wc-supplement"><div class="wc-supplement-meta"><span>${ROLE_TEXT[article.role || ''] || '公开补充'}</span><small>${escapeHtml(sourceName(article))}</small></div>
        <h3>${escapeHtml(article.title)}</h3>
        ${image ? `<a href="${escapeHtml(image.url)}" target="_blank" rel="noreferrer"><img class="wc-supplement-image" src="${escapeHtml(image.url)}" alt="${escapeHtml(article.title)}" loading="lazy"></a>` : ''}
        ${originalDetails(article, 'supp')}</article>`;
    }).join('')}</div></section>`;
}
function modelFooter(state: AppState, res: WechatDailyResponse): string {
  const current = res.summary?.model || 'inherit';
  const options = [{ value: 'inherit', label: '继承宿主模型' }, ...(state.modelSettings?.modelOptions || []).filter((option) => option.value !== 'inherit')];
  if (!options.some((option) => option.value === current)) options.push({ value: current, label: `当前自定义 / ${current}` });
  const summarizing = state.wechatSummarizing && state.wechatSummarizingDate === res.date;
  return `<footer class="wc-model-footer panel"><label for="wechat-summary-model">文章总结模型<select id="wechat-summary-model" data-field="wechat-summary-model"${state.wechatModelSaving || summarizing ? ' disabled' : ''}>
    ${options.map((option) => `<option value="${escapeHtml(option.value)}"${option.value === current ? ' selected' : ''}>${escapeHtml(option.label)}</option>`).join('')}
    </select></label><p>切换只保存并标记旧总结为「需重新生成」，不会自动消耗模型。</p>
    <button class="button button-secondary" data-action="wechat-summary"${state.wechatModelSaving || summarizing ? ' disabled' : ''}>${icon('refresh', 14)}${summarizing ? '正在生成…' : '重新生成总结'}</button>
  </footer>`;
}
export function renderWechat(state: AppState): string {
  const res = state.wechatDaily;
  const actions = [
    `<button class="button button-secondary" data-action="wechat-collect"${state.wechatCollecting ? ' disabled' : ''}>${icon('download', 15)}${state.wechatCollecting ? '采集中…' : '立即采集'}</button>`,
    `<button class="button button-ghost" data-action="refresh">${icon('refresh', 15)}刷新</button>`,
  ].join('');
  const header = pageHeader('公众号日报', '最近五个真实预测期次：主预测图优先展示，次日策略与收盘复盘随后，原文按需展开。', actions);
  const banner = statusBanner(res, state.wechatDailyError);
  const strip = issueStrip(state.wechatIndex, res?.date || '');
  const context = `<section class="wc-toolbar" aria-label="日报状态与期次">${banner}${strip}</section>`;
  const wrap = (content: string): string => `<div class="wechat-page">${content}</div>`;
  if (state.wechatDailyLoading && !res) return wrap(header + context + loadingBlock('正在读取公众号日报'));
  if (!res) return wrap(header + context + emptyState('还没有可用日报', '点击「立即采集」；每天 08:45 也会自动采集并尝试生成总结。', 'book'));
  if (!res.accounts.length) return wrap(header + context + emptyState(`${res.date} 没有可用文章`, res.status.healthy ? '当前期次尚无真实主预测或同源文章，不回填旧文。' : '最近采集未成功，不能据此判断作者未发文。', 'book'));
  const running = state.wechatSummarizing && state.wechatSummarizingDate === res.date ? `<div class="wc-running">${icon('refresh', 14)}正在生成两个总结板块，主图与原文可继续阅读。</div>` : '';
  const legacy = !res.primaryPrediction ? `<div class="wc-banner">${icon('alert', 15)}这一天只有采集记录，没有可确认的主预测期次；以下仅展示原文。</div>` : '';
  const heroHtml = hero(res.primaryPrediction);
  const trendHtml = trendSection(res.trend);
  const aside = trendHtml ? `<aside class="wc-aside" aria-label="当期趋势验证">${trendHtml}</aside>` : '';
  return wrap(header + context + running + legacy
    + (heroHtml ? `<section class="wc-feature" aria-label="主预测图">${heroHtml}</section>` : '')
    + `<div class="wc-layout"><div class="wc-main">`
      + boardSection('forecast', '次日策略与预测', '主预测、徐小明操作策略与当期公开前瞻；不提供买卖指令。', res)
      + boardSection('review', '当日结构与收盘复盘', '全民操盘手复盘与徐小明当日公开技术分析。', res)
    + `</div>${aside}</div>`
    + supplements(res) + modelFooter(state, res));
}
