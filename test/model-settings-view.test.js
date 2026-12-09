// 模型与数据源页 / 外部数据源区块 / 任务页「最近任务」面板的视图契约
//
// 与 ask-view.test.js 同一套路：esbuild 把 TS 打成 CJS 在 node 里直接调 render 函数，对输出 HTML 断言。
// web 依赖没装时整组跳过，不让纯后端环境因为这个可选的 UI 测试变红。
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

function loadModule(entry) {
  const viteEntry = require0.resolve('vite', { paths: [webDir] })
  const esbuild = createRequire(viteEntry)('esbuild')
  const out = path.join(os.tmpdir(), `dsh-invest-${path.basename(entry, '.ts')}-${process.pid}.cjs`)
  esbuild.buildSync({
    entryPoints: [path.join(webDir, 'src', entry)],
    bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'silent',
  })
  const mod = createRequire(import.meta.url)(out)
  try { fs.rmSync(out, { force: true }) } catch { /* 临时文件，删不掉也不影响 */ }
  return mod
}

/** web 依赖（vite/esbuild）没装就跳过整组 */
function loadOrSkip(t, entry) {
  try { return loadModule(entry) } catch (error) {
    if (/Cannot find module 'vite'|Cannot find module 'esbuild'/.test(String(error && error.message))) {
      t.skip('web 依赖未安装，跳过视图测试')
      return null
    }
    throw error
  }
}

function settingsState(over = {}) {
  return {
    modelSettings: {
      hostModel: { label: 'deepseek-official/deepseek-v4-pro', source: 'session' },
      sessionModel: { label: 'deepseek-official/deepseek-v4-pro', model: 'deepseek-v4-pro' },
      modelOptions: [
        { value: 'inherit', label: '跟随会话宿主（默认）' },
        { value: 'deepseek-official/deepseek-v4-flash', label: 'DeepSeek V4 Flash' },
      ],
      roles: [{ code: '选股', name: '选股', route: 'inherit' }],
      templates: [{ id: 'stock-review', name: '个股体检', preset: 'inherit' }],
      presets: [],
      stockKb: { model: 'inherit', auto: true, concurrency: 3, description: '知识库整理' },
      dao: { model: 'inherit', effort: 'default', maxTokens: 2000, timeoutMs: 180000, promptSource: 'bundled', promptPath: '/x/dao-coach.md' },
      recommendations: null,
    },
    modelSettingsLoading: false, modelSettingsSaving: false, modelSettingsError: '',
    modelHostDraft: 'inherit', modelRoleRoutes: {}, modelTemplatePresets: {},
    modelStockKbDraft: '', modelStockKbAutoDraft: null, modelStockKbConcurrencyDraft: null,
    modelDaoModelDraft: '', modelDaoEffortDraft: '', modelDaoMaxTokensDraft: null, modelDaoTimeoutDraft: null,
    modelRecommendationsLoading: false, templates: [],
    mxCapability: 'data', mxQuery: '', mxLoading: false, mxError: '', mxReason: '',
    mxResult: null, mxHistory: [], mxConfigured: true,
    ...over,
  }
}

function mxState(over = {}) {
  return {
    mxCapability: 'data', mxQuery: '', mxLoading: false, mxError: '', mxReason: '',
    mxResult: null, mxHistory: [], mxConfigured: true,
    ...over,
  }
}

test('页面改名为「模型与数据源」，并挂上外部数据源区块', (t) => {
  const mod = loadOrSkip(t, 'model-settings.ts')
  if (!mod) return
  const html = mod.renderModelSettings(settingsState())
  assert.match(html, /模型与数据源/)
  assert.match(html, /外部数据源/)
  assert.match(html, /data-action="mx-run"/)
})

test('层叠样式：只渲染当前卡，后两层是与卡等尺寸的 ghost 层（不再是空壳细条）', (t) => {
  const mod = loadOrSkip(t, 'model-settings.ts')
  if (!mod) return
  const html = mod.renderModelSettings(settingsState())
  assert.match(html, /<div class="model-stack">/)
  // 两层装饰层：与激活卡同尺寸（absolute inset:0），带 aria-hidden
  assert.match(html, /<div class="model-stack-ghost ghost-2" aria-hidden="true"><\/div>/)
  assert.match(html, /<div class="model-stack-ghost ghost-1" aria-hidden="true"><\/div>/)
  // 只渲染当前这一张真实卡，其余不占 DOM（避免空壳撑出细条）
  assert.equal((html.match(/data-card="/g) || []).length, 1, '同一时刻只应渲染一张真实卡')
  assert.match(html, /<section[^>]*model-stack-card is-active[^>]*data-card="host"/)
  // 名称指示条标出当前激活项
  assert.match(html, /model-stack-name is-active">宿主模型/)
})

test('切换过渡只做「淡入 + 轻微上浮」，不再旋转缩放整张卡（旋转大卡片会抖）', (t) => {
  const css = fs.readFileSync(path.join(webDir, 'src', 'page-updates.css'), 'utf8')
  assert.doesNotMatch(css, /model-stack-to-top|model-stack-to-mid|model-stack-to-back/, '旧的旋转关键帧应已删除')
  assert.match(css, /@keyframes model-stack-settle/)
  const frames = (css.match(/@keyframes model-stack-settle \{[\s\S]*?\n\}/) || [''])[0]
  assert.match(frames, /opacity/)
  assert.match(frames, /translateY/)
  assert.doesNotMatch(frames, /rotate|scale/, '过渡帧不应再旋转或缩放')
})

test('层叠过渡动画只在点「下一个」的那一次重绘里挂上 is-cycling（平时不挂，避免轮询重绘反复重播）', (t) => {
  const mod = loadOrSkip(t, 'model-settings.ts')
  if (!mod) return
  const idle = mod.renderModelSettings(settingsState())
  assert.match(idle, /<div class="model-stack">/)
  assert.doesNotMatch(idle, /is-cycling/)
  const cycling = mod.renderModelSettings(settingsState({ modelStackCycling: true }))
  assert.match(cycling, /<div class="model-stack is-cycling">/)
})

test('「下一个」循环切换：index=1 是知识库整理，index=2 是悟道对话，index=3 回到宿主模型', (t) => {
  const mod = loadOrSkip(t, 'model-settings.ts')
  if (!mod) return
  const cardOf = (html) => (html.match(/<section[^>]*data-card="([^"]+)"[^>]*>/) || ['', ''])[1]

  const second = mod.renderModelSettings(settingsState({ modelStackIndex: 1 }))
  assert.match(second, /data-stockkb-auto/)
  assert.doesNotMatch(second, /id="host-model-select"/)
  assert.doesNotMatch(second, /id="dao-model"/)
  assert.match(second, /2 \/ 3/)
  assert.equal(cardOf(second), 'stockkb')

  const third = mod.renderModelSettings(settingsState({ modelStackIndex: 2 }))
  assert.match(third, /id="dao-model"/)
  assert.doesNotMatch(third, /id="host-model-select"/)
  assert.match(third, /3 \/ 3/)
  assert.equal(cardOf(third), 'dao')

  const wrapped = mod.renderModelSettings(settingsState({ modelStackIndex: 3 }))
  assert.match(wrapped, /id="host-model-select"/)
  assert.match(wrapped, /1 \/ 3/)
  assert.equal(cardOf(wrapped), 'host')
})

test('任务模板区块默认收起：收起态只留标题与模板数', (t) => {
  const mod = loadOrSkip(t, 'model-settings.ts')
  if (!mod) return
  const html = mod.renderModelSettings(settingsState())
  const tag = (html.match(/<details[^>]*data-field="model-templates"[^>]*>/) || [''])[0]
  assert.ok(tag, '缺少任务模板折叠区块')
  assert.doesNotMatch(tag, /\bopen\b/, '任务模板默认应收起')
  const fold = html.slice(html.indexOf('data-field="model-templates"'))
  const summary = (fold.match(/<summary[\s\S]*?<\/summary>/) || [''])[0]
  assert.match(summary, /任务模板/)
  assert.match(summary, /1 个/)
})

test('外部数据源：四个能力可切换，未配置 key 时明说而不是空白', (t) => {
  const mod = loadOrSkip(t, 'mx-sources.ts')
  if (!mod) return
  const html = mod.renderMxSources(mxState({ mxConfigured: false }))
  for (const capability of ['data', 'search', 'xuangu', 'zixuan']) {
    assert.match(html, new RegExp(`data-capability="${capability}"`))
  }
  assert.match(html, /MX_APIKEY/)
  assert.match(html, /未配置/)
})

test('外部数据源：表格结果、资讯条目、真实错误与历史回看都渲染出来', (t) => {
  const mod = loadOrSkip(t, 'mx-sources.ts')
  if (!mod) return
  const table = mod.renderMxSources(mxState({
    mxResult: { ok: true, kind: 'table', tables: [{ title: '贵州茅台收盘价', columns: ['date', '收盘价'], rows: [{ date: '2026-12-08', 收盘价: '1502' }] }] },
  }))
  assert.match(table, /<table/)
  assert.match(table, /1502/)

  const items = mod.renderMxSources(mxState({
    mxResult: { ok: true, kind: 'items', items: [{ title: '临时股东会决议公告', date: '2026-12-01', type: '公告', org: '东方财富', rating: '', entity: '中国卫星', content: '正文摘要' }] },
  }))
  assert.match(items, /临时股东会决议公告/)
  assert.match(items, /正文摘要/)

  const failed = mod.renderMxSources(mxState({ mxError: '妙想接口 HTTP 401：unauthorized' }))
  assert.match(failed, /401/)

  const limited = mod.renderMxSources(mxState({ mxReason: '接口错误：状态码 113 今日调用次数已达上限' }))
  assert.match(limited, /113/)

  const history = mod.renderMxSources(mxState({
    mxHistory: [{ file: '20261209_010000_search.json', capability: 'search', query: '中国卫星最新公告', at: '2026-12-09T01:00:00.000Z', ok: true, count: 13, reason: '' }],
  }))
  assert.match(history, /中国卫星最新公告/)
})

test('一键任务页「最近任务」面板保持原样（上一轮误加的折叠已撤销）', (t) => {
  const mod = loadOrSkip(t, 'tasks.ts')
  if (!mod) return
  assert.equal(mod.jobsPanelSection, undefined, 'jobsPanelSection 应已撤销')
})
