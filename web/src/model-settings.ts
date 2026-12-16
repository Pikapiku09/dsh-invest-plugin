import { errorState, pageHeader, sectionHeading, skeletonPage } from './components';
import { escapeHtml } from './format';
import { icon } from './icons';
import { renderMxSources } from './mx-sources';
import type { AppState } from './state';
import type { ModelOption, ModelPresetDefinition, ModelRoleSetting, ModelSettingsResponse, ModelTemplateSetting, RecommendationSet } from './types';

const ROLE_ORDER = ['选股', '消息', '深度', '总判断', '波段'];
const ROLE_ICONS: Record<string, string> = { 选股: 'search', 消息: 'file', 深度: 'layers', 总判断: 'sparkles', 波段: 'chart' };
const TEMPLATE_ORDER = ['stock-review', 'stock-quick', 'portfolio-review', 'morning-news', 'swing-weekly', 'watch-daily', 'market-screen-full'];
const TEMPLATE_USE: Record<string, string> = {
  'stock-review': '单只标的的完整深度分析',
  'stock-quick': '单只标的的轻量快速诊断',
  'portfolio-review': '账户与持仓组合的整体检查',
  'morning-news': '盘前消息与异动线索梳理',
  'swing-weekly': '波段池与持仓纪律的周度复盘',
  'watch-daily': '观察仓每日批量刷新 + 触发者买入判断（默认每日自动）',
  'market-screen-full': '全市场海选 + 消息核验 + 深度 + 组合决策（四阶段串行）',
};
// 推理强度：default = 不向宿主下发 reasoningEffort，由模型自身默认决定（路由串不带 @）
const EFFORT_OPTIONS = [
  { value: 'default', label: 'default · 模型默认' },
  { value: 'low', label: 'low' },
  { value: 'medium', label: 'medium' },
  { value: 'high', label: 'high' },
  { value: 'max', label: 'max' },
];
const DEFAULT_PRESETS: ModelPresetDefinition[] = [
  { id: 'inherit', name: '继承宿主', description: '使用宿主模型与默认推理强度，不做额外覆盖。' },
  { id: 'budget', name: '经济快速', description: '优先控制调用成本，适合高频初筛与轻量任务。' },
  { id: 'balanced', name: '均衡', description: '兼顾分析质量、响应速度与调用成本。' },
  { id: 'quality', name: '高质量', description: '优先分析深度与结论可靠性，耗时和成本可能更高。' },
  { id: 'fast', name: '快速', description: '优先缩短响应时间，适合时效性较强的任务。' },
];

export function modelRouteFor(role: ModelRoleSetting, state: AppState): string {
  return state.modelRoleRoutes[role.code] ?? role.route ?? 'inherit';
}

export function modelPresetFor(template: ModelTemplateSetting, state: AppState): string {
  return state.modelTemplatePresets[template.id] ?? template.preset ?? 'inherit';
}

/**
 * 角色路由草稿的下一值：只改模型时保留原推理强度与备选链，只改推理强度时保留原模型。
 * previous 必须是「当前真正生效的草稿」——没有草稿时用服务器上的 role.route，不能默认 inherit，
 * 否则在已保存的自定义角色上单改推理强度会把模型打回 inherit，单改模型会丢掉 @强度 和 | 备选链。
 */
export function nextRoleRoute(previous: string, change: 'model' | 'effort', value: string): string {
  const base = (previous || 'inherit').trim();
  const first = base.split('|')[0];
  const at = first.lastIndexOf('@');
  let model = change === 'model' ? value : (first === 'inherit' ? 'inherit' : (at > 0 ? first.slice(0, at) : first));
  let effort = change === 'effort' ? value : (at > 0 ? first.slice(at + 1) : 'default');
  if (model === 'inherit') effort = 'default';
  const fallbackSuffix = model !== 'inherit' && base.includes('|') ? base.slice(base.indexOf('|')) : '';
  return model === 'inherit' ? 'inherit' : model + (effort === 'default' ? '' : '@' + effort) + fallbackSuffix;
}

/** 合法路由：provider/model（=default，不带 @）或 provider/model@effort；也接受备选链 */
export function isValidModelRoute(route: string): boolean {
  const value = route.trim();
  if (value === 'inherit') return true;
  if (!value || Array.from(value).some((character) => character.trim() === '')) return false;
  return value.split('|').every((item) => {
    const slash = item.indexOf('/');
    const at = item.indexOf('@');
    const hasEffort = at > 0;
    return slash > 0 && item.lastIndexOf('/') === slash
      && (!hasEffort || (at > slash + 1 && at < item.length - 1 && item.lastIndexOf('@') === at));
  });
}

export function modelSettingsDirtyCount(state: AppState): number {
  if (!state.modelSettings) return 0;
  const roles = state.modelSettings.roles.filter((role) => modelRouteFor(role, state).trim() !== (role.route || 'inherit')).length;
  const templates = state.modelSettings.templates.filter((template) => modelPresetFor(template, state) !== (template.preset || 'inherit')).length;
  const host = (state.modelHostDraft || 'inherit') !== serverHostValue(state.modelSettings) ? 1 : 0;
  const stockKbModel = modelStockKb(state) !== (state.modelSettings.stockKb?.model || '') ? 1 : 0;
  const stockKbAuto = modelStockKbAuto(state) !== (state.modelSettings.stockKb?.auto !== false) ? 1 : 0;
  const stockKbConcurrency = modelStockKbConcurrency(state) !== (state.modelSettings.stockKb?.concurrency || 3) ? 1 : 0;
  const daoModel = modelDaoModel(state) !== (state.modelSettings.dao?.model || 'inherit') ? 1 : 0;
  const daoEffort = modelDaoEffort(state) !== (state.modelSettings.dao?.effort || 'default') ? 1 : 0;
  const daoMaxTokens = modelDaoMaxTokens(state) !== (state.modelSettings.dao?.maxTokens || 2000) ? 1 : 0;
  const daoTimeout = modelDaoTimeout(state) !== (state.modelSettings.dao?.timeoutMs || 180000) ? 1 : 0;
  return roles + templates + host + stockKbModel + stockKbAuto + stockKbConcurrency
    + daoModel + daoEffort + daoMaxTokens + daoTimeout;
}

/** 知识库整理模型草稿：没改过就用服务器值 */
export function modelStockKb(state: AppState): string {
  const current = state.modelSettings?.stockKb?.model || '';
  const draft = (state.modelStockKbDraft || '').trim();
  return draft || current;
}

/** 「后台自动整理」开关：没改过就用服务器值（默认开） */
export function modelStockKbAuto(state: AppState): boolean {
  if (typeof state.modelStockKbAutoDraft === 'boolean') return state.modelStockKbAutoDraft;
  return state.modelSettings?.stockKb?.auto !== false;
}

/** 整理并发数：没改过就用服务器值（默认 3） */
export function modelStockKbConcurrency(state: AppState): number {
  const value = state.modelStockKbConcurrencyDraft;
  if (typeof value === 'number' && value >= 1) return value;
  const server = Number(state.modelSettings?.stockKb?.concurrency);
  return Number.isFinite(server) && server >= 1 ? server : 3;
}

/** 把路由串拆成 模型 / 推理强度（default = 不带 @） */
export function splitStockKbRoute(route: string): { model: string; effort: string } {
  const first = String(route || '').split('|')[0].trim();
  if (!first || first === 'inherit') return { model: 'inherit', effort: 'default' };
  const at = first.lastIndexOf('@');
  return { model: at > 0 ? first.slice(0, at) : first, effort: at > 0 ? first.slice(at + 1) : 'default' };
}

/** 服务器当前生效的宿主模型取值：'inherit'（跟随会话）或 provider/model（自定义覆盖） */
export function serverHostValue(settings: ModelSettingsResponse | null | undefined): string {
  const host = settings?.hostModel;
  return host && host.source === 'override' && host.label ? host.label : 'inherit';
}

function ordered<T>(items: T[], order: string[], key: (item: T) => string): T[] {
  return [...items].sort((a, b) => {
    const ai = order.indexOf(key(a));
    const bi = order.indexOf(key(b));
    return (ai < 0 ? order.length : ai) - (bi < 0 ? order.length : bi);
  });
}

/** 模型下拉选项：按 provider 分组（optgroup），清单外的当前自定义值单独成组 */
function modelOptionsHtml(options: ModelOption[], selected: string, inheritLabel: string): string {
  const items = options.filter((option) => option.value !== 'inherit');
  const groups = new Map<string, { value: string; label: string }[]>();
  for (const option of items) {
    const prefixed = option.label && option.label.includes(' / ') ? option.label.split(' / ') : null;
    const group = prefixed ? prefixed[0] : (option.provider || (option.value.includes('/') ? option.value.split('/')[0] : '其他'));
    const label = prefixed ? prefixed.slice(1).join(' / ') : option.label;
    const list = groups.get(group) || [];
    list.push({ value: option.value, label });
    groups.set(group, list);
  }
  if (selected && selected !== 'inherit' && !items.some((option) => option.value === selected)) {
    const list = groups.get('当前自定义') || [];
    list.push({ value: selected, label: '当前自定义 / ' + selected });
    groups.set('当前自定义', list);
  }
  let html = `<option value="inherit"${selected === 'inherit' ? ' selected' : ''}>${escapeHtml(inheritLabel)}</option>`;
  for (const [group, list] of groups) {
    html += `<optgroup label="${escapeHtml(group)}">`
      + list.map((item) => `<option value="${escapeHtml(item.value)}"${selected === item.value ? ' selected' : ''}>${escapeHtml(item.label)}</option>`).join('')
      + '</optgroup>';
  }
  return html;
}

/**
 * 三选一的配置卡：只渲染当前这一张，另两张用两个等尺寸 ghost 层做层次
 * （空壳卡片高度与激活卡差太多，会露出两条细边，看起来像 bug）。
 * 切换只做淡入 + 轻微上浮，不旋转/缩放整张卡——旋转大卡片会明显抖动。
 * 标题行不可点击，刻意不做成折叠手风琴。
 */
const MODEL_STACK_SIZE = 3;

function modelStackCard(
  card: string,
  head: { icon: string; title: string; sub: string; summary: string; badge: string; badgeTone: string },
  body: string,
  active: boolean,
  dirty = false,
): string {
  if (!active) return '';
  return `<section class="panel host-model-card model-stack-card is-active${dirty ? ' is-dirty' : ''}" data-card="${card}">
    <div class="model-card-head model-stack-head"><span class="model-role-icon">${icon(head.icon, 18)}</span>
      <span class="model-stack-title"><strong>${head.title}</strong><span class="mono">${head.sub}</span></span>
      <span class="model-stack-summary">${head.summary}</span>
      <span class="config-badge ${head.badgeTone}">${head.badge}</span></div>
    <div class="model-stack-body">${body}</div>
  </section>`;
}

/** 堆叠容器：两个等尺寸 ghost 层 + 当前这一张真卡 */
function modelStack(cards: string[], cycling: boolean): string {
  return `<div class="model-stack${cycling ? ' is-cycling' : ''}">
    <div class="model-stack-ghost ghost-2" aria-hidden="true"></div>
    <div class="model-stack-ghost ghost-1" aria-hidden="true"></div>
    ${cards.join('')}
  </div>`;
}

/** 宿主模型卡片：展示当前宿主模型 + 更改入口（一键任务与「继承宿主」角色都吃这个值） */
function hostModelCard(state: AppState, active: boolean): string {
  const settings = state.modelSettings!;
  const host = settings.hostModel;
  const session = settings.sessionModel;
  const draft = state.modelHostDraft || 'inherit';
  const dirty = draft !== serverHostValue(settings);
  const select = `<select id="host-model-select" class="host-model-select" data-host-model>${modelOptionsHtml(settings.modelOptions || [], draft, '跟随会话宿主（默认）')}</select>`;
  const badge = dirty ? '未保存' : host?.source === 'override' ? '自定义' : '跟随会话';
  const badgeTone = dirty ? 'dirty' : host?.source === 'override' ? 'custom' : '';
  const sessionLine = session && session.label !== (host?.label || '')
    ? `<p class="field-help">当前会话模型：<code>${escapeHtml(session.label)}</code>（仅作对照；选择「跟随会话宿主」时使用它）</p>`
    : '';
  const body = `<label class="model-route-label" for="host-model-select">更改宿主模型</label>${select}
    <p class="field-help">「继承宿主」的角色与一键任务都使用该模型；选择「跟随会话宿主」则始终跟随当前 DSH 会话的模型。</p>
    ${sessionLine}`;
  return modelStackCard('host', {
    icon: 'database',
    title: '宿主模型',
    sub: 'host model',
    summary: `当前宿主模型 <code>${escapeHtml(host?.label || '未识别')}</code>`,
    badge,
    badgeTone,
  }, body, active, dirty);
}

/** 推荐结论（尚未生成或接口没带该字段时返回 null） */
function recommendationsOf(state: AppState): RecommendationSet | null {
  return state.modelSettings?.recommendations?.data || null;
}

/** 把推荐路由渲染成「模型名 @强度」的短标签，避免在卡片里塞一长串 provider/model */
function recommendationRouteLabel(route: string, effort: string, state: AppState): string {
  const base = route === 'inherit'
    ? '继承宿主'
    : ((state.modelSettings?.modelOptions || []).find((option) => option.value === route)?.label || route);
  return effort && effort !== 'default' ? base + ' @' + effort : base;
}

/** 把推荐结果拼成「model@effort」便于与草稿首段比较 */
function recommendationRouteValue(route: string, effort: string): string {
  if (route === 'inherit') return 'inherit';
  return route + (effort && effort !== 'default' ? '@' + effort : '');
}

function roleRow(role: ModelRoleSetting, state: AppState): string {
  const route = modelRouteFor(role, state);
  const effective = role.route || 'inherit';
  const dirty = route.trim() !== effective;
  const firstRoute = route.split('|')[0].trim();
  const at = firstRoute.lastIndexOf('@');
  const selectedModel = firstRoute === 'inherit' ? 'inherit' : (at > 0 ? firstRoute.slice(0, at) : firstRoute);
  // 路由串不带 @ → default（未指定推理强度）；继承宿主时不出现推理强度控件
  const selectedEffort = firstRoute === 'inherit' ? 'default' : (at > 0 ? firstRoute.slice(at + 1) : 'default');
  const code = escapeHtml(role.code);
  const modelSelect = `<select id="route-${code}" class="model-route-input" data-field="model-route-model-${code}" data-role-model="${code}">${modelOptionsHtml(state.modelSettings?.modelOptions || [], selectedModel, '继承宿主模型（默认）')}</select>`;
  const effortControl = selectedModel === 'inherit'
    ? '<div class="model-route-label">推理强度</div><div class="model-route-static">继承宿主，无需指定</div>'
    : `<label class="model-route-label" for="route-effort-${code}">推理强度</label><select id="route-effort-${code}" class="model-effort-input" data-field="model-route-effort-${code}" data-role-effort="${code}">${EFFORT_OPTIONS.map((option) => `<option value="${escapeHtml(option.value)}" ${selectedEffort === option.value ? 'selected' : ''}>${escapeHtml(option.label)}</option>`).join('')}</select>`;
  const rec = recommendationsOf(state)?.roles?.[role.code];
  const recApplied = Boolean(rec && firstRoute === recommendationRouteValue(rec.route, rec.effort));
  const recLine = rec
    ? `<div class="model-role-rec"><span class="rec-tag">推荐</span><code>${escapeHtml(recommendationRouteLabel(rec.route, rec.effort, state))}</code><span class="rec-reason" title="${escapeHtml(rec.reason)}">${escapeHtml(rec.reason)}</span>${recApplied ? `<span class="rec-applied">${icon('check', 12)}已采用</span>` : `<button type="button" class="text-button" data-action="apply-role-rec" data-code="${code}"${state.modelSettingsSaving ? ' disabled' : ''}>${icon('check', 12)}采用推荐</button>`}</div>`
    : '';
  // 只有生效值里有表单看不出来的信息（备选链）才展示，普通行不再重复「当前生效」
  const chain = effective.split('|').slice(1).join(' | ').trim();
  const effectiveLine = chain
    ? `<div class="model-role-effective"><span>生效</span><code title="${escapeHtml(effective)}">${escapeHtml(effective)}</code></div>`
    : '';
  const badge = dirty ? '未保存' : route.trim() === 'inherit' ? '继承宿主' : '自定义';
  return `<article class="model-role-row${dirty ? ' is-dirty' : ''}" data-role-code="${code}">
    <div class="model-role-id"><span class="model-role-icon">${icon(ROLE_ICONS[role.code] || 'search', 18)}</span><h3>${escapeHtml(role.name)}</h3></div>
    <div class="model-role-field"><label class="model-route-label" for="route-${code}">角色模型</label>${modelSelect}</div>
    <div class="model-role-field model-role-effort">${effortControl}</div>
    <div class="model-role-status"><span class="config-badge ${dirty ? 'dirty' : route.trim() === 'inherit' ? '' : 'custom'}">${badge}</span>${dirty ? `<button type="button" class="text-button model-role-reset" data-action="reset-role-draft" data-code="${code}"${state.modelSettingsSaving ? ' disabled' : ''}>${icon('refresh', 12)}撤销</button>` : ''}</div>
    ${recLine}
    ${effectiveLine}
  </article>`;
}

function stockKbCard(state: AppState, active: boolean): string {
  const settings = state.modelSettings!;
  const info = settings.stockKb;
  const current = info?.model || '';
  const currentLabel = current === 'inherit' ? '继承宿主' : (current || '未设置');
  const draft = modelStockKb(state);
  const parts = splitStockKbRoute(draft);
  const auto = modelStockKbAuto(state);
  const concurrency = modelStockKbConcurrency(state);
  const dirty = draft !== current || auto !== (info?.auto !== false) || concurrency !== (info?.concurrency || 3);
  const modelSelect = `<select id="stockkb-model" class="model-route-input" data-role-model="stockKb" aria-label="知识库整理模型">${modelOptionsHtml(settings.modelOptions || [], parts.model, '继承宿主模型（默认）')}</select>`;
  const effortSelect = `<select id="stockkb-effort" class="model-effort-input" data-role-effort="stockKb" aria-label="知识库整理推理强度" ${parts.model === 'inherit' ? 'disabled' : ''}>${EFFORT_OPTIONS.map((option) => `<option value="${escapeHtml(option.value)}" ${parts.effort === option.value ? 'selected' : ''}>${escapeHtml(option.label)}</option>`).join('')}</select>`;
  const concurrencySelect = `<select id="stockkb-concurrency" class="model-route-input" data-stockkb-concurrency aria-label="知识库整理并发数">${[1, 2, 3, 4, 6].map((n) => `<option value="${n}" ${concurrency === n ? 'selected' : ''}>${n} 只同时整理</option>`).join('')}</select>`;
  const body = `<div class="model-route-row">
      <div class="model-route-field"><label class="model-route-label" for="stockkb-model">模型</label>${modelSelect}</div>
      <div class="model-route-field"><label class="model-route-label" for="stockkb-effort">推理强度</label>${effortSelect}</div>
      <div class="model-route-field"><label class="model-route-label" for="stockkb-concurrency">并发数</label>${concurrencySelect}</div>
    </div>
    <label class="field-check"><input type="checkbox" data-stockkb-auto ${auto ? 'checked' : ''} /> 后台自动整理（启动后自动把未整理的股票排队整理，无需逐只点开）</label>
    <p class="field-help">${escapeHtml(info?.description || '把个股的历史分析节选整理成可读知识库时使用的模型')}；每只股票只在有新分析时整理一次，建议用便宜的 flash 低思考档。</p>`;
  return modelStackCard('stockkb', {
    icon: 'book',
    title: '知识库整理',
    sub: 'stock kb curation',
    summary: `当前整理模型 <code>${escapeHtml(currentLabel)}</code> · 并发 ${concurrency} · 自动整理${auto ? '开' : '关'}`,
    badge: dirty ? '未保存' : '已生效',
    badgeTone: dirty ? 'dirty' : 'custom',
  }, body, active, dirty);
}

/** 悟道模型草稿：没改过就用服务器值 */
export function modelDaoModel(state: AppState): string {
  const draft = (state.modelDaoModelDraft || '').trim();
  return draft || (state.modelSettings?.dao?.model || 'inherit');
}

/** 悟道思考程度草稿 */
export function modelDaoEffort(state: AppState): string {
  return state.modelDaoEffortDraft || (state.modelSettings?.dao?.effort || 'default');
}

/** 悟道输出上限草稿 */
export function modelDaoMaxTokens(state: AppState): number {
  if (state.modelDaoMaxTokensDraft !== null) return state.modelDaoMaxTokensDraft;
  return state.modelSettings?.dao?.maxTokens || 2000;
}

/** 悟道超时草稿（毫秒） */
export function modelDaoTimeout(state: AppState): number {
  if (state.modelDaoTimeoutDraft !== null) return state.modelDaoTimeoutDraft;
  return state.modelSettings?.dao?.timeoutMs || 180000;
}

function daoCard(state: AppState, active: boolean): string {
  const settings = state.modelSettings!;
  const info = settings.dao;
  const currentModel = info?.model || 'inherit';
  const model = modelDaoModel(state);
  const effort = modelDaoEffort(state);
  const maxTokens = modelDaoMaxTokens(state);
  const timeout = modelDaoTimeout(state);
  const dirty = model !== currentModel
    || effort !== (info?.effort || 'default')
    || maxTokens !== (info?.maxTokens || 2000)
    || timeout !== (info?.timeoutMs || 180000);
  const effortOptions = info?.effortOptions || [
    { value: 'default', label: '跟随模型默认（不下发）' },
    { value: 'off', label: '关闭思考（最快）' },
    { value: 'low', label: '低' },
    { value: 'medium', label: '中' },
    { value: 'high', label: '高' },
    { value: 'max', label: '极高' },
  ];
  const modelSelect = `<select id="dao-model" class="model-route-input" data-dao-model aria-label="悟道对话模型">${modelOptionsHtml(settings.modelOptions || [], model, '继承宿主模型（默认）')}</select>`;
  const effortSelect = `<select id="dao-effort" class="model-effort-input" data-dao-effort aria-label="悟道思考程度">${effortOptions.map((option) => `<option value="${escapeHtml(option.value)}" ${effort === option.value ? 'selected' : ''}>${escapeHtml(option.label)}</option>`).join('')}</select>`;
  const sourceLabel = info?.promptSource === 'override'
    ? '工作区自定义副本'
    : info?.promptSource === 'bundled' ? '插件内置' : '内置兜底（未找到文件）';
  const resetButton = info?.promptSource === 'override'
    ? `<button type="button" class="text-button" data-action="dao-reset-prompt">${icon('refresh', 12)}恢复默认提示词</button>`
    : '';
  const fallbackNote = info?.fallbackActive
    ? `<p class="field-help">${icon('alert', 12)} 快档参数被宿主拒绝过一次，当前已退回继承宿主；改完这里会重新尝试。</p>`
    : '';
  const body = `<div class="model-route-row">
      <div class="model-route-field"><label class="model-route-label" for="dao-model">模型</label>${modelSelect}</div>
      <div class="model-route-field"><label class="model-route-label" for="dao-effort">思考程度</label>${effortSelect}</div>
      <div class="model-route-field"><label class="model-route-label" for="dao-max-tokens">输出上限</label><input id="dao-max-tokens" class="model-route-input" type="number" min="200" max="32000" step="100" data-dao-max-tokens value="${maxTokens}" aria-label="悟道输出上限 token" /></div>
      <div class="model-route-field"><label class="model-route-label" for="dao-timeout">超时（秒）</label><input id="dao-timeout" class="model-route-input" type="number" min="15" max="900" step="5" data-dao-timeout value="${Math.round(timeout / 1000)}" aria-label="悟道对话超时秒数" /></div>
    </div>
    ${fallbackNote}
    <p class="field-help">${escapeHtml(info?.description || '悟道对话与条目沉淀使用的模型')}。思考程度选「关闭/低」回答最快；选「跟随模型默认」则完全由模型决定。</p>
    <div class="effective-config"><span>固定提示词</span><code title="${escapeHtml(info?.promptPath || '')}">${escapeHtml(info?.promptPath || '未找到')}</code>${resetButton}</div>
    <p class="field-help">${escapeHtml(sourceLabel)}。在工作区 <code>.dsh-invest/dao-coach.md</code> 放一份同名文件即可覆盖它，改完刷新页面生效。</p>`;
  return modelStackCard('dao', {
    icon: 'sparkles',
    title: '悟道对话',
    sub: 'dao chat &amp; distill',
    summary: `当前对话模型 <code>${escapeHtml(currentModel === 'inherit' ? '继承宿主' : currentModel)}</code> · 思考程度 <code>${escapeHtml(info?.effort || 'default')}</code>`,
    badge: dirty ? '未保存' : '已生效',
    badgeTone: dirty ? 'dirty' : 'custom',
  }, body, active, dirty);
}

function templateCard(template: ModelTemplateSetting, presets: ModelPresetDefinition[], state: AppState): string {
  const selected = modelPresetFor(template, state);
  const effective = template.preset || 'inherit';
  const dirty = selected !== effective;
  const definition = presets.find((preset) => preset.id === selected);
  const inheritHost = state.modelSettings?.hostModel?.label;
  const effectiveDisplay = effective.trim() === 'inherit' && inheritHost ? 'inherit → ' + inheritHost : effective;
  const rec = recommendationsOf(state)?.templates?.[template.id];
  const applied = Boolean(rec && selected === rec.preset);
  const recBlock = rec
    ? '<div class="rec-hint"><div class="rec-hint-head"><span class="rec-tag">推荐</span><code>'
      + escapeHtml(presets.find((preset) => preset.id === rec.preset)?.name || rec.preset) + '</code>'
      + (applied
        ? `<span class="rec-applied">${icon('check', 12)}已采用</span>`
        : `<button type="button" class="text-button" data-action="apply-template-rec" data-template="${escapeHtml(template.id)}"${state.modelSettingsSaving ? ' disabled' : ''}>${icon('check', 12)}采用推荐</button>`)
      + '</div>'
      + '<p class="rec-reason">' + escapeHtml(rec.reason) + '</p></div>'
    : '';
  const actions = dirty
    ? `<span class="model-template-actions"><span class="config-badge dirty">未保存</span><button type="button" class="text-button" data-action="reset-template-draft" data-id="${escapeHtml(template.id)}"${state.modelSettingsSaving ? ' disabled' : ''}>${icon('refresh', 12)}撤销</button></span>`
    : '';
  return `<article class="model-template-card${dirty ? ' is-dirty' : ''}">
    <div class="model-template-title"><div><h3>${escapeHtml(template.name)}</h3><span class="mono">${escapeHtml(template.id)}</span></div>${actions}</div>
    <p>${escapeHtml(TEMPLATE_USE[template.id] || '按模板预设执行投研任务')}</p>
    <label class="select-field" for="preset-${escapeHtml(template.id)}"><span>预设档</span><select id="preset-${escapeHtml(template.id)}" data-field="model-preset-${escapeHtml(template.id)}" data-template-preset="${escapeHtml(template.id)}">
      ${presets.map((preset) => `<option value="${escapeHtml(preset.id)}" ${selected === preset.id ? 'selected' : ''}>${escapeHtml(preset.name)} · ${escapeHtml(preset.id)}</option>`).join('')}
    </select></label>
    <p class="preset-description">${escapeHtml(definition?.description || '使用该预设档执行当前模板。')}</p>
    ${recBlock}
    <div class="effective-config"><span>当前生效</span><code title="${escapeHtml(effectiveDisplay)}">${escapeHtml(effectiveDisplay)}</code></div>
  </article>`;
}

/**
 * 推荐总览面板：说明这批推荐是基于哪一版模型清单生成的、来源是模型还是规则，
 * 以及清单变了之后为什么建议重算——用户看一眼就知道这条建议可不可信。
 */
function recommendationsPanel(state: AppState): string {
  const payload = state.modelSettings?.recommendations;
  if (!payload) return '';
  const busy = state.modelRecommendationsLoading;
  const generated = payload.generatedAt ? new Date(payload.generatedAt) : null;
  const when = generated && !Number.isNaN(generated.getTime())
    ? generated.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    : '';
  const available = Math.max(0, (state.modelSettings?.modelOptions || []).length - 1);
  const statusText = busy
    ? '正在按当前可用模型清单生成推荐…（会调用一次模型，通常十几秒到一分钟）'
    : payload.status === 'missing'
      ? '还没有生成过推荐，点下方按钮按当前可用模型清单生成。'
      : payload.status === 'stale'
        ? '可用模型清单有变化，这份推荐是按旧清单算的；建议重新生成。'
        : payload.source === 'fallback'
          ? '模型生成失败，当前是规则推断结果，仅供参考。'
          : `基于当前 ${available} 个可用模型生成${when ? '（' + when + '）' : ''}。`;
  const tone = payload.status === 'stale' ? 'stale' : payload.source === 'fallback' ? 'fallback' : 'ok';
  const badge = tone === 'ok' ? '已生成' : tone === 'stale' ? '待更新' : '规则推断';
  const issues = (payload.issues || []).length
    ? '<p class="rec-reason">校验修正：' + escapeHtml((payload.issues || []).slice(0, 3).join('；')) + '</p>'
    : '';
  const message = busy
    ? '<p class="rec-status is-busy"><span class="spinner"></span>' + escapeHtml(statusText) + '</p>'
    : `<p class="rec-status">${escapeHtml(statusText)}</p>`;
  return `<section class="panel rec-panel ${tone}">
    <div class="model-card-head"><span class="model-role-icon">${icon('sparkles', 18)}</span>
      <div><h3>模型推荐</h3><span class="mono">recommended per role &amp; template</span></div>
      <span class="config-badge ${tone === 'ok' ? '' : 'dirty'}">${badge}</span></div>
    ${message}${issues}
    <p class="field-help">推荐只给建议：点「采用推荐」填进草稿，再点保存设置才真正生效；推荐本身不会改动任何现有配置。</p>
    <div class="rec-panel-actions"><button type="button" class="button button-secondary" data-action="regen-recommendations" ${busy ? 'disabled' : ''}>${icon('refresh', 14)}${busy ? '生成中…' : '重新生成推荐'}</button></div>
  </section>`;
}

/** 当前展开第几张卡（0 起）；越界自动回绕，保证「下一个」永远循环 */
function stackIndex(state: AppState): number {
  const raw = Number(state.modelStackIndex);
  const base = Number.isFinite(raw) ? Math.trunc(raw) : 0;
  return ((base % MODEL_STACK_SIZE) + MODEL_STACK_SIZE) % MODEL_STACK_SIZE;
}

/** 堆叠卡顶部的切换条：可点击的分段标签 + 序号 + 「下一个」（循环） */
function modelStackBar(state: AppState): string {
  const index = stackIndex(state);
  const names = ['宿主模型', '知识库整理', '悟道对话']
    .map((name, i) => `<button type="button" class="model-stack-name${i === index ? ' is-active' : ''}" data-action="model-stack-go" data-index="${i}"${i === index ? ' aria-current="true"' : ''}>${name}</button>`)
    .join('');
  return `<div class="model-stack-bar"><div class="model-stack-names" role="group" aria-label="切换配置卡">${names}</div><span class="model-stack-count">${index + 1} / ${MODEL_STACK_SIZE}</span><button type="button" class="button button-secondary model-stack-next" data-action="model-stack-next">${icon('arrow', 14)}下一个</button></div>`;
}

export function renderModelSettings(state: AppState): string {
  const dirty = modelSettingsDirtyCount(state);
  const header = pageHeader('模型与数据源', '为不同分析师角色与任务模板配置模型路由，并试跑外部数据源；模型修改仅在点击保存后提交。');
  if (state.modelSettingsLoading && !state.modelSettings) return header + skeletonPage();
  if (!state.modelSettings) return header + errorState('模型设置读取失败', state.modelSettingsError || '模型设置接口尚未就绪，请稍后重试。');

  const settings = state.modelSettings;
  const roles = ordered(settings.roles || [], ROLE_ORDER, (role) => role.code);
  const templates = ordered(settings.templates || [], TEMPLATE_ORDER, (template) => template.id);
  const customPresets = new Map((settings.presets || []).map((preset) => [preset.id, preset]));
  const presets = DEFAULT_PRESETS.map((preset) => customPresets.get(preset.id) || preset);
  const missingRoles = ROLE_ORDER.filter((role) => !roles.some((item) => item.code === role || item.name === role));
  const missingTemplates = TEMPLATE_ORDER.filter((id) => !templates.some((item) => item.id === id));
  const incomplete = missingRoles.length || missingTemplates.length
    ? `<div class="inline-warning">${icon('alert', 15)}后端配置尚不完整：${missingRoles.length ? `缺少角色 ${escapeHtml(missingRoles.join('、'))}` : ''}${missingRoles.length && missingTemplates.length ? '；' : ''}${missingTemplates.length ? `缺少模板 ${escapeHtml(missingTemplates.join('、'))}` : ''}。</div>` : '';
  const recommendations = recommendationsPanel(state);
  const saving = state.modelSettingsSaving;
  const saveBar = dirty > 0 || saving
    ? `<div class="settings-save-bar">
        <span class="settings-save-count">${saving ? '正在保存修改…' : `已修改 ${dirty} 项，尚未保存`}</span>
        <button type="button" class="text-button settings-discard" data-action="discard-model-drafts" ${saving ? 'disabled' : ''}>${icon('refresh', 13)}撤销全部</button>
        <button type="button" class="button button-primary" data-action="save-model-settings" ${saving || !dirty ? 'disabled' : ''}>${saving ? '<span class="spinner"></span>正在保存' : `${icon('check', 15)}保存设置${dirty ? `（${dirty}）` : ''}`}</button>
      </div>`
    : '';
  return `<div class="model-settings-page">
    ${header}
    ${state.modelSettingsError ? `<div class="inline-warning">${icon('alert', 15)}刷新失败，当前显示上次读取的配置：${escapeHtml(state.modelSettingsError)}</div>` : ''}
    ${incomplete}
    <details class="panel settings-help" data-field="model-help">
      <summary class="settings-help-head"><span class="settings-help-icon">${icon('database', 16)}</span><span class="settings-help-title">配置规则说明</span><span class="settings-help-meta">路由与预设分离管理</span><i class="settings-fold-caret" aria-hidden="true"></i></summary>
      <div class="settings-help-body"><strong>路由与预设分离管理</strong><p>宿主模型决定「继承宿主」与一键任务的默认执行模型；角色路由直接选择已注册模型与推理强度；推理强度默认 <code>default</code>（不下发，由模型自身决定）。模板预设提供继承宿主、经济快速、均衡、高质量、快速五档。</p></div>
    </details>
    <div class="model-overview-grid${recommendations ? '' : ' is-single'}">
      <div class="model-overview-main">
        ${modelStackBar(state)}
        ${modelStack([
          hostModelCard(state, stackIndex(state) === 0),
          stockKbCard(state, stackIndex(state) === 1),
          daoCard(state, stackIndex(state) === 2),
        ], state.modelStackCycling)}
      </div>
      ${recommendations ? `<div class="model-overview-side">${recommendations}</div>` : ''}
    </div>
    <section class="settings-section">${sectionHeading('分析师角色', '5 个角色默认继承宿主；推理强度默认 default，由模型自身决定')}
      <div class="role-matrix panel">${roles.map((role) => roleRow(role, state)).join('')}</div>
    </section>
    <details class="panel settings-fold" data-field="model-templates">
      <summary class="settings-fold-head"><span class="settings-fold-title">任务模板</span><span class="settings-fold-meta">${templates.length} 个标准模板使用独立预设档</span><i class="settings-fold-caret" aria-hidden="true"></i></summary>
      <div class="settings-fold-body"><div class="model-template-grid">${templates.map((template) => templateCard(template, presets, state)).join('')}</div></div>
    </details>
    ${renderMxSources(state)}
    ${saveBar}
  </div>`;
}
