// 报告阅读器方案二：报告视图模型解析单测（纯函数，不依赖真实运行数据）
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

function loadBriefModule() {
  let esbuild
  try {
    esbuild = createRequire(require0.resolve('vite', { paths: [webDir] }))('esbuild')
  } catch { return null }
  const out = path.join(os.tmpdir(), `dsh-invest-report-brief-${process.pid}.cjs`)
  esbuild.buildSync({
    entryPoints: [path.join(webDir, 'src', 'report-brief.ts')],
    bundle: true, platform: 'node', format: 'cjs', outfile: out, logLevel: 'silent',
  })
  const mod = require0(out)
  try { fs.rmSync(out, { force: true }) } catch { /* 临时文件 */ }
  return mod
}

const M = loadBriefModule()

const SUCCESS = [
  '# 投研流水线报告', '',
  '- 模式：选股', '- 时间：2026-12-16（周三）12:34:11', '- 问题：全市场海选全流程', '- 模型：选股=provider/a@low ｜ 深度=provider/b@high ｜ 总判断=provider/b@high', '',
  '## 一、一句话结论',
  '**本轮不新开仓、新增仓位0%；三只观察标的均仅列「观望」，拒绝现价买入。**12-15 炸板率 41.2% 高于 30% 退潮阈值。', '',
  '## 二、观点速览', '',
  '| 标的/事项 | 立场或动作 | 目标价 | 止损价 | 一句话理由 |', '|---|---|---|---|---|',
  '| 组合层新仓 | 不新开仓、新增0% | — | — | 退潮闸门拒绝 |',
  '| 金海通 | 观望（拒绝现价买入） | 255.10 | 213.00 | 业绩最硬但现价偏高 |',
  '| 康强电子 | 观望（拒绝现价买入） | 21.65 | 18.75 | 金叉首日但质量偏弱 |', '',
  '## 三、动作清单（按优先级）', '1. **组合层**：不新开仓，先等炸板率回落。', '2. **观察**：回踩买区缩量企稳再评估。', '',
  '## 四、解释与依据', '### 4.1 关键依据', '- 情绪退潮。', '### 4.2 逐项说明', '',
  '<!--stock:603061.SH|金海通-->',
  '**优先级1｜金海通（603061.SH）｜观望（拒绝现价买入）**',
  '当前只等回踩 **执行买区收紧至 220.00–223.50**，实时239.20 高于上沿；条件首仓≤总资产 **4%**。',
  '**风险与失效**：收盘跌破213.00，或反抽255附近放量长上影。观察至2026-12-30。',
  '<!--/stock-->',
  '<!--stock:002119.SZ|康强电子-->',
  '**优先级2｜康强电子（002119.SZ）｜观望**',
  '执行买区 19.32–19.47，实时20.58。',
  '<!--/stock-->', '',
  '### 4.3 风险与失效条件', '- 止损纪律：跌破止损即离场。', '',
  '## 五、与上次结论的差异', '本轮更保守。', '',
  '## 六、待核实事项', '- 可转债进度待核实。', '',
  '---', '', '> **各分析师完整原文**：归档于 `_raw/x.md`。', '',
  '## 技术面详版（深度分析师原文小节 1-8，未做二次总结）', '### 1 蜡烛图形态', '技术详版正文。',
  '![](E:/ws/.dsh-invest/charts/603061_SH_candle.svg)',
].join('\n')

const RAW = [
  '# 各分析师完整原文（归档详版）', '',
  '## 选股分析师（provider/a@low ｜ 耗时 12.5s）', '', '## 二、候选股票列表（按评分排序）', '',
  '| 序号 | 代码 | 名称 |', '|---|---|---|', '| 1 | 603061.SH | 金海通 |', '| 2 | 002119.SZ | 康强电子 |', '| 3 | 603270.SH | 金帝股份 |', '',
  '数据锚定：日线 [TuShare 20261215]；实时参考 2026-12-16 11:35。', '',
  '## 市场重点消息获取师（provider/a@low ｜ 耗时 8.0s）', '', '消息核验正文。', '',
  '## 股票深度分析师（provider/b@high ｜ 耗时 20.0s）', '', '## 深度分析：金海通(603061.SH)', '### 1 蜡烛图形态', '金海通深度正文。', '## 深度分析：康强电子(002119.SZ)', '康强深度正文。', '',
  '## 总判断师（provider/b@high ｜ 耗时 10.0s）', '', '<!--stock:603061.SH|金海通-->', '#### 优先级1｜金海通（603061.SH）｜观望', '总判断金海通正文。', '<!--/stock-->', '<!--stock:002119.SZ|康强电子-->', '#### 优先级2｜康强电子（002119.SZ）｜观望', '总判断康强正文。', '<!--/stock-->', '',
  '## 图表', '- E:/ws/charts/a.svg',
].join('\n')

const FALLBACK = [
  '# 投研流水线报告', '', '- 模式：选股', '- 时间：2026-12-17（周四）10:14:30', '- 问题：全市场海选全流程',
  '- 模型：选股=provider/a@low ｜ 消息=provider/a@low ｜ 深度=provider/b@high ｜ 总判断=provider/b@high',
  '- ⚠️ 二次总结未生效，已回退各阶段原文：Error: 二次总结子代理失败（stopReason=error）：Subagent failure (code: QUOTA; HTTP status: 429)', '',
  '## 选股分析师（provider/a@low ｜ 耗时 553.0s）', '', '数据锚定：日线锚定 2026-12-16；实时·腾讯 09:37。', '选股正文。', '',
  '## 市场重点消息获取师（provider/a@low ｜ 耗时 492.7s）', '', '消息正文。', '',
  '## 股票深度分析师（provider/b@high ｜ 耗时 757.6s）', '', '## 深度分析：科达制造(600499.SH)', '深度正文。', '',
  '## 总判断师（provider/b@high ｜ 耗时 695.3s）', '', '## 投资总判断｜全市场海选', '总判断正文。', '',
  '---', '仅供参考，不构成投资建议。',
].join('\n')

test('成功版报告：解析元信息、结论、候选、动作与技术详版', { skip: !M }, () => {
  const b = M.parseReportBrief(SUCCESS, 'E:/ws/reports/20261216_123411_x.md')
  assert.equal(b.meta.mode, '选股')
  assert.equal(b.meta.summaryStatus, 'ok')
  assert.equal(b.hasSummary, true)
  assert.equal(b.meta.models.length, 3)
  assert.match(b.hero.headline, /本轮不新开仓/)
  assert.match(b.hero.detail, /炸板率/)
  assert.equal(b.hero.metrics.find((m) => m.label === '新增仓位').value, '0%')
  assert.equal(b.hero.metrics.find((m) => m.label === '情绪 / 风险闸门').value, '未解除')
  assert.equal(b.hero.metrics.find((m) => m.label === '情绪 / 风险闸门').note, '炸板率 41.2%')
  // 组合层影子行不算候选；两个个股按代码识别
  assert.deepEqual(b.candidates.map((c) => [c.rank, c.code, c.name, c.displayStance]), [['P1', '603061.SH', '金海通', '观望'], ['P2', '002119.SZ', '康强电子', '观望']])
  assert.equal(b.candidates[0].target, 255.1)
  assert.equal(b.candidates[0].stop, 213)
  assert.equal(b.candidates[0].buyLow, 220)
  assert.equal(b.candidates[0].buyHigh, 223.5)
  assert.equal(b.candidates[0].price, 239.2)
  assert.equal(b.candidates[0].maxPosition, '≤ 4%')
  assert.match(b.candidates[0].invalidation, /收盘跌破213\.00/)
  assert.equal(b.actions.length, 2)
  assert.match(b.risksMarkdown, /止损纪律/)
  assert.match(b.diffMarkdown, /更保守/)
  assert.match(b.pendingMarkdown, /可转债/)
  assert.match(b.technicalMarkdown, /技术详版正文/)
  assert.equal(b.charts.length, 1)
})

test('结论库补全：技术依据与失效条件合并到候选', { skip: !M }, () => {
  const b = M.parseReportBrief(SUCCESS, 'E:/ws/reports/20261216_123411_x.md')
  const merged = M.applyConclusions(b, [{ code: '603061.SH', report: 'E:/ws/reports/20261216_123411_x.md', ts: '2026-12-16T04:34:12Z', stance: '观察', target: 255.1, stop: 213, buy_low: 220, buy_high: 223.5, thesis: '结论库论据', invalidate_if: '收盘跌破213.00', target_basis: '20日高', stop_basis: 'MA20下方', action_note: '等回踩' }])
  const c = merged.candidates.find((x) => x.code === '603061.SH')
  assert.equal(c.basis.target, '20日高')
  assert.equal(c.basis.stop, 'MA20下方')
  assert.equal(c.actionNote, '等回踩')
  assert.match(c.thesis, /结论库论据/)
})

test('回退版报告：识别失败状态与诊断，原文按四个阶段拆分（不被阶段内部标题切碎）', { skip: !M }, () => {
  const b = M.parseReportBrief(FALLBACK, 'E:/ws/reports/20261217_101430_x.md')
  assert.equal(b.hasSummary, false)
  assert.equal(b.meta.summaryStatus, 'failed-fallback')
  assert.match(b.meta.summaryError, /QUOTA; HTTP status: 429/)
  assert.equal(b.candidates.length, 0)
  assert.equal(b.meta.anchorDate, '2026-12-16')
  assert.equal(b.meta.realtimeTime, '09:37')
  const stages = M.parseStages(FALLBACK)
  assert.deepEqual(stages.map((s) => s.key), ['select', 'news', 'deep', 'final'])
  assert.ok(stages.every((s) => s.ok))
  assert.equal(stages[2].elapsedSec, 757.6)
  assert.equal(stages[2].route, 'provider/b@high')
  assert.match(stages[2].markdown, /深度分析：科达制造/)
  assert.match(stages[3].markdown, /投资总判断/)
  assert.ok(!stages[3].markdown.includes('仅供参考，不构成投资建议'), '免责声明不混入阶段原文')
})

test('原文归档解析：阶段标题只认阶段名，不把「深度分析：个股」当阶段；候选节选可定位', { skip: !M }, () => {
  const stages = M.parseStages(RAW)
  assert.deepEqual(stages.map((s) => s.key), ['select', 'news', 'deep', 'final'])
  assert.match(stages[0].markdown, /数据锚定/)
  assert.equal(stages[0].elapsedSec, 12.5)
  const b = M.parseReportBrief(SUCCESS, 'E:/ws/reports/20261216_123411_x.md')
  const deep = M.candidateExcerpt(stages[2], { code: '603061.SH', name: '金海通' })
  assert.match(deep, /金海通深度正文/)
  assert.ok(!deep.includes('康强深度正文'))
  const fin = M.candidateExcerpt(stages[3], { code: '603061.SH', name: '金海通' })
  assert.match(fin, /总判断金海通正文/)
  assert.ok(!fin.includes('总判断康强正文'))
  assert.equal(M.countCandidatesFromSelectStage(stages[0]), 3)
  const anchors = M.stageAnchors(stages)
  assert.equal(anchors.anchorDate, '2026-12-15')
  assert.equal(anchors.realtimeTime, '11:35')
})

test('空内容与缺字段：不抛错、不编造候选', { skip: !M }, () => {
  const empty = M.parseReportBrief('', 'x.md')
  assert.equal(empty.hasSummary, false)
  assert.equal(empty.candidates.length, 0)
  assert.equal(empty.hero.metrics.length, 0)
  assert.deepEqual(M.parseStages(''), [])
  const b = M.parseReportBrief('## 一、一句话结论\n\n**只有一句结论。**\n', '')
  assert.equal(b.hasSummary, true)
  assert.equal(b.candidates.length, 0)
  assert.equal(b.hero.metrics.find((m) => m.label === '最终候选').value, '— 只')
  assert.equal(M.countCandidatesFromSelectStage(undefined), undefined)
})
