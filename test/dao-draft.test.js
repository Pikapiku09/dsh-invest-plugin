// 悟道草稿状态守卫（v0.96.0）：标签按集合比较，保存快照只认提交时的内容
import test from 'node:test'
import assert from 'node:assert/strict'

const { sameDaoTags, isDaoDraftDirty, daoDraftFingerprint } = await import('../web/src/dao-draft.ts')

const ORIGINAL = {
  id: 'e1', kind: '复盘', title: '原题', body: '原文', tags: ['深度', '总判断'], pinned: false,
  created_at: '2026-12-01T00:00:00.000Z', updated_at: '2026-12-01T00:00:00.000Z',
}
const draft = (overrides = {}) => ({ id: 'e1', kind: '复盘', title: '原题', body: '原文', tags: ['深度', '总判断'], pinned: false, ...overrides })

test('标签换序不误判为未保存：删掉再加回来仍是同一集合', () => {
  assert.equal(sameDaoTags(['总判断', '深度'], ['深度', '总判断']), true)
  assert.equal(isDaoDraftDirty(draft({ tags: ['总判断', '深度'] }), ORIGINAL, false), false)
})

test('正文、标题、类型、置顶、标签集合任何一个变了才算未保存', () => {
  assert.equal(isDaoDraftDirty(draft({ body: '改过' }), ORIGINAL, false), true)
  assert.equal(isDaoDraftDirty(draft({ title: '改过' }), ORIGINAL, false), true)
  assert.equal(isDaoDraftDirty(draft({ kind: '纪律' }), ORIGINAL, false), true)
  assert.equal(isDaoDraftDirty(draft({ pinned: true }), ORIGINAL, false), true)
  assert.equal(isDaoDraftDirty(draft({ tags: ['深度'] }), ORIGINAL, false), true)
  assert.equal(isDaoDraftDirty(draft({ tags: ['深度', '总判断'] }), { ...ORIGINAL, tags: undefined }, false), true, '旧数据没有 tags 时不能误判为干净')
})

test('新建条目：空白默认不算脏；动过任一字段就算脏', () => {
  const blank = { id: '', kind: '纪律', title: '', body: '', tags: [], pinned: false }
  assert.equal(isDaoDraftDirty(blank, null, true), false)
  assert.equal(isDaoDraftDirty({ ...blank, title: '一句话' }, null, true), true)
  assert.equal(isDaoDraftDirty({ ...blank, kind: '心得' }, null, true), true)
})

test('保存快照：提交后继续输入 / 改标题 / 改标签都会与提交时不同；仅标签换序保持相同', () => {
  const atSubmit = daoDraftFingerprint(draft())
  assert.equal(daoDraftFingerprint(draft({ tags: ['总判断', '深度'] })), atSubmit, '同一组标签只是顺序不同，不该被当成续写')
  assert.notEqual(daoDraftFingerprint(draft({ title: '原题（续写）' })), atSubmit)
  assert.notEqual(daoDraftFingerprint(draft({ body: '原文 + 继续改' })), atSubmit)
  assert.notEqual(daoDraftFingerprint(draft({ tags: ['深度'] })), atSubmit)
  assert.notEqual(daoDraftFingerprint({ ...draft(), id: 'e2' }), atSubmit)
})
