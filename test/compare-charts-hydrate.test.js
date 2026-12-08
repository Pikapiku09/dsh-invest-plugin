// 对比页图表必须绕过前端图表缓存（2026-12-08）
//
// 为什么：对比页每次重跑都会用同名文件重新出图（<代码>_candle.svg），
// 而 hydrateCharts 默认按路径缓存 data URL——同一页面里第二次对比会显示上一轮的图，
// 也就是「看起来出图了、其实是旧图」。报告/归档图不能改口径，所以只给对比页的 <img> 加标记。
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

function loadModule(entry, tag) {
  let esbuild
  try {
    const viteEntry = require0.resolve('vite', { paths: [webDir] })
    esbuild = createRequire(viteEntry)('esbuild')
  } catch { return null }
  const out = path.join(os.tmpdir(), `dsh-invest-${tag}-${process.pid}.cjs`)
  esbuild.buildSync({
    entryPoints: [path.join(webDir, 'src', entry)],
    bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'silent',
  })
  const mod = createRequire(import.meta.url)(out)
  try { fs.rmSync(out, { force: true }) } catch { /* 临时文件 */ }
  return mod
}

const md = loadModule('markdown.ts', 'cmp-md')
const skip = md ? false : 'web 依赖未安装（esbuild 不可用），跳过'

const mkImg = (chartPath, fresh) => ({
  dataset: { chartPath, chartFresh: fresh ? '1' : undefined },
  src: '',
  classList: { add() {} },
  replaceWith() {},
})

test('对比页图表（data-chart-fresh）每次都重新拉，报告图仍走缓存', { skip }, async () => {
  let hits = 0
  const realFetch = globalThis.fetch
  globalThis.fetch = async () => {
    hits += 1
    return { ok: true, status: 200, json: async () => ({ path: 'p', svg: '<svg id="' + hits + '"/>' }) }
  }
  try {
    await md.hydrateCharts({ querySelectorAll: () => [mkImg('E:/c/report.svg', false)] })
    await md.hydrateCharts({ querySelectorAll: () => [mkImg('E:/c/report.svg', false)] })
    assert.equal(hits, 1, '报告/归档图按路径缓存，不该重复拉')

    const first = mkImg('E:/c/000823_SZ_candle.svg', true)
    await md.hydrateCharts({ querySelectorAll: () => [first] })
    const second = mkImg('E:/c/000823_SZ_candle.svg', true)
    await md.hydrateCharts({ querySelectorAll: () => [second] })
    assert.equal(hits, 3, '对比页同名图必须重新拉，否则第二次对比还是上一轮的图')
    assert.match(decodeURIComponent(second.src), /<svg id="3"\/>/, '拿到的是最新一次生成的图')
  } finally {
    globalThis.fetch = realFetch
  }
})
