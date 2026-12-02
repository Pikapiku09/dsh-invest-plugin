// 提示词预算（docs/提示词预算规则.md）：单角色 >8000 WARN、>10000 FAIL，KB 单模块 >700 WARN
// 预算机制原先只在 node tools/build.js 里跑，改提示词的人不重建就发现不了；
// 这里把同一口径搬进测试，红在提测前。
const { test } = require('node:test')
const assert = require('node:assert/strict')
const prompts = require('../src/prompts.js')

const ROLES = ['P_SELECT', 'P_NEWS', 'P_DEEP', 'P_FINAL', 'P_SWING']
const MODULES = ['KB_PSY', 'KB_VERIFIED', 'SWING_RULES', 'KB_AUTH_SELECT', 'KB_AUTH_FINAL', 'KB_AUTH_DEEP', 'KB_AUTH_SWING', 'KB_AUTH_DAO']

test('单角色提示词不超警戒线 8000 字', () => {
  const over = ROLES.filter((r) => prompts[r].length > 8000).map((r) => r + '=' + prompts[r].length)
  assert.deepEqual(over, [], '超警戒线，按 docs/提示词预算规则.md 先删过时条目/合并重复：' + over.join(', '))
})

test('KB 单模块不超 700 字', () => {
  const over = MODULES.filter((k) => prompts[k].length > 700).map((k) => k + '=' + prompts[k].length)
  assert.deepEqual(over, [], 'KB 模块超限，须 1 进 1 出：' + over.join(', '))
})

test('结论结构化提示词带执行契约字段（watch_until / trigger）', () => {
  const line = prompts.DATA_BASE.split('\n').find((l) => l.includes('【结论结构化】')) || ''
  assert.match(line, /watch_until/, '缺 watch_until：行动层无法判断计划何时过期')
  assert.match(line, /trigger/, '缺 trigger：行动层无法判断等什么条件')
  assert.match(line, /pullback_confirm/, 'trigger 的 kind 取值必须写全（zone / pullback_confirm）')
})
