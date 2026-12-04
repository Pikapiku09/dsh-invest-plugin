// 悟道大师注入「持仓账本 + 标的档案」并开放只读工具（v0.88.5）；2026-12-04 起持仓分析限三分之一
//
// 为什么钉这些：教练答「你现在占多少仓位、止损在哪」时，账本与档案是唯一事实来源，
// 没注入就只能反问用户；而一旦放开工具，最容易出事的是它去写账本、弹窗或递归跑流水线。
// 所以这里钉住：给了才注入、不给不注入；档案一行一只、只留观察/持有、超长字段被截；
// 工具约定必须同时写明「可读可查」与「严禁写/桌面自动化/递归」。
import test from 'node:test'
import assert from 'node:assert/strict'

import { buildCoachPrompt, buildArchiveBlock } from '../packages/dsh-invest/lib/dao.js'

const held = {
  code: '002298.SZ', name: '好想你', state: '持有',
  watch: { stance: '减仓', last_conclusion_ts: '2026-12-03T02:00:00.000Z', thesis: '渠道去库存结束', invalidate_if: '季度营收同比转负' },
  position: { cost: 11.2, stop: 10.5, target: 14 },
  monitor: { current_price: 12.34, dist_stop_pct: 17.52 },
}
const watching = {
  code: '002815.SZ', name: '崇达技术', state: '观察',
  watch: { buy_low: 17.5, buy_high: 18, stop: 16.5, target: 21, stance: '观察', last_conclusion_ts: '', thesis: '', invalidate_if: '' },
  position: {},
  monitor: { current_price: 18.2, dist_buy_pct: 4 },
}
const closed = { code: '600879.SZ', name: '航天电子', state: '已清仓', watch: {}, position: {}, monitor: {} }

test('档案块：一行一只，只留观察/持有，缺字段写 -', () => {
  const block = buildArchiveBlock([held, watching, closed])
  const lines = block.split('\n')
  assert.equal(lines.length, 2, '已清仓/已移除不进注入')
  assert.match(lines[0], /^- 002298\.SZ 好想你｜持有｜现价 12\.34｜成本 11\.2｜止损 10\.5（\+17\.52%）｜止盈 14｜最近结论：减仓（\d{4}-\d{2}-\d{2}）｜逻辑：渠道去库存结束｜失效条件：季度营收同比转负$/)
  assert.match(lines[1], /^- 002815\.SZ 崇达技术｜观察｜现价 18\.2｜买入区 17\.5~18（\+4%）｜止损 16\.5｜止盈 21｜最近结论：观察｜逻辑：-｜失效条件：-$/)
})

test('档案块：超长逻辑与失效条件被截到 60 字，最多 20 只', () => {
  const long = Object.assign({}, held, { watch: Object.assign({}, held.watch, { thesis: '逻'.repeat(200), invalidate_if: '失'.repeat(200) }) })
  const line = buildArchiveBlock([long]).split('\n')[0]
  assert.match(line, /逻辑：逻{60}｜/)
  assert.match(line, /失效条件：失{60}$/)

  const many = Array.from({ length: 25 }, (_, i) => Object.assign({}, watching, { code: '0000' + String(i).padStart(2, '0') + '.SZ' }))
  assert.equal(buildArchiveBlock(many).split('\n').length, 20)
})

test('档案块：空数组、非数组、只有已清仓都返回空串', () => {
  assert.equal(buildArchiveBlock([]), '')
  assert.equal(buildArchiveBlock(null), '')
  assert.equal(buildArchiveBlock([closed]), '')
})

test('提示词：不给 portfolio/archive 就不注入，给了就出现在悟道条目之前', () => {
  const bare = buildCoachPrompt({ personaName: '悟道教练', question: '在吗' })
  assert.doesNotMatch(bare, /我的持仓账本/)
  assert.doesNotMatch(bare, /我的标的档案/)

  const full = buildCoachPrompt({
    personaName: '悟道教练', question: '中国卫星该清仓吗',
    entries: [{ kind: '纪律', title: '超出持有周期就结账', body: '波段池 3 周到 6 个月。' }],
    portfolio: '【当前持仓账本】\n| 代码 | 名称 |\n| 600118.SH | 中国卫星 |',
    archive: buildArchiveBlock([held]),
  })
  assert.match(full, /我的持仓账本/)
  assert.match(full, /中国卫星/)
  assert.match(full, /我的标的档案/)
  assert.match(full, /002298\.SZ 好想你｜持有/)
  assert.ok(full.indexOf('我的持仓账本') < full.indexOf('我的悟道条目'), '事实块要在纪律条目之前')
})

test('提示词：账本使用规则（要求 pwsh 落账）不随账本进教练提示词', () => {
  const withRules = buildCoachPrompt({
    personaName: '悟道教练', question: '在吗',
    portfolio: '【当前持仓账本】\n账户：总资产 100\n【账本使用规则】④ 必须用 pwsh 落账',
  })
  assert.doesNotMatch(withRules, /账本使用规则/, '教练不落账，规则段必须在注入前剔除')
  assert.match(withRules, /账户：总资产 100/, '账本正文本身要保留')
})

test('提示词：工具约定写明可读可查，且严禁写文件、桌面自动化与递归', () => {
  const prompt = buildCoachPrompt({ personaName: '悟道教练', question: '在吗' })
  assert.doesNotMatch(prompt, /不调用任何工具/, '旧的禁用条款必须移除')
  assert.match(prompt, /read_page|web_search/)
  assert.match(prompt, /pwsh/)
  assert.match(prompt, /严禁写/)
  assert.match(prompt, /桌面自动化/)
  assert.match(prompt, /invest_run/)
})

test('提示词：身份仍不给新点位，但允许引用账本与档案里的既定事实', () => {
  const prompt = buildCoachPrompt({ personaName: '悟道教练', question: '在吗' })
  assert.match(prompt, /不主动给新的买点、止损或目标价|不给具体点位/)
  assert.match(prompt, /既定事实/)
})
