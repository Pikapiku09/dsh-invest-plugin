// 个股知识库工作台（v0.95.0）：整理稿在页面主栏直接可读，追问为右轨，窄屏详情优先
//
// 前端是 TS + Vite，这里用 esbuild 把 ask.ts 打成 CJS 在 node 里直接调 renderAsk(state)，
// 对输出 HTML 做断言。esbuild 借道 vite 的依赖解析；web 依赖没装时整组跳过，
// 不让纯后端环境因为这个可选的 UI 测试变红。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(here, '..')
const webDir = path.join(root, 'web')

function loadRenderAsk() {
  let esbuild
  try {
    const viteEntry = require0.resolve('vite', { paths: [webDir] })
    esbuild = createRequire(viteEntry)('esbuild')
  } catch { return null }
  const out = path.join(os.tmpdir(), `dsh-invest-ask-${process.pid}.cjs`)
  esbuild.buildSync({
    entryPoints: [path.join(webDir, 'src', 'ask.ts')],
    bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'silent',
  })
  const mod = createRequire(import.meta.url)(out)
  try { fs.rmSync(out, { force: true }) } catch { /* 临时文件，删不掉也不影响 */ }
  return mod.renderAsk
}
const require0 = createRequire(import.meta.url)

const NOW = Date.now()
const iso = (ms) => new Date(ms).toISOString()
const daysAgo = (days) => iso(NOW - days * 86400_000)
const SPLIT_DOC = [
  '# 贵州茅台（600519.SH）· 个股知识库',
  '> 覆盖 2026-12-08 至 2026-12-14 ｜ 来源 12 份报告 ｜ 更新 2026-12-14',
  '',
  '## 基本面',
  '',
  '### 盈利质量',
  '毛利率 **91.5%**，经营现金流 / 净利 **1.12**。',
  '',
  '### 成长趋势',
  '直营渠道占比提升，吨价同比 **+4.2%**。',
  '',
  '### 风险点',
  '- **批价回落**：连续 4 周下跌需重估。',
  '- **合同负债下降**：环比减少 6.8%。',
  '',
  '### 一句话定性',
  '**高质量现金牛，估值回到中枢下沿，适合分批布局。**',
  '',
  '## 技术面',
  '',
  '### 趋势结构',
  '收盘站上 MA20，仍受 MA60 压制。',
  '',
  '### 关键价位',
  '| 项目 | 数值 |',
  '|---|---|',
  '| 支撑 | **1,400** |',
  '| 压力 | **1,680** |',
  '',
  '## 时间线',
  '',
  '- 12-14 · 总判断 · 维持买入。',
  '- 12-09 · 深度 · 回踩买区。',
  '',
  '## 待核实',
  '',
  '- **批价数据**：需与第三方交叉确认。',
  '- **合同负债口径**：正式财报披露后更新。',
].join('\n')
const LEGACY_DOC = [
  '# 中国卫星（600118.SH）· 个股知识库',
  '> 覆盖 2026-11-24 至 2026-12-08 ｜ 来源 39 份报告 ｜ 更新 2026-12-08',
  '',
  '## 一句话结论',
  '**低估值修复与题材催化并存，等回踩确认再动手。**',
  '',
  '## 核心逻辑',
  '订单与产能仍在爬坡，估值处于历史中枢下沿。',
  '',
  '## 关键价位',
  '> 表内备注：收盘确认',
  '',
  '- 支撑 49.18，压力 53.58。',
  '',
  '## 时间线',
  '',
  '- 12-08 · 总判断 · 维持观察。',
  '',
  '## 待核实',
  '',
  '- **账户口径**：两套说法需对账。',
].join('\n')

function makeState(over = {}) {
  return {
    askQuery: '', askStocksLoading: false, askStocksError: '', askStocksBuiltAt: '2026-11-13 10:53',
    askLetterCollapsed: {}, askStock: '600118.SH', askNoteLoading: false, askNoteError: '',
    askError: '', askDraft: '', askLoading: false, askSuggestionsEditing: false,
    askSuggestions: ['这个结论什么情况下会失效？'], askThreads: {}, askKbTab: 'fundamental', askCharts: [],
    askMode: 'kb', askStocks: [
      { code: '600118.SH', name: '中国卫星', count: 7, curated_at: '2026-11-12 14:47' },
      { code: '600011.SH', name: '华能国际', count: 3 },
      { code: '000823.SZ', name: '超声电子', count: 2 },
      { code: '000001.SZ', name: '平安银行', count: 9 },
    ],
    watchlist: {
      updated_at: '', alerts: [], unread: 0,
      items: [
        { code: '600118.SH', name: '中国卫星', state: '持有' },
        { code: '600011.SH', name: '华能国际', state: '持有' },
        { code: '000823.SZ', name: '超声电子', state: '观察' },
        { code: '600519.SH', name: '贵州茅台', state: '已清仓' },
        { code: '000001.SZ', name: '平安银行', state: '已移除' },
      ],
    },
    askNote: {
      code: '600118.SH', name: '中国卫星', updated_at: '2026-11-12 14:47', count: 7,
      model: 'deepseek-v4.1-flash@low', markdown: LEGACY_DOC,
      status: 'done', new_entries: 0, entries: [{ ts: '2026-11-12', kind: 'report', snippet: 'x' }],
    },
    ...over,
  }
}

function splitState(over = {}) {
  return makeState({
    askStock: '600519.SH',
    askStocks: [{ code: '600519.SH', name: '贵州茅台', count: 12, curated_at: daysAgo(0) }],
    askCharts: ['C:/mock/charts/600519-trend.svg', 'C:/mock/charts/600519-valuation.svg'],
    askNote: {
      code: '600519.SH', name: '贵州茅台', updated_at: daysAgo(0), count: 12,
      model: 'deepseek-v4.1-flash@low', markdown: SPLIT_DOC, status: 'done', new_entries: 0, entries: [],
    },
    ...over,
  })
}

const renderAsk = loadRenderAsk()
const skip = renderAsk ? undefined : 'web 依赖未安装（esbuild 不可用），跳过前端渲染测试'

test('个股知识库：左侧只高亮「持有 / 观察」，已清仓与已移除不打标', { skip }, () => {
  const html = renderAsk(makeState())
  assert.match(html, /ask-stock-row-held[\s\S]*?ask-watch-tag held[^>]*>持有/, '持仓标的应有行高亮 + 标签')
  assert.match(html, /ask-stock-row-watching[\s\S]*?ask-watch-tag watching[^>]*>观察/, '观察标的应有行高亮 + 标签')
  assert.equal((html.match(/ask-watch-tag /g) || []).length, 3, '只给 3 只在管标的打标')
  assert.ok(html.includes('在管 3 只'), '左栏汇总应显示在管数量')
  assert.ok(html.includes('aria-pressed="true"'), '选中行应有 aria 状态')
})

test('个股知识库：整理稿内联在主栏、追问在右轨，不再提示「已收起」或展示原始记录栏', { skip }, () => {
  const html = renderAsk(splitState())
  assert.ok(html.includes('class="panel kb-reading" id="kb-doc"'), '整理稿应直接在主栏可读')
  assert.ok(html.includes('class="panel kb-ask-rail" id="kb-ask-panel"'), '追问应有独立右轨')
  assert.ok(html.includes('class="ask-thread kb-ask-thread" id="ask-thread"'), '追问线程容器保留')
  assert.ok(html.includes('data-action="ask-kb-expand"'), '全屏专注阅读入口仍保留')
  assert.ok(html.includes('重新整理') && html.includes('更新数据'), '原有操作按钮不能丢')
  assert.ok(!html.includes('ask-kb-collapsed') && !html.includes('已收起'), '不能再把正文文案写成收在弹窗里')
  assert.ok(!html.includes('原始记录') && !html.includes('ask-raw'), '原始记录栏仍移除')
  assert.ok(html.includes('data-field="ask-input"') && html.includes('data-action="ask-send"'), '追问输入与发送保留')
  assert.ok(html.includes('data-action="kb-ask-jump"') && !html.includes('href="#kb-ask-panel"'), '窄屏追问入口是聚焦输入框的按钮，不留 URL 哈希')
  assert.ok(html.includes('kb-knowledge-mode'), '页面根节点带作用域与模式类')
})

test('个股知识库：新稿分三页签，未选中面板隐藏但内容都在 DOM 中', { skip }, () => {
  const html = renderAsk(splitState())
  assert.equal((html.match(/role="tab"/g) || []).length, 3, '基本面 / 技术面 / 时间线三个页签')
  assert.match(html, /id="kb-tab-fundamental"[^>]*aria-selected="true"/, '默认选中基本面')
  assert.match(html, /id="kb-panel-fundamental"[^>]*data-kb-panel="fundamental">/, '基本面面板可见')
  assert.match(html, /id="kb-panel-technical"[^>]*data-kb-panel="technical" hidden/, '技术面面板默认隐藏')
  assert.match(html, /id="kb-panel-timeline"[^>]*data-kb-panel="timeline" hidden/, '时间线面板默认隐藏')
  assert.ok(html.includes('直营渠道占比提升') && html.includes('<h4>成长趋势</h4>'), '正文小节应按 Markdown 标题渲染')
  assert.ok(html.includes('收盘站上 MA20') && html.includes('维持买入') && html.includes('需与第三方交叉确认'), '隐藏页签的内容也不能丢')
  assert.ok(html.includes('覆盖 2026-12-08 至 2026-12-14') && html.includes('来源 12 份报告'), '抬头覆盖范围与来源单独展示')
  assert.ok(html.includes('3 个小节') && !html.includes('4 个小节'), '页签只统计留在正文里的小节，不含已前置到摘要卡的定性')
  assert.ok(html.includes('待核实 2 项'), '时间线页签提示待核实条数')
  assert.ok(html.includes('2 张图'), '技术面页签提示图表数量')
})

test('个股知识库：「一句话定性」前置到摘要卡，正文里不再重复一遍', { skip }, () => {
  const html = renderAsk(splitState())
  assert.match(html, /class="kb-summary"[\s\S]*?一句话定性[\s\S]*?高质量现金牛，估值回到中枢下沿，适合分批布局/, '摘要前置并保留强调')
  assert.equal((html.match(/高质量现金牛，估值回到中枢下沿，适合分批布局/g) || []).length, 1, '同一摘要只应出现一次')
  assert.ok(html.includes('摘自整理稿'), '标明摘要来自整理稿，不是系统新生成的结论')
  assert.ok(html.includes('风险点') && html.includes('批价回落'), '风险点仍在正文里')
  assert.ok(html.includes('91.5%'), '正文内容不应因提取摘要而丢失')
  assert.ok(html.includes('<h4 class="kb-heading-risk">风险点</h4>'), '风险点标题单独着色')
  assert.ok(html.includes('class="kb-table-hint"') && html.includes('role="region"') && html.includes('tabindex="0"'), '表格提供窄屏提示与键盘滚动入口')
})

test('个股知识库：技术面集中展示相关图表；按 askKbTab 渲染当前可见面板', { skip }, () => {
  const html = renderAsk(splitState({ askKbTab: 'technical' }))
  assert.match(html, /id="kb-tab-technical"[^>]*aria-selected="true"[^>]*tabindex="0"/, '技术面为当前页签')
  assert.match(html, /id="kb-panel-technical"[^>]*data-kb-panel="technical">/, '技术面面板可见')
  assert.match(html, /id="kb-panel-fundamental"[^>]*data-kb-panel="fundamental" hidden/, '基本面面板隐藏')
  assert.ok(html.includes('class="kb-charts"') && html.includes('600519-trend.svg') && html.includes('600519-valuation.svg'), '相关图表在技术面页签内')
  assert.ok(html.includes('data-chart-path="C:/mock/charts/600519-trend.svg"'), '图表沿用既有按需加载属性')
  assert.ok(html.includes('class="ask-thread kb-ask-thread"'), '切页签不丢追问轨')
  const invalid = renderAsk(splitState({ askKbTab: 'not-a-tab' }))
  assert.match(invalid, /id="kb-tab-fundamental"[^>]*aria-selected="true"/, '未知页签回退到基本面')
})

test('个股知识库：旧七段稿保持整篇，提取「一句话结论」前置，正文与后续引用不丢', { skip }, () => {
  const html = renderAsk(makeState())
  assert.ok(!html.includes('role="tab"'), '旧稿不出半个或空页签')
  assert.ok(html.includes('kb-doc-kind">完整稿'), '标明为完整稿')
  assert.match(html, /class="kb-summary"[\s\S]*?一句话结论[\s\S]*?低估值修复与题材催化并存/, '旧稿一句话结论也前置')
  assert.equal((html.match(/低估值修复与题材催化并存/g) || []).length, 1, '旧稿摘要不再重复')
  for (const text of ['订单与产能仍在爬坡', '关键价位', '支撑 49.18，压力 53.58', '维持观察', '账户口径']) {
    assert.ok(html.includes(text), '旧稿正文不能因壳层拆分而丢失：' + text)
  }
  assert.ok(html.includes('表内备注：收盘确认') && html.includes('<blockquote>'), '正文里的引用不是文首元信息，必须保留')
  assert.ok(html.includes('覆盖 2026-11-24 至 2026-12-08'), '文首引用仍作为来源行展示')
  assert.ok(html.includes('<h3 class="kb-heading-verify">待核实</h3>'), '旧稿的待核实保持二级标题层级并单独着色')
  assert.ok(html.includes('kb-doc-kind">完整稿'), '旧稿标记完整稿')
})

test('个股知识库：原始初稿、待并入、滞后、失败与运行中有对应状态与动作', { skip }, () => {
  const raw = renderAsk(makeState({
    askNote: { ...makeState().askNote, status: 'raw', updated_at: '', markdown: '# 中国卫星（600118.SH）· 个股知识库\n> 尚未二次整理 ｜ 共 3 段分析 ｜ 更新 2026-12-14\n\n## 时间线\n\n- 12-14 · 深度 · 观察。' },
  }))
  assert.ok(raw.includes('kb-doc-kind">原始时间线'), '原始时间线标明来源形态')
  assert.ok(raw.includes('尚未二次整理，当前显示由原始记录拼接的初稿') && raw.includes('data-action="ask-curate"'), '原始初稿给出立即整理入口')
  assert.ok(raw.includes('原始初稿') && raw.includes('观察。'), '原始内容与状态同时可见')
  assert.ok(!raw.includes('kb-summary'), '原始稿不伪造摘要')

  const pending = renderAsk(splitState({
    askNote: { ...splitState().askNote, new_entries: 2 },
  }))
  assert.ok(pending.includes('有 2 段新分析待并入知识库') && pending.includes('2 段待并入'), '待并入有摘要与提示条')
  assert.ok(pending.includes('立即整理'), '待并入提供立即整理动作')

  const stale = renderAsk(splitState({
    askNote: { ...splitState().askNote, updated_at: daysAgo(5) },
  }))
  assert.ok(stale.includes('可能滞后') && stale.includes('行情可能已变化'), '滞后状态可见')
  assert.ok(stale.includes('跑一次个股快检'), '滞后状态提供快检入口')

  const failed = renderAsk(splitState({
    askNote: { ...splitState().askNote, status: 'error', error: '模型超时' },
  }))
  assert.ok(failed.includes('整理失败') && failed.includes('模型超时') && failed.includes('当前展示上一次结果'), '失败不隐藏上次结果')
  assert.ok(failed.includes('data-action="ask-curate"') && failed.includes('重试'), '失败可重试')

  const running = renderAsk(splitState({ askNote: { ...splitState().askNote, status: 'running' } }))
  assert.ok(running.includes('正在整理知识库') && running.includes('整理中'), '运行中有进度提示')
})

test('个股知识库：右轨渲染线程、可访问的预设提问与输入草稿；切标的保留各自线程', { skip }, () => {
  const html = renderAsk(splitState({
    askDraft: '如果批价继续下跌怎么办？',
    askThreads: {
      'stock:600519.SH': [
        { role: 'user', text: '哪条会先失效？', ts: NOW - 2000 },
        { role: 'assistant', text: '先看 **合同负债** 与批价。', ts: NOW - 1000 },
      ],
    },
  }))
  assert.ok(html.includes('追问知识库'), '右轨标题')
  assert.ok(html.includes('哪条会先失效？') && html.includes('<strong>合同负债</strong>'), '已有线程渲染在右轨内')
  assert.ok(html.includes('aria-label="就这只股票的知识库提问"'), '输入框有可读标签')
  assert.ok(html.includes('如果批价继续下跌怎么办？'), '未发送草稿保留')
  assert.ok(html.includes('Enter 发送 · Shift+Enter 换行'), '键位提示保留')
  assert.ok(html.includes('data-action="ask-ask"') && html.includes('data-action="ask-suggest-edit"'), '预设提问可点击且可编辑')
  assert.ok(html.includes('<details class="kb-suggest-fold"') && !html.includes('<details class="kb-suggest-fold" open'), '已有线程时推荐提问默认收起，给对话留空间')
  assert.ok(!html.includes('class="ask-hint"'), '已有线程时不再显示空态提示')
  const empty = renderAsk(splitState())
  assert.ok(!empty.includes('kb-suggest-fold') && empty.includes('data-action="ask-ask"'), '还没有线程时推荐问题直接展示')
})

test('个股知识库：手机端标的切换器保持当前选择并带在管标记', { skip }, () => {
  const html = renderAsk(makeState())
  assert.ok(html.includes('class="kb-mobile-picker"') && html.includes('data-kb-picker'), '提供窄屏切换下拉')
  assert.ok(html.includes('<option value="000823.SZ">超声电子 · 000823.SZ · 观察</option>'), '观察标的带标记')
  assert.match(html, /<option value="600118\.SH" selected>中国卫星 · 600118\.SH · 持有<\/option>/, '当前标的选中')
  const none = renderAsk(makeState({ watchlist: null }))
  assert.ok(none.includes('中国卫星 · 600118.SH</option>') && !none.includes('600118.SH · 持有</option>'), '没有档案数据时下拉仍可用但不编造标签')
})

test('个股知识库：watchlist 未加载时不高亮，且不报错', { skip }, () => {
  const state = makeState()
  state.watchlist = null
  const html = renderAsk(state)
  assert.equal((html.match(/ask-watch-tag /g) || []).length, 0, '没有档案数据时不应打标')
  assert.ok(!html.includes('在管 '), '汇总里也不该出现在管计数')
  assert.ok(html.includes('kb-ask-rail') && html.includes('kb-reading'), '页面其余部分照常渲染')
})

test('个股知识库：读取态、错误态与空选择有明确占位，对比模式保持独立', { skip }, () => {
  const loading = renderAsk(makeState({ askNote: null, askNoteLoading: true }))
  assert.ok(loading.includes('正在读取 中国卫星 的知识库') && loading.includes('class="panel kb-placeholder"'), '加载态提示标的')
  const failed = renderAsk(makeState({ askNote: null, askNoteError: '后端暂不可用' }))
  assert.ok(failed.includes('知识库读取失败') && failed.includes('后端暂不可用') && failed.includes('重新读取'), '错误态可重试')
  assert.ok(failed.includes('data-kb-picker'), '出错时仍能切换其他标的')
  const compare = renderAsk(makeState({ askMode: 'compare' }))
  assert.ok(compare.includes('kb-compare-mode') && compare.includes('compare-slots') && compare.includes('同口径对比'), '对比模式不因知识库重排丢失')
  assert.ok(!compare.includes('kb-reading') && !compare.includes('kb-ask-rail'), '对比模式下不混入知识库阅读区')
})

test('个股知识库：用户内容与文件名转义，不注入可执行 HTML', { skip }, () => {
  const state = splitState({
    askNote: {
      ...splitState().askNote,
      name: '<img src=x onerror=alert(1)>',
      markdown: SPLIT_DOC.replace('直营渠道占比提升', '<script>alert("x")</script>'),
    },
    askDraft: '"><img src=x onerror=alert(2)>',
  })
  const html = renderAsk(state)
  assert.ok(!html.includes('<script>alert("x")</script>'), '正文脚本被转义')
  assert.ok(html.includes('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;'), '转义后的正文仍可见')
  assert.ok(!html.includes('<img src=x onerror=alert(1)>'), '名称不能注入标签')
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'), '名称按文本转义')
  assert.ok(html.includes('&quot;&gt;&lt;img src=x onerror=alert(2)&gt;'), '草稿属性外内容按文本转义')
})
