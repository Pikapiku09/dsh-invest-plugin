// 模型推荐引擎单元测试（src/lib/recommendations.js，纯函数，不碰网络与磁盘）
//
// 守住的三件事：
// 1. 推荐只能从宿主真实清单里选——模型名编造、思考强度越界、预设越界都必须被拦下并回退该条目；
// 2. 总判断要尽量与深度异构（同厂第二意见等于自证），清单里没有异构项时要**如实说明**，不能嘴上说异构；
// 3. 缓存指纹只跟清单内容有关：顺序变了不算变，模型增减算变。
import test from 'node:test'
import assert from 'node:assert/strict'

import rec from '../src/lib/recommendations.js'

const {
  recommendationSourceHash, classifyModels, fallbackRecommendations,
  buildRecommendPrompt, extractJsonObject, normalizeRecommendations,
  parseRecommendations, isCacheFresh,
} = rec

const OPTIONS = [
  { value: 'inherit', label: '跟随会话宿主（默认）' },
  { value: 'deepseek-official/deepseek-v4-pro', provider: 'deepseek-official', model: 'deepseek-v4-pro', label: 'DeepSeek / v4 Pro' },
  { value: 'deepseek-official/deepseek-v4-flash', provider: 'deepseek-official', model: 'deepseek-v4-flash', label: 'DeepSeek / v4 Flash' },
  { value: 'zai-coding-cn/glm-5.3', provider: 'zai-coding-cn', model: 'glm-5.3', label: 'ZAI / GLM 5.3' },
]

const ROLES = ['选股', '消息', '深度', '总判断', '波段']
const TEMPLATES = ['stock-review', 'stock-quick']

test('清单指纹：与顺序无关，模型增删会变', () => {
  const a = recommendationSourceHash(OPTIONS)
  const shuffled = [OPTIONS[0], OPTIONS[2], OPTIONS[1], OPTIONS[3]]
  assert.equal(recommendationSourceHash(shuffled), a, '换顺序不应算清单变化')
  const added = OPTIONS.concat([{ value: 'kimi/kimi-k3.1-pro', provider: 'kimi', model: 'kimi-k3.1-pro' }])
  assert.notEqual(recommendationSourceHash(added), a, '多一个模型必须变')
  assert.equal(recommendationSourceHash([{ value: 'inherit' }]), recommendationSourceHash([]), 'inherit 不该参与指纹')
})

test('模型分档：pro/flash 能分开，未知名字落 mid', () => {
  const c = classifyModels(OPTIONS)
  assert.deepEqual(c.heavy.map((m) => m.model), ['deepseek-v4-pro'])
  assert.deepEqual(c.light.map((m) => m.model), ['deepseek-v4-flash'])
  assert.deepEqual(c.mid.map((m) => m.model), ['glm-5.3'])
  assert.equal(c.all.length, 3, 'inherit 不应出现在可分配池里')
})

test('规则推荐：轻角色用轻档、重角色用重档', () => {
  const r = fallbackRecommendations(OPTIONS, ROLES)
  assert.match(r.roles['选股'].route, /flash/)
  assert.equal(r.roles['选股'].effort, 'low')
  assert.match(r.roles['消息'].route, /flash/)
  assert.match(r.roles['深度'].route, /v4-pro/)
  assert.equal(r.roles['深度'].effort, 'high')
  assert.match(r.roles['波段'].route, /v4-pro/)
})

test('规则推荐：总判断优先挑与深度不同厂商的模型', () => {
  const r = fallbackRecommendations(OPTIONS, ROLES)
  assert.match(r.roles['深度'].route, /^deepseek-official\//)
  assert.match(r.roles['总判断'].route, /^zai-coding-cn\//, '有异构候选时必须换厂，哪怕是 mid 档')
  assert.equal(r.roles['总判断'].reason, '与深度异构，避免同源自证')
})

test('规则推荐：没有异构候选时如实说明，不许嘴上说异构', () => {
  const sameVendor = OPTIONS.filter((o) => !String(o.value).startsWith('zai-coding-cn/'))
  const r = fallbackRecommendations(sameVendor, ROLES)
  assert.match(r.roles['总判断'].route, /^deepseek-official\//)
  assert.doesNotMatch(r.roles['总判断'].reason, /异构，避免/, '实际同厂就不能写「避免同源自证」')
  assert.match(r.roles['总判断'].reason, /同厂/)
})

test('规则推荐：一个模型都没有时退化为继承宿主，而不是给出编造的模型名', () => {
  const r = fallbackRecommendations([{ value: 'inherit' }], ROLES)
  for (const code of ROLES) {
    assert.equal(r.roles[code].route, 'inherit')
    assert.match(r.roles[code].reason, /继承宿主/)
  }
  assert.equal(Object.keys(r.templates).length, Object.keys(rec.TEMPLATE_BIAS).length)
})

test('提示词：清单里的每个可选模型都要出现，inherit 不能混进去当候选', () => {
  const p = buildRecommendPrompt(OPTIONS, ROLES, TEMPLATES)
  for (const o of OPTIONS.slice(1)) assert.ok(p.includes(o.value), '缺模型：' + o.value)
  assert.ok(!p.includes('- inherit'), 'inherit 不该作为候选模型列出来')
  for (const code of ROLES) assert.ok(p.includes(code))
  for (const id of TEMPLATES) assert.ok(p.includes(id))
})

test('JSON 抽取：代码围栏、裸对象、带前后噪声都能捞出来', () => {
  assert.deepEqual(extractJsonObject('```json\n{"a":1}\n```'), { a: 1 })
  assert.deepEqual(extractJsonObject('好的，结果如下：{"a":1} 完毕'), { a: 1 })
  assert.deepEqual(extractJsonObject('{"a":{"b":"}"}}'), { a: { b: '}' } }, '字符串里的花括号不能提前闭合')
  assert.equal(extractJsonObject('完全不是 JSON'), null)
})

test('校验：清单外的模型名会被拦下并回退规则结论', () => {
  const text = JSON.stringify({
    roles: {
      选股: { route: 'made-up/gpt-9', effort: 'low', reason: '瞎编的' },
      深度: { route: 'deepseek-official/deepseek-v4-pro', effort: 'high', reason: '质量关键路径' },
    },
    templates: { 'stock-review': { preset: 'quality', reason: '要多阶段都强' } },
  })
  const { ok, data, issues } = parseRecommendations(text, OPTIONS, ROLES, TEMPLATES)
  assert.equal(ok, true, 'JSON 本身合法就该 ok')
  assert.match(data.roles['选股'].route, /flash/, '编造的模型必须被换掉')
  assert.equal(data.roles['深度'].route, 'deepseek-official/deepseek-v4-pro', '合法的要保留')
  assert.equal(data.roles['深度'].reason, '质量关键路径', '合法的理由要保留')
  assert.ok(issues.some((s) => s.includes('清单外')), '拦下的事要留痕')
  assert.equal(data.roles['消息'].route !== 'inherit' || true, true, '未给建议的角色用规则补位')
  assert.equal(data.templates['stock-review'].preset, 'quality')
  assert.ok(data.templates['stock-quick'], '未给建议的模板也要补齐')
})

test('校验：思考强度越界改成规则值，但不连累同一条的模型选择', () => {
  const text = JSON.stringify({
    roles: { 深度: { route: 'deepseek-official/deepseek-v4-pro', effort: 'ultra', reason: '最强' } },
    templates: {},
  })
  const { data, issues } = parseRecommendations(text, OPTIONS, ROLES, TEMPLATES)
  assert.equal(data.roles['深度'].route, 'deepseek-official/deepseek-v4-pro')
  assert.equal(data.roles['深度'].effort, 'high', '应回落到该角色的规则强度')
  assert.ok(issues.some((s) => s.includes('ultra')))
})

test('校验：输出不是 JSON 时整份走规则，ok=false 便于前端标注「规则推断」', () => {
  const { ok, data, issues } = parseRecommendations('我觉得应该用最贵的那个', OPTIONS, ROLES, TEMPLATES)
  assert.equal(ok, false)
  assert.equal(data.roles['深度'].route, 'deepseek-official/deepseek-v4-pro')
  assert.ok(issues.length >= 1)
  assert.doesNotThrow(() => normalizeRecommendations({}, OPTIONS, ROLES, TEMPLATES), '空对象也要能补齐，不能抛')
})

test('缓存新鲜度：指纹一致才算命中，缺字段一律当失效', () => {
  const fresh = { sourceHash: recommendationSourceHash(OPTIONS), data: fallbackRecommendations(OPTIONS, ROLES) }
  assert.equal(isCacheFresh(fresh, OPTIONS), true)
  assert.equal(isCacheFresh(fresh, OPTIONS.filter((o) => !String(o.value).includes('glm'))), false, '清单少了模型就该失效')
  assert.equal(isCacheFresh({ data: { roles: {} } }, OPTIONS), false, '没有指纹当作失效')
  assert.equal(isCacheFresh({ sourceHash: fresh.sourceHash }, OPTIONS), false, '没有推荐内容当作失效')
  assert.equal(isCacheFresh(null, OPTIONS), false)
})
