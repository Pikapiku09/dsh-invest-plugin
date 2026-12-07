// 「悟道」条目库路由（v0.78.0）
//
// 线上接口经 DSH 鉴权（401），肉眼看不到服务端到底返回什么；而条目会直接进 prompt，
// 所以这里钉住：落盘形状、更新语义、删除语义、坏文件降级、参数与模型失败的区分。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

import { apply } from '../packages/dsh-invest/lib/index.js'

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'invest-dao-'))
const storeDir = path.join(base, '.dsh-invest', 'store')
fs.mkdirSync(storeDir, { recursive: true })
fs.mkdirSync(path.join(base, 'scripts'), { recursive: true })
process.env.DSH_INVEST_BASE_DIR = base

const DAO_FILE = path.join(storeDir, 'dao.json')
const DAO_BAK = path.join(storeDir, 'dao.bak.json')

// 模型桩：默认按提示词返回对话/沉淀文本，fail=true 时模拟宿主模型不可用
const model = { fail: false, answered: 0 }
const sessions = [{ id: 'sess-dao', header: { cwd: base } }]
const agentsApi = {
  list: () => sessions.map((session) => ({ id: session.id, session, options: {} })),
  get: (id) => sessions.filter((s) => s.id === id).map((session) => ({ id: session.id, session }))[0],
  create: async () => { throw new Error('unused') },
}
const subagents = {
  // 宿主接口是 start(mode, spec)；兼容早期直接 start(spec) 的写法，免得测试桩悄悄脱节
  start(mode, maybeSpec) {
    const spec = maybeSpec && typeof maybeSpec === "object" ? maybeSpec : (mode || {})
    model.answered += 1
    if (model.fail) return { result: Promise.reject(new Error('provider unavailable')) }
    const prompt = Array.isArray(spec.prompt) ? spec.prompt.map((b) => (b && b.text) || '').join('\n') : String(spec.prompt || '')
    model.lastPrompt = prompt
    const text = /提炼成|原子/.test(prompt)
      ? '[{"title":"不要一次打满","body":"一次打满仓位后没有容错空间。","kind":"纪律","tags":["深度","消息"]},' +
        '{"title":"追高即错","body":"追高本质是怕错过，等回踩再买。","kind":"反思","tags":["通用"]}]'
      : '答案：先把「想冲」和判断分开。'
    return { result: Promise.resolve({ output: [{ type: 'text', text }] }) }
  },
}

const registered = []
const fakeFs = {
  resolve: async (p) => p,
  readText: async (p) => fs.readFileSync(p, 'utf8'),
  writeText: async (p, text) => {
    fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(p, text, 'utf8')
  },
}
apply({
  get(name) {
    if (name === 'fs') return fakeFs
    if (name === 'agents') return agentsApi
    if (name === 'subagents') return subagents
    if (name === 'llm') return { listProviders: () => [], listModels: async () => [], resolveCallConfig: async () => ({}) }
    return undefined
  },
  effect(fn) { fn() },
  webServer: { register: (route) => { registered.push(route); return () => {} } },
  tools: { register: () => () => {} },
  systemPrompt: { section: () => {} },
}, {})

async function call(routePath, opts = {}) {
  const route = registered.find((item) => item.path === routePath.split('?')[0])
  assert.ok(route, '路由未注册：' + routePath)
  const method = opts.method || (routePath.endsWith('/dao') ? 'GET' : 'POST')
  // 宿主把 node:http 的 IncomingMessage 原样交给 handler（dsh-host-webserver 的
  // WebRoute.handler 签名就是 (req: IncomingMessage, res)），它只有 req.url，没有
  // req.query——此前这里假造了 query，/dao/job 读不到 id 的 bug 因此从未被测出来。
  const req = {
    method,
    url: routePath,
    socket: { remoteAddress: opts.remote || '127.0.0.1' },
    headers: { host: opts.host || 'localhost:3080', 'content-type': 'application/json' },
    on() {},
    async *[Symbol.asyncIterator]() {
      if (opts.body !== undefined) yield Buffer.from(JSON.stringify(opts.body), 'utf8')
    },
  }
  let status = 0
  let text = ''
  const res = {
    setHeader() {},
    set statusCode(v) { status = v },
    get statusCode() { return status },
    end(v) { text = v === undefined ? '' : String(v) },
  }
  await route.handler(req, res)
  return { status: status || 200, json: text ? JSON.parse(text) : null }
}

const ENTRY = {
  title: '财报前一周不开新仓',
  body: '季报前一周不新开仓，等业绩落地再看。',
  kind: '纪律',
  tags: ['深度', '总判断'],
}

let createdId = ''

test('GET：空库返回空列表，不报错', async () => {
  const r = await call('/dsh-invest/api/dao')
  assert.equal(r.status, 200)
  assert.equal(r.json.ok, true)
  assert.deepEqual(r.json.items, [])
  assert.equal(r.json.stats.total, 0)
})

test('POST entry：新建落盘，GET 能读回', async () => {
  const r = await call('/dsh-invest/api/dao/entry', { body: ENTRY })
  assert.equal(r.status, 200)
  assert.equal(r.json.ok, true)
  assert.ok(r.json.item.id.startsWith('dao_'))
  assert.deepEqual(r.json.items.map((one) => one.title), [ENTRY.title])
  createdId = r.json.item.id

  const raw = JSON.parse(fs.readFileSync(DAO_FILE, 'utf8'))
  assert.equal(raw.version, 1)
  assert.equal(raw.items.length, 1)
  assert.deepEqual(raw.items[0].tags, ['深度', '总判断'])

  const list = await call('/dsh-invest/api/dao')
  assert.equal(list.json.items[0].id, createdId)
})

test('POST entry：带 id 即更新，created_at 保留、updated_at 刷新、写前留备份', async () => {
  const before = JSON.parse(fs.readFileSync(DAO_FILE, 'utf8')).items[0]
  await new Promise((resolve) => setTimeout(resolve, 5))
  const r = await call('/dsh-invest/api/dao/entry', { body: Object.assign({}, ENTRY, { id: createdId, title: '财报前不开新仓（改）', pinned: true }) })
  assert.equal(r.status, 200)
  assert.equal(r.json.items.length, 1, '更新不是新增')
  assert.equal(r.json.item.title, '财报前不开新仓（改）')
  assert.equal(r.json.item.created_at, before.created_at)
  assert.notEqual(r.json.item.updated_at, before.updated_at)
  assert.equal(r.json.item.pinned, true)

  const bak = JSON.parse(fs.readFileSync(DAO_BAK, 'utf8'))
  assert.equal(bak.items[0].title, ENTRY.title, '备份是写前的旧状态')
})

test('参数校验：空正文、非法 id 返回 400；历史 persona 值不再 400（统一归一为教练）', async () => {
  const empty = await call('/dsh-invest/api/dao/entry', { body: { title: '空' } })
  assert.equal(empty.status, 400)
  assert.match(empty.json.error, /正文不能为空/)

  const ghost = await call('/dsh-invest/api/dao/entry', { body: Object.assign({}, ENTRY, { id: 'dao_ghost' }) })
  assert.equal(ghost.status, 400)
  assert.match(ghost.json.error, /不存在或已被删除/)

  const persona = await call('/dsh-invest/api/dao/chat', { body: { persona: '玉皇大帝', messages: [{ role: 'user', text: '在吗' }] } })
  assert.notEqual(persona.status, 400, '前台只有一个教练，历史/未知 persona 值应归一而不是报参数错')
  assert.equal(persona.status, 200)
  assert.equal(persona.json.persona, '悟道大师')
})

test('chat / distill：模型不可用时是 503 且提示可读，不吞成 400', async (t2) => {
  model.fail = true
  t2.after(() => { model.fail = false })
  const chat = await call('/dsh-invest/api/dao/chat', { body: { persona: '深度', messages: [{ role: 'user', text: '聊聊仓位' }] } })
  assert.equal(chat.status, 503)
  assert.match(chat.json.error, /模型暂不可用/)

  const distill = await call('/dsh-invest/api/dao/distill', { body: { persona: '教练', messages: [{ role: 'assistant', text: '仓位别一次打满' }] } })
  assert.equal(distill.status, 503)
  assert.match(distill.json.error, /模型暂不可用/)
})

test('删除：命中返回 removed=1，重复删除 removed=0', async () => {
  const r = await call('/dsh-invest/api/dao/delete', { body: { id: createdId } })
  assert.equal(r.status, 200)
  assert.equal(r.json.removed, 1)
  assert.deepEqual(r.json.items, [])
  const again = await call('/dsh-invest/api/dao/delete', { body: { id: createdId } })
  assert.equal(again.json.removed, 0)
})

test('坏文件：GET 降级成空库，页面不至于打不开', async () => {
  fs.writeFileSync(DAO_FILE, '{ 这不是 json', 'utf8')
  const r = await call('/dsh-invest/api/dao')
  assert.equal(r.status, 200)
  assert.deepEqual(r.json.items, [])
})

test('对话按问题自动选实际视角，并把来源回给前端', async () => {
  const pick = await call('/dsh-invest/api/dao/chat', { body: { persona: '教练', messages: [{ role: 'user', text: '这周有哪些强势股可以买' }] } })
  assert.equal(pick.status, 200)
  assert.equal(pick.json.persona, '选股分析师', '后台自动路由的视角要如实回给前端')

  const decision = await call('/dsh-invest/api/dao/chat', { body: { persona: '深度', messages: [{ role: 'user', text: '这只票现在该不该买，仓位怎么定' }] } })
  assert.equal(decision.json.persona, '总判断师', '决策意图压过前端传来的旧 persona')

  const general = await call('/dsh-invest/api/dao/chat', { body: { persona: '教练', messages: [{ role: 'user', text: '在吗' }] } })
  assert.equal(general.json.persona, '悟道大师', '模棱两可就回通用大师')
})

test('沉淀返回 {drafts} 多条，旧 draft 只是首条副本', async () => {
  const r = await call('/dsh-invest/api/dao/distill', { body: { persona: '教练', messages: [{ role: 'user', text: '帮我深度分析一下这份财报，我怎么复盘' }] } })
  assert.equal(r.status, 200)
  assert.ok(Array.isArray(r.json.drafts), '必须回 drafts 数组')
  assert.equal(r.json.drafts.length, 2, '两条草稿不能粘成一条正文')
  assert.equal(r.json.drafts[0].body, '一次打满仓位后没有容错空间。')
  assert.equal(r.json.draft.title, r.json.drafts[0].title, '旧字段只是首条副本')
  assert.deepEqual(r.json.drafts[0].tags, ['深度', '消息'], '标签上限 2')
  assert.equal(r.json.drafts[0].persona, '深度分析师', '草稿来源保留实际视角')
  assert.equal(r.json.drafts[1].persona, '深度分析师')
  assert.equal(r.json.persona, '深度分析师')
})

test('异步对话任务回实际 persona', async () => {
  const start = await call('/dsh-invest/api/dao/chat', { body: { persona: '教练', messages: [{ role: 'user', text: '周末有什么消息，政策面利好还是利空' }], async: true } })
  assert.equal(start.status, 200)
  assert.ok(start.json.jobId)
  let view = null
  for (let i = 0; i < 40; i++) {
    await new Promise((resolve) => setTimeout(resolve, 25))
    const got = await call('/dsh-invest/api/dao/job?id=' + encodeURIComponent(start.json.jobId), { method: 'GET' })
    view = got.json
    if (view && view.status !== 'running') break
  }
  assert.equal(view.status, 'done')
  assert.equal(view.persona, '消息获取师', '任务视图要带实际视角，而不是只写教练')
})

test('环回限制与方法限制', async () => {
  const remote = await call('/dsh-invest/api/dao', { remote: '203.0.113.9' })
  assert.equal(remote.status, 403)
  const method = await call('/dsh-invest/api/dao', { method: 'POST' })
  assert.equal(method.status, 405)
  const entryMethod = await call('/dsh-invest/api/dao/entry', { method: 'GET' })
  assert.equal(entryMethod.status, 405)
})

test('教练提示词带上持仓账本与标的档案，剔除落账规则，且带只读工具约定（v0.88.5）', async () => {
  fs.mkdirSync(path.join(base, '.dsh-invest'), { recursive: true })
  fs.writeFileSync(path.join(base, '.dsh-invest', '持仓.json'), JSON.stringify({
    updated_at: '2026-12-04T01:00:00.000Z',
    account: { total_asset: 100000, cash: 30000 },
    positions: [{ code: '600118.SH', name: '中国卫星', pool: '波段', shares: 1000, cost: 20, current_price: 19, market_value: 19000, pnl: -1000, pnl_pct: -5, weight_pct: 19, status: '持有', stop: 18.45 }],
  }), 'utf8')
  fs.writeFileSync(path.join(storeDir, 'watchlist.json'), JSON.stringify({
    version: 1, updated_at: null,
    items: [
      { code: '600118.SH', name: '中国卫星', state: '持有', watch: { stance: '减仓', last_conclusion_ts: '2026-12-03T02:00:00.000Z', thesis: '卫星互联网订单兑现', invalidate_if: '订单不及预期' }, position: { cost: 20, stop: 18.45, target: 26 }, monitor: { current_price: 19, dist_stop_pct: 2.98 } },
      { code: '600879.SZ', name: '航天电子', state: '已清仓', watch: {}, position: {}, monitor: {} },
    ],
  }), 'utf8')

  const r = await call('/dsh-invest/api/dao/chat', { body: { persona: '教练', messages: [{ role: 'user', text: '中国卫星该不该清仓' }] } })
  assert.equal(r.status, 200)
  const prompt = model.lastPrompt
  assert.match(prompt, /我的持仓账本/)
  assert.match(prompt, /600118\.SH \| 中国卫星/, '持仓表要进提示词')
  assert.match(prompt, /我的标的档案/)
  assert.match(prompt, /600118\.SH 中国卫星｜持有｜现价 19｜成本 20｜止损 18\.45/, '档案一行一只，带成本与止损')
  assert.doesNotMatch(prompt, /600879\.SZ/, '已清仓不进注入')
  assert.doesNotMatch(prompt, /账本使用规则/, '教练不落账，落账规则不能进提示词')
  assert.match(prompt, /严禁写/)
  assert.match(prompt, /web_search/)
})

test('账本与档案都缺失时对话照常可用，不注入空块', async () => {
  fs.rmSync(path.join(base, '.dsh-invest', '持仓.json'), { force: true })
  fs.rmSync(path.join(storeDir, 'watchlist.json'), { force: true })
  const r = await call('/dsh-invest/api/dao/chat', { body: { persona: '教练', messages: [{ role: 'user', text: '在吗' }] } })
  assert.equal(r.status, 200)
  assert.doesNotMatch(model.lastPrompt, /我的持仓账本/)
  assert.doesNotMatch(model.lastPrompt, /我的标的档案/)
})