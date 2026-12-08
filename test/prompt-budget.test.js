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

test('深度分析师输出 15 节结构，且图表契约写明内联与图型', () => {
  const deep = prompts.P_DEEP
  for (const mark of ['### 1 蜡烛图形态', '8 measure move', '15 九转/MACD 背离', '每只 ≤5000 字', '合计 ≤20000 字']) {
    assert.ok(deep.includes(mark), 'P_DEEP 缺：' + mark)
  }
  assert.ok(!deep.includes('### 1.蜡烛图 ### 2.六维诊断'), '旧的十标题挤一行应已删除')
  // C2 的技术详版附录按 ### 1–### 8 切分，标题约定必须锁死
  assert.ok(deep.includes('每节单独一行'), 'P_DEEP 应要求每节单独一行标题')
  assert.ok(deep.includes('### N 标题'), 'P_DEEP 应写明 ### N 标题约定（C2 附录切分依赖）')
  assert.ok(deep.includes('### 1 蜡烛图形态'), '第 1 节编号缺失')
  for (let n = 2; n <= 15; n++) assert.ok(deep.includes('｜' + n + ' '), '第 ' + n + ' 节编号缺失')
  assert.ok(deep.includes('｜15 九转/MACD 背离'), '第 15 节标题缺失')
  const chartLine = prompts.DATA_BASE.split('\n').find((l) => l.includes('图表（强制')) || ''
  for (const mark of ['candle', 'osc', 'flow', 'viz.js', '≤12 张', 'E:/']) {
    assert.ok(chartLine.includes(mark), '图表契约缺：' + mark)
  }
  assert.ok(!/stockchart\.js" <ts_code> both/.test(chartLine), '旧的 both 唯一用法应已替换')
})

test('总结提示词要求图表内联一次，不再要求删除图表清单', () => {
  const s = prompts.P_SUMMARY
  assert.ok(s.includes('内联一次'), 'P_SUMMARY 应要求每张图内联一次')
  assert.ok(!s.includes('图表路径清单'), 'P_SUMMARY 不应再要求删除图表路径清单')
  assert.ok(s.includes('3000 字'), '总结字数上限已按 2026-12-08 决定放宽到 3000 字')
})
