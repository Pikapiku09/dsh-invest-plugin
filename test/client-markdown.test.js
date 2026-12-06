// test/client-markdown.test.js
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.join(here, '..', 'src', 'client.js')

// src/client.js 是「return {…}」形式的工厂体：用 vm 包一层函数取到内部纯函数
function loadSplitBlocks() {
  const body = fs.readFileSync(SRC, 'utf8')
  // src/client.js 是「return {…}」形式的工厂体：把顶层 return 改成赋值，才能在末尾把内部纯函数带出来
  const patched = body.replace(/^return \{/m, 'const __def = {') + '\n; return { def: __def, cardSplitBlocks, inlineMd, TableView, BlockView };'
  // 在宿主 realm 编译执行（React/console 作形参传入）：vm.createContext 的独立 realm 产出的数组/对象
  // 原型与宿主不同，assert/strict 的 deepEqual 会报 "same structure but not reference-equal"
  const factory = new vm.Script('(function(React, console){ ' + patched + '\n})', { filename: 'client.js' })
  const sandbox = { React: { createElement: (t, p, ...c) => ({ t, p, c }), Fragment: 'Fragment' }, console }
  return factory.runInThisContext()(sandbox.React, sandbox.console)
}

test('cardSplitBlocks：标题/列表/引用/代码块/表格各自成块', () => {
  const { cardSplitBlocks } = loadSplitBlocks()
  const blocks = cardSplitBlocks([
    '## 深度分析：测试(600519.SH)',
    '### 1 蜡烛图形态',
    '- 射击之星',
    '- 黄昏之星',
    '1. 减仓',
    '2. 观察',
    '> 仅供参考',
    '```js',
    'const a = 1',
    '```',
    '| 指标 | 值 |',
    '|---|---|',
    '| RSI14 | 62.3 |',
    '正文 **加粗** 与 `代码`。',
  ].join('\n'))
  const kinds = blocks.map((b) => b.kind)
  assert.deepEqual(kinds, ['heading', 'heading', 'list', 'list', 'quote', 'code', 'table', 'text'])
  assert.equal(blocks[0].level, 2)
  assert.deepEqual(blocks[2].items, ['射击之星', '黄昏之星'])
  assert.equal(blocks[3].ordered, true)
  assert.equal(blocks[5].text, 'const a = 1')
  assert.deepEqual(blocks[6].rows[0], ['指标', '值'])
})

test('cardSplitBlocks：表格与正文交替不串块；空文本返回空数组', () => {
  const { cardSplitBlocks } = loadSplitBlocks()
  assert.deepEqual(cardSplitBlocks(''), [])
  const blocks = cardSplitBlocks('前\n| a | b |\n|---|---|\n| 1 | 2 |\n后')
  assert.deepEqual(blocks.map((b) => b.kind), ['text', 'table', 'text'])
})

test('inlineMd：加粗/行内代码成节点，内联图 token 被丢弃', () => {
  const { inlineMd } = loadSplitBlocks()
  const nodes = inlineMd('结论 **看多**，`RSI 62`，![图](E:/x/a.svg)')
  const flat = JSON.stringify(nodes)
  assert.match(flat, /看多/)
  assert.match(flat, /strong/)
  assert.match(flat, /code/)
  assert.ok(!flat.includes('a.svg'), '卡片正文不渲染内联图')
})

test('cardSplitBlocks：孤立代码围栏（无配对闭合）不产生 code 块', () => {
  const { cardSplitBlocks } = loadSplitBlocks()
  const blocks = cardSplitBlocks('前\n```js\nconst a = 1\n后')
  assert.ok(!blocks.some((b) => b.kind === 'code'), '只有一个 ``` 时不应产生 code 块')
  assert.deepEqual(blocks.map((b) => b.kind), ['text'])
})

test('BlockView：各块渲染成对应元素与 className', () => {
  const { cardSplitBlocks, BlockView, TableView } = loadSplitBlocks()
  const view = (text) => BlockView({ block: cardSplitBlocks(text)[0] })
  const h1 = view('# 标题')
  assert.equal(h1.t, 'div')
  assert.equal(h1.p.className, 'invr-h3')
  assert.equal(view('## 标题').p.className, 'invr-h4')
  const ul = view('- 射击之星')
  assert.equal(ul.t, 'ul')
  assert.equal(ul.p.className, 'invr-list')
  assert.equal(view('1. 减仓').t, 'ol')
  const quote = view('> 仅供参考')
  assert.equal(quote.t, 'div')
  assert.equal(quote.p.className, 'invr-quote')
  const code = view('```js\nconst a = 1\n```')
  assert.equal(code.t, 'pre')
  assert.equal(code.p.className, 'invr-code')
  const table = view('| 指标 | 值 |\n|---|---|\n| RSI14 | 62.3 |')
  assert.equal(table.t, TableView, '表格块必须交给 TableView 渲染')
  assert.equal(TableView(table.p).t, 'table')
})

test('BlockView：有序列表保留起始序号 start', () => {
  const { cardSplitBlocks, BlockView } = loadSplitBlocks()
  const ol = BlockView({ block: cardSplitBlocks('3. 减仓\n4. 观察')[0] })
  assert.equal(ol.t, 'ol')
  assert.equal(ol.p.start, 3)
})

test('cardSplitBlocks：年份开头的正文行不被当成有序列表', () => {
  const { cardSplitBlocks } = loadSplitBlocks()
  const blocks = cardSplitBlocks('2024. 年报显示营收增长 12%')
  assert.ok(!blocks.some((b) => b.kind === 'list'), '4 位数字开头不是列表序号')
  assert.deepEqual(blocks.map((b) => b.kind), ['text'])
})

test('BlockView：只剩内联图的文本块不渲染空 div', () => {
  const { cardSplitBlocks, BlockView } = loadSplitBlocks()
  const blocks = cardSplitBlocks('### 1 蜡烛图形态\n![](E:/x/a.svg)\n### 2 均线体系')
  assert.deepEqual(blocks.map((b) => b.kind), ['heading', 'text', 'heading'])
  assert.equal(BlockView({ block: blocks[1] }), null, '内联图被丢弃后不应留下空 div')
})

test('TableView：单元格走行内 Markdown', () => {
  const { TableView } = loadSplitBlocks()
  const table = TableView({ rows: [['指标', '结论'], ['RSI14', '**超买**']] })
  const flat = JSON.stringify(table)
  assert.match(flat, /strong/, '单元格里的 **加粗** 必须渲染成 <strong>')
  assert.match(flat, /超买/)
})

test('取图：折叠时不拉图，data URI 在 .then 里拼好（渲染零编码）', () => {
  const src = fs.readFileSync(SRC, 'utf8')
  assert.ok(!src.includes('encodeURIComponent(c.svg)'), '渲染时不得再编码 SVG')
  assert.ok(!src.includes('encodeURIComponent(charts[zoomIdx].svg)'), '放大镜不得再编码 SVG')
  assert.match(src, /src: c\.src/, 'img 直接用 state 里的 src')
  assert.match(src, /\[block, isDone, open\]/, '取图 effect 依赖必须含 open')
})
