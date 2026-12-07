// 子代理父 Agent 隔离契约（2026-12-02）
//
// 线上现象：悟道问答、知识库整理的结果会出现在用户自己的某条 DSH 对话里，看起来像
// 「对话内容随机挂载到别的对话下」。
//
// 根因：runPromptSubagent 以前用 `liveAgents(ctx)` 的最后一个当 parent。宿主按
// `parentSession` 把子会话登记到那条对话的子代理目录里，于是网页发起的请求全都挂到了
// 「最近活跃」的那条会话名下——用户根本没在这个会话里问过悟道。
//
// 这里钉住三件事：
//   ① 宿主能 create 时，必须用专用 Agent，不拿活跃会话顶替；
//   ② 专用 Agent 用完必须 dispose，不能每问一次漏一个；
//   ③ 宿主没有 create（老版本）时才退回活跃会话，且不能因此报错。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

import { apply } from '../packages/dsh-invest/lib/index.js'

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'invest-parent-isolation-'))
fs.mkdirSync(path.join(base, '.dsh-invest', 'store'), { recursive: true })
process.env.DSH_INVEST_BASE_DIR = base

const fakeFs = {
  resolve: async (p) => p,
  readText: async (p) => fs.readFileSync(p, 'utf8'),
  writeText: async (p, text) => {
    fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(p, text, 'utf8')
  },
}

// 用户正在看的那条会话：以前会被当成所有子代理的 parent
const userSession = { id: 'session-user', header: { cwd: base }, append() {} }
const userAgent = { id: 'agent-user', session: userSession, options: {} }

let created = 0
let disposed = 0
let canCreate = true
const dedicated = { id: 'agent-dedicated', session: { header: { cwd: base }, append() {} }, options: {} }

const agentsApi = {
  list: () => [userAgent],
  get: (id) => (id === userAgent.id ? userAgent : undefined),
  create: async () => {
    if (!canCreate) throw new Error('no agent factory')
    created += 1
    return { agent: dedicated, dispose: async () => { disposed += 1 } }
  },
}

const calls = []
const subagents = {
  startActivation(spec) {
    calls.push(spec)
    return { result: Promise.resolve({ output: [{ type: 'text', text: '收到。' }] }) }
  },
}

const registered = []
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

async function post(pathname, payload) {
  const route = registered.find((item) => item.path === pathname)
  assert.ok(route, '路由未注册：' + pathname)
  let status = 0
  let text = ''
  const req = {
    method: 'POST', url: pathname, socket: { remoteAddress: '127.0.0.1' }, headers: { host: 'localhost:3080' },
    async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(payload || {})) },
  }
  const res = { setHeader() {}, set statusCode(v) { status = v }, get statusCode() { return status }, end(v) { text = v === undefined ? '' : String(v) } }
  await route.handler(req, res)
  return { status: status || 200, json: text ? JSON.parse(text) : null }
}

test.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))

test('悟道对话用专用 Agent 当 parent，不挂到用户在看的会话上', async () => {
  calls.length = 0
  created = 0
  disposed = 0
  canCreate = true
  const r = await post('/dsh-invest/api/dao/chat', { persona: '教练', messages: [{ role: 'user', text: '我又追高了' }] })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.equal(calls.length, 1)
  assert.equal(calls[0].parent, dedicated, 'parent 必须是专用 Agent；用活跃会话会让宿主把子会话登记进那条对话')
  assert.notEqual(calls[0].parent, userAgent, '不能再拿「活跃列表最后一个」当 parent')
  assert.equal(created, 1)
  assert.equal(disposed, 1, '专用 Agent 用完必须 dispose，否则每问一次漏一个')
})

test('宿主没有 agents.create 时退回活跃会话，但对话仍然可用', async () => {
  calls.length = 0
  canCreate = false
  const r = await post('/dsh-invest/api/dao/chat', { persona: '教练', messages: [{ role: 'user', text: '在吗' }] })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.equal(calls.length, 1)
  assert.equal(calls[0].parent, userAgent, '老宿主没法建专用 Agent，只能退回活跃会话')
})

test('子代理失败时专用 Agent 也必须被释放', async () => {
  calls.length = 0
  created = 0
  disposed = 0
  canCreate = true
  const original = subagents.startActivation
  subagents.startActivation = (spec) => ({ result: Promise.reject(new Error('上游 429')) })
  try {
    const r = await post('/dsh-invest/api/dao/chat', { persona: '教练', messages: [{ role: 'user', text: '说点什么' }] })
    assert.notEqual(r.status, 200, '失败必须如实返回错误')
  } finally {
    subagents.startActivation = original
  }
  assert.equal(disposed, 1, '失败路径同样要 dispose，否则泄漏只会出现在出错的时候')
})
