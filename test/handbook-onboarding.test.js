// 使用说明（功能名称 + 简要说明）与本页新手引导静态守卫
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

function loadModule(entry, name) {
  let esbuild
  try {
    const viteEntry = require0.resolve('vite', { paths: [webDir] })
    esbuild = createRequire(viteEntry)('esbuild')
  } catch { return null }
  const out = path.join(os.tmpdir(), `dsh-invest-${name}-${process.pid}.cjs`)
  esbuild.buildSync({ entryPoints: [path.join(webDir, 'src', entry)], bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'silent' })
  const mod = createRequire(import.meta.url)(out)
  try { fs.rmSync(out, { force: true }) } catch { /* 临时文件 */ }
  return mod
}
const hb = loadModule('handbook.ts', 'handbook-v3')
const ob = loadModule('onboarding.ts', 'onboarding-v2')
const skip = hb && ob ? false : 'web 依赖未安装，跳过使用说明与新手引导测试'

test('使用说明覆盖全部 11 个界面，每页为正式精简的「功能名称 + 简要说明」清单', { skip }, () => {
  const pages = hb.HANDBOOK_PAGES
  assert.deepEqual(pages.map((p) => p.view), ['overview', 'archive', 'wechat', 'backtest', 'runs', 'strategy-health', 'tasks', 'ask', 'dao', 'model-settings', 'holdings'])
  const colloquial = ['一下', '即可', '别急', '咱们', '其实', '只算', '还没', '就能']
  for (const page of pages) {
    assert.ok(page.title, `${page.view} 缺少标题`)
    assert.ok(!('paragraphs' in page) && !('points' in page), `${page.view} 不应保留旧版段落/要点字段`)
    assert.ok(Array.isArray(page.functions) && page.functions.length >= 2 && page.functions.length <= 5, `${page.view} 功能清单应为 2–5 条`)
    for (const fn of page.functions) {
      assert.ok(fn.name && fn.name.length <= 8, `${page.view} 功能名称过长：${fn.name}`)
      assert.ok(fn.desc && fn.desc.length <= 80, `${page.view}「${fn.name}」说明过长（${fn.desc.length} 字）`)
      for (const word of colloquial) assert.ok(!fn.desc.includes(word), `${page.view}「${fn.name}」含口语化表达：${word}`)
    }
    if (page.lead) for (const word of colloquial) assert.ok(!page.lead.includes(word), `${page.view} 核心目的含口语化表达：${word}`)
  }
  const backtest = pages.find((p) => p.view === 'backtest')
  assert.match(backtest.lead, /检验研究判断的准确性与执行纪律/)
  assert.match(backtest.lead, /下一次的参考/)
  assert.equal(backtest.functions[0].name, '跟踪复盘')
  assert.equal(backtest.functions[1].name, '命中统计')
  assert.equal(pages.filter((p) => p.lead).length, 1, '仅判断质量带核心目的')
  assert.equal(hb.handbookIndexForView('runs'), 4, '运行记录应定位到自己的说明页')
})

test('使用说明面板：核心目的、功能清单、页码与重播新手引导入口', { skip }, () => {
  const html = hb.renderHandbookPanel(3)
  assert.match(html, /data-modal="handbook"/)
  assert.match(html, /使用说明 · 判断质量/)
  assert.match(html, /<p class="handbook-lead"><strong>核心目的：<\/strong>检验研究判断的准确性与执行纪律/)
  assert.match(html, /<ul class="handbook-functions">/)
  assert.match(html, /<li><strong>跟踪复盘<\/strong><span>通过跟踪池查看建议后的真实走势/)
  assert.match(html, /<li><strong>命中统计<\/strong><span>统计 5\/20 日命中率/)
  assert.match(html, /4 \/ 11 · 判断质量/)
  assert.match(html, /data-action="onboarding-start"/)
  assert.match(html, /重播新手引导/)
  const runs = hb.renderHandbookPanel(4)
  assert.match(runs, /<li><strong>运行检索<\/strong><span>/)
  assert.doesNotMatch(runs, /handbook-lead/, '没有核心目的的页面不渲染前导段')
})

test('本页新手引导：步骤由该页使用说明同源生成，末步为查看使用说明', { skip }, () => {
  assert.equal(ob.ONBOARDING_DONE_KEY, 'dsh-invest.onboarding.v1')
  const overview = ob.onboardingStepsForView('overview')
  assert.deepEqual(overview.map((s) => s.title), ['盘中盯盘', '上次分析', '最近运行'])
  assert.equal(overview[0].targets[0], '.live-panel')
  assert.equal(overview[1].targets[0], '.last-analysis')
  assert.equal(overview[2].targets[0], '.overview-runs')
  const backtest = ob.onboardingStepsForView('backtest')
  assert.deepEqual(backtest.map((s) => s.title), ['核心目的', '跟踪复盘', '命中统计'])
  assert.equal(backtest[0].body, hb.HANDBOOK_PAGES.find((p) => p.view === 'backtest').lead)
  assert.equal(backtest[0].targets[0], '.quality-page .page-header')
  assert.equal(backtest[1].targets[0], '#quality-panel-tracking')
  assert.equal(backtest[2].targets[0], '#quality-panel-stats')
  for (const page of hb.HANDBOOK_PAGES) {
    for (const step of ob.onboardingStepsForView(page.view)) {
      assert.ok(step.targets.length >= 2, `${page.view}「${step.title}」缺少具体区块选择器`)
      assert.notEqual(step.targets[0], '#view', `${page.view}「${step.title}」不能只高亮整个内容区`)
      assert.equal(step.targets[step.targets.length - 1], '#view', `${page.view}「${step.title}」应以 #view 兜底`)
    }
  }
  assert.equal(ob.onboardingStepsForView('wechat').length, 5)
  assert.equal(ob.onboardingStepsForView('runs').length, 2)
  const first = ob.renderOnboarding('overview', 0)
  assert.match(first, /class="onboarding-layer"/)
  assert.match(first, /class="onboarding-spot"/)
  assert.match(first, /新手引导<span class="onboarding-page">概览<\/span><span class="onboarding-count">1 \/ 3/)
  assert.match(first, /<h2 id="onboardingTitle">盘中盯盘<\/h2>/)
  assert.match(first, /data-action="onboarding-prev" disabled>上一步/)
  assert.match(first, /data-action="onboarding-next">下一步/)
  assert.match(first, /data-action="onboarding-skip"/)
  const last = ob.renderOnboarding('overview', 99)
  assert.match(last, /3 \/ 3/)
  assert.match(last, /<h2 id="onboardingTitle">最近运行<\/h2>/)
  assert.match(last, /data-action="onboarding-next">查看使用说明/)
  assert.doesNotMatch(last, /data-action="onboarding-prev" disabled/)
})

test('接入：使用说明图标先播本页引导再展示文本，首启一次、跳过/完成均进说明、可重播', () => {
  const main = fs.readFileSync(path.join(root, 'web', 'src', 'main.ts'), 'utf8')
  assert.match(main, /action === 'handbook-open'\) startOnboarding\(\)/, '点击使用说明图标先进入本页新手引导')
  assert.match(main, /function startOnboarding\(\): void \{[\s\S]*?onboardingView = state\.view;/, '引导按当前页面生成')
  assert.match(main, /root\.innerHTML = renderOnboarding\(onboardingView, onboardingStep\)/, '渲染当前页步骤')
  const finish = main.slice(main.indexOf('function finishOnboarding'), main.indexOf('function shiftOnboarding'))
  assert.match(finish, /openHandbook\(\);/, '引导结束（含跳过/Esc）后打开本页使用说明文本')
  assert.match(main, /action === 'onboarding-start'\) \{ closeHandbook\(\); startOnboarding\(\); \}/, '说明弹窗内重播本页引导')
  assert.match(main, /render\(\);\s*\nmaybeStartOnboarding\(\);/, '启动首屏渲染后仅首次自动展示引导')
  assert.match(main, /function maybeStartOnboarding\(\): void \{\s*if \(onboardingDone\(\) \|\| onboardingOpen\) return;/, '已读后不自动弹出')
  assert.match(main, /markOnboardingDone\(\)/, '完成或跳过后写入已读标记')
  assert.match(main, /if \(shell\) shell\.inert = true;/, '引导打开时背景不可交互')
  assert.match(main, /event\.key === 'Escape'[\s\S]*?finishOnboarding\(\)/, 'Esc 可结束引导')
  const scrollFn = main.slice(main.indexOf('function scrollOnboardingTarget'), main.indexOf('function positionOnboarding'))
  assert.match(scrollFn, /window\.scrollTo\(\{ top, behavior: smooth \? 'smooth' : 'auto' \}\)/, '切换步骤自动滚动到目标区块')
  assert.match(scrollFn, /rect\.top >= topBound && rect\.bottom <= bottomBound/, '目标已在可视区时不重复滚动')
  const positionFn = main.slice(main.indexOf('function positionOnboarding'), main.indexOf('function scheduleOnboardingPosition'))
  assert.match(positionFn, /onboardingTargetElement\(\)/, '高亮框按当前步骤的具体目标定位')
  assert.match(positionFn, /rect\.bottom \+ gap \+ ch <= vh - margin/, '提示卡优先避开目标区块')
  assert.match(main, /addEventListener\('scroll', \(\) => \{ if \(onboardingOpen\) scheduleOnboardingPosition\(\); \}/, '平滑滚动过程中高亮框持续跟随目标')
  const css = fs.readFileSync(path.join(root, 'web', 'src', 'page-updates.css'), 'utf8')
  const style = fs.readFileSync(path.join(root, 'web', 'src', 'style.css'), 'utf8')
  assert.match(css, /\.onboarding-spot\s*\{[^}]*box-shadow:/, '蒙层用高亮框阴影挖孔')
  assert.match(css, /\.onboarding-card\s*\{[^}]*position:\s*fixed/, '提示卡固定悬浮')
  assert.match(style, /\.handbook-functions li\s*\{[^}]*display:\s*grid/, '说明文本按功能名/简要说明两列排版')
})
