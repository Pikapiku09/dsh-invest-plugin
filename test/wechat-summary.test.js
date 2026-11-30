import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'invest-wechat-summary-'))
process.env.DSH_INVEST_BASE_DIR = base
process.env.DSH_INVEST_WECHAT = '0'
const wechat = await import('../packages/dsh-invest/lib/wechat.js')
const root = path.join(base, '.dsh-invest', 'wechat')
const issueDate = '2026-11-30'
const publishDate = '2026-11-29'
const summaryText = '指数结构与情绪节奏仍需结合量能验证，以下为同源观点归纳，不构成交易指令。'.repeat(6)

const articles = [
  { sn: 'sina-weibo-5370667318907247', account: '全民操盘手', title: '周一创业板预测图', source: 'sina-weibo', sourceLabel: '公开同源 · 新浪微博', isPrediction: true, markdown: '![预测图](/dsh-invest/api/wechat/image?date=2026-11-29&sn=sina-weibo-5370667318907247&name=1.jpg)\n作者认为次日先观察创业板强弱。', images: [{ name: '1.jpg' }] },
  { sn: 'sina-weibo-5370667145103573', account: '全民操盘手', title: '周五一根大阳线', source: 'sina-weibo', sourceLabel: '公开同源 · 新浪微博', markdown: '复盘周五量能、指数与情绪结构。', images: [] },
  { sn: 'sina-blog-4d89b834010302lh', account: '投资明见', title: '周一操作策略', source: 'sina-blog', sourceLabel: '公开同源 · 新浪博客', markdown: '当日结构处于反弹后的分化阶段。次日观察趋势延续与回落风险，不预设确定性结论。', images: [] },
  { sn: 'sina-weibo-forward-text', account: '全民操盘手', title: '明日走势预测补充', source: 'sina-weibo', sourceLabel: '公开同源 · 新浪微博', isPrediction: true, markdown: '纯文字前瞻：关注开盘后的量能确认。', images: [] },
  { sn: 'sina-weibo-5369883523285166', account: '全民操盘手', title: '本周股市预测图非常满意', source: 'sina-weibo', sourceLabel: '公开同源 · 新浪微博', isPrediction: true, markdown: '![回顾](/dsh-invest/api/wechat/image?date=2026-11-29&sn=sina-weibo-5369883523285166&name=1.jpg)', images: [{ name: '1.jpg' }] },
].map((article) => Object.assign({ date: publishDate, publishedAt: '2026-11-29 19:05:00', savedAt: 1, digest: '', url: 'https://example.test/' + article.sn }, article))

function seedIssue() {
  fs.rmSync(root, { recursive: true, force: true })
  fs.mkdirSync(root, { recursive: true })
  const locations = {}
  for (const article of articles) {
    const dir = path.join(root, publishDate, article.sn)
    fs.mkdirSync(path.join(dir, 'images'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'article.json'), JSON.stringify(article))
    fs.writeFileSync(path.join(dir, 'body.md'), article.markdown)
    for (const image of article.images) fs.writeFileSync(path.join(dir, 'images', image.name), 'image')
    locations[article.sn] = { date: publishDate, account: article.account, title: article.title, imageCount: article.images.length, publishedAt: article.publishedAt }
  }
  fs.writeFileSync(path.join(root, 'index.json'), JSON.stringify({ days: [{ date: publishDate, fetchedAt: 1, accounts: Object.values(locations) }], locations }))
  fs.writeFileSync(path.join(root, 'config.json'), JSON.stringify({ channel: 'sina-public', baseUrl: '', summaryModel: 'inherit', accounts: [
    { name: '全民操盘手', source: 'sina-weibo', sourceUrl: 'https://www.sina.cn/media/2431967372', feedId: 'a' },
    { name: '投资明见', source: 'sina-blog', sourceUrl: 'https://blog.sina.com.cn/xuxiaoming8', feedId: 'b' },
  ] }))
}

seedIssue()
test.after(() => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))

test('双板块只读取指定角色，回顾与展示材料不进入模型', async () => {
  assert.equal(typeof wechat.buildBoardInputs, 'function')
  const view = wechat.buildIssueView(issueDate, articles)
  const boards = wechat.buildBoardInputs(view)
  assert.deepEqual(boards.forecast.articles.map((a) => a.sn), ['sina-weibo-5370667318907247', 'sina-blog-4d89b834010302lh', 'sina-weibo-forward-text'])
  assert.deepEqual(boards.review.articles.map((a) => a.sn), ['sina-weibo-5370667145103573', 'sina-blog-4d89b834010302lh'])
  assert.doesNotMatch(boards.forecast.prompt, /非常满意/)
  assert.doesNotMatch(boards.review.prompt, /周一创业板预测图/)
  assert.doesNotMatch(boards.forecast.prompt, /当日结构处于反弹后的分化阶段/)
  assert.doesNotMatch(boards.review.prompt, /次日观察趋势延续与回落风险/)
  assert.match(boards.forecast.prompt, /250～350|250-350/)
  assert.match(boards.forecast.prompt, /不.*买卖指令|不提供.*交易指令/)
})

test('生成两板、保留真实来源与主图路径，相同内容不重复调用', async () => {
  const calls = []
  const generate = async (prompt, opts) => { calls.push({ prompt, opts }); return JSON.stringify({ text: summaryText, sources: ['模型伪造来源也应被忽略'] }) }
  const result = await wechat.ensureSummaries(issueDate, { generate })
  assert.equal(calls.length, 2)
  assert.equal(result.boards.forecast.status, 'ok')
  assert.equal(result.boards.review.status, 'ok')
  assert.equal(result.boards.forecast.text, summaryText)
  assert.deepEqual(result.boards.forecast.sources, ['sina-weibo-5370667318907247', 'sina-blog-4d89b834010302lh', 'sina-weibo-forward-text'])
  assert.equal(calls[0].opts.model, 'inherit')
  const cache = JSON.parse(fs.readFileSync(path.join(root, 'summaries', issueDate + '.json'), 'utf8'))
  assert.equal(cache.boards.forecast.text, summaryText)
  await wechat.ensureSummaries(issueDate, { generate })
  assert.equal(calls.length, 2, '相同 sourceHash 不重复调用模型')
  const daily = await wechat.readDaily(issueDate)
  assert.equal(daily.summary.boards.forecast.status, 'ok')
  const brief = await wechat.brief({ date: issueDate })
  assert.match(brief, /模型归纳/)
  const imagePath = path.join(root, publishDate, articles[0].sn, 'images', '1.jpg')
  assert.ok(brief.includes(imagePath), 'brief 必须使用文章实际落盘日期，而不是期次日期')
})

test('同一期并发生成只执行一组模型任务', async () => {
  let calls = 0
  const generate = async () => { calls += 1; await new Promise((resolve) => setTimeout(resolve, 30)); return JSON.stringify({ text: summaryText }) }
  const [a, b] = await Promise.all([
    wechat.ensureSummaries(issueDate, { generate, force: true }),
    wechat.ensureSummaries(issueDate, { generate, force: true }),
  ])
  assert.equal(calls, 2)
  assert.equal(a.boards.forecast.text, b.boards.forecast.text)
})

test('模型路由变化使旧总结 stale，重新生成后携带新模型', async () => {
  await wechat.saveConfig({ summaryModel: 'demo/new-model@high' })
  const stale = await wechat.getSummaryState(issueDate)
  assert.equal(stale.boards.forecast.status, 'stale')
  let seenModel = ''
  const result = await wechat.ensureSummaries(issueDate, { generate: async (_prompt, opts) => { seenModel = opts.model; return JSON.stringify({ text: summaryText + '新' }) } })
  assert.equal(seenModel, 'demo/new-model@high')
  assert.equal(result.boards.forecast.status, 'ok')
  assert.equal(result.model, 'demo/new-model@high')
})

test('无父会话、坏 JSON 与超长输出都不污染上一份可读总结', async () => {
  const before = await wechat.getSummaryState(issueDate)
  assert.equal(before.boards.forecast.status, 'ok')
  const noParent = new Error('没有活跃父会话')
  noParent.code = 'NO_PARENT'
  const pending = await wechat.ensureSummaries(issueDate, { force: true, generate: async () => { throw noParent } })
  assert.equal(pending.boards.forecast.status, 'pending')
  assert.equal(pending.boards.forecast.text, before.boards.forecast.text)
  const bad = await wechat.ensureSummaries(issueDate, { force: true, generate: async () => '这不是 JSON' })
  assert.equal(bad.boards.forecast.status, 'error')
  assert.equal(bad.boards.forecast.text, before.boards.forecast.text)
  const long = await wechat.ensureSummaries(issueDate, { force: true, generate: async () => JSON.stringify({ text: '长'.repeat(451) }) })
  assert.equal(long.boards.forecast.status, 'error')
  assert.equal(long.boards.forecast.text, before.boards.forecast.text)
  assert.match(long.boards.forecast.error, /450|超长/)
})

test('内容或模型变化后，missing/stale 不残留上一轮错误文案', async () => {
  await wechat.saveConfig({ summaryModel: 'inherit' })
  const stale = await wechat.getSummaryState(issueDate)
  assert.equal(stale.boards.forecast.status, 'stale')
  assert.equal(stale.boards.forecast.error, '')
  const file = path.join(root, 'summaries', issueDate + '.json')
  const cache = JSON.parse(fs.readFileSync(file, 'utf8'))
  cache.boards.forecast.text = ''
  cache.boards.review.text = ''
  fs.writeFileSync(file, JSON.stringify(cache))
  const missing = await wechat.getSummaryState(issueDate)
  assert.equal(missing.boards.forecast.status, 'missing')
  assert.equal(missing.boards.forecast.error, '')
})