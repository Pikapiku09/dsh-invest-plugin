// P3 悟道单一教练：多条草稿的归一、注入位置与视角文案（纯函数，不依赖 DOM）
// 契约见 task-16 与 packages/dsh-invest/lib/dao.js 的 parseDistillDrafts/draftFromRaw
import test from 'node:test'
import assert from 'node:assert/strict'

const { normalizeDistillPayload, injectLabel, personaLabel } = await import('../web/src/dao-distill.ts')

const fullBody = '第一句讲触发条件，' + '补充说明'.repeat(80) + '最后一句讲具体做法。'

test('新契约 drafts：返回 1-3 条，完整正文原样保留（不再截 240 字）', () => {
  const drafts = normalizeDistillPayload({ drafts: [{ title: '跌破先减半', body: fullBody, kind: '纪律', tags: ['深度'] }] })
  assert.equal(drafts.length, 1)
  assert.equal(drafts[0].body, fullBody)
  assert.ok(drafts[0].body.length > 240)
  assert.equal(drafts[0].kind, '纪律')
})

test('迁移期兼容旧契约 draft：仍能显示成一条草稿', () => {
  const drafts = normalizeDistillPayload({ draft: { title: '旧格式', body: '正文', kind: '心得', tags: [] } })
  assert.equal(drafts.length, 1)
  assert.equal(drafts[0].title, '旧格式')
})

test('非法 kind / tags 归一：未知类型落心得，标签只留合法角色、去重、去掉通用、最多 2 个', () => {
  const drafts = normalizeDistillPayload({ drafts: [{ body: '正文', kind: '玄学', tags: ['深度', '深度', '胡说', '通用', '选股', '波段'] }] })
  assert.equal(drafts[0].kind, '心得')
  assert.deepEqual(drafts[0].tags, ['深度', '选股'])
})

test('空内容不伪造：没有 drafts / 正文全空都返回空数组，由页面提示重试', () => {
  assert.deepEqual(normalizeDistillPayload({}), [])
  assert.deepEqual(normalizeDistillPayload({ drafts: [] }), [])
  assert.deepEqual(normalizeDistillPayload({ drafts: [{ title: '只有标题' }, { body: '   ' }] }), [])
  assert.deepEqual(normalizeDistillPayload(null), [])
})

test('超过 3 条只取前 3 条，不把待审列表铺满', () => {
  const many = Array.from({ length: 5 }, (_, i) => ({ body: '正文' + i }))
  assert.equal(normalizeDistillPayload({ drafts: many }).length, 3)
})

test('缺标题时用正文前 20 字兜底，与手动编辑器一句「取正文前 20 字」一致', () => {
  const drafts = normalizeDistillPayload({ drafts: [{ body: '一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十' }] })
  assert.equal(drafts[0].title, '一二三四五六七八九十一二三四五六七八九十')
  assert.equal(drafts[0].title.length, 20)
})

test('标签上限 2：三个合法角色只留前两个，与页面「最多选两个角色」对齐', () => {
  const drafts = normalizeDistillPayload({ drafts: [{ body: '正文', tags: ['选股', '消息', '深度'] }] })
  assert.deepEqual(drafts[0].tags, ['选股', '消息'])
})

test('来源/视角/注入位置：对话来源、悟道大师、通用即所有角色', () => {
  assert.equal(injectLabel([]), '通用（所有角色）')
  assert.equal(injectLabel(['选股', '消息']), '选股 / 消息')
  assert.equal(personaLabel('悟道教练'), '悟道大师', '旧名读成悟道大师')
  assert.equal(personaLabel('教练'), '悟道大师')
  assert.equal(personaLabel(''), '悟道大师')
  assert.equal(personaLabel('深度'), '深度分析师')
  const drafts = normalizeDistillPayload({ drafts: [{ body: '正文', persona: '教练' }] })
  assert.equal(drafts[0].source, 'chat')
  assert.equal(drafts[0].persona, '悟道大师')
})
