// 个股知识库详情接口：整理失败时后端仍返回 200 + 上一次整理稿，error 只是整理状态说明。
// 客户端必须保留旧稿让界面展示「整理失败（当前展示上一次结果）」，不能被通用 error 检查拦成读取失败。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const webDir = path.join(here, '..', 'web')
const require0 = createRequire(import.meta.url)

function loadApi() {
  let esbuild
  try {
    const viteEntry = require0.resolve('vite', { paths: [webDir] })
    esbuild = createRequire(viteEntry)('esbuild')
  } catch { return null }
  const out = path.join(os.tmpdir(), `dsh-invest-api-${process.pid}.cjs`)
  esbuild.buildSync({
    entryPoints: [path.join(webDir, 'src', 'api.ts')],
    bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'silent',
  })
  const mod = createRequire(import.meta.url)(out)
  try { fs.rmSync(out, { force: true }) } catch { /* 临时文件 */ }
  return mod.api
}

const api = loadApi()
const skip = api ? undefined : 'web 依赖未安装（esbuild 不可用），跳过前端接口测试'

test('stockNote：200 + error 字段表示整理失败，仍返回上一次整理稿', { skip }, async () => {
  const original = globalThis.fetch
  const detail = {
    code: '510300.SH', name: '沪深300ETF', count: 2, last_ts: '2026-12-06 14:30',
    updated_at: '2026-12-06 14:30', status: 'error', model: 'inherit',
    error: '模型超时，已保留部分阶段输出', new_entries: 1, chars: 864, file: 'stocks/510300.SH.md',
    markdown: '# 沪深300ETF\n\n## 基本面\n\n上一版正文。', entries: [],
  }
  let called = ''
  globalThis.fetch = async (url) => {
    called = String(url)
    return new Response(JSON.stringify(detail), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  try {
    const got = await api.stockNote('510300.SH')
    assert.equal(called, '/dsh-invest/api/stock-note?code=510300.SH')
    assert.equal(got.status, 'error')
    assert.equal(got.error, '模型超时，已保留部分阶段输出')
    assert.equal(got.markdown, detail.markdown, '旧稿正文必须随详情返回给界面')
  } finally { globalThis.fetch = original }
})

test('stockNote：真正的 HTTP 错误（如尚无知识库 404）仍然失败', { skip }, async () => {
  const original = globalThis.fetch
  globalThis.fetch = async () => new Response(JSON.stringify({ error: '该标的还没有归集的个股分析', code: '000001.SZ' }), { status: 404, headers: { 'content-type': 'application/json' } })
  try {
    await assert.rejects(() => api.stockNote('000001.SZ'), /该标的还没有归集的个股分析/)
  } finally { globalThis.fetch = original }
})
