// 悟道页渲染（v0.96.0）：收起态干净，展开后条目库有可读全文入口，新建/编辑共用同一份表单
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

function loadRenderDao() {
  let esbuild
  try {
    const viteEntry = require0.resolve('vite', { paths: [webDir] })
    esbuild = createRequire(viteEntry)('esbuild')
  } catch { return null }
  const out = path.join(os.tmpdir(), `dsh-invest-dao-${process.pid}.cjs`)
  esbuild.buildSync({
    entryPoints: [path.join(webDir, 'src', 'dao.ts')],
    bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'silent',
    loader: { '.webp': 'dataurl' },
  })
  const mod = createRequire(import.meta.url)(out)
  try { fs.rmSync(out, { force: true }) } catch { /* 临时文件，删不掉也不影响 */ }
  return mod.renderDao
}

const renderDao = loadRenderDao()
const skip = renderDao ? false : 'web 依赖未安装，跳过悟道页渲染测试'

const ENTRIES = [
  { id: 'e1', kind: '纪律', title: '跌破 20 日线先减半', body: '趋势破了先活下来，<不要补仓>。', tags: [], pinned: true, created_at: '2026-12-01T08:00:00.000Z', updated_at: '2026-12-15T08:00:00.000Z' },
  { id: 'e2', kind: '复盘', title: '宁德时代买贵了', body: '买点不在安全边际内。', tags: ['深度'], pinned: false, created_at: '2026-12-02T08:00:00.000Z', updated_at: '2026-12-14T08:00:00.000Z' },
]
const STATS = { total: 2, pinned: 1, byRole: { 通用: 1, 选股: 0, 消息: 0, 深度: 1, 总判断: 0, 波段: 0 }, byKind: { 纪律: 1, 反思: 0, 复盘: 1, 心得: 0 } }
const EMPTY_DRAFT = { id: '', kind: '纪律', title: '', body: '', tags: [], pinned: false }
const THREAD = [
  { role: 'user', text: '我又追高了。', ts: 1 },
  { role: 'assistant', text: '先写下**最坏会亏多少**。', ts: 2, elapsedMs: 4200, persona: '教练' },
]
function makeState(overrides = {}) {
  return {
    daoEntries: ENTRIES, daoStats: STATS, daoDraft: { ...EMPTY_DRAFT }, daoNewDraft: false,
    daoSaving: false, daoNotice: '', daoKindFilter: '全部', daoRoleFilter: '全部', daoQuery: '', daoError: '',
    daoThread: [], daoThreadOpen: false, daoChatLoading: false, daoDrafts: [], daoDistilling: false,
    daoDockOpen: false, daoChatError: '', daoChatDraft: '', daoSlideIn: false,
    ...overrides,
  }
}

test('收起态：不打开抽屉时不渲染列表，但保留条目数与上次对话入口', { skip }, () => {
  const html = renderDao(makeState({ daoThread: THREAD }))
  assert.doesNotMatch(html, /dao-dock is-open/)
  assert.doesNotMatch(html, /dao-dock-body/)
  assert.match(html, /条目库 <strong>2<\/strong>/)
  assert.match(html, /查看上次内容<span class="dao-reveal-count">2 条<\/span>/)
  assert.doesNotMatch(html, /class="dao-thread"/, '默认收起上次对话，仍保持居中待命')
  assert.match(html, /aria-label="发送对话"/)
})

test('展开且未选中：显示引导与新建入口，列表里卡片带完整标题/摘要和转义', { skip }, () => {
  const html = renderDao(makeState({ daoDockOpen: true }))
  assert.match(html, /class="dao-dock is-open"/)
  assert.match(html, /id="daoDockBody"/)
  assert.match(html, /aria-controls="daoDockBody"/)
  assert.match(html, /选一条条目，或直接新建/)
  assert.match(html, /data-action="dao-new"/)
  assert.match(html, /跌破 20 日线先减半/)
  assert.match(html, /&lt;不要补仓&gt;/, '条目正文必须转义')
  assert.doesNotMatch(html, /class="dao-editor"/)
})

test('手动新建：空 id 状态也能渲染表单，标题与保存按钮文案区分新建和编辑', { skip }, () => {
  const html = renderDao(makeState({ daoDockOpen: true, daoNewDraft: true }))
  assert.match(html, /新建条目/, '表单标题应明确是新建')
  assert.match(html, /data-field="dao-title"/)
  assert.match(html, /data-field="dao-body"/)
  assert.match(html, /data-action="dao-save"[^>]*>保存条目</)
  assert.doesNotMatch(html, /选一条条目，或直接新建/)
})

test('编辑已有条目：选中卡片高亮，表单预填原内容，保留保存修改与取消', { skip }, () => {
  const html = renderDao(makeState({
    daoDockOpen: true,
    daoDraft: { id: 'e1', kind: '纪律', title: '跌破 20 日线先减半', body: '趋势破了先活下来，<不要补仓>。', tags: [], pinned: true },
  }))
  assert.match(html, /class="dao-card selected pinned"/)
  assert.match(html, /编辑条目/)
  assert.match(html, /value="跌破 20 日线先减半"/)
  assert.match(html, /&lt;不要补仓&gt;。<\/textarea>/)
  assert.match(html, /data-action="dao-save"[^>]*>保存修改</)
  assert.match(html, /data-action="dao-cancel"/)
})

test('对话态：只显示展开的线程，助手 Markdown 正常渲染，页脚让位给对话', { skip }, () => {
  const html = renderDao(makeState({ daoThread: THREAD, daoThreadOpen: true }))
  assert.match(html, /class="dao-stage is-conversing"/)
  assert.match(html, /class="dao-thread" role="log"/)
  assert.match(html, /<strong>最坏会亏多少<\/strong>/)
  assert.match(html, /悟道大师 · 用时 4.2s/)
  assert.doesNotMatch(html, /查看上次内容/, '对话已展开时不再显示折叠入口')
})

test('空条目库：列表空态与编辑区引导同时保留，不让右侧变成纯黑空块', { skip }, () => {
  const html = renderDao(makeState({ daoEntries: [], daoStats: { total: 0, pinned: 0, byRole: {}, byKind: {} }, daoDockOpen: true }))
  assert.match(html, /还没有条目/)
  assert.match(html, /选一条条目，或直接新建/)
  assert.match(html, /data-action="dao-new"/)
})

test('取消编辑只收起编辑表单，不能顺手清掉待审的沉淀草稿', () => {
  const main = fs.readFileSync(path.join(root, 'web', 'src', 'main.ts'), 'utf8')
  const cancel = /else if \(action === 'dao-cancel'\) \{([^}]*)\}/.exec(main)
  assert.ok(cancel, '找不到 dao-cancel 处理分支')
  assert.doesNotMatch(cancel[1], /daoDrafts\s*=\s*\[\]/, '取消编辑不应清空待审草稿')
})
