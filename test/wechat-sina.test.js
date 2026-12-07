import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'invest-wechat-sina-'))
process.env.DSH_INVEST_BASE_DIR = base
const wechat = await import('../packages/dsh-invest/lib/wechat.js')
const { formatDateTime } = await import('../web/src/format.ts')

const JPEG = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIQAxAAAAF//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABBQJ//8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAgBAwEBPwF//8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAgBAgEBPwF//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQAGPwJ//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPyF//9oADAMBAAIAAwAAABB//8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAgBAwEBPxB//8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAgBAgEBPxB//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxB//9k=', 'base64')
let port = 0
const seenImageReferers = []
const server = http.createServer((req, res) => {
  const send = (body, type = 'text/html; charset=utf-8', status = 200) => { res.statusCode = status; res.setHeader('content-type', type); res.end(body) }
  if (req.url === '/img.jpg') {
    seenImageReferers.push(req.headers.referer || '')
    if (!String(req.headers.referer || '').startsWith('https://www.sina.cn/')) return send('forbidden', 'text/plain', 403)
    return send(JPEG, 'image/jpeg')
  }
  if (req.url === '/weibo') return send(`
    <a class="post-link" href="/news/detail/100.html"><article class="post">
      <div class="time">2026-11-29 19:05<span>来自 微博网页版</span></div>
      <div class="post-text">周一创业板预测图，仅供铁粉股友参考 特别声明：预测图准确率不高，不能作为任何的投资依据！</div>
    </article></a>
    <a class="post-link" href="/news/detail/104.html"><article class="post">
      <div class="time">2026-11-29 19:04</div><div class="post-text">周五一根大阳线，千军万马来相见，男哥简单做个分析，仅供各位股友参考</div>
    </article></a>
    <a class="post-link" href="/news/detail/101.html"><article class="post">
      <div class="time">2026-11-29 18:00</div><div class="post-text">今晚吃火锅</div>
    </article></a>`)
  if (req.url === '/news/detail/104.html') return send('<article class="article-content"><p>不能和924做简单类比，筹码结构也不一样，反弹不是反转。</p></article>')
  if (req.url === '/news/detail/100.html') return send(`
    <article class="article-content"><p>周一创业板预测图，仅供铁粉股友参考<br>特别声明：预测图准确率不高，不能作为任何的投资依据！</p>
    <div class="image-grid"><img src="http://wx1.sinaimg.cn/middle/abc.jpg" alt=""></div>
    <div class="publish-info">发布于 浙江</div></article>`)
  if (req.url === '/partial') return send(`
    <a class="post-link" href="/news/detail/102.html"><article class="post"><div class="time">2026-11-29 19:04</div><div class="post-text">周五股市复盘</div></article></a>
    <a class="post-link" href="/news/detail/103.html"><article class="post"><div class="time">2026-11-29 19:03</div><div class="post-text">创业板点评</div></article></a>`)
  if (req.url === '/news/detail/102.html') return send('<article class="article-content"><p>反弹不是反转，春季躁动虽迟必到</p></article>')
  if (req.url === '/news/detail/103.html') return send('temporary failure', 'text/plain', 500)
  if (req.url === '/blog') return send(`
    <div class="articleCell"><span class="atc_title"><a href="//127.0.0.1:${port}/s/blog_aaa.html">徐小明：周一操作策略</a></span><span class="atc_tm SG_txtc">2026-11-29 10:46</span></div>
    <div class="articleCell"><span class="atc_title"><a href="//127.0.0.1:${port}/s/blog_live.html">徐小明：11月30日盘中即时直播</a></span><span class="atc_tm SG_txtc">2026-11-29 09:00</span></div>
    <div class="articleCell"><span class="atc_title"><a href="//127.0.0.1:${port}/s/blog_live2.html">徐小明：明日盘中直播</a></span><span class="atc_tm SG_txtc">2026-11-29 08:00</span></div>`)
  if (req.url === '/s/blog_aaa.html') return send(`
    <!-- 正文开始 --><div id="sina_keyword_ad_area2" class="articalContent newfont_family">
    <div>上周三盘后的策略里，我说这个位置是低点要进攻。</div><div><img src="//127.0.0.1:${port}/img.jpg"></div>
    </div><!-- 正文结束 -->`)
  const listedPost = (id, date) => `<a class="post-link" href="/news/detail/${id}.html"><article class="post"><div class="time">${date} 19:00</div><div class="post-text">股市复盘与次日策略 ${id}</div></article></a>`
  if (req.url === '/window') return send([
    ...Array.from({ length: 6 }, (_, i) => listedPost(201 + i, '2026-11-29')),
    listedPost(207, '2026-11-28'), listedPost(208, '2026-11-27'),
  ].join(''))
  if (req.url === '/overflow') return send(Array.from({ length: 21 }, (_, i) => listedPost(300 + i, '2026-11-29')).join(''))
  if (req.url === '/gap') return send([
    listedPost(401, '2026-11-29'), listedPost(402, '2026-11-28'),
    listedPost(403, '2026-11-27'), listedPost(404, '2026-11-26'),
  ].join(''))
  if (/^\/news\/detail\/(?:2\d\d|3\d\d|4\d\d)\.html/.test(req.url)) return send('<article class="article-content"><p>真实窗口正文，包含指数结构与次日观察。</p></article>')
  if (req.url === '/broken-prediction-list') return send(listedPost(501, '2026-11-29').replace('股市复盘与次日策略 501', '周一创业板预测图'))
  if (req.url === '/news/detail/501.html') return send(`<article class="article-content"><p>周一创业板预测图</p><img src="${local}/missing-prediction.jpg"></article>`)
  if (req.url === '/feed/mp.xml') return send(`<?xml version="1.0"?><rss><channel><item><title>微信备用文章</title><link>https://mp.weixin.qq.com/s/Backup123</link><guid>https://mp.weixin.qq.com/s/Backup123</guid><pubDate>Sat, 29 Nov 2026 20:00:00 +0800</pubDate><content:encoded><![CDATA[<p>微信备用正文</p>]]></content:encoded></item></channel></rss>`, 'application/xml')
  send('not found', 'text/plain', 404)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
port = server.address().port
const local = `http://127.0.0.1:${port}`
test.after(() => { server.close(); fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) })

test('新浪微博同源：筛选股市帖、取正文、标记预测图并升级原图', async () => {
  const { items, errors } = await wechat.fetchArticles({ accounts: [{ name: '全民操盘手', source: 'sina-weibo', sourceUrl: local + '/weibo' }] }, { limit: 5 })
  assert.deepEqual(errors, [])
  assert.equal(items.length, 2, '生活帖不能混入，但没有关键词的当日复盘也不能漏')
  assert.equal(items[0].title, '周一创业板预测图')
  assert.equal(items[1].sn, 'sina-weibo-104')
  assert.equal(items[0].publishedAt, '2026-11-29 19:05')
  assert.equal(items[0].sn, 'sina-weibo-100')
  assert.equal(items[0].source, 'sina-weibo')
  assert.equal(items[0].sourceLabel, '倩男游神 · 新浪公开同源')
  assert.equal(items[0].isPrediction, true)
  assert.match(items[0].html, /https:\/\/wx1\.sinaimg\.cn\/large\/abc\.jpg/)
  assert.doesNotMatch(items[0].html, /发布于 浙江/)
})

test('新浪博客同源：排除直播帖、读取完整正文并补全协议相对图片', async () => {
  const { items, errors } = await wechat.fetchArticles({ accounts: [{ name: '投资明见', source: 'sina-blog', sourceUrl: local + '/blog' }] }, { limit: 5 })
  assert.deepEqual(errors, [])
  assert.equal(items.length, 1)
  assert.equal(items[0].title, '徐小明：周一操作策略')
  assert.equal(items[0].sn, 'sina-blog-aaa')
  assert.equal(items[0].sourceLabel, '徐小明 · 新浪博客公开同源')
  assert.match(items[0].html, /上周三盘后的策略里/)
  assert.match(items[0].html, /src="https:\/\/127\.0\.0\.1:\d+\/img\.jpg"/)
})

test('公开源单篇详情失败不拖垮其他文章，并显式返回错误', async () => {
  const { items, errors } = await wechat.fetchArticles({ accounts: [{ name: '全民操盘手', source: 'sina-weibo', sourceUrl: local + '/partial' }] }, { limit: 5 })
  assert.equal(items.length, 1)
  assert.match(items[0].html, /反弹不是反转/)
  assert.equal(errors.length, 1)
  assert.match(errors[0], /全民操盘手.*103\.html|全民操盘手.*500/)
})

test('公开列表按采集窗口读取，不再被固定五条截断', async () => {
  const { items, errors } = await wechat.fetchArticles({ accounts: [{ name: '全民操盘手', source: 'sina-weibo', sourceUrl: local + '/window' }] }, { date: '2026-11-29' })
  assert.equal(items.length, 7, '六篇当文加一篇前一自然日都要读到')
  assert.ok(items.some((item) => item.sn === 'sina-weibo-207'))
  assert.equal(items.some((item) => item.sn === 'sina-weibo-208'), false, '窗口外旧文停止读取')
  assert.deepEqual(errors, [])
})

test('公开列表窗口最多读取二十条并显式告警', async () => {
  const { items, warnings } = await wechat.fetchArticles({ accounts: [{ name: '全民操盘手', source: 'sina-weibo', sourceUrl: local + '/overflow' }] }, { date: '2026-11-29' })
  assert.equal(items.length, 20)
  assert.match(warnings.join('；'), /20 条|20条/)
})

test('停摆超过一天时沿列表回读到已知文章，不漏掉中间日期', async () => {
  await wechat.saveConfig({ channel: 'sina-public', baseUrl: '', accounts: [{ name: '全民操盘手', source: 'sina-weibo', sourceUrl: local + '/gap' }] })
  const initial = await wechat.collect({ date: '2026-11-26' })
  assert.equal(initial.ok, true)
  assert.deepEqual(initial.saved.map((item) => item.sn), ['sina-weibo-404'])
  const resumed = await wechat.collect({ date: '2026-11-29' })
  assert.equal(resumed.ok, true)
  assert.deepEqual(resumed.saved.map((item) => item.sn).sort(), ['sina-weibo-401', 'sina-weibo-402', 'sina-weibo-403'])
  const idle = await wechat.collect({ date: '2026-11-29' })
  assert.equal(idle.ok, true, '已回读到已知文章后，没有更新是正常空结果，不应误判通道失败')
  assert.equal(idle.saved.length, 0)
  assert.equal(idle.status.healthy, true)
})

test('预测图本地化失败会留下明确错误，不静默伪装成作者未发文', async () => {
  await wechat.saveConfig({ channel: 'sina-public', baseUrl: '', accounts: [{ name: '全民操盘手', source: 'sina-weibo', sourceUrl: local + '/broken-prediction-list' }] })
  const result = await wechat.collect({ date: '2026-11-29', force: true })
  assert.equal(result.ok, true)
  assert.equal(result.status.healthy, false)
  assert.match(result.status.lastError, /预测图|图片.*失败|本地化/)
  const article = JSON.parse(fs.readFileSync(path.join(base, '.dsh-invest', 'wechat', '2026-11-29', 'sina-weibo-501', 'article.json'), 'utf8'))
  assert.equal(article.images.length, 0)
  assert.equal(article.imageErrors.length, 1)
  const index = await wechat.readIndex()
  assert.equal(index.issues[0].sn, 'sina-weibo-501', '下载失败不能抹掉原文确有预测图的期次')
  assert.equal(index.issues[0].imageCount, 0)
  const idle = await wechat.collect({ date: '2026-11-29' })
  assert.equal(idle.saved.length, 0)
  assert.equal(idle.status.healthy, false, '空更新不能抹掉尚未修复的图片错误')
  assert.match(idle.status.lastError, /预测图|图片.*失败|本地化/)
  const retried = await wechat.collect({ date: '2026-11-29', force: true })
  assert.deepEqual(retried.saved.map((item) => item.sn), ['sina-weibo-501'], '强制采集必须重试已知文章的坏图')
  assert.equal(retried.status.healthy, false)
})

test('公开源不可用时回退微信 RSS，同时保留降级警告', async () => {
  const { items, errors } = await wechat.fetchArticles({
    baseUrl: local,
    accounts: [{ name: '全民操盘手', feedId: 'mp', source: 'sina-weibo', sourceUrl: local + '/offline' }],
  }, { limit: 5 })
  assert.equal(items.length, 1)
  assert.equal(items[0].title, '微信备用文章')
  assert.equal(items[0].source, 'wemp-rss')
  assert.equal(items[0].isPrediction, false)
  assert.match(errors.join('；'), /已回退微信原文通道/)
})

test('新浪图片使用新浪 Referer 本地化，正文图片改成本地路由', async () => {
  const art = await wechat.saveArticle({
    account: '全民操盘手', source: 'sina-weibo', sourceLabel: '倩男游神 · 新浪公开同源',
    title: '预测图', url: local + '/news/detail/100.html', publishedAt: '2026-11-29 19:05',
    html: `<p>正文</p><img src="${local}/img.jpg">`, sn: 'sina-weibo-100', isPrediction: true,
  }, '2026-11-29')
  assert.equal(art.images.length, 1)
  assert.match(art.markdown, /\/dsh-invest\/api\/wechat\/image\?date=2026-11-29&sn=sina-weibo-100&name=1\.jpg/)
  assert.equal(art.sourceLabel, '倩男游神 · 新浪公开同源')
  assert.equal(art.isPrediction, true)
  assert.ok(seenImageReferers.every((x) => x.startsWith('https://www.sina.cn/')))
})

test('配置归一化保留每号公开源与微信备用 feedId', async () => {
  await wechat.saveConfig({
    channel: 'sina-public+wemp-rss', baseUrl: local,
    accounts: [{ name: '全民操盘手', source: 'sina-weibo', sourceUrl: ' https://www.sina.cn/media/2431967372 ', feedId: 'MP_WXS_3005669425' }],
  })
  const cfg = await wechat.loadConfig()
  assert.equal(cfg.accounts[0].source, 'sina-weibo')
  assert.equal(cfg.accounts[0].sourceUrl, 'https://www.sina.cn/media/2431967372')
  assert.equal(cfg.accounts[0].feedId, 'MP_WXS_3005669425')
  const status = await wechat.status()
  assert.equal(status.configured, true)
  assert.equal(status.channel, 'sina-public+wemp-rss')
})

test('数字字符串时间戳格式化为可读时间，不原样显示毫秒', () => {
  const shown = formatDateTime('1795963903261')
  assert.doesNotMatch(shown, /1795963903261/)
  assert.match(shown, /2026-11-29/)
})
