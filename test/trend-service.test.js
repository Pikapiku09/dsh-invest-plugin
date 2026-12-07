import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as T from '../packages/dsh-invest/lib/trend.js'
import { createTrendService } from '../packages/dsh-invest/lib/trend-service.js'

const at = (s) => T.parseShanghaiTime(s)
const body = '明天创业板大概率偏多反弹，上证也会跟着走强。'
const quote = '明天创业板大概率偏多反弹'
const article = (sn, account) => ({ sn, account, title: '周一看法', role: 'supplementForward', publishedAt: '2026-11-29 19:08', firstCollectedAt: at('2026-11-29 19:10'), markdown: body, images: [] })
function gtimg(price, prev) {
  const line = (sym) => { const f = new Array(35).fill(''); f[3] = String(price); f[4] = String(prev); f[30] = '20261130102500'; return 'v_' + sym + '="' + f.join('~') + '";' }
  return line('sh000001') + '\n' + line('sz399006')
}
async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'trend-svc-'))
  const state = { now: at('2026-11-30 10:30'), price: 3300, prompts: 0 }
  const wechat = { WECHAT_DIR: dir, readTrendArticles: async () => [article('x1', '投资明见'), article('q1', '全民操盘手')] }
  const make = (env = {}) => createTrendService({
    wechat, now: () => state.now, env,
    readToken: async () => '', hasParent: () => true,
    runPrompt: async () => { state.prompts += 1; return JSON.stringify([{ scope: '创业板', horizon: '次日', direction: '偏多', quote, revision: false }]) },
    readSettings: async () => ({}),
    fetch: async () => { const text = gtimg(state.price, 3200); return { arrayBuffer: async () => new TextEncoder().encode(text).buffer, text: async () => text } },
  })
  return { dir, state, make }
}

test('趋势服务：先无信号，抽取后偏强；同日行情变化升新版本，在跑任务持有的旧版本不变', async () => {
  const { state, make } = await setup()
  const svc = make()
  const first = await svc.current()
  assert.equal(first.status, 'empty')
  assert.equal(first.version, 1)
  assert.equal(state.prompts, 0)

  const r2 = await svc.refresh({ extract: true })
  const pinned = r2.snapshot
  assert.equal(pinned.version, 2)
  assert.equal(pinned.status, 'active')
  assert.equal(pinned.effects.创业板.level, '偏强')
  assert.equal(pinned.effects.上证.applied, false)
  assert.equal(state.prompts, 2)

  state.price = 3100
  state.now += 2 * 60 * 1000
  const r3 = await svc.refresh({ extract: true })
  assert.equal(r3.snapshot.version, 3)
  assert.equal(r3.snapshot.effects.创业板.reason, 'not_confirmed')
  assert.equal(state.prompts, 2, '抽取结果按来源缓存，不重复调用模型')
  assert.equal(pinned.version, 2)
  assert.equal(pinned.effects.创业板.level, '偏强')
  assert.equal(Object.isFrozen(pinned), true)
  assert.equal(svc.store.active().version, 3)
  assert.equal((await svc.current()).version, 3)
})

test('趋势服务：停用开关回基线；重启后按交易日恢复同一版本', async () => {
  const { make } = await setup()
  const svc = make()
  await svc.refresh({ extract: true })
  const reborn = make()
  await reborn.ready()
  assert.equal(reborn.store.active().version, 1)
  assert.equal(reborn.store.active().status, 'active')

  const off = make({ DSH_INVEST_TREND: '0' })
  const snap = await off.current()
  assert.equal(snap.status, 'disabled')
  assert.equal(snap.effects.创业板.applied, false)
  assert.equal(snap.effects.创业板.reason, 'disabled')
  assert.equal(T.effectForCode(snap, '300750.SZ').applied, false)
})

test('趋势服务：纯图不抽取不计票；无图但有正文照常计票', async () => {
  const { dir, state } = await setup()
  let calls = 0
  const mk = (articles) => createTrendService({
    wechat: { WECHAT_DIR: dir, readTrendArticles: async () => articles }, now: () => state.now, env: {},
    readToken: async () => '', hasParent: () => true,
    runPrompt: async () => { calls += 1; return JSON.stringify([{ scope: '创业板', horizon: '次日', direction: '偏多', quote, revision: false }]) },
    readSettings: async () => ({}), fetch: async () => { throw new Error('offline') },
  })
  const imageOnly = Object.assign(article('q1', '全民操盘手'), { markdown: '![预测图](a.png)', images: [{ name: 'a.png' }] })
  const r1 = await mk([imageOnly]).refresh({ extract: true })
  assert.equal(calls, 0, '纯图不调用模型')
  assert.equal(r1.snapshot.status, 'empty')
  assert.equal(r1.snapshot.signals.length, 0)
  const textOnly = article('q2', '全民操盘手')
  const r2 = await mk([textOnly]).refresh({ extract: true })
  assert.equal(calls, 1, '无图但有正文照常抽取')
  assert.equal(r2.snapshot.signals.length, 1)
  assert.equal(r2.snapshot.signals[0].weighted, true)
})

test('趋势服务：没有活跃父会话时不抽取，快照保持无信号并记录待抽取', async () => {
  const { dir, state } = await setup()
  const svc = createTrendService({
    wechat: { WECHAT_DIR: dir, readTrendArticles: async () => [article('x1', '投资明见')] }, now: () => state.now, env: {},
    readToken: async () => '', hasParent: () => false, runPrompt: async () => { throw new Error('不应调用') },
    readSettings: async () => ({}), fetch: async () => { throw new Error('offline') },
  })
  const r = await svc.refresh({ extract: true })
  assert.equal(r.snapshot.status, 'empty')
  assert.ok(r.snapshot.issues.some((x) => x.includes('待抽取')))
  assert.ok(r.snapshot.confirmation.every((c) => c.result === 'missing'), '报价取不到按缺失处理')
})
