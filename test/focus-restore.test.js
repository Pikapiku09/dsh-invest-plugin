// 重绘后焦点恢复：同一个 data-field 有多份时，必须带上卡片身份。
//
// 用户实测（v0.87.1）：行动卡「完整依据」框写完一条，焦点自己跳到下一张卡的同名字段。
// 根因是恢复选择器只有 [data-field="decision-reason"]，而每张卡都有这个属性，
// querySelector 命中第一张 → 光标离开正在编辑的那张。
import test from 'node:test'
import assert from 'node:assert/strict'

const { describeFocus } = await import('../web/src/focus.ts')

/** 模拟一个带 dataset 与属性表的元素（不依赖 DOM 实现） */
function el(dataset, attrs = {}) {
  return { dataset, getAttribute: (name) => (name in attrs ? attrs[name] : null) }
}

test('行动卡理由框：选择器带上 code 与 signature，才认得出是哪一张卡', () => {
  const node = el(
    { field: 'decision-reason', code: '510500.SH', signature: 'S1' },
    { 'data-code': '510500.SH', 'data-signature': 'S1' },
  )
  assert.equal(
    describeFocus(node),
    '[data-field="decision-reason"][data-code="510500.SH"][data-signature="S1"]',
  )
})

test('两张卡的选择器必须不同：否则焦点会跳到第一张', () => {
  const a = el({ field: 'decision-reason', code: '510500.SH' }, { 'data-code': '510500.SH' })
  const b = el({ field: 'decision-reason', code: '159813.SZ' }, { 'data-code': '159813.SZ' })
  assert.notEqual(describeFocus(a), describeFocus(b))
})

test('悟道草稿：同一轮多条草稿按 index 区分，不会跳回第一条', () => {
  const first = el({ field: 'dao-draft-title', index: '0' }, { 'data-index': '0' })
  const second = el({ field: 'dao-draft-title', index: '2' }, { 'data-index': '2' })
  assert.equal(describeFocus(first), '[data-field="dao-draft-title"][data-index="0"]')
  assert.notEqual(describeFocus(first), describeFocus(second))
})

test('单选输入框保持原样：没有身份属性就不多加限定', () => {
  const node = el({ field: 'ask-query' })
  assert.equal(describeFocus(node), '[data-field="ask-query"]')
})

test('无 data-field 的旧入口仍可用：模板草稿 / 持仓行 / 账户字段', () => {
  assert.equal(
    describeFocus(el({ templateId: 't1', draft: 'code' })),
    '[data-template-id="t1"][data-draft="code"]',
  )
  assert.equal(
    describeFocus(el({ positionIndex: '3', positionField: 'cost' })),
    '[data-position-index="3"][data-position-field="cost"]',
  )
  assert.equal(describeFocus(el({ accountField: 'total_asset' })), '[data-account-field="total_asset"]')
})

test('认不出的元素返回 null：宁可不动焦点，也不要随便找个人顶替', () => {
  assert.equal(describeFocus(el({})), null)
  assert.equal(describeFocus(null), null)
})
