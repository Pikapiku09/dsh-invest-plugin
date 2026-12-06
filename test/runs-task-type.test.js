import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const { taskTypeOf, TASK_TYPES } = await import('../web/src/run-history.ts')

const row = (o) => ({ id: 1, ...o })
const stages = (...names) => names.map((stage) => ({ stage }))

test('八个模板前缀各自命中', () => {
  const cases = [
    ['对 600519.SH 做深度体检：先取最新消息面', '个股体检'],
    ['对 600519.SH 做快速诊断：用必要行情', '个股快诊'],
    ['对 A B 做同口径深度对比（代码以用户输入为准', '深度对比'],
    ['复盘当前持仓账本：先排查持仓相关风险消息', '组合体检'],
    ['扫描隔夜消息、政策、大盘情绪', '早盘异动'],
    ['执行本周波段池周检（纪律 v3.0', '波段周检'],
    ['执行观察仓日检：只处理标的档案中 state=观察', '观察仓日检'],
    ['全市场海选全流程（四阶段严格串行', '海选·全流程'],
  ]
  for (const [question, expected] of cases) {
    assert.equal(taskTypeOf(row({ mode: '个股', question, stages: stages('股票深度分析师') })), expected, question)
  }
})

test('templateId 优先于前缀与 mode；未知 templateId 回落', () => {
  assert.equal(taskTypeOf(row({ templateId: 'watch-daily', mode: '个股', question: '随便' })), '观察仓日检')
  assert.equal(taskTypeOf(row({ templateId: 'nope', mode: '消息', question: '随便' })), '消息扫描')
  // 原型链键（constructor/toString/valueOf/__proto__）不是模板 id，不能被当成命中
  assert.equal(taskTypeOf(row({ templateId: 'constructor', mode: '消息', question: '随便' })), '消息扫描')
})

test('templateName 命中 TASK_TYPES；未知名称回落 mode', () => {
  assert.equal(taskTypeOf(row({ templateName: '个股体检', mode: '消息', question: '随便' })), '个股体检')
  assert.equal(taskTypeOf(row({ templateName: '随便', mode: '消息', question: '随便' })), '消息扫描')
})

test('回填行一律「报告归档」', () => {
  assert.equal(taskTypeOf(row({ backfilled: true, mode: '报告归档', question: 'x' })), '报告归档')
})

test('mode + stages 推断非模板类', () => {
  assert.equal(taskTypeOf(row({ mode: 'all', stages: stages('选股分析师') })), '四角色全流程')
  assert.equal(taskTypeOf(row({ mode: '选股', stages: stages('选股分析师', '市场重点消息获取师', '股票深度分析师', '总判断师') })), '四角色全流程')
  assert.equal(taskTypeOf(row({ mode: '选股', stages: stages('选股分析师') })), '海选选股')
  assert.equal(taskTypeOf(row({ mode: '选股', stages: stages('选股分析师', '股票深度分析师') })), '海选选股')
  assert.equal(taskTypeOf(row({ mode: '消息', stages: stages('市场重点消息获取师') })), '消息扫描')
  assert.equal(taskTypeOf(row({ mode: '个股', stages: stages('股票深度分析师', '总判断师') })), '个股深度')
  assert.equal(taskTypeOf(row({ mode: '个股', stages: stages('总判断师') })), '个股深度')
  assert.equal(taskTypeOf(row({ mode: '深度分析', stages: stages('选股分析师', '股票深度分析师') })), '深度分析（选股+深度）')
  assert.equal(taskTypeOf(row({ mode: '总判断', stages: stages('市场重点消息获取师', '股票深度分析师', '总判断师') })), '组合总判断')
  assert.equal(taskTypeOf(row({ mode: '组合', stages: [] })), '组合总判断')
  assert.equal(taskTypeOf(row({ mode: '波段池', stages: stages('波段池管理师') })), '波段')
})

test('stages 为空的失败/探针运行仍按 mode 归类；mode 缺失或未知 → 其他', () => {
  assert.equal(taskTypeOf(row({ mode: '波段池', ok: false, stages: [] })), '波段')
  assert.equal(taskTypeOf(row({ mode: '', stages: [] })), '其他（自由提问）')
  assert.equal(taskTypeOf(row({ mode: '未知模式', stages: [] })), '其他（自由提问）')
})

test('TASK_TYPES 是固定顺序的完整枚举', () => {
  assert.equal(TASK_TYPES[0], '个股体检')
  assert.equal(TASK_TYPES[TASK_TYPES.length - 1], '报告归档')
  assert.equal(new Set(TASK_TYPES).size, TASK_TYPES.length)
})

// 契约护栏：runs.ts 无法被 node 直接 import（无扩展名相对导入），下拉筛选靠 data-field 字符串
// 与 main.ts 的 change 监听耦合；任一侧改名都会让筛选静默失效，这里用源码文本钉住两侧。
test('契约护栏：runs.ts 发出的 data-field 与 main.ts 接收的一致', () => {
  const runsSrc = readFileSync(new URL('../web/src/runs.ts', import.meta.url), 'utf8')
  const mainSrc = readFileSync(new URL('../web/src/main.ts', import.meta.url), 'utf8')
  assert.ok(runsSrc.includes('data-field="run-task-type"'), 'runs.ts 缺少 data-field="run-task-type"')
  assert.ok(mainSrc.includes("dataset.field === 'run-task-type'"), "main.ts 缺少 dataset.field === 'run-task-type'")
  assert.ok(!runsSrc.includes('run-mode') && !mainSrc.includes('run-mode'), '仍有 run-mode 残留')
  assert.ok(!runsSrc.includes('runMode') && !mainSrc.includes('runMode'), '仍有 runMode 残留')
})
