// 公众号 JSON 原子写与坏文件隔离（v0.88.2）
// 旧行为：writeJson 直接覆盖目标文件，进程被杀就留半截 JSON；readJson 又把坏文件静默读成空配置，
// 下一次保存把唯一的现场也覆盖掉。现在先写临时文件再 rename，坏内容改名留证。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-atomic-'))
process.env.DSH_INVEST_BASE_DIR = base

test.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))

test('坏配置被隔离而不是静默覆盖；保存后不留临时文件', async () => {
  const w = await import('../packages/dsh-invest/lib/wechat.js')
  fs.mkdirSync(path.dirname(w.CONFIG_FILE), { recursive: true })
  fs.writeFileSync(w.CONFIG_FILE, '{ 这不是 JSON', 'utf8')

  const cfg = await w.loadConfig()
  assert.deepEqual(cfg.accounts, [], '坏文件回退默认配置')

  const dir = path.dirname(w.CONFIG_FILE)
  const quarantined = fs.readdirSync(dir).filter((n) => /\.corrupt-\d+$/.test(n))
  assert.equal(quarantined.length, 1, '坏文件必须改名留证：' + fs.readdirSync(dir).join(', '))
  assert.equal(fs.readFileSync(path.join(dir, quarantined[0]), 'utf8'), '{ 这不是 JSON')

  await w.saveConfig({ accounts: [{ name: '测试号', feedId: 'https://example.com/feed.xml' }] })
  const saved = JSON.parse(fs.readFileSync(w.CONFIG_FILE, 'utf8'))
  assert.equal(saved.accounts[0].name, '测试号')
  assert.deepEqual(fs.readdirSync(dir).filter((n) => /\.tmp-/.test(n)), [], 'rename 后不得残留临时文件')
})
