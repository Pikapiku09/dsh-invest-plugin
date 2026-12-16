// 全局壳层与阅读器守卫（v0.97.0）：图放大层要盖过阅读器、移动侧栏可滚、换报告回到顶部
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(here, '..')
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8')

test('图表放大层 z-index 高于阅读器，且打开/关闭会管理键盘焦点', () => {
  const css = read('web/src/style.css')
  const z = (sel) => Number((new RegExp('\\' + sel + '\\s*\\{[^}]*z-index:\\s*(\\d+)').exec(css) || [0, '0'])[1])
  assert.ok(z('.reader') > 0 && z('.chart-lightbox') > z('.reader'), `lightbox ${z('.chart-lightbox')} 必须高于 reader ${z('.reader')}`)
  const main = read('web/src/main.ts')
  const open = main.slice(main.indexOf('function openChartLightbox'), main.indexOf('function renderHandbook'))
  assert.match(open, /chartLightboxReturnFocus = document\.activeElement/, '打开前要记住触发元素')
  assert.match(open, /requestAnimationFrame\(\(\) => root\.querySelector<HTMLElement>\('\.chart-lightbox-x'\)\?\.focus/, '打开后聚焦关闭按钮')
  assert.match(open, /back\.focus\(\{ preventScroll: true \}\)/, '关闭后把焦点还给触发元素')
  assert.match(open, /appShell\.inert = true/, '打开放大层时背景要 inert')
  assert.match(open, /appShell\.inert = false/, '关闭放大层时解除 inert')
  assert.match(main, /event\.stopImmediatePropagation\(\);\s*closeChartLightbox\(\)/, 'Esc 只关闭放大层，不能再触发阅读器的 Esc')
  assert.match(main, /if \(event\.key === 'Tab'\) \{\s*event\.preventDefault\(\);\s*document\.querySelector<HTMLElement>\('\.chart-lightbox-x'\)\?\.focus/, '放大层要把 Tab 焦点留在关闭按钮上')
  assert.match(read('web/src/reader.ts'), /if \(document\.querySelector\('\.chart-lightbox'\)\) return;/, '阅读器遇到已打开的放大层要交出键盘处理')
})

test('900px 以下移动侧栏可纵向滚动，并隐藏大块累计运行环图避免把末项导航挤出屏幕', () => {
  const css = read('web/src/style.css')
  const start = css.indexOf('@media (max-width: 900px) {')
  const mobile = css.slice(start, css.indexOf('@media (max-width: 680px)', start))
  assert.match(mobile, /\.app-sidebar\s*\{[^}]*overflow-y:\s*auto/s, '手机侧栏要有自己的滚动条')
  assert.match(mobile, /\.sidebar-runs\s*\{\s*display:\s*none/, '手机侧栏隐藏累计运行环图，确保导航可滚到末项')
})

test('阅读器打开新内容（Markdown / 知识库 / 报告）都把滚动位置归零', () => {
  const reader = read('web/src/reader.ts')
  const resets = reader.match(/content\.scrollTop = 0;/g) || []
  assert.ok(resets.length >= 4, `Markdown / 知识库 / 报告加载与报告正文四处都要重置 scrollTop（当前 ${resets.length}）`)
})
