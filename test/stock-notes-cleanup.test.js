// 个股知识库清理边界（v0.88.2）
// 旧行为：报告滚出清单后，连「整理稿 <代码>.md」一起删；而 manifest 里 ids/at 还在，
// curateStock 只看 pending → 永远 no-new，这只票的知识库从此不再重建。
// 现在清理只碰派生的 .raw.md，整理稿一律保留。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildStockNotes } from '../packages/dsh-invest/lib/stock-notes.js'

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'stock-notes-cleanup-'))
const reportsDir = path.join(base, 'reports')
const stocksDir = path.join(base, 'stocks')
const storeFile = path.join(base, 'index.json')
fs.mkdirSync(reportsDir, { recursive: true })

const report = (code, name) => [
  '# 投研流水线报告',
  '',
  '<!--stock:' + code + '|' + name + '-->',
  '### ' + name,
  '现价 10，支撑 9.5，止损 9.2。',
  '<!--/stock-->',
  '',
].join('\n')

fs.writeFileSync(path.join(reportsDir, 'r1.md'), report('600519.SH', '贵州茅台') + report('601899.SH', '紫金矿业'), 'utf8')

test.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))

test('报告滚出清单后：只删 .raw.md，整理稿保留', async () => {
  await buildStockNotes({ reportsDir, storeFile, stocksDir, force: true })
  const curated = path.join(stocksDir, '601899.SH.md')
  fs.writeFileSync(curated, '# 紫金矿业（整理稿）\n\n长期逻辑仍在。\n', 'utf8')
  assert.ok(fs.existsSync(path.join(stocksDir, '601899.SH.raw.md')))

  // 紫金的报告滚出清单，只剩茅台
  fs.writeFileSync(path.join(reportsDir, 'r1.md'), report('600519.SH', '贵州茅台'), 'utf8')
  await buildStockNotes({ reportsDir, storeFile, stocksDir, force: true })

  assert.ok(!fs.existsSync(path.join(stocksDir, '601899.SH.raw.md')), '派生原始记录应清掉')
  assert.ok(fs.existsSync(curated), '整理稿是重写本，删了不会自动回来，必须保留')
  assert.equal(fs.readFileSync(curated, 'utf8'), '# 紫金矿业（整理稿）\n\n长期逻辑仍在。\n')
})
