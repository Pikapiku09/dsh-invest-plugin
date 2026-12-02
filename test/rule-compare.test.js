// 档案页「研究结论 vs 执行规则」对照块：纯函数与渲染字符串（不依赖 DOM）
// 重点：无效立场显示原文、本次未采用与历史拒写的分界、研究价/执行价并列、旧拒写带时间。
import test from 'node:test'
import assert from 'node:assert/strict'

const { ruleCompareModel, renderRuleCompare } = await import('../web/src/rule-compare.ts')

function makeItem(over = {}) {
  return {
    code: '002815.SZ',
    name: '崇达技术',
    state: '持有',
    watch: {
      buy_low: null, buy_high: null, ideal_buy: null,
      invalidate_if: '收盘跌破 17.40→清仓',
      thesis: '', stance: '持有',
      target: 21.5, stop: 17.4,
      created_at: null, last_conclusion_ts: '2026-11-30T22:40:56',
      last_sync: {
        ts: '2026-12-02T15:10:00',
        conclusion_ts: '2026-11-30T22:40:56',
        stage: '总判断师',
        stance: '未明',
        stance_raw: '持有/部分减仓',
        action_note: '部分减仓，保留底仓',
        adoption: 'none',
        fields: { target: 'skipped', stop: 'skipped', add_zone: 'n/a', invalidate_if: 'skipped', plan: 'skipped' },
        reasons: ['立场「持有/部分减仓」无法归一，本次结论未同步到执行规则'],
        report: 'reports/20261202_145236_ie2m_对_002815_SZ_做快速诊.md',
        call_id: 'job_mx5rilyn_4jwz2',
      },
    },
    position: {
      cost: 14.241, shares: 1500, stop: 14.19, target: 17.06,
      target_qty: null, stop_qty: null,
      target_2: null, target_2_qty: null, target_3: null, target_3_qty: null,
      target_basis: 'MA20 压力', stop_basis: '成本线下 5%',
      add_low: null, add_high: null, trim_line: null, trailing_stop: null,
      sync_ignored: [
        { ts: '2026-11-27T09:25:29', field: 'stop', value: 14.38, stance: '持有', reason: '不低于成本' },
      ],
    },
    monitor: { current_price: 18.81, refreshed_at: '2026-12-02T07:10:44.509Z' },
    ...over,
  }
}

const conclusion = {
  id: 175, code: '002815.SZ', stance: '未明', stance_raw: '持有/部分减仓',
  action_note: '部分减仓，保留底仓',
  target: '21.5', stop: '17.4', stage: '总判断师',
  ts: '2026-12-02T06:52:36.366Z', asof: '2026-12-02T06:52:36.366Z',
  invalidate_if: '收盘跌破 17.40→清仓；破 16.79→波段结束',
  report: 'E:/data/reports/20261202_145236_ie2m_对_002815_SZ_做快速诊.md',
}

test('对照模型：无效立场显示原文并标 stanceInvalid，不能只写「未明」', () => {
  const model = ruleCompareModel(makeItem(), conclusion)
  assert.equal(model.research.stance, '立场无效：持有/部分减仓')
  assert.equal(model.research.stanceRaw, '持有/部分减仓')
  assert.equal(model.research.stanceInvalid, true)
  assert.equal(model.research.actionNote, '部分减仓，保留底仓')
  assert.equal(model.research.stage, '总判断师')
  assert.equal(model.research.target, '21.5')
  assert.equal(model.research.stop, '17.4')
  assert.match(model.research.invalidateIf, /收盘跌破 17\.40/)
})

test('对照模型：采用状态读 watch.last_sync，本次未采用与历史拒写分得清', () => {
  const model = ruleCompareModel(makeItem(), conclusion)
  assert.equal(model.adoption.status, 'none')
  assert.match(model.adoption.label, /本次未采用/)
  assert.match(model.adoption.reasons.join('｜'), /无法归一/)
  assert.deepEqual(model.ignored, ['11-27 09:25 拒写 止损 14.38：不低于成本'])
})

test('对照模型：研究目标与执行目标不同且未设分档股数时，提示首档按剩余持仓整仓卖出', () => {
  const model = ruleCompareModel(makeItem(), conclusion)
  assert.match(model.notices.join('｜'), /未设置分档股数/)
  assert.match(model.notices.join('｜'), /首档将按剩余持仓 1,500 股整仓卖出/)
  assert.match(model.exec.tiers, /首档按剩余持仓 1,500 股整仓/)
  // 已设置分档股数就不再吓人
  const withQty = makeItem({ position: { ...makeItem().position, target_qty: 500, target_2: 19.5, target_2_qty: 400 } })
  const ok = ruleCompareModel(withQty, conclusion)
  assert.doesNotMatch(ok.notices.join('｜'), /未设置分档股数/)
  assert.match(ok.exec.tiers, /首档 500 股/)
  assert.match(ok.exec.tiers, /第2档 400 股/)
})

test('对照模型：full / research_only 采用状态各有明确文案；没有 last_sync 不装成已同步', () => {
  const full = makeItem({ watch: { ...makeItem().watch, last_sync: { ...makeItem().watch.last_sync, adoption: 'full', reasons: [] } } })
  assert.match(ruleCompareModel(full, conclusion).adoption.label, /已采用/)
  const research = makeItem({ watch: { ...makeItem().watch, last_sync: { ...makeItem().watch.last_sync, adoption: 'research_only' } } })
  assert.match(ruleCompareModel(research, conclusion).adoption.label, /研究参考/)
  const none = makeItem({ watch: { ...makeItem().watch, last_sync: null } })
  const model = ruleCompareModel(none, conclusion)
  assert.equal(model.adoption.status, 'unknown')
  assert.match(model.adoption.label, /暂无同步记录/)
})

test('对照渲染：研究价与执行价并列，历史拒写带时间，复核按钮只读研究建议值', () => {
  const html = renderRuleCompare(makeItem(), conclusion)
  assert.match(html, /研究结论 vs 执行规则/)
  assert.match(html, /立场无效：持有\/部分减仓/)
  assert.match(html, /研究目标/)
  assert.match(html, /研究止损/)
  assert.match(html, /执行止盈/)
  assert.match(html, /执行止损/)
  assert.match(html, /本次未采用/)
  assert.match(html, /历史拒写/)
  assert.match(html, /11-27 09:25 拒写 止损 14\.38：不低于成本/)
  assert.match(html, /data-action="watch-open-edit"/)
  assert.match(html, /data-action="open-report-path"/)
  assert.match(html, /复核规则/)
  assert.match(html, /只读/)
})

test('对照渲染：所有动态文本都转义', () => {
  const item = makeItem({
    watch: { ...makeItem().watch, invalidate_if: '<script>alert(1)</script>' },
    position: { ...makeItem().position, sync_ignored: [{ ts: '', field: 'target', value: 1, stance: '', reason: '<b>坏</b>' }] },
  })
  const html = renderRuleCompare(item, { ...conclusion, stance_raw: '<script>raw</script>' })
  assert.doesNotMatch(html, /<script>alert/)
  assert.match(html, /&lt;script&gt;/)
  assert.match(html, /&lt;b&gt;坏&lt;\/b&gt;/)
})

test('观察态：右列退回档案观察价，不编造分档股数', () => {
  const item = makeItem({
    state: '观察',
    watch: { ...makeItem().watch, target: 13, stop: 9, last_sync: null },
    position: { ...makeItem().position, shares: null, target: null, stop: null, target_qty: null },
  })
  const model = ruleCompareModel(item, conclusion)
  assert.equal(model.exec.state, '观察')
  assert.equal(model.exec.target, '13')
  assert.equal(model.exec.stop, '9')
  assert.match(model.exec.tiers, /观察期未建仓/)
  assert.doesNotMatch(model.notices.join('｜'), /分档股数/)
})

test('没有结论时如实说暂无结构化结论，不编造研究价', () => {
  const model = ruleCompareModel(makeItem(), null)
  assert.equal(model.research.stance, '未明')
  assert.equal(model.research.target, '—')
  assert.match(renderRuleCompare(makeItem(), null), /暂无结构化结论/)
})

test('对照块：partial 采用状态单独成文案，不冒充「不改执行价」', () => {
  const base = makeItem()
  const item = makeItem({ watch: { ...base.watch, last_sync: { ...base.watch.last_sync, adoption: 'partial', fields: { target: 'skipped', stop: 'adopted' }, reasons: ['部分价位未通过语义校验'] } } })
  const model = ruleCompareModel(item, base.conclusion)
  assert.equal(model.adoption.status, 'partial')
  assert.match(model.adoption.label, /部分采用/)
  assert.doesNotMatch(model.adoption.label, /不改执行价/, '止损可能已经写入，不能笼统说完全不改')
  assert.ok(model.adoption.fields.some((f) => f.label === '止损' && f.value === '已采用'))
  assert.ok(model.adoption.fields.some((f) => f.label === '止盈' && f.value === '跳过'))
})

// ===== R1 复核提案（2026-12-02）：提案只组装事实，不写任何东西 =====
test('提案：研究价、股数与来源都进提案对象，未填股数写「留空＝整仓」', () => {
  const model = ruleCompareModel(makeItem(), conclusion)
  const p = model.proposal
  assert.equal(p.ready, true)
  assert.equal(p.target, '21.5')
  assert.equal(p.stop, '17.4')
  assert.equal(p.targetQty, '', '没填分档股数时提案里也留空，不编数字')
  assert.equal(p.stopQty, '')
  assert.match(p.position, /单票上限 20%/)
  assert.match(p.position, /试仓 5%/)
  assert.match(p.position, /这是纪律上限/)
  assert.match(p.position, /当前持仓 1,500 股/)
  assert.match(p.source, /总判断师/)
  assert.match(p.source, /结论 #175/)
  assert.match(p.basis, /止损 盘中触价/)
})

test('提案：口径字段有值时要写进提案，不能一律当盘中触价', () => {
  const item = makeItem()
  item.position = { ...item.position, stop_basis_type: 'close', target_basis_type: 'close' }
  const p = ruleCompareModel(item, conclusion).proposal
  assert.match(p.basis, /止盈 收盘确认/)
  assert.match(p.basis, /止损 收盘确认/)
})

test('提案：没有价格就说不出来，不假装能提案', () => {
  const p = ruleCompareModel(makeItem(), { ...conclusion, target: null, stop: null }).proposal
  assert.equal(p.ready, false)
  assert.match(p.blocked, /没有给出价格/)
})

test('提案：报告原文的失效条件原样带出，并说明它不是结构化字段', () => {
  const p = ruleCompareModel(makeItem(), conclusion).proposal
  assert.match(p.invalidateIf, /收盘跌破 17\.40/)
})

test('提案渲染：按钮只是预填入口，文案明确「不保存」', () => {
  const html = renderRuleCompare(makeItem(), conclusion)
  assert.match(html, /data-action="watch-apply-proposal"/)
  assert.match(html, /只预填，不保存/)
  assert.match(html, /要再点「保存监控规则」才写入/)
  // 没有价格时不出现按钮
  const empty = renderRuleCompare(makeItem(), { ...conclusion, target: null, stop: null })
  assert.doesNotMatch(empty, /data-action="watch-apply-proposal"/)
  assert.match(empty, /无法生成提案/)
})

test('提案：持仓股数未知时写「待定」，不按 0 猜', () => {
  const item = makeItem()
  item.position = { ...item.position, shares: null }
  const p = ruleCompareModel(item, conclusion).proposal
  assert.match(p.position, /当前持仓 待定/)
})
