// 工作台侧栏布局与「打开浏览器显示」按钮回归守卫
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const read = (p) => fs.readFileSync(path.join(here, '..', p), 'utf8')

test('左下角累计运行图例不换行：分类名保持横排', () => {
  const css = read('web/src/page-updates.css')
  const item = /\.runs-legend-item\s*\{([^}]*)\}/.exec(css)
  assert.ok(item && /white-space:\s*nowrap/.test(item[1]), '图例项必须 white-space: nowrap，防止「个股 / 组合」竖排')
  const label = /\.runs-legend-item b\s*\{([^}]*)\}/.exec(css)
  assert.ok(label && /flex:\s*none/.test(label[1]), '分类名不得被 flex 压缩')
})

test('侧栏矮窗口可滚动并启用紧凑间距，保证左下角内容可达', () => {
  const css = read('web/src/style.css')
  const sidebar = /\.app-sidebar\s*\{([^}]*)\}/.exec(css)
  assert.ok(sidebar && /overflow-y:\s*auto/.test(sidebar[1]), '侧栏自身必须可纵向滚动兜底')
  const compact = /@media\s*\(max-height:\s*900px\)\s*\{([\s\S]*?)\n\}/.exec(css)
  assert.ok(compact, '缺少矮窗口媒体查询')
  assert.ok(/\.nav-item\s*\{[^}]*min-height:\s*32px/.test(compact[1]), '矮窗口下应压缩导航项高度')
  assert.ok(/\.sidebar-runs\s*\{[^}]*padding/.test(compact[1]), '矮窗口下应压缩累计运行卡片间距')
})

test('工作台面板按钮改为在系统浏览器打开，并带失败回退', () => {
  const client = read('packages/dsh-invest/lib/client.js')
  assert.ok(client.includes('打开浏览器显示'), '按钮文案应为「打开浏览器显示」')
  assert.ok(client.includes('"/api/dsh-invest/open-browser"'), '按钮应调用宿主打开浏览器接口')
  assert.ok(client.includes('window.open(WB_URL'), '接口失败时保留 window.open 回退')
  const host = read('packages/dsh-invest/lib/index.js')
  assert.ok(host.includes('path: "/api/dsh-invest/open-browser"'), '宿主必须注册打开浏览器路由')
  assert.ok(host.includes('browserOpenCommand(process.platform, req.headers.host)'), '宿主必须按平台构造浏览器命令并校验 Host')
  assert.ok(host.includes('Object.assign({ auth: localAnonymousAuth }, route)'), '插件路由必须让本机回环来源免 DSH 登录 Cookie，系统浏览器才能打开工作台')
  assert.ok(read('README.md').includes('打开浏览器显示'), 'README 说明应与按钮文案一致')
})
