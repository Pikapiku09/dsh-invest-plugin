// 新手引导：按当前页面生成单页蒙层分步引导，步骤文案与使用说明同源（功能名称 + 简要说明）。
// 点击右上角「使用说明」→ 本页引导 → 结束后展示本页说明文本；说明弹窗内可重播本页引导。
import { escapeHtml } from './format';
import { icon } from './icons';
import { HANDBOOK_PAGES, handbookIndexForView } from './handbook';

export const ONBOARDING_DONE_KEY = 'dsh-invest.onboarding.v1';

export interface OnboardingStep {
  title: string;
  body: string;
  /** 高亮目标选择器，按顺序取第一个当前可见的元素；最后以 #view 兜底 */
  targets: string[];
}

const VIEW_TARGETS: Record<string, Record<string, string[]>> = {
  overview: {
    '盘中盯盘': ['.live-panel'],
    '上次分析': ['.last-analysis', '.overview-rail'],
    '最近运行': ['.overview-runs'],
  },
  archive: {
    '标的索引': ['.archive-browser'],
    '结论链时间线': ['.timeline-panel'],
    '监控规则': ['.archive-monitor', '.archive-workspace'],
    '基本面评级': ['.archive-fund-slot', '.archive-workspace'],
  },
  wechat: {
    '期次与状态': ['.wc-toolbar'],
    '主预测图': ['.wc-feature', '.wc-main'],
    '策略与复盘': ['.wc-main'],
    '原文回看': ['.wc-originals', '.wc-main'],
    '总结模型': ['.wc-model-footer'],
  },
  backtest: {
    '跟踪复盘': ['#quality-panel-tracking', '#quality-tab-tracking', '.quality-tabs'],
    '命中统计': ['#quality-panel-stats', '#quality-tab-stats', '.quality-tabs'],
  },
  runs: {
    '运行检索': ['.runs-standalone .runs-panel', '.runs-embed .runs-panel', '.runs-panel', '.filter-panel'],
    '报告追问': ['.runs-panel .table-action', '.runs-panel', '.filter-panel'],
  },
  'strategy-health': {
    '数据来源': ['.quant-page .page-header', '.quant-tabs'],
    '总览': ['#quant-panel-overview', '#quant-tab-overview'],
    '波段池': ['#quant-panel-swing', '#quant-tab-swing'],
    '策略回测': ['#quant-panel-backtest', '#quant-tab-backtest'],
  },
  tasks: {
    '任务发起': ['.task-composer', '.task-composer-col'],
    '最近任务': ['#jobs-panel'],
    '观察仓日检': ['#watch-daily-panel'],
    '模板约束': ['.task-template-flow', '.task-composer', '.task-composer-col'],
  },
  ask: {
    '标的检索': ['.ask-list'],
    '整理稿阅读': ['#kb-doc', '.kb-detail', '.ask-layout'],
    '知识库追问': ['#kb-ask-panel', '.kb-ask-jump', '.kb-detail', '.ask-layout'],
    '同口径对比': ['.ask-mode-tab[data-mode="compare"]', '.ask-modes'],
  },
  dao: {
    '对话沉淀': ['.dao-composer-wrap', '.dao-stage-main'],
    '条目库': ['.dao-dock'],
    '角色注入': ['.dao-dock', '.dao-stage-foot'],
    '草稿确认': ['[data-action="dao-distill"]', '.dao-dock'],
  },
  'model-settings': {
    '宿主模型': ['[data-card="host"]', '.model-stack'],
    '知识库整理': ['[data-card="stockkb"]', '[data-action="model-stack-go"][data-index="1"]', '.model-stack'],
    '角色与模板': ['.role-matrix', '.settings-section'],
    '外部数据源': ['.mx-panel'],
    '保存生效': ['.settings-save-bar', '.model-settings-page .page-header', '.model-overview-grid'],
  },
  holdings: {
    '账户概览': ['.holdings-summary', '.holdings-page .page-header'],
    '实盘绩效': ['.real-performance', '.holdings-lower'],
    '当前账本': ['.current-ledger', '.holdings-page .page-header'],
    '持仓导入': ['.holdings-sources', '.holdings-lower'],
    '主题集中度': ['.theme-exposure', '.holdings-lower'],
  },
};

export function onboardingStepsForView(view: string): OnboardingStep[] {
  const page = HANDBOOK_PAGES[handbookIndexForView(view)];
  const steps: OnboardingStep[] = [];
  if (page.lead) steps.push({ title: '核心目的', body: page.lead, targets: ['.quality-page .page-header', '.quality-tabs', '#view'] });
  const targets = VIEW_TARGETS[page.view] || {};
  for (const fn of page.functions) steps.push({ title: fn.name, body: fn.desc, targets: [...(targets[fn.name] || []), '#view'] });
  return steps;
}

export function onboardingDone(): boolean {
  try { return window.localStorage.getItem(ONBOARDING_DONE_KEY) === '1'; } catch { return false; }
}

export function markOnboardingDone(): void {
  try { window.localStorage.setItem(ONBOARDING_DONE_KEY, '1'); } catch { /* 无法持久化时仅本次会话不再弹出 */ }
}

export function renderOnboarding(view: string, step: number): string {
  const page = HANDBOOK_PAGES[handbookIndexForView(view)];
  const steps = onboardingStepsForView(view);
  const total = steps.length;
  const i = Math.max(0, Math.min(total - 1, step));
  const current = steps[i];
  const last = i === total - 1;
  const dots = steps.map((_, idx) => `<i class="${idx === i ? 'is-active' : idx < i ? 'is-done' : ''}"></i>`).join('');
  return `<div class="onboarding-layer" data-modal="onboarding" role="dialog" aria-modal="true" aria-labelledby="onboardingTitle">
    <div class="onboarding-spot" aria-hidden="true"></div>
    <section class="onboarding-card">
      <div class="onboarding-top">
        <span class="onboarding-kicker">${icon('sparkles', 14)}新手引导<span class="onboarding-page">${escapeHtml(page.title)}</span><span class="onboarding-count">${i + 1} / ${total}</span></span>
        <button type="button" class="onboarding-skip" data-action="onboarding-skip">跳过引导</button>
      </div>
      <h2 id="onboardingTitle">${escapeHtml(current.title)}</h2>
      <p class="onboarding-body">${escapeHtml(current.body)}</p>
      <div class="onboarding-foot">
        <span class="onboarding-dots" aria-hidden="true">${dots}</span>
        <div class="onboarding-actions">
          <button type="button" class="button button-secondary" data-action="onboarding-prev"${i === 0 ? ' disabled' : ''}>上一步</button>
          <button type="button" class="button button-primary" data-action="onboarding-next">${last ? '查看使用说明' : '下一步'}</button>
        </div>
      </div>
    </section>
  </div>`;
}
