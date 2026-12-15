// 一键任务页重排的视图契约：模板分段切换、单一发起面板、右侧任务动态、折叠运行记录。
// 与 model-settings-view.test.js 同一套路：esbuild 把 TS 打成 CJS，直接调渲染函数与纯函数。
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

function loadTasks(t) {
  try {
    const viteEntry = require0.resolve('vite', { paths: [webDir] })
    const esbuild = createRequire(viteEntry)('esbuild')
    const out = path.join(os.tmpdir(), `dsh-invest-tasks-${process.pid}-${Date.now()}.cjs`)
    esbuild.buildSync({
      entryPoints: [path.join(webDir, 'src', 'tasks.ts')],
      bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'silent',
    })
    const mod = require0(out)
    try { fs.rmSync(out, { force: true }) } catch { /* 临时文件，删不掉也不影响 */ }
    return mod
  } catch (error) {
    if (/Cannot find module 'vite'|Cannot find module 'esbuild'/.test(String(error && error.message))) {
      t.skip('web 依赖未安装，跳过视图测试')
      return null
    }
    throw error
  }
}

const TEMPLATES = [
  { id: 'stock-review', name: '个股体检', description: '消息面 → 技术估值财务 → 综合决策', mode: '个股', roles: ['消息', '深度', '总判断'], preset: 'inherit', needsCode: true, placeholder: '600519 或 600519.SH', hostModel: 'DeepSeek-V4-Pro', effectiveModels: [{ role: '深度', route: '继承宿主', resolved: 'DeepSeek-V4-Pro' }] },
  { id: 'stock-quick', name: '个股快诊', description: '快速技术估值判断 + 一句话结论', mode: '个股', roles: ['深度', '总判断'], preset: 'fast', needsCode: true, placeholder: '600519 或 600519.SH' },
  { id: 'compare-deep', name: '深度对比', description: '两只票同口径深研', mode: '个股', roles: ['消息', '深度', '总判断'], sequence: ['消息', '深度', '总判断'], needsCode: false },
  { id: 'portfolio-review', name: '组合体检', description: '持仓消息风险 + 逐只诊断 + 调仓建议', mode: '总判断', roles: ['消息', '深度', '总判断'], needsCode: false },
  { id: 'morning-news', name: '早盘异动', description: '隔夜消息与大盘 → 影响标的行情', mode: '消息', roles: ['消息', '选股'], needsCode: false },
  { id: 'swing-weekly', name: '波段周检', description: '双池准入复核 → 纸面决策', mode: '波段池', roles: ['波段', '总判断'], sequence: ['波段', '总判断'], needsCode: false },
  { id: 'watch-daily', name: '观察仓日检', description: '观察仓批量刷新', mode: '个股', roles: ['深度', '总判断'], needsCode: false },
  { id: 'market-screen-full', name: '海选·全流程', description: '选股 → 消息核验 → 深度 → 总判断', mode: '选股', roles: ['选股', '消息', '深度', '总判断'], sequence: ['选股', '消息', '深度', '总判断'], needsCode: false },
]

const INDEX = {
  runs: [{
    id: 1, ts_local: '2026-12-15 09:00:00', created_at: '2026-12-15T01:00:00.000Z', mode: '个股',
    question: '贵州茅台体检', codes: ['600519.SH'], stages: [{ stage: '深度', ok: true }],
    ok: true, status: 'ok', elapsed_ms: 12000, reports: ['C:/reports/r1.md'],
  }],
  reports: [],
  codes: {},
}

const WATCH = {
  ok: true, enabled: true, at: '15:10', running: false, watchCount: 7,
  lastRunAt: 0, lastTrigger: '', lastStatus: '', lastTriggered: [], lastJobId: '', lastNote: '',
}

function job(id, status, createdAt, over = {}) {
  return {
    id, status, createdAt, name: `任务 ${id}`, mode: '个股', elapsedMs: 1500,
    question: '按模板执行', ...over,
  }
}

function taskState(over = {}) {
  return {
    templates: TEMPLATES, templatesLoading: false, templatesError: '',
    templateOrder: [], taskTemplateId: 'stock-review', taskDrafts: {}, startingTemplates: {},
    jobs: [], jobsLoading: false, jobsError: '', jobsMeta: { concurrency: 3, running: 0, queued: 0 },
    watchDaily: WATCH, watchDailyLoading: false, watchDailySaving: false, watchDailyRunning: false,
    index: INDEX, runQuery: '', runTaskType: 'all', runStatus: 'all', runHideBackfill: false,
    ...over,
  }
}

function templateTabs(html) {
  return [...html.matchAll(/<button[^>]*data-action="select-template"[^>]*>/g)].map((match) => match[0])
}

test('模板区改为六项分段切换，只渲染当前模板的一个发起面板', (t) => {
  const mod = loadTasks(t)
  if (!mod) return
  const html = mod.renderTasks(taskState({ taskTemplateId: 'stock-review' }))
  const tabs = templateTabs(html)
  assert.equal(tabs.length, 6, '六个可见模板应各有一个切换按钮')
  assert.deepEqual(tabs.map((tag) => tag.match(/data-id="([^"]+)"/)[1]), [
    'stock-review', 'stock-quick', 'portfolio-review', 'morning-news', 'swing-weekly', 'market-screen-full',
  ])
  assert.doesNotMatch(html, /data-action="select-template"[^>]*data-id="watch-daily"/)
  assert.doesNotMatch(html, /data-action="select-template"[^>]*data-id="compare-deep"/)
  assert.match(tabs[0], /aria-pressed="true"/)
  assert.match(tabs[1], /aria-pressed="false"/)
  assert.match(tabs[0], /data-field="task-template-stock-review"/, '切换后焦点应能回到所点标签')
  assert.equal((html.match(/data-action="start-template"/g) || []).length, 1)
  assert.match(html, /data-action="start-template" data-id="stock-review"/)
  assert.match(html, /data-field="template-code-stock-review"/)
  assert.doesNotMatch(html, /data-field="template-code-stock-quick"/)
  assert.doesNotMatch(html, /class="template-grid"/, '不应再渲染六张同权重模板卡')
  assert.match(html, /data-field="template-move-up-stock-review"[^>]*\bdisabled\b/, '第一个模板的上移按钮应禁用')
  assert.match(html, /data-field="template-move-down-stock-review"/, '排序按钮需要可恢复焦点的 data-field')
})

test('选中的模板失效时回退首项；切换模板保留各自草稿并标出已填写的补充要求', (t) => {
  const mod = loadTasks(t)
  if (!mod) return
  const drafts = {
    'stock-review': { code: '600519', question: '重点看现金流' },
    'stock-quick': { code: '000001', question: '' },
  }
  const fallback = mod.renderTasks(taskState({ taskTemplateId: 'deleted-template' }))
  assert.match(templateTabs(fallback)[0], /aria-pressed="true"/)
  assert.match(fallback, /data-action="start-template" data-id="stock-review"/)

  const review = mod.renderTasks(taskState({ taskDrafts: drafts }))
  assert.match(review, /data-action="start-template" data-id="stock-review"/)
  assert.match(review, /data-field="template-code-stock-review"[^>]*value="600519"/)
  assert.match(review, />重点看现金流<\/textarea>/)
  const reviewAdvanced = review.slice(review.indexOf('data-field="template-advanced-stock-review"'))
  assert.match(reviewAdvanced.slice(0, reviewAdvanced.indexOf('</summary>')), /已填写/)

  const quick = mod.renderTasks(taskState({ taskTemplateId: 'stock-quick', taskDrafts: drafts }))
  assert.match(quick, /data-action="start-template" data-id="stock-quick"/)
  assert.match(quick, /data-field="template-code-stock-quick"[^>]*value="000001"/)
  assert.doesNotMatch(quick, /data-field="template-code-stock-review"/)
  const quickAdvanced = quick.slice(quick.indexOf('data-field="template-advanced-stock-quick"'))
  assert.match(quickAdvanced.slice(0, quickAdvanced.indexOf('</summary>')), /可选/)
})

test('串行模板只显示一条链路；无需代码的模板不再出现占位提示；执行模型默认收起', (t) => {
  const mod = loadTasks(t)
  if (!mod) return
  const serial = mod.renderTasks(taskState({ taskTemplateId: 'market-screen-full' }))
  const flow = (serial.match(/<div class="task-template-flow"[\s\S]*?<\/div>/) || [''])[0]
  assert.match(flow, /串行/)
  assert.match(flow, /选股[\s\S]*消息[\s\S]*深度[\s\S]*总判断/)
  assert.doesNotMatch(serial, /class="role-list"/)
  assert.doesNotMatch(serial, /class="pipeline-order"/)
  assert.doesNotMatch(serial, /data-field="template-code-market-screen-full"/)
  assert.doesNotMatch(serial, /无需代码 · 按模板默认范围执行/)

  const review = mod.renderTasks(taskState())
  const execTag = (review.match(/<details[^>]*data-field="exec-model-stock-review"[^>]*>/) || [''])[0]
  assert.ok(execTag, '缺少执行模型折叠块')
  assert.doesNotMatch(execTag, /\bopen\b/, '执行模型应默认收起')
  assert.match(review, /宿主 DeepSeek-V4-Pro/)
  assert.match(review, /逐角色/)
})

test('可见模板排序排除隐藏模板，移动只交换相邻的可见模板', (t) => {
  const mod = loadTasks(t)
  if (!mod) return
  assert.equal(typeof mod.visibleTaskTemplates, 'function', '应导出 visibleTaskTemplates')
  assert.equal(typeof mod.movedTemplateIds, 'function', '应导出 movedTemplateIds')
  assert.equal(typeof mod.pickTaskTemplate, 'function', '应导出 pickTaskTemplate')
  const visible = mod.visibleTaskTemplates(TEMPLATES, ['morning-news'])
  assert.deepEqual(visible.map((item) => item.id), [
    'morning-news', 'stock-review', 'stock-quick', 'portfolio-review', 'swing-weekly', 'market-screen-full',
  ])
  const ids = visible.map((item) => item.id)
  assert.deepEqual(mod.movedTemplateIds(ids, 'portfolio-review', -1), [
    'morning-news', 'stock-review', 'portfolio-review', 'stock-quick', 'swing-weekly', 'market-screen-full',
  ])
  assert.deepEqual(mod.movedTemplateIds(ids, 'morning-news', -1), ids, '到达首位时不动')
  assert.deepEqual(mod.movedTemplateIds(ids, 'market-screen-full', 1), ids, '到达末位时不动')
  assert.equal(mod.pickTaskTemplate(visible, 'swing-weekly').id, 'swing-weekly')
  assert.equal(mod.pickTaskTemplate(visible, 'deleted').id, 'morning-news')
  assert.equal(mod.pickTaskTemplate([], 'stock-review'), null)
})

test('任务分组：运行/排队永远置顶，已完成只露前三条位置且最多保留最近五个', (t) => {
  const mod = loadTasks(t)
  if (!mod) return
  assert.equal(typeof mod.groupTaskJobs, 'function', '应导出 groupTaskJobs')
  const finished = ['d1', 'd2', 'd3', 'd4', 'd5', 'd6'].map((id, index) => job(id, 'done',
    `2026-12-15T0${5 - index}:00:00.000Z`, { result: { reports: [`C:/reports/${id}.md`] } }))
  const running = job('run', 'running', '2026-12-15T00:30:00.000Z', {
    progress: { stage: '深度', index: 1, total: 2 },
  })
  const queued = job('queued', 'queued', '2026-12-15T04:30:00.000Z')
  const grouped = mod.groupTaskJobs([...finished, running, queued])
  assert.deepEqual(grouped.active.map((item) => item.id), ['run', 'queued'])
  assert.deepEqual(grouped.visibleFinished.map((item) => item.id), ['d1'])
  assert.deepEqual(grouped.hiddenFinished.map((item) => item.id), ['d2', 'd3', 'd4', 'd5'])

  const busy = mod.groupTaskJobs([
    job('r1', 'running', '2026-12-15T05:00:00.000Z'),
    job('r2', 'running', '2026-12-15T06:00:00.000Z'),
    job('q1', 'queued', '2026-12-15T07:00:00.000Z'),
    ...finished,
  ])
  assert.deepEqual(busy.active.map((item) => item.id), ['r2', 'r1', 'q1'], '同状态按创建时间倒序，running 在 queued 前')
  assert.deepEqual(busy.visibleFinished, [], '前三条位置被活跃任务占满时不再挤入已完成任务')
  assert.deepEqual(busy.hiddenFinished.map((item) => item.id), ['d1', 'd2', 'd3', 'd4', 'd5'])
})

test('右栏先渲染活跃任务并可取消；完成任务给报告/追问；其余完成项折叠', (t) => {
  const mod = loadTasks(t)
  if (!mod) return
  const finished = ['d1', 'd2', 'd3', 'd4', 'd5', 'd6'].map((id, index) => job(id, 'done',
    `2026-12-15T0${5 - index}:00:00.000Z`, { result: { reports: [`C:/reports/${id}.md`] } }))
  const running = job('run', 'running', '2026-12-15T00:30:00.000Z', {
    name: '个股体检', code: '600519.SH', progress: { stage: '深度', index: 1, total: 2 },
  })
  const queued = job('queued', 'queued', '2026-12-15T04:30:00.000Z')
  const html = mod.renderTasks(taskState({ jobs: [...finished, running, queued] }))
  const region = html.slice(html.indexOf('id="jobs-panel"'))
  assert.ok(region.length > 0)
  assert.ok(region.indexOf('data-job-id="run"') >= 0 && region.indexOf('data-job-id="run"') < region.indexOf('data-job-id="d1"'))
  assert.match(region, /data-action="cancel-job" data-id="run"/)
  assert.match(region, /data-action="cancel-job" data-id="queued"/)
  assert.match(region, /style="width:50%"/)
  const foldAt = region.indexOf('<details class="job-more"')
  assert.ok(foldAt > 0, '应有折叠其余任务的 details')
  const visiblePart = region.slice(0, foldAt)
  const hiddenPart = region.slice(foldAt)
  assert.match(visiblePart, /data-job-id="d1"/)
  assert.match(visiblePart, /data-action="open-job-report" data-id="d1"/)
  assert.match(visiblePart, /data-action="ask-report" data-path="C:\/reports\/d1.md"/)
  assert.match(hiddenPart, /展开其余 4 个已完成任务/)
  assert.match(hiddenPart, /data-job-id="d2"/)
  assert.match(hiddenPart, /data-job-id="d5"/)
  assert.doesNotMatch(region, /data-job-id="d6"/, '只保留最近五个已完成任务')
})

test('观察仓日检仍保留开关、时间、立即运行、上次结果、实时进度与报告入口', (t) => {
  const mod = loadTasks(t)
  if (!mod) return
  const doneJob = job('jd', 'done', '2026-12-15T07:00:00.000Z', {
    name: '观察仓日检', result: { reports: ['C:/reports/watch.md'] },
  })
  const html = mod.renderTasks(taskState({
    jobs: [doneJob],
    watchDaily: {
      ...WATCH, enabled: true, lastRunAt: 1765778400000, lastTrigger: 'close',
      lastStatus: 'fired', lastTriggered: ['600519'], lastJobId: 'jd',
    },
  }))
  const bar = html.slice(html.indexOf('id="watch-daily-panel"'), html.indexOf('class="task-workspace"'))
  assert.match(bar, /观察仓日检/)
  assert.match(bar, /已开启/)
  assert.match(bar, /data-watch-daily-at/)
  assert.match(bar, /data-action="watch-daily-toggle"/)
  assert.match(bar, /data-action="watch-daily-run"/)
  assert.match(bar, /600519/)
  assert.match(bar, /查看报告/)
  assert.match(bar, /data-action="open-job-report" data-id="jd"/)

  const running = mod.renderTasks(taskState({
    watchDaily: { ...WATCH, running: true, watchCount: 7 },
    watchDailyRunning: true,
  }))
  const liveBar = running.slice(running.indexOf('id="watch-daily-panel"'), running.indexOf('class="task-workspace"'))
  assert.match(liveBar, /正在刷新 7 只观察仓现价/)
  assert.match(liveBar, /progress-track indeterminate/)
  assert.match(liveBar, /日检中/)

  const missing = mod.renderTasks(taskState({ watchDaily: null }))
  assert.match(missing, /日检接口未就绪/)
})

test('运行记录嵌入区默认收起，摘要给条数，表格仍在折叠体内且只有一份锚点', (t) => {
  const mod = loadTasks(t)
  if (!mod) return
  const html = mod.renderTasks(taskState())
  const foldTag = (html.match(/<details[^>]*id="runs-panel"[^>]*>/) || [''])[0]
  assert.ok(foldTag, '应以 details#runs-panel 作为运行记录折叠区')
  assert.match(foldTag, /data-field="task-runs"/)
  assert.doesNotMatch(foldTag, /\bopen\b/, '运行记录默认应收起')
  const fold = html.slice(html.indexOf('id="runs-panel"'))
  const summary = (fold.match(/<summary[\s\S]*?<\/summary>/) || [''])[0]
  assert.match(summary, /运行记录/)
  assert.match(summary, /1 条/)
  assert.match(fold, /data-field="run-query"/)
  assert.match(fold, /贵州茅台体检/)
  assert.equal((html.match(/id="runs-panel"/g) || []).length, 1, '折叠区与嵌入内容不能重复同一个 id')
})
