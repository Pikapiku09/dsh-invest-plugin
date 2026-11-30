import test from 'node:test'
import assert from 'node:assert/strict'
import * as wechat from '../packages/dsh-invest/lib/wechat.js'

function fixture(sn, account, title, publishedAt, extra = {}) {
  return {
    sn, account, title, publishedAt,
    url: `https://example.test/${sn}`,
    source: account === '全民操盘手' ? 'sina-weibo' : 'sina-blog',
    sourceLabel: account === '全民操盘手' ? '倩男游神 · 新浪公开同源' : '徐小明 · 新浪博客公开同源',
    markdown: extra.markdown || title,
    html: `<p>${extra.markdown || title}</p>`,
    images: extra.images || [],
    isPrediction: title.includes('预测图'),
    remoteSource: { platform: 'sina-public', url: `https://example.test/${sn}`, publishDate: publishedAt.slice(0, 10), sourceType: 'public-same-author', matchesWechatAccount: true },
  }
}

const main = fixture('sina-weibo-5370667318907247', '全民操盘手', '周一创业板预测图', '2026-11-29 19:05', {
  markdown: '周一创业板预测图\n![图](/dsh-invest/api/wechat/image?date=2026-11-29&sn=sina-weibo-5370667318907247&name=1.jpg)',
  images: [{ name: '1.jpg', url: '/dsh-invest/api/wechat/image?date=2026-11-29&sn=sina-weibo-5370667318907247&name=1.jpg' }],
})
const qmReview = fixture('sina-weibo-5370667145103573', '全民操盘手', '周五一根大阳线，千军万马来相见', '2026-11-29 19:03', { markdown: '周五反弹不是反转，春季躁动虽迟必到。' })
const xm = fixture('sina-blog-4d89b834010302lh', '投资明见', '徐小明：周一操作策略', '2026-11-29 19:39', { markdown: '明天如果回落可以把握机会。今天盘面结构仍然分化。' })
const scoreReview = fixture('sina-weibo-5369883523285166', '全民操盘手', '本周股市预测图非常满意', '2026-11-27 15:11', { markdown: '回顾本周预测图，走势非常一致。' })

test('期次模型导出真实分类与构建函数', () => {
  assert.equal(typeof wechat.classifyIssueArticle, 'function')
  assert.equal(typeof wechat.buildIssueView, 'function')
})

test('真实文章角色不会把预测成绩回顾当成新预测', () => {
  assert.equal(wechat.classifyIssueArticle(main), 'primaryPrediction')
  assert.equal(wechat.classifyIssueArticle(qmReview), 'qmReview')
  assert.equal(wechat.classifyIssueArticle(xm), 'xmStrategy')
  assert.equal(wechat.classifyIssueArticle(scoreReview), 'supplementDisplay')
  assert.equal(wechat.classifyIssueArticle({ ...main, sn: 'text-only', images: [] }), 'supplementForward')
})

test('原文确有预测图但本地化失败时保留期次和缺图事实', () => {
  const broken = { ...main, sn: 'broken-image', images: [], imageErrors: [{ name: '1.jpg', error: 'HTTP 404' }] }
  assert.equal(wechat.classifyIssueArticle(broken), 'primaryPrediction')
  const view = wechat.buildIssueView('2026-11-30', [broken])
  assert.equal(view.primaryPrediction.sn, broken.sn)
  const issues = wechat.buildIssueIndex([broken])
  assert.equal(issues.length, 1)
  assert.equal(issues[0].imageCount, 0)
})


test('徐小明纯当日复盘进入板块二，不冒充次日策略', () => {
  const review = fixture('sina-blog-pure-review', '投资明见', '徐小明：周五市场点评', '2026-11-29 18:00', { markdown: '今天指数缩量分化，收盘仍处在整理结构。' })
  assert.equal(wechat.classifyIssueArticle(review), 'xmReview')
  const view = wechat.buildIssueView('2026-11-30', [main, review])
  assert.deepEqual(view.boards.forecast.articleSns, [main.sn])
  assert.deepEqual(view.boards.review.articleSns, [review.sn])
  assert.equal(view.articles.filter((item) => item.sn === review.sn).length, 1)
})

test('真实策略文的明日直播链接不冒充次日段落，当日内容只进复盘', () => {
  const article = fixture('sina-blog-live-link', '投资明见', '徐小明：周一操作策略', '2026-11-29 10:46', {
    markdown: '点击进入[明日（11月30日）盘中即时直播](https://example.test/live)\n\n明日盘中直播\n\n周五大涨，多方奋力一击。\n\n我今天要说的重点是底部结构。',
  })
  const view = wechat.buildIssueView('2026-11-30', [main, article])
  const boards = wechat.buildBoardInputs(view)
  const forecast = boards.forecast.articles.find((item) => item.sn === article.sn)
  const review = boards.review.articles.find((item) => item.sn === article.sn)
  assert.equal(forecast.markdown, '', '没有明确次日正文时仅保留操作策略标题，不拿直播或复盘凑前瞻')
  assert.match(review.markdown, /周五大涨/)
  assert.doesNotMatch(review.markdown, /盘中即时直播/)
  assert.doesNotMatch(forecast.markdown, /明日盘中直播/)
  assert.doesNotMatch(review.markdown, /明日盘中直播/)
})

test('真实主预测免责声明中的“准确率不高”不是成绩回顾', () => {
  const withDisclaimer = { ...main, markdown: '周一创业板预测图，仅供铁粉股友参考\n特别声明：预测图准确率不高，不能作为任何的投资依据！' }
  assert.equal(wechat.classifyIssueArticle(withDisclaimer), 'primaryPrediction')
})

test('旧盘面复盘提到昨天预测图时不能晋级新一期主预测', () => {
  const oldRebound = fixture('sina-weibo-5369834044918996', '全民操盘手', '股市反弹 2026.11.27 1', '2026-11-27 11:54', {
    markdown: '股市反弹，科技股反弹。\n2，预测图方面，昨天男哥也是硬着头皮出了一张上涨的预测图，大概路径：高开→下杀→探底急速拉升。',
    images: [{ name: '1.jpg' }, { name: '2.jpg' }],
  })
  assert.equal(wechat.classifyIssueArticle(oldRebound), 'supplementDisplay')
})

test('同一发布窗口组成双板块，公开前瞻进入补充观点', () => {
  const forward = fixture('sina-weibo-forward', '全民操盘手', '明日关注一个重要信号', '2026-11-29 18:30', { markdown: '明天观察能否放量。' })
  const oldMain = fixture('sina-weibo-old-main', '全民操盘手', '周一创业板预测图', '2026-11-27 18:00', { images: main.images })
  const view = wechat.buildIssueView('2026-11-30', [oldMain, scoreReview, forward, qmReview, main, xm])
  assert.equal(view.primaryPrediction.sn, main.sn)
  assert.equal(view.publishWindow.date, '2026-11-29')
  assert.deepEqual(view.boards.forecast.articleSns, [main.sn, xm.sn, forward.sn])
  assert.deepEqual(view.boards.review.articleSns, [qmReview.sn, xm.sn])
  assert.deepEqual(view.supplements.map((item) => [item.sn, item.role]), [[forward.sn, 'supplementForward']])
  assert.equal(view.articles.some((item) => item.sn === oldMain.sn || item.sn === scoreReview.sn), false)
})

test('没有其他角色时保留缺失，不拿窗口外旧文补位', () => {
  const view = wechat.buildIssueView('2026-11-30', [main, scoreReview])
  assert.equal(view.primaryPrediction.sn, main.sn)
  assert.deepEqual(view.boards.review.articleSns, [])
  assert.deepEqual(view.supplements, [])
  assert.deepEqual(view.articles.map((item) => item.sn), [main.sn])
})


test('期次索引只收真实主预测并保留最近五期', () => {
  const dates = ['2026-11-22', '2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27']
  const articles = dates.map((date, index) => fixture('primary-' + index, '全民操盘手', '次日股市预测图', date + ' 19:00', { images: main.images }))
  articles.push(scoreReview)
  const issues = wechat.buildIssueIndex(articles)
  assert.deepEqual(issues.map((issue) => issue.date), ['2026-11-30', '2026-11-27', '2026-11-26', '2026-11-25', '2026-11-24'])
  assert.ok(issues.every((issue) => issue.sn.startsWith('primary-')))
})

test('没有当期主预测的日期返回空期次而非回退旧期', () => {
  const view = wechat.buildIssueView('2026-12-01', [main, qmReview, xm])
  assert.equal(view.date, '2026-12-01')
  assert.equal(view.primaryPrediction, null)
  assert.equal(view.publishWindow, null)
  assert.deepEqual(view.articles, [])
})
