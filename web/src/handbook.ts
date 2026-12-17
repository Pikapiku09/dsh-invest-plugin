// 使用说明：每页为「一句话核心目的（可选）+ 功能名称与简要说明」清单。
// 同一份文案同时驱动说明弹窗与本页新手引导（onboarding.ts），界面改动时一起更新。
import { escapeHtml } from './format';
import { icon } from './icons';

export interface HandbookFunction {
  /** 功能名称 */
  name: string;
  /** 功能简要说明：一句书面语，不使用口语化表达 */
  desc: string;
}

export interface HandbookPage {
  /** 与导航的 view 键一致；用于「打开时定位到当前页」 */
  view: string;
  title: string;
  /** 可选：页面核心目的 */
  lead?: string;
  functions: HandbookFunction[];
}

export const HANDBOOK_PAGES: HandbookPage[] = [
  {
    view: 'overview',
    title: '概览',
    functions: [
      { name: '盘中盯盘', desc: '展示持仓对照、市场节奏与盘中时间线。' },
      { name: '上次分析', desc: '展示最近结论、目标价与止损价，支持阅读报告、追问及跳转档案。' },
      { name: '最近运行', desc: '列出最近 3 次流水线记录，可进入全部运行记录。' },
    ],
  },
  {
    view: 'archive',
    title: '标的档案',
    functions: [
      { name: '标的索引', desc: '按实时持仓、观察清单或关键词选择标的，索引上限 80 个。' },
      { name: '结论链时间线', desc: '按时间展示历次判断的立场、目标价、止损价、核心论据、失效条件及结论变化，可跳转原文。' },
      { name: '监控规则', desc: '设置观察 / 持有状态、买入区间、止盈止损与到价提醒；价位倒挂时显示警示。' },
      { name: '基本面评级', desc: '仅用于风险排除，不构成买卖信号。' },
    ],
  },
  {
    view: 'wechat',
    title: '公众号日报',
    functions: [
      { name: '期次与状态', desc: '显示每日 08:45 自动采集状态与最近五个预测期次。' },
      { name: '主预测图', desc: '首屏全宽展示当期主预测原图。' },
      { name: '策略与复盘', desc: '汇总次日策略、收盘复盘与当期趋势，标注公众号原文或公开同源。' },
      { name: '原文回看', desc: '核心原文默认折叠，可按标题展开并访问来源。' },
      { name: '总结模型', desc: '支持切换总结模型或重新生成总结；切换模型不自动触发重新生成。' },
    ],
  },
  {
    view: 'backtest',
    title: '判断质量',
    lead: '检验研究判断的准确性与执行纪律，将每次建议与操作沉淀为下一次的参考。',
    functions: [
      { name: '跟踪复盘', desc: '通过跟踪池查看建议后的真实走势，复核退出规则、实盘执行与下次参考计划。' },
      { name: '命中统计', desc: '统计 5/20 日命中率、盈亏比与期望值，按角色与市况分组；样本不足 30 条仅作记录。' },
    ],
  },
  {
    view: 'runs',
    title: '运行记录',
    functions: [
      { name: '运行检索', desc: '按时间列出历次流水线的执行阶段、耗时与报告入口。' },
      { name: '报告追问', desc: '打开归档报告后，可就报告内容继续追问。' },
    ],
  },
  {
    view: 'strategy-health',
    title: '量化策略',
    functions: [
      { name: '数据来源', desc: 'LihuQuantify 模拟盘只读镜像，与实盘分离；快照超过 48 小时提示陈旧。' },
      { name: '总览', desc: '展示风控结论、今日巡检、研究纪律、行为体检、权益回撤与风控集中度。' },
      { name: '波段池', desc: '纸面跟踪策略，不构成实盘建仓依据。' },
      { name: '策略回测', desc: '展示历史回测指标与参数网格，仅作历史验证。' },
    ],
  },
  {
    view: 'tasks',
    title: '一键任务',
    functions: [
      { name: '任务发起', desc: '选择模板、补全标的参数后发起分析。' },
      { name: '最近任务', desc: '展示运行进度、完成报告与追问入口。' },
      { name: '观察仓日检', desc: '按规则筛选需深度判断的观察标的，其余标的不消耗模型调用。' },
      { name: '模板约束', desc: '模板模式与角色固定；如需变更，应在对话中指定角色。' },
    ],
  },
  {
    view: 'ask',
    title: '个股知识库',
    functions: [
      { name: '标的检索', desc: '按名称或代码搜索标的，按首字母分组，并标记持仓与观察状态。' },
      { name: '整理稿阅读', desc: '展示基本面、技术面与时间线内容及待核实事项，支持全屏「专注阅读」。' },
      { name: '知识库追问', desc: '仅依据当前整理稿回答，不提供实时行情；过期或有新分析未并入时提示整理。' },
      { name: '同口径对比', desc: '按同一交易日与价格口径比较两只标的，数据来自 Tushare。' },
    ],
  },
  {
    view: 'dao',
    title: '悟道',
    functions: [
      { name: '对话沉淀', desc: '与悟道大师对话，梳理交易纪律、复盘与心得；内容仅存本机。' },
      { name: '条目库', desc: '支持筛选、新建、编辑与置顶条目；未选注入角色的条目为通用条目。' },
      { name: '角色注入', desc: '流水线运行前按参与角色注入条目摘要，受条数与字数预算约束。' },
      { name: '草稿确认', desc: '「沉淀为条目」生成待审草稿，须逐条确认后入库，不自动写入。' },
    ],
  },
  {
    view: 'model-settings',
    title: '模型与数据源',
    functions: [
      { name: '宿主模型', desc: '配置「继承宿主」角色与一键任务的默认执行模型。' },
      { name: '知识库整理', desc: '配置整理模型、推理强度、并发数与后台自动整理。' },
      { name: '角色与模板', desc: '五个分析师角色分别配置模型与推理强度；任务模板可选独立预设档。' },
      { name: '外部数据源', desc: '提供妙想查询试跑，结果仅作线索；行情与财务数据以 Tushare 为准。' },
      { name: '保存生效', desc: '修改须点击「保存设置」后生效，仅作用于此后发起的任务。' },
    ],
  },
  {
    view: 'holdings',
    title: '持仓工作区',
    functions: [
      { name: '账户概览', desc: '展示当前总资产与账户汇总；市值、盈亏、权重按最新价重算。' },
      { name: '实盘绩效', desc: '依据真实交割单重建，非回测或模拟盘；「重建模型累计」采用假设初始资金，与账本不一致时标出差额。' },
      { name: '当前账本', desc: '支持自定义列、排序与刷新现价；「当前总资产」为账本权威数值。' },
      { name: '持仓导入', desc: '支持截图、东财 CSV、手动改表与手动新增，均须通过差异预览并确认后写入。' },
      { name: '主题集中度', desc: '展示持仓的主题分布与集中度风险。' },
    ],
  },
];

/** 由页面 view 键定位到对应说明；找不到时回到第一页 */
export function handbookIndexForView(view: string): number {
  const i = HANDBOOK_PAGES.findIndex((p) => p.view === view);
  return i >= 0 ? i : 0;
}

export function renderHandbookPanel(index: number): string {
  const total = HANDBOOK_PAGES.length;
  const i = ((index % total) + total) % total;   // 循环翻页，不越界
  const page = HANDBOOK_PAGES[i];
  const lead = page.lead ? `<p class="handbook-lead"><strong>核心目的：</strong>${escapeHtml(page.lead)}</p>` : '';
  const items = page.functions
    .map((fn) => `<li><strong>${escapeHtml(fn.name)}</strong><span>${escapeHtml(fn.desc)}</span></li>`)
    .join('');
  return `<div class="whatsnew-mask" data-modal="handbook">
    <div class="whatsnew-card handbook-card" role="dialog" aria-modal="true" aria-label="使用说明">
      <div class="whatsnew-head">
        <span class="whatsnew-h">${icon('book', 16)} 使用说明 · ${escapeHtml(page.title)}</span>
        <button class="whatsnew-x" type="button" data-action="handbook-close" aria-label="关闭">${icon('close', 16)}</button>
      </div>
      <div class="whatsnew-body handbook-body">
        <div class="handbook-content">
          ${lead}
          <ul class="handbook-functions">${items}</ul>
        </div>
        <div class="handbook-pager">
          <button class="button button-secondary" type="button" data-action="handbook-prev">上一页</button>
          <span class="handbook-count">${i + 1} / ${total} · ${escapeHtml(page.title)}</span>
          <button class="button button-secondary" type="button" data-action="handbook-next">下一页</button>
        </div>
        <div class="handbook-replay-row">
          <button class="handbook-replay" type="button" data-action="onboarding-start">${icon('sparkles', 14)}重播新手引导</button>
        </div>
      </div>
    </div>
  </div>`;
}
