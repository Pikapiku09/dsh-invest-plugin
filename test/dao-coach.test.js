// 「悟道」单一教练身份与多条草稿提炼（P3 Task9）
//
// 为什么钉这些：教练身份一经前台传入就分叉，旧值（深度/总判断/教练）会让模型换回分析口吻；
// 多条提炼更容易夹坏草稿——空正文、非对象、超量，任何一条混进来都会直接进待审批列表，
// 用户点一次「入库」就把垃圾写进每次运行都注入的 prompt。
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  DAO_COACH_LABEL, DAO_ITEM_MAX_CHARS, DAO_ROLES,
  normalizeCoachPersona, routeDaoPerspective, buildCoachPrompt, buildDistillPrompt, parseDistillDrafts, parseDistillJson, sanitizeDaoItem,
} from '../packages/dsh-invest/lib/dao.js'

test('前台 persona 不传或旧值都归一为悟道大师', () => {
  for (const legacy of [undefined, null, '', '   ', '深度', '深度分析师', '总判断', '教练', '波段', '玉皇大帝']) {
    assert.equal(normalizeCoachPersona(legacy), DAO_COACH_LABEL, '旧值 ' + String(legacy) + ' 应归一')
  }
  assert.equal(normalizeCoachPersona('悟道教练'), '悟道大师', '旧名仍归一为悟道大师')
  assert.equal(normalizeCoachPersona('教练'), '悟道大师')
})

test('沉淀提示词要求 1-3 条 JSON 数组，并保留来源人格与标签白名单', () => {
  const prompt = buildDistillPrompt({ personaName: '总判断', messages: [{ role: 'assistant', text: '仓位别一次打满' }] })
  assert.match(prompt, /只输出 JSON/)
  assert.match(prompt, /来源人格：总判断/)
  assert.match(prompt, /选股\/消息\/深度\/总判断\/波段\/通用/)
  assert.match(prompt, /1-3 条/, '一次最多 3 条原子经验')
  assert.match(prompt, /\[/, '要求输出 JSON 数组')
})

test('一次提炼解析出多条原子草稿：数组、包裹对象、代码块、单条都认', () => {
  const arr = '[{"title":"财报前不开仓","body":"季报前一周不新开仓。","kind":"纪律","tags":["深度"]},{"title":"追高即错","body":"追高本质是怕错过，等回踩。","kind":"反思","tags":["通用"]}]'
  const fromArr = parseDistillDrafts('好的，提炼如下：\n```json\n' + arr + '\n```\n共两条。')
  assert.equal(fromArr.length, 2)
  assert.equal(fromArr[0].title, '财报前不开仓')
  assert.equal(fromArr[0].kind, '纪律')
  assert.deepEqual(fromArr[0].tags, ['深度'])

  const wrapped = parseDistillDrafts('{"drafts":[{"body":"不要一次打满仓位。","kind":"纪律","tags":["深度"]}]}')
  assert.equal(wrapped.length, 1)
  assert.equal(wrapped[0].body, '不要一次打满仓位。')

  const items = parseDistillDrafts('{"items":[{"body":"破位就走，不猜底。"}]}')
  assert.equal(items.length, 1)

  const single = parseDistillDrafts('{"title":"x","body":"单条也要认。"}')
  assert.equal(single.length, 1)
})

test('坏草稿被剔除：空正文、非对象、超量只留前 3 条', () => {
  const mixed = parseDistillDrafts('[{"body":"  "},null,3,"x",{"title":"没有正文"},{"body":"能救的一条"}]')
  assert.equal(mixed.length, 1)
  assert.equal(mixed[0].body, '能救的一条')

  const many = parseDistillDrafts(JSON.stringify([1,2,3,4,5].map((i) => ({ body: '第' + i + '条原子经验' }))))
  assert.equal(many.length, 3, '最多 3 条')
  assert.equal(many[0].body, '第1条原子经验')

  assert.deepEqual(parseDistillDrafts('模型今天不想输出 JSON'), [])
  assert.deepEqual(parseDistillDrafts(''), [])
  assert.deepEqual(parseDistillDrafts('[{坏 json}'), [])
})

test('草稿带完整正文、tags、source/persona，且不是库内条目（不入库）', () => {
  const longBody = 'x'.repeat(500)
  const [draft] = parseDistillDrafts(JSON.stringify([{ title: '长条目', body: longBody, kind: '纪律', tags: ['深度', '深度', '火星'] }]))
  assert.equal(draft.body, longBody, '正文不得被截成摘要')
  assert.ok(draft.body.length > 300)
  assert.ok(draft.body.length <= DAO_ITEM_MAX_CHARS)
  assert.deepEqual(draft.tags, ['深度'])
  assert.equal(draft.source, 'chat')
  assert.equal(draft.persona, DAO_COACH_LABEL)
  assert.equal(draft.id, undefined, '草稿不是条目，不得带 id')
  assert.equal(draft.created_at, undefined)

  const bodyOverflow = parseDistillDrafts(JSON.stringify([{ body: 'y'.repeat(DAO_ITEM_MAX_CHARS + 200) }]))
  assert.equal(bodyOverflow[0].body.length, DAO_ITEM_MAX_CHARS, '超长正文按条目上限截断而非丢条')
})

test('单条解析保持旧接口兼容', () => {
  const one = parseDistillJson('{"title":"a","body":"b"}')
  assert.equal(one.body, 'b')
  assert.equal(one.kind, '心得')
})

// ── P3 自动视角路由：一句话只给一个主视角，模棱两可就回通用教练 ──
// 为什么钉：后台若按一句话并行派多个角色，悟道会从「教练」变成「流水线」；
// 关键词误判代价也不对等——选错视角只损失一点口吻，多视角会直接稀释判断。

test('自动视角路由：五角色各有明确关键词，命中即给出唯一主视角', () => {
  const cases = [
    ['这周有哪些强势股可以买', '选股'],
    ['周末有什么消息，政策面利好还是利空', '消息'],
    ['帮我深度分析一下这份财报和估值', '深度'],
    ['这只票现在该不该买，仓位怎么定', '总判断'],
    ['想做波段，拿几个月', '波段'],
  ]
  for (const [q, tag] of cases) {
    const r = routeDaoPerspective(q)
    assert.equal(r.roleTag, tag, q)
    assert.equal(r.personaRole, tag)
    assert.equal(typeof r.personaName, 'string')
    assert.notEqual(r.personaName, DAO_COACH_LABEL)
    assert.ok(r.personaName.length <= 20)
    assert.ok(DAO_ROLES.includes(r.roleTag))
  }
})

test('没有信号或信号打平时保守回通用教练', () => {
  for (const q of ['', '   ', null, undefined, 42, {}, '你好', '帮我分析一下', '茅台好不好', '选股和波段哪个好', '深度分析消息面']) {
    const r = routeDaoPerspective(q)
    assert.equal(r.roleTag, '通用', String(q))
    assert.equal(r.personaName, DAO_COACH_LABEL)
    assert.equal(r.personaRole, '')
  }
})

test('多角色同时命中时取最高分，不并行返回多个视角', () => {
  const r = routeDaoPerspective('深度分析财报和估值，顺便看看有没有消息')
  assert.equal(r.roleTag, '深度')
  assert.deepEqual(Object.keys(r).sort(), ['personaName', 'personaRole', 'roleTag'])
})

test('路由是确定的：同输入多次一致，超长与非字符串不抛错', () => {
  const q = '今天消息面怎么样？'
  assert.deepEqual(routeDaoPerspective(q), routeDaoPerspective(q))
  assert.equal(routeDaoPerspective('消息'.repeat(10000)).roleTag, '消息')
  assert.equal(routeDaoPerspective(undefined).roleTag, '通用')
})

test('决策类问句一律进总判断：止损/止盈/加减仓/大盘/抄底', () => {
  for (const q of ['跌破支撑该不该止损', '止盈位怎么设', '现在适合加仓还是减仓', '大盘不好要不要减仓', '现在能抄底吗', '补仓还是等一等']) {
    assert.equal(routeDaoPerspective(q).roleTag, '总判断', q)
  }
})

test('决策意图优先于消息与财报等内容词', () => {
  const cases = [
    ['政策利好能不能买', '总判断'],
    ['业绩预告超预期，该不该买', '总判断'],
    ['财报很好值不值得买', '总判断'],
    ['周末政策利好，仓位怎么调', '总判断'],
  ]
  for (const [q, tag] of cases) assert.equal(routeDaoPerspective(q).roleTag, tag, q)
})

test('长短关键词不重复计分：长词命中即覆盖其包含的短词', () => {
  // 短线选股 = 短线选股 + 选股 两个词命中同一处，不得因此压过消息的独立命中
  assert.equal(routeDaoPerspective('短线选股和消息面').roleTag, '通用')
  // 波段池 = 波段池 + 波段 两个词命中同一处，同理不得双计
  assert.equal(routeDaoPerspective('波段池和消息面怎么配合').roleTag, '通用')
  // 单信号仍要能选中，别把长词互斥做成一刀切
  assert.equal(routeDaoPerspective('这周有哪些强势股').roleTag, '选股')
  assert.equal(routeDaoPerspective('想建池拿几个月').roleTag, '波段')
})

test('通用教练提示明确不替用户给具体点位', () => {
  const p = buildCoachPrompt({ personaName: DAO_COACH_LABEL, question: '茅台现在能买吗' })
  assert.match(p, /不是替用户选股/)
  assert.match(p, /不给具体点位|不给点位/)
})

test('返回值可直接拼进教练提示词，且不破坏单一教练口径', () => {
  const r = routeDaoPerspective('这周有哪些强势股可以买')
  const prompt = buildCoachPrompt({ personaName: r.personaName, personaRole: r.personaRole, question: '这周有哪些强势股可以买' })
  assert.match(prompt, /选股分析师/)
  assert.match(prompt, /只讲判断框架/)
  // v0.88.5 起教练可用只读工具，但口吻不能退回流水线：不得要求「先跑取数脚本」，且必须写明只读
  assert.doesNotMatch(prompt, /必须先跑取数脚本|先跑取数脚本/)
  assert.match(prompt, /严禁写/)
  const coach = routeDaoPerspective('你好')
  const p2 = buildCoachPrompt({ personaName: coach.personaName, personaRole: coach.personaRole, question: '你好' })
  assert.match(p2, /不是替用户选股/)
})

test('草稿来源人格保留实际视角，只有通用/空才回悟道大师', () => {
  const raw = '[{"title":"仓位别一次打满","body":"分三批。","tags":["总判断"]}]'
  assert.equal(parseDistillDrafts(raw)[0].persona, DAO_COACH_LABEL, '不传人格仍是教练')
  assert.equal(parseDistillDrafts(raw, { persona: '总判断师' })[0].persona, '总判断师')
  assert.equal(parseDistillDrafts(raw, { persona: '总判断' })[0].persona, '总判断师', '角色简码归一为展示名')
  assert.equal(parseDistillDrafts(raw, { persona: '波段' })[0].persona, '波段管理师')
  for (const fallback of ['通用', '', '   ', '悟道教练', '玉皇大帝', null, undefined]) {
    assert.equal(parseDistillDrafts(raw, { persona: fallback })[0].persona, DAO_COACH_LABEL, String(fallback))
  }
  assert.equal(normalizeCoachPersona('总判断'), DAO_COACH_LABEL, '前台入口仍只有一个教练')
})

test('标签上限统一为 2：草稿与条目都只留前两个角色标签', () => {
  const [draft] = parseDistillDrafts(JSON.stringify([{ body: '一次只做一件事。', tags: ['深度', '消息', '总判断'] }]))
  assert.deepEqual(draft.tags, ['深度', '消息'])
  const item = sanitizeDaoItem({ body: '一次只做一件事。', tags: ['深度', '消息', '总判断'] })
  assert.deepEqual(item.tags, ['深度', '消息'], '条目与草稿同一口径，不能一边 3 一边 2')
})

test('决策口语（追高/套牢/割肉）归总判断视角', () => {
  for (const q of ['我老是追高', '被套牢了怎么办', '这时候该割肉还是拿着', '追高被套了怎么处理']) {
    assert.equal(routeDaoPerspective(q).roleTag, '总判断', q)
  }
})

test('作者方法片段：传入才出现，且位于回答准则之后、用户条目之前；不传则与原提示词一致', () => {
  const base = { personaName: DAO_COACH_LABEL, question: '怎么复盘', entries: [{ kind: '纪律', title: '不追高', body: '不追高' }] }
  const plain = buildCoachPrompt(base)
  assert.ok(!plain.includes('作者方法参考'), '不传 methods 时不出现作者方法段')
  const withMethods = buildCoachPrompt({ ...base, methods: '# 作者方法·悟道\n- 徐小明｜规则先于感觉' })
  assert.match(withMethods, /作者方法参考（待验证/)
  assert.match(withMethods, /规则先于感觉/)
  assert.ok(withMethods.indexOf('【回答准则】') < withMethods.indexOf('【作者方法参考'))
  assert.ok(withMethods.indexOf('【作者方法参考') < withMethods.indexOf('【我的悟道条目'))
  assert.match(withMethods, /不编造行情/, '硬约束不被作者方法段挤掉')
})
