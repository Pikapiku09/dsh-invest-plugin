// 挂载形态（profile 用 link: packages/dsh-invest）的 invest_run 卡片行为测试。
// 卡片注册在 packages/dsh-invest/lib/client.js（手写 bundle，不经 tools/build.js），
// 沿用 client-bundle.test.js 的 loadBundle() + def.factory(req) + apply(ctx) 桩，
// 但把 createElement 改成记录调用、把 register 的渲染函数留下来，再手动调用 Card 组件。
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const BUNDLE = path.join(here, '..', 'packages', 'dsh-invest', 'lib', 'client.js')

function loadBundle() {
  const code = fs.readFileSync(BUNDLE, 'utf8')
  let registered = null
  const sandbox = {
    window: { __ModuleLoader__: { load: (def) => { registered = def } } },
    document: { createElement: () => ({ setAttribute() {}, appendChild() {} }), head: { appendChild: () => {} }, querySelector: () => null },
    console,
  }
  vm.createContext(sandbox)
  new vm.Script(code, { filename: 'client.js' }).runInContext(sandbox)
  assert.ok(registered, 'bundle 必须调用 window.__ModuleLoader__.load()')
  return registered
}

// 极简 hook 桩：useState 按调用顺序保存状态（支持 setState 后重渲染），useEffect 只记录不执行（不触发 fetch）
function makeReact(created, effects) {
  const hookStates = []
  let hookIdx = 0
  return {
    created,
    resetHooks: () => { hookIdx = 0 },
    React: {
      createElement: (t, p, ...c) => { const el = { t, p, c }; created.push(el); return el },
      useState: (init) => {
        const i = hookIdx++
        if (hookStates[i] === undefined) hookStates[i] = init
        const set = (v) => { hookStates[i] = typeof v === 'function' ? v(hookStates[i]) : v }
        return [hookStates[i], set]
      },
      useEffect: (fn, deps) => { effects.push({ fn, deps }) },
      useRef: () => ({ current: null }),
    },
  }
}

function setup() {
  const def = loadBundle()
  const created = []
  const effects = []
  const { React, resetHooks } = makeReact(created, effects)
  const registrations = []
  const slots = {
    inject: (name, fn) => { const d = fn(); return typeof d === 'function' ? d : () => {} },
    register: (opts, render) => { registrations.push({ opts, render }); return () => {} },
  }
  const ctx = {
    get: (n) => (n === 'slots' ? slots : undefined),
    effect: (fn) => { const d = fn(); return typeof d === 'function' ? d : undefined },
    interval: () => () => {},
  }
  const exportsObj = def.factory((req) => {
    assert.equal(req, 'react', '只应 require react')
    return React
  })
  exportsObj.apply(ctx)
  const toolview = registrations.find((r) => r.opts.name === 'tool.call.toolview' && r.opts.key === 'invest_run')
  assert.ok(toolview, '必须注册 invest_run 工具卡片')
  // 渲染一次卡片：toolview.render 返回 React.createElement(Card, props)，手动调用组件函数
  const renderCard = (props) => {
    resetHooks()
    created.length = 0
    const el = toolview.render(props)
    created.length = 0 // 丢掉外层 {t: Card} 记录，避免展开时重复进入 Card（Card 用 hook）
    return el.t(el.p)
  }
  // 展开组件元素：createElement 桩只记录不渲染，StageBody / BlockView / TableView 得手动调用；
  // 它们产生的新元素由桩追加进 created，索引循环会继续覆盖到（这三者都不用 hook）
  const expandComponents = () => {
    for (let i = 0; i < created.length; i++) {
      const el = created[i]
      if (el && typeof el.t === 'function') el.t(el.p)
    }
  }
  return { created, effects, renderCard, expandComponents }
}

const STAGE_TEXT = [
  '## 深度分析：测试(600519.SH)',
  '### 1 蜡烛图形态',
  '- 射击之星',
  '1. 减仓',
  '> 仅供参考',
  '```js',
  'const a = 1',
  '```',
  '结论 **看多** 与 `RSI 62`。',
  '| 指标 | 值 |',
  '|---|---|',
  '| RSI14 | 62.3 |',
].join('\n')

function doneBlock(text) {
  return {
    kind: 'tool-result',
    meta: {
      mode: 'all',
      charts: [],
      stages: [{ stage: '深度分析', ok: true, text }],
    },
    content: [{ type: 'text', text: '' }],
  }
}

test('挂载形态卡片：展开后阶段正文按 Markdown 块渲染（标题 invr-h4 + 表格 table）', () => {
  const { created, renderCard, expandComponents } = setup()
  renderCard({ block: doneBlock(STAGE_TEXT) })
  // 初始 open=false：点一下卡片头（invr-head 的 onClick）再重渲染，等价用户展开
  const head = created.find((el) => el.p && el.p.className === 'invr-head')
  assert.ok(head, '必须渲染卡片头')
  head.p.onClick()
  renderCard({ block: doneBlock(STAGE_TEXT) })
  expandComponents()

  const classNames = created.map((el) => (el.p && el.p.className) || '')
  const tags = created.map((el) => el.t)
  assert.ok(classNames.includes('invr-h4'), '## 级别标题必须渲染成 invr-h4（实际：' + classNames.join(',') + '）')
  assert.ok(tags.includes('table'), '表格必须渲染成 <table>')
  assert.ok(classNames.includes('invr-h5'), '### 级别标题必须渲染成 invr-h5')
  assert.ok(tags.includes('ul') && classNames.includes('invr-list'), '无序列表必须渲染成 <ul class="invr-list">')
  const ol = created.find((el) => el.t === 'ol')
  assert.ok(ol, '有序列表必须渲染成 <ol>')
  assert.equal(ol.p.start, 1, '有序列表要带起始序号 start')
  assert.ok(classNames.includes('invr-quote'), '引用必须渲染成 invr-quote')
  const pre = created.find((el) => el.t === 'pre')
  assert.ok(pre, '代码块必须渲染成 <pre>')
  assert.equal(pre.p.className, 'invr-code')
  assert.ok(created.some((el) => el.t === 'strong'), '**加粗** 必须渲染成 <strong>')
})

test('挂载形态卡片：未展开时不渲染阶段正文（保持原有折叠行为）', () => {
  const { created, renderCard, expandComponents } = setup()
  renderCard({ block: doneBlock(STAGE_TEXT) })
  expandComponents()
  const classNames = created.map((el) => (el.p && el.p.className) || '')
  assert.ok(!classNames.includes('invr-h4'), '未展开时不应渲染正文块')
  assert.ok(!created.some((el) => el.t === 'table'), '未展开时不应渲染表格')
})

test('挂载形态卡片：孤立代码围栏不吞掉后续正文', () => {
  const { created, renderCard, expandComponents } = setup()
  renderCard({ block: doneBlock('前\n```js\nconst a = 1\n后') })
  const head = created.find((el) => el.p && el.p.className === 'invr-head')
  head.p.onClick()
  renderCard({ block: doneBlock('前\n```js\nconst a = 1\n后') })
  expandComponents()
  assert.ok(!created.some((el) => el.t === 'pre'), '没有配对闭合围栏时不应产生 <pre>')
})

test('挂载形态 bundle：编译通过且含卡片段关键标记', () => {
  const code = fs.readFileSync(BUNDLE, 'utf8')
  assert.doesNotThrow(() => new vm.Script('(function(){' + code + '\n})', { filename: 'client.js' }), 'bundle 必须可编译')
  assert.match(code, /cardSplitBlocks/)
  assert.match(code, /cardInlineMd/)
  assert.match(code, /invr-h3/)
  assert.match(code, /white-space:pre-wrap/)
  assert.match(code, /start: b\.start/)
  assert.ok(!code.includes('encodeURIComponent(c.svg)'), '渲染时不得再编码 SVG')
  assert.ok(!code.includes('encodeURIComponent(charts[zoomIdx].svg)'), '放大镜不得再编码 SVG')
  assert.match(code, /\[block, isDone, open\]/, '取图 effect 依赖必须含 open')
})

test('挂载形态卡片：折叠时不拉图（effect 依赖含 open，折叠态执行不触发 fetch）', () => {
  const { effects, renderCard } = setup()
  renderCard({ block: doneBlock(STAGE_TEXT) })
  const chartEffect = effects[0]
  assert.ok(chartEffect, '应记录到取图 effect')
  assert.equal(chartEffect.deps.length, 3, '依赖应为 [block, isDone, open]')
  assert.equal(chartEffect.deps[2], false, '首次渲染 open=false')
  // 沙箱里没有 fetch：折叠态执行 effect 若仍去拉图会直接 ReferenceError
  assert.doesNotThrow(() => chartEffect.fn(), '折叠态不应发起取图请求')
})

test('挂载形态卡片：年份开头的正文行不被当成有序列表', () => {
  const { created, renderCard, expandComponents } = setup()
  const text = '2024. 年报显示营收增长 12%'
  renderCard({ block: doneBlock(text) })
  const head = created.find((el) => el.p && el.p.className === 'invr-head')
  head.p.onClick()
  renderCard({ block: doneBlock(text) })
  expandComponents()
  assert.ok(!created.some((el) => el.t === 'ol'), '4 位数字开头不是列表序号')
})

test('挂载形态卡片：只剩内联图的文本块不留空 div，表格单元格走行内 Markdown', () => {
  const { created, renderCard, expandComponents } = setup()
  const text = '![](E:/x/a.svg)\n| 指标 | 结论 |\n|---|---|\n| RSI14 | **超买** |'
  renderCard({ block: doneBlock(text) })
  const head = created.find((el) => el.p && el.p.className === 'invr-head')
  head.p.onClick()
  renderCard({ block: doneBlock(text) })
  expandComponents()
  const emptyText = created.find((el) => el.p && el.p.className === 'invr-text' && Array.isArray(el.c) && el.c.length === 0)
  assert.ok(!emptyText, '内联图被丢弃后不应留下空 div')
  assert.ok(created.some((el) => el.t === 'strong'), '单元格里的 **加粗** 必须渲染成 <strong>')
})
