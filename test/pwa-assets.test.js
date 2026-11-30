// PWA 资源路由（v0.82.0）
//
// 为什么要有这组测试：手机「添加到主屏幕」需要 manifest 与图标，而工作台的静态资源
// 是逐条 exact 路由硬编码、统一走 isLoopbackRequest 守卫。一旦有人把守卫收紧回「仅
// 127.0.0.1」，手机打开工作台会静默变成白屏/无图标，很难排查。这里钉住三件事：
//   1. 同网段私有来源（手机）能取到资源、content-type 正确；
//   2. 公网来源与非法 Host 仍然 403（不能因为放行局域网就把工作台暴露给公网）；
//   3. 只允许 GET。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

import { apply } from '../packages/dsh-invest/lib/index.js'

const ASSETS = [
  ['/dsh-invest/manifest.webmanifest', 'application/manifest+json'],
  ['/dsh-invest/icon.svg', 'image/svg+xml'],
  ['/dsh-invest/icon-192.png', 'image/png'],
  ['/dsh-invest/icon-512.png', 'image/png'],
]

function makeHarness() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'invest-pwa-'))
  process.env.DSH_INVEST_BASE_DIR = base
  const registered = []
  const fakeFs = {
    resolve: async (p) => p,
    readText: async (p) => fs.readFileSync(p, 'utf8'),
    writeText: async () => {},
  }
  apply({
    get(name) { return name === 'fs' ? fakeFs : undefined },
    effect(fn) { fn() },
    webServer: { register: (route) => { registered.push(route); return () => {} } },
    tools: { register: () => () => {} },
    systemPrompt: { section: () => {} },
  }, {})
  return registered
}

function call(route, { method = 'GET', remote = '127.0.0.1', host = 'localhost:3080' } = {}) {
  const req = {
    method,
    url: route.path,
    headers: { host },
    socket: { remoteAddress: remote },
    on() {},
    async *[Symbol.asyncIterator]() {},
  }
  const out = { status: 0, type: '', body: null }
  const res = {
    setHeader(k, v) { if (String(k).toLowerCase() === 'content-type') out.type = String(v) },
    set statusCode(v) { out.status = v },
    get statusCode() { return out.status },
    end(v) { out.body = v },
  }
  return route.handler(req, res).then(() => out)
}

test('PWA 资源：局域网来源可取到，content-type 正确', async () => {
  const registered = makeHarness()
  for (const [p, type] of ASSETS) {
    const route = registered.find((item) => item.path === p)
    assert.ok(route, '缺少路由 ' + p)
    const r = await call(route, { remote: '192.168.1.115', host: '192.168.1.115:3080' })
    assert.equal(r.status, 200, p + ' 应放行同网段来源')
    assert.match(r.type, new RegExp(type.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), p + ' content-type')
    assert.ok(r.body && r.body.length > 0, p + ' 应有内容')
  }
})

test('PWA 资源：公网来源与非法 Host 一律 403', async () => {
  const registered = makeHarness()
  const route = registered.find((item) => item.path === '/dsh-invest/manifest.webmanifest')
  assert.equal((await call(route, { remote: '203.0.113.9' })).status, 403, '公网来源')
  assert.equal((await call(route, { remote: '192.168.1.115', host: 'evil.example.com' })).status, 403, '非法 Host')
})

test('PWA 资源：非 GET 405', async () => {
  const registered = makeHarness()
  const route = registered.find((item) => item.path === '/dsh-invest/icon.svg')
  assert.equal((await call(route, { method: 'POST' })).status, 405)
})

test('manifest 指向 standalone 且从工作台入口启动', async () => {
  const registered = makeHarness()
  const route = registered.find((item) => item.path === '/dsh-invest/manifest.webmanifest')
  const r = await call(route)
  const manifest = JSON.parse(String(r.body))
  assert.equal(manifest.display, 'standalone')
  assert.equal(manifest.start_url, '/dsh-invest/')
  assert.equal(manifest.scope, '/dsh-invest/')
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 3)
})
