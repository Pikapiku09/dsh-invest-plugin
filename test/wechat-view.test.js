// 公众号日报页：预测大图置顶为主内容，策略与复盘在左栏、趋势在右轨；状态色改走主题变量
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
const require0 = createRequire(import.meta.url)

function loadRenderWechat() {
  let esbuild
  try {
    const viteEntry = require0.resolve('vite', { paths: [webDir] })
    esbuild = createRequire(viteEntry)('esbuild')
  } catch { return null }
  const out = path.join(os.tmpdir(), `dsh-invest-wechat-view-${process.pid}.cjs`)
  esbuild.buildSync({ entryPoints: [path.join(webDir, 'src', 'wechat.ts')], bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'silent' })
  const mod = createRequire(import.meta.url)(out)
  try { fs.rmSync(out, { force: true }) } catch { /* 临时文件，删不掉也不影响 */ }
  return mod.renderWechat
}
const renderWechat = loadRenderWechat()
const skip = renderWechat ? false : 'web 依赖未安装，跳过公众号日报页渲染测试'

function article(sn, account, role, title) {
  return {
    sn, account, date: '2026-12-16', source: 'wemp-rss', role, title, url: `https://example.com/${sn}`, publishedAt: '2026-12-16 07:30',
    digest: '', markdown: `## ${title}\n\n正文`, textLength: 40, savedAt: 1,
    images: role === 'primaryPrediction' || role === 'supplementForward' ? [{ name: 'a.webp', caption: '', width: 1200, height: 760, url: 'data:image/svg+xml,test' }] : [],
  }
}
function makeDaily() {
  const primary = article('p-1', '唐书房', 'primaryPrediction', '主预测：缩量整理')
  const strategy = article('s-1', '徐小明', 'xmStrategy', '操作策略：别追高')
  const review = article('r-1', '全民操盘手', 'qmReview', '收盘复盘：量能退潮')
  const supplement = article('x-1', '公开前瞻', 'supplementForward', '政策窗口期的两条主线')
  return {
    ok: true, date: '2026-12-16', requestedDate: '2026-12-16', fetchedAt: 1,
    accounts: [primary, strategy, review, supplement], articles: [primary, strategy, review, supplement], supplements: [supplement], primaryPrediction: primary,
    publishWindow: null, boards: { forecast: { articleSns: ['p-1', 's-1'] }, review: { articleSns: ['r-1'] } },
    summary: { date: '2026-12-16', model: 'inherit', promptVersion: 'v2', sourceHash: 'h', boards: {
      forecast: { status: 'ok', text: '## 主预测\n\n两位作者都认为 **缩量震荡尚未结束**。', sources: ['p-1'], error: '' },
      review: { status: 'stale', text: '## 收盘复盘\n\n结构机会仍在，但节奏放慢。', sources: ['r-1'], error: '' },
    } },
    status: { channel: 'public', configured: true, healthy: true, lastCollectAt: Date.parse('2026-12-16T00:36:00Z'), lastError: '', staleDays: 0, accounts: [] },
    trend: {
      tradeDate: '2026-12-16', version: 2, asOf: '2026-12-16T00:30:00Z', status: 'active', enabled: true, calendar: { source: 'local', degraded: false },
      effects: { '加仓': { scope: '加仓', applied: true, level: '偏强', status: 'active', reason: '', reasonLabel: '两位作者同向且行情确认', horizons: [] } },
      confirmation: [{ scope: '上证指数', index: '000001.SH', source: '行情快照', quoteAt: 1, direction: 'up', result: 'valid', reason: '', reasonLabel: '' }],
      signals: [{ author: '徐小明', sourceId: 's-1', publishedAt: '2026-12-15 18:20', firstCollectedAt: 1, targetTradeDate: '2026-12-16', scope: '加仓', index: '上证指数', horizon: '短线', direction: '偏多', evidence: { field: 'text', start: 0, end: 5, quote: '量能没有放大之前，不追第三根阳线。' }, weighted: true, unweightedReason: '', unweightedLabel: '' }],
    },
  }
}
function makeState(over = {}) {
  return {
    wechatDaily: makeDaily(), wechatDailyError: '', wechatDailyLoading: false, wechatCollecting: false, wechatSummarizing: false,
    wechatIndex: [{ date: '2026-12-16', fetchedAt: 1, accounts: [], publishDate: '2026-12-16', sn: 'p-1', title: '主预测：缩量整理', imageCount: 4, boards: { forecast: { articleSns: [] }, review: { articleSns: [] } } }, { date: '2026-12-15', fetchedAt: 1, accounts: [], publishDate: '2026-12-15', sn: 'p-0', title: '上一期', imageCount: 3, boards: { forecast: { articleSns: [] }, review: { articleSns: [] } } }],
    modelSettings: { modelOptions: [{ value: 'inherit', label: '继承宿主模型' }, { value: 'cc/deepseek-v4', label: 'DeepSeek V4' }] },
    ...over,
  }
}

test('主图作为首屏主内容全宽置顶，其后为策略复盘主栏与趋势右轨，公开补充和模型设置在后', { skip }, () => {
  const html = renderWechat(makeState())
  assert.match(html, /^<div class="wechat-page">/)
  const at = (s) => html.indexOf(s)
  const order = ['class="wc-toolbar"', 'class="wc-feature"', 'wc-hero-main', 'class="wc-layout"', 'class="wc-main"', 'wc-board-forecast', 'wc-board-review', 'class="wc-aside"', 'wc-trend panel', 'class="wc-supplements panel"', 'class="wc-model-footer panel"']
  for (const s of order) assert.ok(at(s) >= 0, `缺少 ${s}`)
  for (let i = 1; i < order.length; i++) assert.ok(at(order[i - 1]) < at(order[i]), `${order[i - 1]} 应在 ${order[i]} 之前`)
  assert.match(html, /<span class="wc-hero-kicker">主预测图<\/span>/)
  assert.match(html, /缩量震荡尚未结束/)
  assert.match(html, /结构机会仍在，但节奏放慢/)
  assert.match(html, /两位作者同向且行情确认/)
  assert.equal((html.match(/class="wc-board panel/g) || []).length, 2)
})

test('状态与期次：工具栏合并健康状态和五期标签，当前期 aria-pressed，日期/发布/图数分字段可读', { skip }, () => {
  const html = renderWechat(makeState())
  const toolbar = html.slice(html.indexOf('class="wc-toolbar"'), html.indexOf('class="wc-layout"'))
  assert.match(toolbar, /class="wc-banner wc-banner-ok"/)
  assert.match(toolbar, /每天 08:45 自动采集/)
  assert.match(toolbar, /class="wc-day wc-day-active" type="button" aria-pressed="true" data-action="wechat-day" data-date="2026-12-16"/)
  assert.match(toolbar, /<span class="wc-day-date">12-16 期<\/span><em>4 图<\/em>/)
  assert.match(toolbar, /aria-label="12-16 期，4 图：主预测：缩量整理"/)
  assert.match(toolbar, /aria-pressed="false" data-action="wechat-day" data-date="2026-12-15"/)
})

test('发布日与预测日不同时，期次标签仍把发布日显示出来', { skip }, () => {
  const state = makeState()
  state.wechatIndex[1] = { ...state.wechatIndex[1], publishDate: '2026-12-16' }
  const html = renderWechat(state)
  assert.match(html, /<span class="wc-day-date">12-15 期<\/span><span class="wc-day-meta">12-16 发布<\/span><em>3 图<\/em>/)
})

test('原文折叠入口带稳定且唯一的 data-field；主预测与复盘先展示总结，不默认摊开原文', { skip }, () => {
  const html = renderWechat(makeState())
  for (const field of ['wechat-original-forecast-p-1', 'wechat-original-forecast-s-1', 'wechat-original-review-r-1', 'wechat-original-supp-x-1']) {
    assert.match(html, new RegExp(`data-field="${field}"`), `缺少 ${field}`)
  }
  assert.equal((html.match(/<details class="wc-original"/g) || []).length, 4)
  assert.doesNotMatch(html, /<details class="wc-original" data-field="[^"]+" open/)
  assert.match(html, /核心原文 <small>2 篇 · 点开回看<\/small>/)
})

test('无文章与旧格式：仍包在 wechat-page 内，并给出对应空态/仅原文提示', { skip }, () => {
  const noArticles = renderWechat(makeState({ wechatDaily: { ...makeDaily(), accounts: [], status: { ...makeDaily().status, healthy: false } } }))
  assert.match(noArticles, /^<div class="wechat-page">/)
  assert.match(noArticles, /没有可用文章/)
  assert.match(noArticles, /最近采集未成功/)
  assert.match(noArticles, /class="wc-toolbar"/)
  const legacy = renderWechat(makeState({ wechatDaily: { ...makeDaily(), primaryPrediction: null } }))
  assert.match(legacy, /只有采集记录，没有可确认的主预测期次/)
  assert.doesNotMatch(legacy, /wc-hero-main/, '没有主预测时不出主图')
  assert.match(legacy, /wc-trend panel/, '趋势仍可独立展示')
})

test('状态色与字号改走主题变量，不再用固定浅色文字压在浅色横幅上', () => {
  const css = fs.readFileSync(path.join(root, 'web', 'src', 'page-updates.css'), 'utf8')
  const block = css.slice(css.indexOf('/* ── 公众号日报（v0.98.0）'))
  assert.ok(block.length > 1000, '缺少公众号日报样式块')
  assert.match(block, /\.wechat-page \.wc-banner-ok\s*\{[^}]*color:\s*var\(--text\)/, '正常状态横幅正文要用主题正文色')
  assert.match(block, /\.wechat-page \.wc-banner-ok\s*\{[^}]*border-color:\s*var\(--mint\)/, '正常状态用主题语义边框')
  assert.match(block, /\.wechat-page \.wc-summary-status\s*\{[^}]*color:\s*var\(--text\)/, '总结状态徽标文字要可读')
  assert.match(block, /\.wechat-page \.wc-original summary small\s*\{[^}]*font-size:\s*11\.5px/, '原文元信息 ≥11px')
  assert.doesNotMatch(block, /#8fe0cd|#f0a6ac/i, '不能再写回固定浅色状态字')
  assert.match(block, /\.wechat-page \.wc-days\s*\{[^}]*flex-wrap:\s*wrap/s, '期次条要允许换行，不能隐藏横向溢出')
  assert.doesNotMatch(block, /\.wechat-page \.wc-days::-webkit-scrollbar/, '期次条不能靠隐藏滚动条藏起后几期')
  assert.match(block, /\.wechat-page \.wc-day em\s*\{[^}]*opacity:\s*1/s, '图数徽标不能被旧规则压成半透明')
  assert.match(block, /\.wechat-page \.wc-trend-off\s*\{[^}]*opacity:\s*1/s, '未加权信号不能靠降低透明度区分')
  assert.match(block, /\.wechat-page \.wc-main:only-child\s*\{\s*grid-column:\s*1 \/ -1/, '没有右轨时主栏要铺满')
  assert.match(block, /\.wechat-page \.wc-aside > :only-child\s*\{\s*grid-column:\s*1 \/ -1/, '右轨只剩一块时要跨列')
  assert.match(block, /\.wechat-page \.wc-hero-main img\s*\{[^}]*width:\s*100%[^}]*height:\s*auto/s, '主预测图全宽按原比例展示，不再塞进固定高度的小框')
  assert.doesNotMatch(block, /\.wc-hero-main > a\s*\{[^}]*height:\s*(250|210)px/s, '主图容器不能写死矮高度')
})

test('总结状态绑定当前期：别的期在生成时不显示正在生成；模型保存中禁用选择与重生成', { skip }, () => {
  const otherBusy = renderWechat(makeState({ wechatSummarizing: true, wechatSummarizingDate: '2026-12-15' }))
  assert.doesNotMatch(otherBusy, /class="wc-running"/, '别的日期在生成，不应在当前期显示运行条')
  assert.match(otherBusy, /data-action="wechat-summary">.*重新生成总结<\/button>/s, '当前期按钮不应被别的期禁用')
  assert.match(otherBusy, /id="wechat-summary-model" data-field="wechat-summary-model">/, '当前期模型下拉不应被别的期禁用')
  const currentBusy = renderWechat(makeState({ wechatSummarizing: true, wechatSummarizingDate: '2026-12-16' }))
  assert.match(currentBusy, /class="wc-running"/)
  assert.match(currentBusy, /id="wechat-summary-model" data-field="wechat-summary-model" disabled>/)
  assert.match(currentBusy, /data-action="wechat-summary" disabled>.*正在生成…<\/button>/s)
  const saving = renderWechat(makeState({ wechatModelSaving: true }))
  assert.match(saving, /id="wechat-summary-model" data-field="wechat-summary-model" disabled>/)
  assert.match(saving, /data-action="wechat-summary" disabled>.*重新生成总结<\/button>/s)
})

test('期次快速切换与模型保存加请求序号：旧日期响应不能覆盖新选期', () => {
  const main = fs.readFileSync(path.join(root, 'web', 'src', 'main.ts'), 'utf8')
  const load = main.slice(main.indexOf('async function loadWechat'), main.indexOf('function maybeAutoWechatSummary'))
  assert.match(main, /let wechatRequestSerial = 0;/)
  assert.match(load, /const serial = \+\+wechatRequestSerial;/, '每次加载日报递增序号')
  assert.match(load, /if \(serial !== wechatRequestSerial\) return;[\s\S]*?state\.wechatDaily = daily;/, '写回前校验序号，旧请求丢弃')
  const save = main.slice(main.indexOf('async function saveWechatSummaryModel'), main.indexOf('async function collectWechat'))
  assert.match(save, /const date = state\.wechatDaily\?\.date \|\| '';/, '保存前先捕获日期')
  assert.match(save, /const serial = wechatRequestSerial;/, '保存前捕获序号')
  assert.match(save, /if \(date && !state\.wechatDailyLoading && serial === wechatRequestSerial && state\.wechatDaily\?\.date === date\)/, '保存返回后校验日期/序号/加载态再写回')
  assert.match(save, /state\.wechatModelSaving = true;[\s\S]*?finally \{\s*state\.wechatModelSaving = false;/, '保存过程要有禁用态并可靠复位')
})

test('刷新恢复与帮助：公众号日报在已保存视图白名单内、启动时补拉数据，手册有对应页和正确名称', () => {
  const main = fs.readFileSync(path.join(root, 'web', 'src', 'main.ts'), 'utf8')
  assert.match(main, /const views: WorkbenchView\[\] = \[[^\]]*'wechat'[^\]]*\]/, 'views 白名单缺 wechat，刷新会丢页')
  assert.match(main, /if \(state\.view === 'wechat'\) \{ void loadWechat\(false\); void loadModelSettings\(\); \}/, '刷新直接停在公众号日报时要补拉正文与模型选项')
  assert.match(main, /if \(state\.view === 'strategy-health'\) void loadStrategyHealth\(false\);/, '量化策略直接刷新也要补拉')
  assert.match(main, /if \(state\.view === 'model-settings'\) \{ void loadModelSettings\(\); if \(!state\.mxHistoryLoaded\) void loadMxHistory\(\); \}/, '模型与数据源直接刷新也要补拉')
  const handbook = fs.readFileSync(path.join(root, 'web', 'src', 'handbook.ts'), 'utf8')
  assert.match(handbook, /view: 'wechat',\s*title: '公众号日报'/, '使用说明缺公众号日报页')
  assert.match(handbook, /view: 'model-settings',\s*title: '模型与数据源'/, '帮助里的页名要与导航一致')
})
