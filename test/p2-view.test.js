// P2 三块前端（市场节奏条 / 止损人工复核 / 观察类机会成本）：只测纯渲染函数，不碰 DOM
import test from 'node:test';
import assert from 'node:assert/strict';

const {
  renderMarketStrip, stopReviewStatusText, stopReviewFormError, renderStopReviewBlock,
  renderStopReviewDue, opportunityMetrics, renderOpportunityCost,
} = await import('../web/src/p2-view.ts');

test('市场节奏条：正常数据展示状态/频率/日期/加仓口径', () => {
  const html = renderMarketStrip({
    state: '上行', rhythm: { frequency: '正常', allowAdd: true },
    degraded: false, basis: '000001.SH', lastDate: '2026-12-01',
  });
  assert.match(html, /市场节奏/);
  assert.match(html, /上行/);
  assert.match(html, /正常/);
  assert.match(html, /2026-12-01/);
  assert.match(html, /允许加仓：是/);
  assert.doesNotMatch(html, /未校验/);
});

test('市场节奏条：degraded 明确写未校验，不许冒充中性/防御', () => {
  const html = renderMarketStrip({
    state: '未知', rhythm: { frequency: '暂停', allowAdd: false },
    degraded: true, basis: '000001.SH', lastDate: null,
  });
  assert.match(html, /未校验/);
  assert.match(html, /只按既有计划与止损执行/);
});

test('市场节奏条：缺数据也按未校验处理', () => {
  assert.match(renderMarketStrip(null), /未校验/);
});

test('止损复核状态文案：待复核/已逾期/已复核/未知', () => {
  assert.match(stopReviewStatusText({ review_until: '2026-12-05', status: { status: '待复核', days_left: 3, overdue: false } }), /待复核 · 剩 3 天/);
  assert.match(stopReviewStatusText({ review_until: '2026-11-29', status: { status: '已逾期', days_left: -2, overdue: true } }), /已逾期 2 天/);
  assert.match(stopReviewStatusText({ closed: true, status: { status: '已复核', days_left: -2 } }), /已复核/);
  assert.match(stopReviewStatusText({}), /未知/);
});

test('止损复核表单校验：三项必填 + 真实日历日', () => {
  assert.match(stopReviewFormError({ reason: '', newInvalidCondition: '跌破 50', reviewUntil: '2026-12-05' }), /理由/);
  assert.match(stopReviewFormError({ reason: '流动性变化', newInvalidCondition: '', reviewUntil: '2026-12-05' }), /失效条件/);
  assert.match(stopReviewFormError({ reason: '流动性变化', newInvalidCondition: '跌破 50', reviewUntil: '' }), /复核日/);
  assert.match(stopReviewFormError({ reason: '流动性变化', newInvalidCondition: '跌破 50', reviewUntil: '2026-02-30' }), /日期/);
  assert.equal(stopReviewFormError({ reason: '流动性变化', newInvalidCondition: '跌破 50', reviewUntil: '2026-12-05' }), null);
});

test('止损复核区块：按代码过滤、显示状态、给出新建与标记按钮', () => {
  const items = [
    { code: '600519.SH', plan_signature: 'S1', reason: '趋势未破', new_invalid_condition: '跌破 1400', review_until: '2026-12-05', status: { status: '待复核', days_left: 3, overdue: false } },
    { code: '000001.SZ', plan_signature: 'S2', reason: '其他票', new_invalid_condition: 'x', review_until: '2026-12-05', status: { status: '待复核', days_left: 3, overdue: false } },
  ];
  const html = renderStopReviewBlock(items, '600519.SH', { signature: 'S1', draft: {} });
  assert.match(html, /止损人工复核/);
  assert.match(html, /趋势未破/);
  assert.doesNotMatch(html, /其他票/);
  assert.match(html, /data-action="stop-review-create"/);
  assert.match(html, /data-field="stop-review-reason"/);
  assert.doesNotMatch(html, /修改止损/);
});

test('止损复核区块：没有计划标识时不伪造，提示先刷新数据', () => {
  const html = renderStopReviewBlock([], '600519.SH', { signature: '', draft: {} });
  assert.match(html, /计划标识/);
  assert.match(html, /刷新数据/);
  assert.doesNotMatch(html, /data-action="stop-review-create"/);
});

test('止损复核到期提醒：没到期不打扰，到期逐只给入口且转义', () => {
  assert.equal(renderStopReviewDue({ ok: true, due: [] }), '');
  assert.equal(renderStopReviewDue(null), '');
  const html = renderStopReviewDue({ ok: true, due: [{ code: '600519.SH', review_until: '2026-12-05', plan_signature: 'S', reason: 'r', new_invalid_condition: 'c' }] });
  assert.match(html, /止损复核已到期/);
  assert.match(html, /600519\.SH/);
  assert.match(html, /data-action="select-code"/);
  assert.match(html, /到期不等于自动清仓/);
});

test('机会成本指标：执行率/资金受限/超额收益口径齐全', () => {
  const summary = {
    total: 10, evaluable: 8, filled: 5, executionRate: 0.625, executionRateAll: 0.5,
    pendingReturn: 2, capitalBlocked: 1, unfillable: 0, holdingBlocked: 0,
    avgExcess5: 0.012, avgExcess20: -0.004, winRate5: 0.6,
    opportunityCostBasis: '相对上证超额（EXCESS_SSE）',
    abandoned: { count: 3, measured: 2, basis: 'EXCESS_SSE', avgExcess5: 0.02, avgExcess20: 0.05 },
  };
  const scope = { scanned: 200, total: 150, noBars: 3, indexBars: 120 };
  const cards = opportunityMetrics(summary, scope);
  const text = cards.map((c) => `${c.label}:${c.value}:${c.hint}`).join('|');
  assert.match(text, /样本:150/);
  assert.match(text, /可评估:8/);
  assert.match(text, /执行率:62\.5%/);
  assert.match(text, /资金受限:1/);
  assert.match(text, /5 日超额:\+1\.20%/);
  assert.match(text, /20 日超额:-0\.40%/);
  assert.match(text, /无日线 3/);
});

test('机会成本卡：标注错过≠错误、资金受限单列、缺缓存口径', () => {
  const html = renderOpportunityCost({
    ok: true, generatedAt: '2026-12-01T10:00:00Z',
    scope: { scanned: 200, total: 150, noBars: 3, indexBars: 120 },
    summary: { total: 10, evaluable: 8, filled: 5, executionRate: 0.625, capitalBlocked: 1, avgExcess5: 0.012, avgExcess20: -0.004, abandoned: { count: 3, measured: 2 } },
  });
  assert.match(html, /观察类机会成本/);
  assert.match(html, /错过≠错误/);
  assert.match(html, /资金受限/);
  assert.match(html, /仅缓存日线/);
});

test('机会成本卡：加载/失败/空数据都有话说', () => {
  assert.match(renderOpportunityCost(null, { loading: true }), /正在计算/);
  assert.match(renderOpportunityCost(null, { error: '接口超时' }), /接口超时/);
  assert.match(renderOpportunityCost({ ok: true, summary: { total: 0 } }), /没有可评估样本/);
});
