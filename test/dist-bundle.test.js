// dist 产物护栏：tools/build.js 把 src/lib/pure.js 的 pureCore 与 src/host.js / src/client.js
// 平铺拼进同一个 code.host / code.client 函数体，两边顶层同名声明会直接 SyntaxError
// （例：src/client.js 顶层 isSepRow / splitBlocks 与 pureCore 撞车 → 动态插件形态卡片整体加载失败）。
// 产物是生成的，必须在 `node tools/build.js` 之后跑。
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const DIST = path.join(here, '..', 'dist')

// 只编译不执行：cordis_define 的 code.host / code.client 就是「函数体」，用 (function(){…}) 包一层编译
function compileError(file) {
  const code = fs.readFileSync(path.join(DIST, file), 'utf8')
  try {
    new vm.Script('(function(){' + code + '\n})', { filename: file })
    return null
  } catch (e) {
    return e
  }
}

test('dist/invest-run.client.js 能作为函数体编译', () => {
  const err = compileError('invest-run.client.js')
  assert.equal(err, null, 'client 产物必须可编译：' + (err && err.message))
})

test('dist/invest-run.host.js 能作为函数体编译', () => {
  const err = compileError('invest-run.host.js')
  assert.equal(err, null, 'host 产物必须可编译：' + (err && err.message))
})

test('dist/invest-run.client.js 顶层符号已加 card 前缀（防回退成与 pureCore 撞名）', () => {
  const code = fs.readFileSync(path.join(DIST, 'invest-run.client.js'), 'utf8')
  assert.match(code, /cardSplitBlocks/, '必须含 cardSplitBlocks')
  assert.match(code, /cardIsSepRow/, '必须含 cardIsSepRow')
  // pureCore 自己就有一份顶层 isSepRow / splitBlocks；client 半部必须只留 card* 版本，
  // 一旦回退成同名顶层声明，这里会数到 2（且上面的编译用例会直接 SyntaxError）
  const topDeclCount = (name) => (code.match(new RegExp('^(const|let|var|function)\\s+' + name + '\\b', 'gm')) || []).length
  assert.equal(topDeclCount('isSepRow'), 1, '顶层 isSepRow 只能有 pureCore 那一份')
  assert.equal(topDeclCount('splitBlocks'), 1, '顶层 splitBlocks 只能有 pureCore 那一份')
  assert.equal(topDeclCount('cardSplitBlocks'), 1, '顶层 cardSplitBlocks 应恰好一份')
})
