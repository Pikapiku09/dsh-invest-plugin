// 取数脚本随包（v0.88.2）
// 知识库/流水线提示词让子代理直接跑 `python scripts/tushare_query.py`；如果安装包里没有这些脚本，
// 换台机器装完就只剩降级行情。这几条断言把「包里必须带什么」钉死。
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(here, '..')
const pkgDir = path.join(root, 'packages', 'dsh-invest')
const NAMES = ['tushare_query.py', 'realtime_quote.py', 'holdings.py', 'chart.py', 'stockchart.js', 'fetch_pack.js', 'viz.js', 'compare_pack.js']

test('packages/dsh-invest 的 files 字段包含 scripts', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'))
  assert.ok(Array.isArray(pkg.files) && pkg.files.includes('scripts'), 'files 不含 scripts，发布包会漏掉取数脚本')
})

test('包内与仓库 scripts/ 都包含全部运行时脚本，且没有本机绝对路径', () => {
  for (const dir of [path.join(pkgDir, 'scripts'), path.join(root, 'scripts')]) {
    for (const name of NAMES) {
      const file = path.join(dir, name)
      assert.ok(fs.existsSync(file), '缺少运行时脚本：' + file)
    }
  }
  for (const name of ['tushare_query.py', 'holdings.py']) {
    const body = fs.readFileSync(path.join(pkgDir, 'scripts', name), 'utf8')
    assert.ok(!/E:[\\/]Dsh_WorkSapce/.test(body), name + ' 仍写死作者本机路径')
    assert.match(body, /Path\(__file__\)\.resolve\(\)\.parent\.parent/, name + ' 应从脚本位置推 BASE_DIR')
  }
})

test('构建脚本的部署清单覆盖全部八个运行时脚本', () => {
  const body = fs.readFileSync(path.join(root, 'tools', 'build.js'), 'utf8')
  for (const name of NAMES) assert.ok(body.includes("'" + name + "'"), 'build.js DEPLOY_SCRIPTS 缺 ' + name)
})

test('index.js RUNTIME_SCRIPTS 覆盖全部八个运行时脚本', () => {
  const idx = fs.readFileSync(path.join(pkgDir, 'lib', 'index.js'), 'utf8')
  for (const name of NAMES) assert.ok(idx.includes('"' + name + '"'), 'index.js RUNTIME_SCRIPTS 缺 ' + name)
})
