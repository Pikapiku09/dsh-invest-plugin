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
  // 名称指示条是可直接点击的分段按钮，当前项带 aria-current
  assert.match(html, /<button[^>]*class="model-stack-name is-active"[^>]*data-action="model-stack-go"[^>]*data-index="0"[^>]*aria-current="true"[^>]*>宿主模型<\/button>/)
  assert.match(html, /<button[^>]*class="model-stack-name"[^>]*data-action="model-stack-go"[^>]*data-index="1"[^>]*>知识库整理<\/button>/)
  assert.match(html, /<button[^>]*class="model-stack-name"[^>]*data-action="model-stack-go"[^>]*data-index="2"[^>]*>悟道对话<\/button>/)
  assert.match(html, /data-action="model-stack-next"/)
})

test('首屏双栏：有推荐时左层叠卡、右推荐卡；配置说明默认收起', (t) => {
  const mod = loadOrSkip(t, 'model-settings.ts')
  if (!mod) return
  const state = settingsState()
  state.modelSettings.recommendations = {
    status: 'ok',
    source: 'llm',
    generatedAt: '2026-12-14T10:00:00.000Z',
    data: { roles: {}, templates: {} },
  }
  const html = mod.renderModelSettings(state)
  assert.match(html, /<div class="model-overview-grid">/)
  assert.match(html, /<div class="model-overview-side">/)
  assert.match(html, /<div class="model-overview-main">/)
  const helpTag = (html.match(/<details[^>]*class="panel settings-help"[^>]*>/) || [''])[0]
  assert.ok(helpTag, '缺少配置规则说明折叠块')
  assert.doesNotMatch(helpTag, /\bopen\b/, '配置规则说明应默认收起')
  // 无推荐时不渲染空的右侧栏，整行由层叠卡占用
  assert.match(mod.renderModelSettings(settingsState()), /model-overview-grid is-single/)
})

test('角色矩阵：5 个角色按行对齐；继承宿主时不出现推理强度下拉', (t) => {
  const mod = loadOrSkip(t, 'model-settings.ts')
  if (!mod) return
  const state = settingsState()
  state.modelSettings.roles = [
    { code: '选股', name: '选股分析师', route: 'inherit' },
    { code: '消息', name: '市场重点消息获取师', route: 'inherit' },
    { code: '深度', name: '股票深度分析师', route: 'deepseek-official/deepseek-v4-flash@high' },
    { code: '总判断', name: '总判断师', route: 'inherit' },
    { code: '波段', name: '波段池管理师', route: 'inherit' },
  ]
  const html = mod.renderModelSettings(state)
  assert.equal((html.match(/<article class="model-role-row/g) || []).length, 5, '5 个角色应各成一行')
  assert.match(html, /class="role-matrix panel"/)
  assert.match(html, /data-role-code="选股"[\s\S]*?model-route-static">继承宿主，无需指定/)
  assert.doesNotMatch(html, /data-role-effort="选股"/, '继承宿主时不渲染推理强度下拉')
  assert.match(html, /data-role-effort="深度"/, '选了具体模型时渲染推理强度下拉')
  assert.equal((html.match(/推理强度默认 default/g) || []).length, 1, '推理强度说明在区块标题只出现一次')
  assert.match(html, /<optgroup label="deepseek-official">/, '模型下拉按 provider 分组')
})

test('角色路由草稿：改推理强度保留原模型与备选链，改模型保留原强度；没有草稿时由调用方回退服务器路由', (t) => {
  const mod = loadOrSkip(t, 'model-settings.ts')
  if (!mod) return
  const prev = 'deepseek-official/deepseek-v4-pro@high|zai-coding-cn/glm-5.3@max'
  assert.equal(mod.nextRoleRoute(prev, 'effort', 'low'), 'deepseek-official/deepseek-v4-pro@low|zai-coding-cn/glm-5.3@max')
  assert.equal(mod.nextRoleRoute(prev, 'model', 'deepseek-official/deepseek-v4-flash'), 'deepseek-official/deepseek-v4-flash@high|zai-coding-cn/glm-5.3@max')
  assert.equal(mod.nextRoleRoute(prev, 'model', 'inherit'), 'inherit', '选回继承宿主不应留下备选链')
  assert.equal(mod.nextRoleRoute('inherit', 'effort', 'high'), 'inherit', '继承宿主时不接受推理强度')
  assert.equal(mod.nextRoleRoute('deepseek-official/deepseek-v4-flash@high', 'model', 'deepseek-official/deepseek-v4-flash'), 'deepseek-official/deepseek-v4-flash@high')
  assert.equal(mod.nextRoleRoute('deepseek-official/deepseek-v4-flash', 'effort', 'low'), 'deepseek-official/deepseek-v4-flash@low')
})

test('角色推荐：行内显示推荐与采用入口，草稿与推荐一致时显示已采用；stale 文案不重复', (t) => {
  const mod = loadOrSkip(t, 'model-settings.ts')
  if (!mod) return
  const state = settingsState()
  state.modelSettings.roles = [
    { code: '选股', name: '选股分析师', route: 'inherit' },
    { code: '深度', name: '股票深度分析师', route: 'deepseek-official/deepseek-v4-flash@high' },
  ]
  state.modelSettings.recommendations = {
    status: 'stale',
    source: 'llm',
    hint: '宿主模型清单已变化，这份推荐是按旧清单算的；需要时点「重新生成推荐」',
    data: {
      roles: {
        选股: { route: 'deepseek-official/deepseek-v4-flash', effort: 'low', reason: '便宜且快' },
        深度: { route: 'deepseek-official/deepseek-v4-flash', effort: 'high', reason: '深度要强推理' },
      },
      templates: {},
    },
  }
  const html = mod.renderModelSettings(state)
  assert.match(html, /class="model-role-rec"/)
  assert.match(html, /data-action="apply-role-rec" data-code="选股"/)
  assert.match(html, /class="rec-applied"/, '深度角色草稿与推荐一致时应显示已采用')
  assert.doesNotMatch(html, /data-action="apply-role-rec" data-code="深度"/)
  assert.equal((html.match(/可用模型清单有变化/g) || []).length, 1, 'stale 提示只出现一次')
  assert.doesNotMatch(html, /旧清单算的；需要时点/, 'hint 重复句不应再渲染')
  assert.doesNotMatch(html, /宿主模型清单已变化/, '旧 hint 原文不应出现')
  assert.match(html, /data-action="regen-recommendations"/)
})

test('保存条：无修改不渲染；有修改显示数量/撤销全部/保存；保存中禁用按钮', (t) => {
  const mod = loadOrSkip(t, 'model-settings.ts')
  if (!mod) return
  const clean = mod.renderModelSettings(settingsState())
  assert.doesNotMatch(clean, /class="settings-save-bar"/, '没有修改时不应渲染底部保存条')

  const dirty = settingsState()
  dirty.modelRoleRoutes = { 选股: 'deepseek-official/deepseek-v4-flash@high' }
  const dirtyHtml = mod.renderModelSettings(dirty)
  assert.match(dirtyHtml, /class="model-role-row is-dirty"/)
  assert.match(dirtyHtml, /data-action="reset-role-draft" data-code="选股"/)
  assert.match(dirtyHtml, /class="settings-save-bar"/)
  assert.match(dirtyHtml, /已修改 1 项，尚未保存/)
  assert.match(dirtyHtml, /data-action="discard-model-drafts"/)
  assert.match(dirtyHtml, /data-action="save-model-settings"/)
  assert.match(dirtyHtml, /保存设置（1）/)

  const saving = settingsState({ modelSettingsSaving: true })
  saving.modelRoleRoutes = { 选股: 'deepseek-official/deepseek-v4-flash@high' }
  const savingHtml = mod.renderModelSettings(saving)
  assert.match(savingHtml, /class="settings-save-bar"/)
  assert.match(savingHtml, /正在保存/)
  assert.match(savingHtml, /data-action="save-model-settings"[^>]*disabled/)
  assert.match(savingHtml, /data-action="discard-model-drafts"[^>]*disabled/)
  assert.match(savingHtml, /data-action="reset-role-draft"[^>]*disabled/, '保存中行内撤销应禁用')
  const tplSaving = settingsState({ modelSettingsSaving: true })
  tplSaving.modelTemplatePresets = { 'stock-review': 'quality' }
  assert.match(mod.renderModelSettings(tplSaving), /data-action="reset-template-draft"[^>]*disabled/, '保存中模板撤销应禁用')
  const cleanSaving = mod.renderModelSettings(settingsState({ modelSettingsSaving: true }))
  assert.match(cleanSaving, /class="settings-save-bar"/)
  assert.match(cleanSaving, /正在保存/)
})

test('模板推荐：当前预设与推荐一致时显示已采用，不重复给采用入口', (t) => {
  const mod = loadOrSkip(t, 'model-settings.ts')
  if (!mod) return
  const state = settingsState()
  state.modelSettings.recommendations = {
    status: 'ok', source: 'llm', data: { roles: {}, templates: { 'stock-review': { preset: 'inherit', reason: '保持默认' } } },
  }
  const html = mod.renderModelSettings(state)
  assert.match(html, /class="rec-applied"/)
  assert.doesNotMatch(html, /data-action="apply-template-rec"/)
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
  assert.match(html, /class="panel mx-panel"/)
  assert.match(html, /class="mx-empty"/, '没查询过时应给出引导空态')
  assert.equal(mod.mxNeedsQuery('data'), true)
  assert.equal(mod.mxNeedsQuery('zixuan'), false)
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
