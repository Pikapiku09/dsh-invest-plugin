import { errorState, pageHeader, sectionHeading, skeletonPage } from './components';
import { escapeHtml } from './format';
import { icon } from './icons';
import { renderMxSources } from './mx-sources';
import type { AppState } from './state';
import type { ModelPresetDefinition, ModelRoleSetting, ModelSettingsResponse, ModelTemplateSetting, RecommendationSet } from './types';

const ROLE_ORDER = ['选股', '消息', '深度', '总判断', '波段'];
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
  const options = [
    { value: 'inherit', label: '跟随会话宿主（默认）' },
    ...(settings.modelOptions || []).filter((option) => option.value !== 'inherit'),
  ];
  if (draft !== 'inherit' && !options.some((option) => option.value === draft)) {
    options.push({ value: draft, label: '当前自定义 / ' + draft });
  }
  const select = '<select id="host-model-select" class="host-model-select" data-host-model>'
    + options.map((option) => '<option value="' + escapeHtml(option.value) + '" ' + (draft === option.value ? 'selected' : '') + '>' + escapeHtml(option.label) + '</option>').join('')
    + '</select>';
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

/** 角色卡里的推荐条：只给建议，真正写入要用户点「采用推荐」 */
function roleRecommendation(role: ModelRoleSetting, state: AppState): string {
  const rec = recommendationsOf(state)?.roles?.[role.code];
  if (!rec) return '';
  return '<div class="rec-hint">'
    + '<div class="rec-hint-head"><span class="rec-tag">推荐</span><code>' + escapeHtml(recommendationRouteLabel(rec.route, rec.effort, state)) + '</code></div>'
    + '<p class="rec-reason">' + escapeHtml(rec.reason) + '</p>'
    + '<button class="text-button" data-action="apply-role-rec" data-code="' + escapeHtml(role.code) + '">' + icon('check', 12) + '采用推荐</button>'
    + '</div>';
}

function roleCard(role: ModelRoleSetting, state: AppState): string {
  const route = modelRouteFor(role, state);
  const effective = role.route || 'inherit';
  const dirty = route.trim() !== effective;
  const firstRoute = route.split('|')[0].trim();
  const at = firstRoute.lastIndexOf('@');
  const selectedModel = firstRoute === 'inherit' ? 'inherit' : (at > 0 ? firstRoute.slice(0, at) : firstRoute);
  // 路由串不带 @ → default（未指定推理强度）；继承宿主时 effort 下拉禁用、显示 default
  const selectedEffort = firstRoute === 'inherit' ? 'default' : (at > 0 ? firstRoute.slice(at + 1) : 'default');
  const options = [...(state.modelSettings?.modelOptions || [])];
  if (selectedModel !== 'inherit' && !options.some((option) => option.value === selectedModel)) {
    options.push({ value: selectedModel, label: '当前自定义 / ' + selectedModel });
  }
  if (!options.some((option) => option.value === 'inherit')) options.unshift({ value: 'inherit', label: '继承宿主模型（默认）' });
  const modelSelect = '<select id="route-' + escapeHtml(role.code) + '" class="model-route-input" data-field="model-route-model-' + escapeHtml(role.code) + '" data-role-model="' + escapeHtml(role.code) + '">'
    + options.map((option) => '<option value="' + escapeHtml(option.value) + '" ' + (selectedModel === option.value ? 'selected' : '') + '>' + escapeHtml(option.label) + '</option>').join('') + '</select>';
  const effortSelect = '<select class="model-effort-input" data-field="model-route-effort-' + escapeHtml(role.code) + '" data-role-effort="' + escapeHtml(role.code) + '" ' + (selectedModel === 'inherit' ? 'disabled' : '') + '>'
    + EFFORT_OPTIONS.map((option) => '<option value="' + option.value + '" ' + (selectedEffort === option.value ? 'selected' : '') + '>' + escapeHtml(option.label) + '</option>').join('') + '</select>';
  const inheritHost = state.modelSettings?.hostModel?.label;
  const effectiveDisplay = effective.trim() === 'inherit' && inheritHost ? 'inherit → ' + inheritHost : effective;
  return '<article class="model-role-card ' + (dirty ? 'is-dirty' : '') + '">'
    + '<div class="model-card-head"><span class="model-role-icon">' + icon(role.name === '深度' ? 'layers' : role.name === '消息' ? 'file' : role.name === '波段' ? 'chart' : role.name === '总判断' ? 'sparkles' : 'search', 18) + '</span>'
    + '<div><h3>' + escapeHtml(role.name) + '</h3><span class="mono">' + escapeHtml(role.code) + '</span></div>'
    + '<span class="config-badge ' + (dirty ? 'dirty' : route.trim() === 'inherit' ? '' : 'custom') + '">' + (dirty ? '未保存' : route.trim() === 'inherit' ? '继承宿主' : '自定义') + '</span></div>'
    + '<label class="model-route-label" for="route-' + escapeHtml(role.code) + '">角色模型</label>' + modelSelect
    + '<label class="model-route-label">推理强度</label>' + effortSelect
    + '<p class="field-help">默认 <code>default</code>：不下发推理强度，由模型自身决定；需要强制档位时再选 low/medium/high/max。备选链仍沿用现有配置。</p>'
    + roleRecommendation(role, state)
    + '<div class="effective-config"><span>当前生效</span><code title="' + escapeHtml(effectiveDisplay) + '">' + escapeHtml(effectiveDisplay) + '</code></div></article>';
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
  const options = [...(settings.modelOptions || [])].filter((option) => option.value !== 'inherit');
  if (parts.model !== 'inherit' && !options.some((option) => option.value === parts.model)) {
    options.push({ value: parts.model, label: '当前自定义 / ' + parts.model });
  }
  options.unshift({ value: 'inherit', label: '继承宿主模型（默认）' });
  const modelSelect = `<select class="model-route-input" data-role-model="stockKb" aria-label="知识库整理模型">${options.map((option) => `<option value="${escapeHtml(option.value)}" ${parts.model === option.value ? 'selected' : ''}>${escapeHtml(option.label)}</option>`).join('')}</select>`;
  const effortSelect = `<select class="model-effort-input" data-role-effort="stockKb" aria-label="知识库整理推理强度" ${parts.model === 'inherit' ? 'disabled' : ''}>${EFFORT_OPTIONS.map((option) => `<option value="${escapeHtml(option.value)}" ${parts.effort === option.value ? 'selected' : ''}>${escapeHtml(option.label)}</option>`).join('')}</select>`;
  const body = `<div class="model-route-row">
      <label class="model-route-label" for="stockkb-model">模型${modelSelect}</label>
      <label class="model-route-label" for="stockkb-effort">推理强度${effortSelect}</label>
      <label class="model-route-label" for="stockkb-concurrency">并发数<select id="stockkb-concurrency" class="model-route-input" data-stockkb-concurrency aria-label="知识库整理并发数">${[1, 2, 3, 4, 6].map((n) => `<option value="${n}" ${concurrency === n ? 'selected' : ''}>${n} 只同时整理</option>`).join('')}</select></label>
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
  const options = [...(settings.modelOptions || [])].filter((option) => option.value !== 'inherit');
  if (model !== 'inherit' && !options.some((option) => option.value === model)) {
    options.push({ value: model, label: '当前自定义 / ' + model });
  }
  options.unshift({ value: 'inherit', label: '继承宿主模型（默认）' });
  const effortOptions = info?.effortOptions || [
    { value: 'default', label: '跟随模型默认（不下发）' },
    { value: 'off', label: '关闭思考（最快）' },
    { value: 'low', label: '低' },
    { value: 'medium', label: '中' },
    { value: 'high', label: '高' },
    { value: 'max', label: '极高' },
  ];
  const modelSelect = `<select id="dao-model" class="model-route-input" data-dao-model aria-label="悟道对话模型">${options.map((option) => `<option value="${escapeHtml(option.value)}" ${model === option.value ? 'selected' : ''}>${escapeHtml(option.label)}</option>`).join('')}</select>`;
  const effortSelect = `<select id="dao-effort" class="model-effort-input" data-dao-effort aria-label="悟道思考程度">${effortOptions.map((option) => `<option value="${escapeHtml(option.value)}" ${effort === option.value ? 'selected' : ''}>${escapeHtml(option.label)}</option>`).join('')}</select>`;
  const sourceLabel = info?.promptSource === 'override'
    ? '工作区自定义副本'
    : info?.promptSource === 'bundled' ? '插件内置' : '内置兜底（未找到文件）';
  const resetButton = info?.promptSource === 'override'
    ? `<button class="text-button" data-action="dao-reset-prompt">${icon('refresh', 12)}恢复默认提示词</button>`
    : '';
  const fallbackNote = info?.fallbackActive
    ? `<p class="field-help">${icon('alert', 12)} 快档参数被宿主拒绝过一次，当前已退回继承宿主；改完这里会重新尝试。</p>`
    : '';
  const body = `<div class="model-route-row">
      <label class="model-route-label" for="dao-model">模型${modelSelect}</label>
      <label class="model-route-label" for="dao-effort">思考程度${effortSelect}</label>
      <label class="model-route-label" for="dao-max-tokens">输出上限<input id="dao-max-tokens" class="model-route-input" type="number" min="200" max="32000" step="100" data-dao-max-tokens value="${maxTokens}" aria-label="悟道输出上限 token" /></label>
      <label class="model-route-label" for="dao-timeout">超时（秒）<input id="dao-timeout" class="model-route-input" type="number" min="15" max="600" step="5" data-dao-timeout value="${Math.round(timeout / 1000)}" aria-label="悟道对话超时秒数" /></label>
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
  const definition = presets.find((preset) => preset.id === selected);
  const inheritHost = state.modelSettings?.hostModel?.label;
  const effectiveDisplay = effective.trim() === 'inherit' && inheritHost ? 'inherit → ' + inheritHost : effective;
  const rec = recommendationsOf(state)?.templates?.[template.id];
  const recBlock = rec
    ? '<div class="rec-hint"><div class="rec-hint-head"><span class="rec-tag">推荐</span><code>'
      + escapeHtml(presets.find((preset) => preset.id === rec.preset)?.name || rec.preset) + '</code></div>'
      + '<p class="rec-reason">' + escapeHtml(rec.reason) + '</p>'
      + '<button class="text-button" data-action="apply-template-rec" data-template="' + escapeHtml(template.id) + '">' + icon('check', 12) + '采用推荐</button></div>'
    : '';
  return `<article class="model-template-card ${selected !== effective ? 'is-dirty' : ''}">
    <div class="model-template-title"><div><h3>${escapeHtml(template.name)}</h3><span class="mono">${escapeHtml(template.id)}</span></div>${selected !== effective ? '<span class="config-badge dirty">未保存</span>' : ''}</div>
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
      ? '还没有生成过推荐，点下面的「重新生成推荐」即可按当前可用模型清单生成。'
      : payload.status === 'stale'
        ? '可用模型清单有变化，下面的推荐可能已经过时，建议点「重新生成推荐」。'
        : payload.source === 'fallback'
          ? '模型生成失败，下面是按模型名与角色职责推断的规则结论，仅供参考。'
          : `基于当前 ${available} 个可用模型生成${when ? '（' + when + '）' : ''}。`;
  const tone = payload.status === 'stale' ? 'stale' : payload.source === 'fallback' ? 'fallback' : 'ok';
  const badge = tone === 'ok' ? '已生成' : tone === 'stale' ? '待更新' : '规则推断';
  const hint = payload.hint ? '<p class="rec-reason">' + escapeHtml(payload.hint) + '</p>' : '';
  const issues = (payload.issues || []).length
    ? '<p class="rec-reason">校验修正：' + escapeHtml((payload.issues || []).slice(0, 3).join('；')) + '</p>'
    : '';
  return `<section class="panel rec-panel ${tone}">
    <div class="model-card-head"><span class="model-role-icon">${icon('sparkles', 18)}</span>
      <div><h3>模型推荐</h3><span class="mono">recommended per role &amp; template</span></div>
      <span class="config-badge ${tone === 'ok' ? '' : 'dirty'}">${badge}</span></div>
    <p class="host-model-current">${escapeHtml(statusText)}</p>${hint}${issues}
    <p class="field-help">推荐只给建议：点「采用推荐」填进上面的草稿，再点「保存设置」才真正生效；推荐本身不会改动任何现有配置。</p>
    <div class="rec-panel-actions"><button class="text-button" data-action="regen-recommendations" ${busy ? 'disabled' : ''}>${icon('refresh', 12)}${busy ? '生成中…' : '重新生成推荐'}</button></div>
  </section>`;
}

/** 当前展开第几张卡（0 起）；越界自动回绕，保证「下一个」永远循环 */
function stackIndex(state: AppState): number {
  const raw = Number(state.modelStackIndex);
  const base = Number.isFinite(raw) ? Math.trunc(raw) : 0;
  return ((base % MODEL_STACK_SIZE) + MODEL_STACK_SIZE) % MODEL_STACK_SIZE;
}

/** 堆叠卡顶部的切换条：序号 + 三张卡的名称指示 + 「下一个」（循环） */
function modelStackBar(state: AppState): string {
  const index = stackIndex(state);
  const names = ['宿主模型', '知识库整理', '悟道对话']
    .map((name, i) => `<span class="model-stack-name${i === index ? ' is-active' : ''}">${name}</span>`)
    .join('');
  return `<div class="model-stack-bar"><span class="model-stack-count">${index + 1} / ${MODEL_STACK_SIZE}</span><span class="model-stack-names">${names}</span><button class="button button-secondary" data-action="model-stack-next">${icon('refresh', 14)}下一个</button></div>`;
}

export function renderModelSettings(state: AppState): string {
  const dirty = modelSettingsDirtyCount(state);
  const saveAction = `<button class="button button-primary" data-action="save-model-settings" ${!state.modelSettings || state.modelSettingsSaving || !dirty ? 'disabled' : ''}>${state.modelSettingsSaving ? '<span class="spinner"></span>正在保存' : `${icon('check', 15)}保存设置${dirty ? `（${dirty}）` : ''}`}</button>`;
  const header = pageHeader('模型与数据源', '为不同分析师角色与任务模板配置模型路由，并试跑外部数据源；模型修改仅在点击保存后提交。', saveAction);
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
  return header
    + (state.modelSettingsError ? `<div class="inline-warning">${icon('alert', 15)}刷新失败，当前显示上次读取的配置：${escapeHtml(state.modelSettingsError)}</div>` : '')
    + incomplete
    + modelStackBar(state)
    + modelStack([
      hostModelCard(state, stackIndex(state) === 0),
      stockKbCard(state, stackIndex(state) === 1),
      daoCard(state, stackIndex(state) === 2),
    ], state.modelStackCycling)
    + `<section class="settings-guide"><span>${icon('database', 19)}</span><div><strong>路由与预设分离管理</strong><p>宿主模型决定「继承宿主」与一键任务的默认执行模型；角色路由直接选择已注册模型与推理强度；推理强度默认 <code>default</code>（不下发，由模型自身决定）。模板预设提供继承宿主、经济快速、均衡、高质量、快速五档。</p></div></section>
     ${recommendationsPanel(state)}
     <section class="settings-section">${sectionHeading('分析师角色', '5 个角色均可独立设置，默认继承宿主；推理强度默认 default')}
       <div class="model-role-grid">${roles.map((role) => roleCard(role, state)).join('')}</div></section>
     <details class="panel settings-fold" data-field="model-templates">
        <summary class="settings-fold-head"><span class="settings-fold-title">任务模板</span><span class="settings-fold-meta">${templates.length} 个标准模板使用独立预设档</span><i class="settings-fold-caret" aria-hidden="true"></i></summary>
        <div class="settings-fold-body"><div class="model-template-grid">${templates.map((template) => templateCard(template, presets, state)).join('')}</div></div>
      </details>
     ${renderMxSources(state)}
      <div class="settings-save-bar"><span>${dirty ? `有 ${dirty} 项修改尚未保存` : '所有修改均已保存'}。</span><button class="button button-primary" data-action="save-model-settings" ${state.modelSettingsSaving || !dirty ? 'disabled' : ''}>${state.modelSettingsSaving ? '<span class="spinner"></span>正在保存' : `${icon('check', 15)}保存设置`}</button></div>`;
}
