// 公众号日报（wechat）采集与路由测试（2026-11-29）
//
// 起一个本地假 we-mp-rss（RSS + 图片），把 lib/wechat.js 与 6 条 /api/wechat/* 路由当真实代码跑：
// ① HTML→Markdown、图片本地化与 URL 改写；② 幂等（同 sn 第二次跳过，force 才重抓）；
// ③ 图片路由只认 wechat 目录内的图片（穿越/非图片扩展名一律 400）；④ 通道挂了写失败状态而不是抛。
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'invest-wechat-'))
process.env.DSH_INVEST_BASE_DIR = base
process.env.DSH_INVEST_WECHAT = '0'

const { apply } = await import('../packages/dsh-invest/lib/index.js')
const wechat = await import('../packages/dsh-invest/lib/wechat.js')

// ---------- 假通道 ----------
function rssItem(name, key, imgUrl, pubDate = 'Sat, 29 Nov 2026 21:20:00 +0800') {
  return '<item><title>' + name + ' 第 ' + key + ' 篇</title>'
    + '<link>https://mp.weixin.qq.com/s/' + key + '</link>'
    + '<pubDate>' + pubDate + '</pubDate>'
    + '<guid>sn_' + key + '</guid><description><![CDATA[摘要 ' + key + ']]></description>'
    + '<content:encoded><![CDATA[<h2>明日预测</h2><p><strong>放量</strong>上攻 3350。</p><p><img src="' + imgUrl + '" /></p>]]></content:encoded></item>'
}
const FEEDS = { '/rss/feedA': ['全民操盘手', 'aaa'], '/rss/feedB': ['投资明见', 'ccc'] }
let channel = null
let concurrentHits = 0
let runtimeAgents = []
let nextSubagentText = ''
const server = http.createServer((req, res) => {
  if (req.url.startsWith('/img/')) { res.setHeader('content-type', 'image/png'); res.end(PNG); return }
  const img = 'http://127.0.0.1:' + channel + '/img/p.png?wx_fmt=png'
  if (req.url === '/rss/feedUrlGuid') {   // 真实 we-mp-rss 形态：guid 是文章 URL
    res.setHeader('content-type', 'application/xml')
    res.end('<?xml version="1.0"?><rss><channel><title>URL GUID</title>'
      + '<item><title>URL GUID 一篇</title><link>https://mp.weixin.qq.com/s/XyZ123abc</link>'
      + '<guid>https://mp.weixin.qq.com/s/XyZ123abc</guid><pubDate>Sat, 29 Nov 2026 21:20:00 +0800</pubDate>'
      + '<description><![CDATA[摘要]]></description></item></channel></rss>')
    return
  }
  if (req.url === '/rss/feedBadLink') {   // 不可信通道：原文链接必须限制在 http(s)
    res.setHeader('content-type', 'application/xml')
    res.end('<?xml version="1.0"?><rss><channel><title>坏链接</title>'
      + '<item><title>坏链接一篇</title><link>javascript:alert(1)</link>'
      + '<guid>https://mp.weixin.qq.com/s/SafeSn123</guid><pubDate>Sat, 29 Nov 2026 21:20:00 +0800</pubDate>'
      + '<description><![CDATA[摘要]]></description></item></channel></rss>')
    return
  }
  if (req.url === '/rss/feedOldFirst') {   // 旧→新的通道：先发老文章
    res.setHeader('content-type', 'application/xml')
    res.end('<?xml version="1.0"?><rss><channel><title>旧新序</title>'
      + rssItem('旧新序', 'old', img, 'Fri, 28 Nov 2026 21:20:00 +0800')
      + rssItem('旧新序', 'new', img, 'Sat, 29 Nov 2026 21:20:00 +0800') + '</channel></rss>')
    return
  }
  if (req.url === '/rss/feedPrediction') {
    res.setHeader('content-type', 'application/xml')
    res.end('<?xml version="1.0"?><rss><channel><title>全民操盘手</title><item><title>周一创业板预测图</title><link>https://mp.weixin.qq.com/s/Prediction123</link><guid>Prediction123</guid><pubDate>Sat, 29 Nov 2026 19:05:00 +0800</pubDate><content:encoded><![CDATA[<p>次日观察创业板强弱。</p><p><img src="' + img + '" /></p>]]></content:encoded></item></channel></rss>')
    return
  }
  if (req.url === '/rss/feedConcurrent') {
    concurrentHits += 1
    setTimeout(() => {
      res.setHeader('content-type', 'application/xml')
      res.end('<?xml version="1.0"?><rss><channel><title>并发</title>' + rssItem('并发', 'one', img) + '</channel></rss>')
    }, 60)
    return
  }
  const hit = FEEDS[req.url]
  if (!hit) { res.statusCode = 404; res.end('nope'); return }
  res.setHeader('content-type', 'application/xml')
  res.end('<?xml version="1.0"?><rss><channel><title>' + hit[0] + '</title>'
    + rssItem(hit[0], hit[1], img) + rssItem(hit[0], hit[1] + 'b', img) + '</channel></rss>')
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
channel = server.address().port
test.after(() => {
  server.close()
  fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

// ---------- 路由挂载（照 fundamentals-api.test.js 的桩法） ----------
const registered = []
apply({
  get(name) {
    if (name === 'fs') return { resolve: async (p) => p, readText: async (p) => fs.readFileSync(p, 'utf8') }
    if (name === 'sandboxPolicy') return { resolve: () => ({}) }
    if (name === 'agents') return { roots: () => runtimeAgents }
    if (name === 'subagents') return { start: async () => ({ result: Promise.resolve({ output: [{ type: 'text', text: nextSubagentText }] }) }) }
    if (name === 'llm') return { listProviders: () => [], listModels: async () => [], resolveCallConfig: async () => ({}) }
    return undefined
  },
  effect(fn) { fn() },
  webServer: { register: (route) => { registered.push(route); return () => {} } },
  tools: { register: () => () => {} },
  systemPrompt: { section: () => {} },
}, {})

async function call(method, pathAndQuery, body) {
  const route = registered.find((item) => item.path === pathAndQuery.split('?')[0])
  assert.ok(route, '路由未注册：' + pathAndQuery)
  const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body))]
  const req = {
    method, url: pathAndQuery,
    socket: { remoteAddress: '127.0.0.1' },
    headers: { host: 'localhost:3080', 'content-type': 'application/json' },
    async *[Symbol.asyncIterator]() { for (const c of chunks) yield c },
  }
  let status = 0
  let payload = Buffer.alloc(0)
  const headers = {}
  const res = {
    setHeader(k, v) { headers[String(k).toLowerCase()] = v },
    set statusCode(v) { status = v }, get statusCode() { return status },
    end(v) { payload = Buffer.isBuffer(v) ? v : Buffer.from(String(v ?? '')); status = status || 200 },
  }
  await route.handler(req, res)
  return { status, headers, bytes: payload, text: payload.toString('utf8') }
}
const json = (r) => JSON.parse(r.text)

test('9 条 wechat 路由已挂载且带上 invest_run 工具', () => {
  const paths = registered.filter((r) => r.path.includes('/wechat/')).map((r) => r.path).sort()
  assert.deepEqual(paths, [
    '/dsh-invest/api/wechat/collect', '/dsh-invest/api/wechat/config',
    '/dsh-invest/api/wechat/daily', '/dsh-invest/api/wechat/image',
    '/dsh-invest/api/wechat/index', '/dsh-invest/api/wechat/status', '/dsh-invest/api/wechat/summary',
    '/dsh-invest/api/wechat/trend', '/dsh-invest/api/wechat/trend/refresh',
  ])
})

let firstArticleKey = ''
test('POST /config 归一化地址与账号', async () => {
  const r = await call('POST', '/dsh-invest/api/wechat/config', {
    baseUrl: ' http://127.0.0.1:' + channel + '/ ',
    accounts: [{ name: ' 全民操盘手 ', feedId: 'feedA' }, { name: '投资明见', feedId: 'feedB' }, { name: '  ' }],
  })
  assert.equal(r.status, 200)
  const body = json(r)
  assert.equal(body.ok, true)
  assert.equal(body.config.baseUrl, 'http://127.0.0.1:' + channel, '尾部斜杠与空白要清掉')
  assert.equal(body.config.accounts.length, 2, '空名账号要丢弃')
})

test('POST /collect 抓两号并本地化图片', async () => {
  const r = await call('POST', '/dsh-invest/api/wechat/collect', { date: '2026-11-29' })
  assert.equal(r.status, 200)
  const body = json(r)
  assert.equal(body.ok, true)
  assert.equal(body.saved.length, 4, '两号各 2 篇')
  assert.ok(body.saved.every((s) => s.images === 1), '每篇都要下到 1 张图')
  firstArticleKey = body.saved.find((s) => s.account === '全民操盘手').sn
  assert.ok(fs.existsSync(path.join(base, '.dsh-invest', 'wechat', '2026-11-29', firstArticleKey, 'images')))
})

test('GET /daily 正文转好了 Markdown 且图片指向本地接口', async () => {
  const r = await call('GET', '/dsh-invest/api/wechat/daily?date=2026-11-29')
  assert.equal(r.status, 200)
  const body = json(r)
  assert.equal(body.date, '2026-11-29')
  assert.equal(body.accounts.length, 4)
  assert.deepEqual([...new Set(body.accounts.map((a) => a.account))].sort(), ['全民操盘手', '投资明见'])
  const art = body.accounts.find((a) => a.sn === firstArticleKey)
  assert.match(art.markdown, /## 明日预测/, '标题要转成 Markdown')
  assert.match(art.markdown, /\*\*放量\*\*/, '加粗要保留')
  assert.match(art.markdown, new RegExp('/dsh-invest/api/wechat/image\\?date=2026-11-29&sn=' + art.sn + '&name=1\\.png'))
  assert.equal(art.images[0].url.startsWith('/dsh-invest/api/wechat/image'), true)
})

test('GET /index 按天汇总', async () => {
  const body = json(await call('GET', '/dsh-invest/api/wechat/index?days=3'))
  assert.equal(body.days.length, 1)
  assert.equal(body.days[0].date, '2026-11-29')
  assert.equal(body.days[0].accounts.length, 4)
})

test('GET /image 直出本地图片，穿越与非法扩展名一律拒绝', async () => {
  const ok = await call('GET', '/dsh-invest/api/wechat/image?date=2026-11-29&sn=' + firstArticleKey + '&name=1.png')
  assert.equal(ok.status, 200)
  assert.equal(ok.headers['content-type'], 'image/png')
  assert.equal(ok.bytes.length, PNG.length)
  const traversal = await call('GET', '/dsh-invest/api/wechat/image?date=2026-11-29&sn=' + firstArticleKey + '&name=..%2F..%2Fconfig.json')
  assert.equal(traversal.status, 400)
  const badExt = await call('GET', '/dsh-invest/api/wechat/image?date=2026-11-29&sn=x&name=1.txt')
  assert.equal(badExt.status, 400)
  const badMethod = await call('POST', '/dsh-invest/api/wechat/image?date=2026-11-29&sn=' + firstArticleKey + '&name=1.png')
  assert.equal(badMethod.status, 405)
})

test('collect 幂等：同一天再抓全部跳过，force 才重抓', async () => {
  const again = json(await call('POST', '/dsh-invest/api/wechat/collect', { date: '2026-11-29' }))
  assert.equal(again.saved.length, 0)
  assert.equal(again.skipped.length, 4)
  const forced = json(await call('POST', '/dsh-invest/api/wechat/collect', { date: '2026-11-29', force: true }))
  assert.equal(forced.saved.length, 4)
})

test('collect 全局幂等：跨天同 sn 不复制文章，force 仍更新原目录', async () => {
  const nextDay = json(await call('POST', '/dsh-invest/api/wechat/collect', { date: '2026-11-30' }))
  assert.equal(nextDay.saved.length, 0)
  assert.equal(nextDay.skipped.length, 4)
  const index = JSON.parse(fs.readFileSync(path.join(base, '.dsh-invest', 'wechat', 'index.json'), 'utf8'))
  assert.equal(Object.keys(index.locations || {}).length, 4)
  assert.equal(index.locations[firstArticleKey].date, '2026-11-29')
  const forced = json(await call('POST', '/dsh-invest/api/wechat/collect', { date: '2026-11-30', force: true }))
  assert.equal(forced.saved.length, 4)
  assert.ok(forced.saved.every((item) => item.date === '2026-11-29'))
})

test('GET /daily 指定不存在的期次返回 404，不回退最近文章', async () => {
  const r = await call('GET', '/dsh-invest/api/wechat/daily?date=2030-01-01')
  assert.equal(r.status, 404)
})

test('brief 带出两号标题、配图绝对路径与免责口径', async () => {
  const brief = await wechat.brief({ date: '2026-11-29', perAccount: 120 })
  assert.match(brief, /【公众号日报（外部观点，非本流水线产出）】日期 2026-11-29/)
  assert.match(brief, /全民操盘手《全民操盘手 第 aaa 篇》/)
  assert.match(brief, /配图\(本地绝对路径/)
  assert.ok(brief.includes(path.join(base, '.dsh-invest', 'wechat', '2026-11-29')), '要给本地绝对路径')
  assert.match(brief, /以实时数据为准/)
})

test('通道不可用时 collect 不抛：写失败状态，路由返回 500 + error', async () => {
  await call('POST', '/dsh-invest/api/wechat/config', { baseUrl: 'http://127.0.0.1:9' })
  const r = await call('POST', '/dsh-invest/api/wechat/collect', { date: '2026-11-30' })
  assert.equal(r.status, 500)
  const body = json(r)
  assert.equal(body.ok, false)
  assert.ok(body.error)
  const st = json(await call('GET', '/dsh-invest/api/wechat/status'))
  assert.equal(st.status.healthy, false)
  assert.ok(st.status.lastError)
})

test('通道按旧→新发布时，取的是最新那篇（按 pubDate 倒序）', async () => {
  await call('POST', '/dsh-invest/api/wechat/config', {
    baseUrl: 'http://127.0.0.1:' + channel,
    accounts: [{ name: '旧新序', feedId: 'feedOldFirst' }],
  })
  const body = json(await call('POST', '/dsh-invest/api/wechat/collect', { date: '2026-11-29' }))
  assert.equal(body.saved.length, 2)
  assert.equal(body.saved[0].sn, 'sn_new', '通道发的是旧→新，返回顺序反过来，最新的排第一')
})

test('guid 是文章 URL 时，落盘用 /s/ 后的真 sn', async () => {
  await call('POST', '/dsh-invest/api/wechat/config', {
    baseUrl: 'http://127.0.0.1:' + channel,
    accounts: [{ name: 'URL GUID', feedId: 'feedUrlGuid' }],
  })
  const body = json(await call('POST', '/dsh-invest/api/wechat/collect', { date: '2026-11-28' }))
  assert.equal(body.saved[0].sn, 'XyZ123abc')
})

test('部分账号失败时保留已抓文章，但状态必须显示异常', async () => {
  await call('POST', '/dsh-invest/api/wechat/config', {
    baseUrl: 'http://127.0.0.1:' + channel,
    accounts: [{ name: 'URL GUID', feedId: 'feedUrlGuid' }, { name: '失联账号', feedId: 'feedMissing' }],
  })
  const body = json(await call('POST', '/dsh-invest/api/wechat/collect', { date: '2026-11-27' }))
  assert.equal(body.ok, true)
  assert.equal(body.saved.length, 0, '同 sn 已在上次采集，不应跨天复制')
  assert.equal(body.skipped.length, 1)
  assert.equal(body.status.healthy, false)
  assert.match(body.status.lastError, /失联账号/)
  const existing = json(await call('GET', '/dsh-invest/api/wechat/daily?date=2026-11-28'))
  assert.ok(existing.accounts.some((article) => article.sn === 'XyZ123abc'), '原目录文章仍可读取')
})

test('不可信原文链接只允许 http(s)，javascript 协议不落盘', async () => {
  await call('POST', '/dsh-invest/api/wechat/config', {
    baseUrl: 'http://127.0.0.1:' + channel,
    accounts: [{ name: '坏链接', feedId: 'feedBadLink' }],
  })
  const body = json(await call('POST', '/dsh-invest/api/wechat/collect', { date: '2026-11-26' }))
  assert.equal(body.saved.length, 1)
  const daily = json(await call('GET', '/dsh-invest/api/wechat/daily?date=2026-11-26'))
  assert.equal(daily.accounts[0].url, '')
})

test('配置接口不回传 AK/SK 明文，只返回是否已配置', async () => {
  const body = json(await call('POST', '/dsh-invest/api/wechat/config', {
    baseUrl: 'http://127.0.0.1:' + channel,
    ak: 'secret-ak', sk: 'secret-sk',
    accounts: [{ name: 'URL GUID', feedId: 'feedUrlGuid' }],
  }))
  assert.equal(body.config.ak, undefined)
  assert.equal(body.config.sk, undefined)
  assert.equal(body.config.hasAk, true)
  assert.equal(body.config.hasSk, true)
  const disk = JSON.parse(fs.readFileSync(path.join(base, '.dsh-invest', 'wechat', 'config.json'), 'utf8'))
  assert.equal(disk.ak, 'secret-ak')
  assert.equal(disk.sk, 'secret-sk')
})

test('同日期并发采集共享一个任务，不重复打外部通道', async () => {
  await call('POST', '/dsh-invest/api/wechat/config', {
    baseUrl: 'http://127.0.0.1:' + channel,
    accounts: [{ name: '并发', feedId: 'feedConcurrent' }],
  })
  concurrentHits = 0
  const [a, b] = await Promise.all([
    call('POST', '/dsh-invest/api/wechat/collect', { date: '2026-11-25' }),
    call('POST', '/dsh-invest/api/wechat/collect', { date: '2026-11-25' }),
  ])
  assert.equal(json(a).saved.length, 1)
  assert.equal(json(b).saved.length, 1)
  assert.equal(concurrentHits, 1)
})

test('每日调度失败按 30s/2min/5min 退避，成功后本时段不再跑', async () => {
  assert.equal(typeof wechat.createWechatScheduler, 'function')
  let calls = 0
  const scheduler = wechat.createWechatScheduler(async () => { calls += 1; return { ok: calls >= 4 } })
  const at = (seconds) => new Date('2026-11-29T08:45:00+08:00').getTime() + seconds * 1000
  await scheduler(new Date(at(0)))
  assert.equal(calls, 1)
  await scheduler(new Date(at(29)))
  assert.equal(calls, 1, '30 秒前不能重试')
  await scheduler(new Date(at(30)))
  assert.equal(calls, 2)
  await scheduler(new Date(at(149)))
  assert.equal(calls, 2)
  await scheduler(new Date(at(150)))
  assert.equal(calls, 3)
  await scheduler(new Date(at(449)))
  assert.equal(calls, 3)
  await scheduler(new Date(at(450)))
  assert.equal(calls, 4, '第 4 次成功后停止')
  await scheduler(new Date(at(1000)))
  assert.equal(calls, 4)
})

test('每日调度把部分账号失败也视为失败，稍后再试', async () => {
  let calls = 0
  const scheduler = wechat.createWechatScheduler(async () => {
    calls += 1
    return { ok: true, status: { healthy: calls > 1 } }
  })
  const start = new Date('2026-11-29T08:45:00+08:00')
  await scheduler(start)
  await scheduler(new Date(start.getTime() + 29000))
  assert.equal(calls, 1)
  await scheduler(new Date(start.getTime() + 30000))
  assert.equal(calls, 2, '部分失败不能在第一次就结束本时段')
})

test('每日调度连续失败后停在第 4 次，晚间不触发，下一自然日重新计数', async () => {
  let calls = 0
  const scheduler = wechat.createWechatScheduler(async () => { calls += 1; return { ok: false } })
  const start = new Date('2026-11-29T08:45:00+08:00').getTime()
  for (const seconds of [0, 30, 150, 450, 1000, 2000]) await scheduler(new Date(start + seconds * 1000))
  assert.equal(calls, 4, '首次 + 三次退避重试，不能每分钟无限打通道')
  await scheduler(new Date('2026-11-29T21:30:00+08:00'))
  assert.equal(calls, 4, '21:30 时段已取消')
  await scheduler(new Date('2026-11-30T08:45:00+08:00'))
  assert.equal(calls, 5, '下一自然日允许新一轮采集')
})

test('08:45 前与旧 07:30 时段都不采集，晚于 08:45 启动可补跑', async () => {
  let calls = 0
  const scheduler = wechat.createWechatScheduler(async () => { calls += 1; return { ok: true } })
  assert.equal(await scheduler(new Date('2026-11-30T07:30:00+08:00')), false)
  assert.equal(await scheduler(new Date('2026-11-30T08:44:59+08:00')), false)
  assert.equal(calls, 0)
  assert.equal(await scheduler(new Date('2026-11-30T09:20:00+08:00')), true, '晚于准点启动补跑一次')
  assert.equal(calls, 1)
  await scheduler(new Date('2026-11-30T21:30:00+08:00'))
  assert.equal(calls, 1)
})

test('08:45 采集健康成功后自动生成同日期总结，失败不生成', async () => {
  const summaries = []
  let healthy = false
  const scheduler = wechat.createWechatScheduler(async () => ({ ok: true, date: '2026-11-30', status: { healthy } }), async (date) => { summaries.push(date) })
  const start = new Date('2026-11-30T08:45:00+08:00')
  await scheduler(start)
  assert.deepEqual(summaries, [])
  healthy = true
  await scheduler(new Date(start.getTime() + 30000))
  assert.deepEqual(summaries, ['2026-11-30'])
  await scheduler(new Date(start.getTime() + 60000))
  assert.deepEqual(summaries, ['2026-11-30'], '同一时段不能重复总结')
})

test('POST /config 保留公开同源字段，公开源独立配置也判定可用', async () => {
  const r = await call('POST', '/dsh-invest/api/wechat/config', {
    baseUrl: '',
    accounts: [{ name: '全民操盘手', feedId: 'MP_WXS_3005669425', source: 'sina-weibo', sourceUrl: 'https://www.sina.cn/media/2431967372' }],
  })
  assert.equal(r.status, 200)
  const body = json(r)
  assert.equal(body.config.accounts[0].source, 'sina-weibo')
  assert.equal(body.config.accounts[0].sourceUrl, 'https://www.sina.cn/media/2431967372')
  assert.equal(body.status.configured, true)
})

test('总结模型配置支持 inherit，非法路由返回 400', async () => {
  const ok = await call('POST', '/dsh-invest/api/wechat/config', { summaryModel: 'inherit' })
  assert.equal(ok.status, 200)
  assert.equal(json(ok).config.summaryModel, 'inherit')
  const bad = await call('POST', '/dsh-invest/api/wechat/config', { summaryModel: '不是合法模型路由' })
  assert.equal(bad.status, 400)
})

test('POST /summary 没有活跃父会话时返回 pending，不伪造总结', async () => {
  await call('POST', '/dsh-invest/api/wechat/config', {
    baseUrl: 'http://127.0.0.1:' + channel,
    accounts: [{ name: '全民操盘手', feedId: 'feedPrediction' }],
  })
  const collected = json(await call('POST', '/dsh-invest/api/wechat/collect', { date: '2026-11-30' }))
  assert.equal(collected.ok, true)
  const r = await call('POST', '/dsh-invest/api/wechat/summary', { date: '2026-11-30' })
  assert.equal(r.status, 200)
  const body = json(r)
  assert.equal(body.summary.boards.forecast.status, 'pending')
  assert.equal(body.summary.boards.forecast.text, '')
})

test('POST /summary 真实宿主返回字符串时可生成，不多包一层 text', async () => {
  await call('POST', '/dsh-invest/api/wechat/config', {
    baseUrl: 'http://127.0.0.1:' + channel,
    accounts: [{ name: '全民操盘手', feedId: 'feedPrediction' }],
  })
  await call('POST', '/dsh-invest/api/wechat/collect', { date: '2026-11-30' })
  runtimeAgents = [{ continuable: true, session: { header: { cwd: base } } }]
  nextSubagentText = JSON.stringify({ text: '主预测提示次日观察创业板强弱，仅为作者观点，等待实时行情验证。', sources: ['Prediction123'] })
  try {
    const r = await call('POST', '/dsh-invest/api/wechat/summary', { date: '2026-11-30', force: true })
    assert.equal(r.status, 200)
    const body = json(r)
    assert.equal(body.summary.boards.forecast.status, 'ok', body.summary.boards.forecast.error)
    assert.match(body.summary.boards.forecast.text, /创业板/)
  } finally {
    runtimeAgents = []
    nextSubagentText = ''
  }
})

test('共享配置判定允许公开源独立调度，不要求 we-mp-rss baseUrl', async () => {
  assert.equal(typeof wechat.isWechatConfigured, 'function')
  await wechat.saveConfig({ baseUrl: '', accounts: [{ name: '公开同源', source: 'sina-weibo', sourceUrl: 'https://example.test/source' }] })
  const cfg = await wechat.loadConfig()
  assert.equal(cfg.baseUrl, '')
  assert.equal(wechat.isWechatConfigured(cfg), true)
  assert.equal(wechat.isWechatConfigured({ baseUrl: '', accounts: [{ name: '只有微信', feedId: 'feedA', source: 'wemp-rss', sourceUrl: '' }] }), false)
})

