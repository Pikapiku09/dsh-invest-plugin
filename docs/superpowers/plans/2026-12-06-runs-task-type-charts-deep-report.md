# 任务类型分类 · 图表扩容 · 深度全写 实施计划（v0.89.0）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 运行记录按任务类型分类、图表从 2 种扩到 9 种、深度分析师把六维/西方指标/measure move 全部写出来并配图配表，主报告结论先行 + 技术详版附录。

**Architecture:** 三块互不重叠的写作用域并行（前端任务类型 / 图表脚本 / 提示词+报告组装+卡片），最后统一集成验证。数字全部由脚本算、模型只引用；报告组装用纯函数拼接深度阶段原文小节，不经二次总结。

**Tech Stack:** Node 24（`node --test`）、Python 3.12（`scripts/chart.py` 纯标准库出 SVG）、Vite + 原生 TS 前端（`web/src/*.ts`，产物落 `packages/dsh-invest/web-dist/`）、DSH Cordis 插件（`packages/dsh-invest/lib/index.js` 手写 + `src/` 生成）。

**Spec:** `docs/superpowers/specs/2026-12-06-runs-task-type-charts-deep-report-design.md`

## Global Constraints

- 版本 **0.89.0**，提交但**不 push**（分支 `feat/trend-linkage`）。版本号事实来源 = `packages/dsh-invest/package.json`，须同步：根 `package.json`、`package-lock.json`（顶层 + `packages[""]`）、`README.md`（顶部「当前版本」+ 「版本与变更」段）、`CHANGELOG.md`（首条 `## v0.89.0`），再跑 `node tools/gen-whats-new.js` 与 `npm --prefix web run build`。
- `P_DEEP ≤ 8000` 字（`test/prompt-budget.test.js` 硬断言，实测现 7954）；KB 单模块 ≤700；**不改**预算规则与该测试。
- 阶段文本上限：深度 **20000** 字、其他保持 **9000**；总结 **1200** 字不变；个股快诊 **300** 字不变。
- 图表：全报告 **≤12** 张（超出裁剪并在报告标注）；卡片 `MAX_CHARTS` **12**；`/api/dsh-invest/chart` SVG 上限 **400000** 字符。
- 指标参数固定：RSI14、KDJ(9,3,3)、BOLL(20,2)、ATR14、ADX14、OBV 累计、量度取最近一组摆动高低点。
- 百分位口径与 `packages/dsh-invest/lib/fundamentals.js:96 percentileRank` 一致；同业样本 <20（`MIN_PEERS`）→ 标「未校验」。
- 降级铁律：快照缺失 / `db_*.json` 为空 / 接口无权限 → 标「未校验」并跳过该图，**不编造、不额外取数**。
- 不改仓库外 `tools/index_store.py`；不改买入闸门、止损止盈、悟道、投资纪律既有口径；不做前端自绘图表；模型不手写 SVG/JSON、不重算指标。
- 新增运行时脚本必须三处同步：`tools/build.js` 的 `DEPLOY_SCRIPTS`、`packages/dsh-invest/lib/index.js:456` 的 `RUNTIME_SCRIPTS`、`test/package-scripts.test.js` 的 `NAMES`。
- 每步验证：`node --test`（基线 813 pass）必须全绿；`node tools/compat-check.mjs` 通过；改了 `web/` 必须 `npm --prefix web run build`（否则 `test/web-build-version.test.js` 失败）。
- 改了 `packages/dsh-invest/lib/` 需**重启 DSH** 才生效（后端不热重载）。

## 写作用域分工（并行，互不重叠）

| 组 | 任务 | 写作用域 | 依赖 |
|---|---|---|---|
| A | A1 | `web/src/{run-history,runs,state,main,types}.ts`、`test/runs-task-type.test.js` | 无 |
| B1 | B1 | `scripts/stockchart.js`、`test/indicators.test.js` | 无 |
| B2 | B2 → B3 | `scripts/chart.py`、`scripts/viz.js`、`scripts/compare_pack.js`、`tools/build.js`、`test/{chart-types,viz-script,package-scripts}.test.js` | B3 的测试依赖 B2 的 `chart.py` |
| C | C1 → C2 → C3 | `src/prompts.js`、`src/lib/pure.js`、`src/client.js`、`packages/dsh-invest/lib/index.js`、`test/{report-assembly,run-log}.test.js` | 无 |
| Lead | D | 版本文件、`CHANGELOG.md`、`README.md`、集成验证 | A/B1/B2/C 全部完成 |

---

### Task A1: 运行记录按任务类型分类（前端纯函数 + UI）

**Files:**
- Modify: `web/src/run-history.ts`（末尾追加导出）
- Modify: `web/src/types.ts:11-25`（`RunRecord` 可选字段）
- Modify: `web/src/state.ts:228-230`、`:459`（`runMode` → `runTaskType`）
- Modify: `web/src/main.ts:3426`、`:3751`
- Modify: `web/src/runs.ts:8-15`、`:35-44`、`:47-68`
- Test: `test/runs-task-type.test.js`（新建）

**Interfaces:**
- Produces: `TASK_TYPES: readonly TaskType[]`、`TaskType`、`taskTypeOf(run: RunRow): TaskType`（`web/src/run-history.ts`）；`AppState.runTaskType: string`（默认 `'all'`）；`RunRecord.templateId?/templateName?/roles?`。
- Consumes: 现有 `RunRow`、`allRunRows`、`backfilledRuns`、`runReportPath`（签名不变）。

**实测数据（判定规则据此定稿）**：`runs.jsonl` 464 行、索引 460 条；模板前缀命中 151 条；**253 条 `stages` 为空且 `ok=false`（探针/失败运行，不是补写行）**，因此空 stages 不能强制落到「其他」，仍按 `mode` 归类；`mode=深度分析` 9 条（规格未列）单列一类，不塞进「个股深度」。

- [ ] **Step 1: 写失败测试**

```js
// test/runs-task-type.test.js
import test from 'node:test'
import assert from 'node:assert/strict'

const { taskTypeOf, TASK_TYPES } = await import('../web/src/run-history.ts')

const row = (o) => ({ id: 1, ...o })
const stages = (...names) => names.map((stage) => ({ stage }))

test('八个模板前缀各自命中', () => {
  const cases = [
    ['对 600519.SH 做深度体检：先取最新消息面', '个股体检'],
    ['对 600519.SH 做快速诊断：用必要行情', '个股快诊'],
    ['对 A B 做同口径深度对比（代码以用户输入为准', '深度对比'],
    ['复盘当前持仓账本：先排查持仓相关风险消息', '组合体检'],
    ['扫描隔夜消息、政策、大盘情绪', '早盘异动'],
    ['执行本周波段池周检（纪律 v3.0', '波段周检'],
    ['执行观察仓日检：只处理标的档案中 state=观察', '观察仓日检'],
    ['全市场海选全流程（四阶段严格串行', '海选·全流程'],
  ]
  for (const [question, expected] of cases) {
    assert.equal(taskTypeOf(row({ mode: '个股', question, stages: stages('股票深度分析师') })), expected, question)
  }
})

test('templateId 优先于前缀与 mode；未知 templateId 回落', () => {
  assert.equal(taskTypeOf(row({ templateId: 'watch-daily', mode: '个股', question: '随便' })), '观察仓日检')
  assert.equal(taskTypeOf(row({ templateId: 'nope', mode: '消息', question: '随便' })), '消息扫描')
})

test('回填行一律「报告归档」', () => {
  assert.equal(taskTypeOf(row({ backfilled: true, mode: '报告归档', question: 'x' })), '报告归档')
})

test('mode + stages 推断非模板类', () => {
  assert.equal(taskTypeOf(row({ mode: 'all', stages: stages('选股分析师') })), '四角色全流程')
  assert.equal(taskTypeOf(row({ mode: '选股', stages: stages('选股分析师', '市场重点消息获取师', '股票深度分析师', '总判断师') })), '四角色全流程')
  assert.equal(taskTypeOf(row({ mode: '选股', stages: stages('选股分析师') })), '海选选股')
  assert.equal(taskTypeOf(row({ mode: '选股', stages: stages('选股分析师', '股票深度分析师') })), '海选选股')
  assert.equal(taskTypeOf(row({ mode: '消息', stages: stages('市场重点消息获取师') })), '消息扫描')
  assert.equal(taskTypeOf(row({ mode: '个股', stages: stages('股票深度分析师', '总判断师') })), '个股深度')
  assert.equal(taskTypeOf(row({ mode: '个股', stages: stages('总判断师') })), '个股深度')
  assert.equal(taskTypeOf(row({ mode: '深度分析', stages: stages('选股分析师', '股票深度分析师') })), '深度分析（选股+深度）')
  assert.equal(taskTypeOf(row({ mode: '总判断', stages: stages('市场重点消息获取师', '股票深度分析师', '总判断师') })), '组合总判断')
  assert.equal(taskTypeOf(row({ mode: '组合', stages: [] })), '组合总判断')
  assert.equal(taskTypeOf(row({ mode: '波段池', stages: stages('波段池管理师') })), '波段')
})

test('stages 为空的失败/探针运行仍按 mode 归类；mode 缺失或未知 → 其他', () => {
  assert.equal(taskTypeOf(row({ mode: '波段池', ok: false, stages: [] })), '波段')
  assert.equal(taskTypeOf(row({ mode: '', stages: [] })), '其他（自由提问）')
  assert.equal(taskTypeOf(row({ mode: '未知模式', stages: [] })), '其他（自由提问）')
})

test('TASK_TYPES 是固定顺序的完整枚举', () => {
  assert.equal(TASK_TYPES[0], '个股体检')
  assert.equal(TASK_TYPES[TASK_TYPES.length - 1], '报告归档')
  assert.equal(new Set(TASK_TYPES).size, TASK_TYPES.length)
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test test/runs-task-type.test.js`
Expected: FAIL —— `taskTypeOf is not a function`（导出不存在）。

- [ ] **Step 3: 实现纯函数（`web/src/run-history.ts` 末尾追加）**

```ts
/** 任务类型（固定顺序；下拉与表格列都按这个顺序展示） */
export const TASK_TYPES = [
  '个股体检', '个股快诊', '深度对比', '组合体检', '早盘异动', '波段周检', '观察仓日检', '海选·全流程',
  '四角色全流程', '海选选股', '消息扫描', '个股深度', '深度分析（选股+深度）', '组合总判断', '波段',
  '其他（自由提问）', '报告归档',
] as const;
export type TaskType = (typeof TASK_TYPES)[number];

const TEMPLATE_ID_NAME: Record<string, TaskType> = {
  'stock-review': '个股体检', 'stock-quick': '个股快诊', 'compare-deep': '深度对比',
  'portfolio-review': '组合体检', 'morning-news': '早盘异动', 'swing-weekly': '波段周检',
  'watch-daily': '观察仓日检', 'market-screen-full': '海选·全流程',
};

/** 模板 question 里的区分度子串（取自 lib/index.js TASK_TEMPLATES） */
const TEMPLATE_QUESTION_MARK: Array<[string, TaskType]> = [
  ['做深度体检', '个股体检'], ['做快速诊断', '个股快诊'], ['做同口径深度对比', '深度对比'],
  ['复盘当前持仓账本', '组合体检'], ['扫描隔夜消息', '早盘异动'], ['执行本周波段池周检', '波段周检'],
  ['执行观察仓日检', '观察仓日检'], ['全市场海选全流程', '海选·全流程'],
];

const STAGE_NAME = { 选股: '选股分析师', 消息: '市场重点消息获取师', 深度: '股票深度分析师', 总判断: '总判断师' } as const;
const FOUR_ROLES = ['选股', '消息', '深度', '总判断'] as const;

/**
 * 任务类型判定（自上而下，命中即停）：
 * 回填行 → templateId → 模板 question 子串 → mode(+stages) → 其他。
 * stages 为空不强制落「其他」：实测 253 条空 stages 是探针/失败运行，mode 仍是可靠信号。
 */
export function taskTypeOf(run: RunRow): TaskType {
  if (run.backfilled === true) return '报告归档';
  const byId = TEMPLATE_ID_NAME[String(run.templateId || '')];
  if (byId) return byId;
  const byName = TASK_TYPES.find((t) => t === run.templateName);
  if (byName) return byName;
  const question = String(run.question || '');
  for (const [mark, type] of TEMPLATE_QUESTION_MARK) if (question.includes(mark)) return type;
  const stages = (run.stages || []).map((s) => String(s.stage || ''));
  const has = (role: keyof typeof STAGE_NAME): boolean => stages.includes(STAGE_NAME[role]);
  switch (String(run.mode || '')) {
    case 'all': return '四角色全流程';
    case '选股': return FOUR_ROLES.every((r) => has(r)) ? '四角色全流程' : '海选选股';
    case '消息': return '消息扫描';
    case '个股': return '个股深度';
    case '深度分析': return '深度分析（选股+深度）';
    case '总判断':
    case '组合': return '组合总判断';
    case '波段池': return '波段';
    default: return '其他（自由提问）';
  }
}
```

- [ ] **Step 4: 跑测试确认通过**

Run: `node --test test/runs-task-type.test.js`
Expected: PASS（6 个用例全绿）。

- [ ] **Step 5: 补类型与状态字段**

`web/src/types.ts` 的 `RunRecord`（`:11-25`）末尾加三行：

```ts
  /** 模板 id / 名称 / 角色（runs.jsonl 预埋，索引透传后生效；缺省时前端按启发式判定） */
  templateId?: string;
  templateName?: string;
  roles?: string[];
```

`web/src/state.ts`：`:230` 的 `runMode: string;` 改为 `runTaskType: string;`；`:459` 初始值里的 `runMode: 'all'` 改为 `runTaskType: 'all'`。

`web/src/main.ts`：`:3426` 的 `state.runMode = 'all';` 改为 `state.runTaskType = 'all';`；`:3751` 的 `target.dataset.field === 'run-mode'` 与 `state.runMode = target.value` 改为 `'run-task-type'` 与 `state.runTaskType = target.value`。

- [ ] **Step 6: 改 `web/src/runs.ts`（下拉、列、筛选、搜索）**

顶部 import 改为 `import { allRunRows, backfilledRuns, runReportPath, taskTypeOf, TASK_TYPES } from './run-history';`

`filterPanel`（`:8-15`）整体替换为：

```ts
function filterPanel(state: AppState, types: Array<{ type: string; count: number }>, query: string, backfillCount: number): string {
  return `<section class="panel filter-panel"><div class="filter-search search-field">${icon('search', 16)}<input data-field="run-query" value="${escapeHtml(state.runQuery)}" placeholder="搜索问题、代码或运行 ID" aria-label="搜索运行记录" /></div>
    <label class="select-field"><span>任务类型</span><select data-field="run-task-type"><option value="all">全部类型</option>${types.map((t) => `<option value="${escapeHtml(t.type)}" ${state.runTaskType === t.type ? 'selected' : ''}>${escapeHtml(t.type)}（${t.count}）</option>`).join('')}</select></label>
    <label class="select-field"><span>执行状态</span><select data-field="run-status"><option value="all" ${state.runStatus === 'all' ? 'selected' : ''}>全部状态</option><option value="success" ${state.runStatus === 'success' ? 'selected' : ''}>仅成功</option><option value="failed" ${state.runStatus === 'failed' ? 'selected' : ''}>仅失败</option></select></label>
    <label class="watch-check backfill-toggle" title="隐藏按报告回填的「报告归档」条目，只看真实运行日志"><input type="checkbox" data-field="run-hide-backfill" ${state.runHideBackfill ? 'checked' : ''} /> 隐藏报告回填${backfillCount ? `（${backfillCount}）` : ''}</label>
    ${query || state.runTaskType !== 'all' || state.runStatus !== 'all' || state.runHideBackfill ? `<button class="text-button clear-filter" data-action="clear-run-filters">清除过滤</button>` : ''}
  </section>`;
}
```

`runRowsTable`（`:35-44`）两处替换：

```ts
      <td><span class="mode-tag" title="运行模式：${escapeHtml(run.mode || '—')}">${escapeHtml(taskTypeOf(run))}</span></td><td class="question-cell" title="${escapeHtml(run.question || '')}">${escapeHtml(truncate(run.question || '—', 52))}</td>
```
表头 `<th>模式</th>` 改为 `<th>任务类型</th>`。

`runsSection`（`:47-68`）里 `modes` 与筛选替换为：

```ts
  const typeCounts = new Map<string, number>();
  for (const run of allRuns) { const t = taskTypeOf(run); typeCounts.set(t, (typeCounts.get(t) || 0) + 1); }
  const types = TASK_TYPES.filter((t) => typeCounts.has(t)).map((t) => ({ type: t as string, count: typeCounts.get(t) || 0 }));
  const query = state.runQuery.trim().toLowerCase();
  const runs = allRuns.filter((run) => {
    const failed = run.ok === false || run.status === 'failed';
    if (state.runStatus === 'success' && failed) return false;
    if (state.runStatus === 'failed' && !failed) return false;
    if (state.runHideBackfill && run.backfilled === true) return false;
    if (state.runTaskType !== 'all' && taskTypeOf(run) !== state.runTaskType) return false;
    return !query || `${run.id} ${run.question || ''} ${run.mode || ''} ${taskTypeOf(run)} ${(run.codes || []).join(' ')}`.toLowerCase().includes(query);
  });
```
并把 `filterPanel(state, modes, query, backfilled.length)` 改为 `filterPanel(state, types, query, backfilled.length)`。

- [ ] **Step 7: 前端构建 + 全量测试**

Run: `npm --prefix web run build`（tsc --noEmit + vite + stamp）
Expected: 构建成功；`node --test` 全绿（`test/web-build-version.test.js` 需新 manifest）。

- [ ] **Step 8: 提交**

```bash
git add web/src test/runs-task-type.test.js packages/dsh-invest/web-dist
git commit -m "feat(runs): 运行记录按任务类型分类（下拉/列/搜索），新增 taskTypeOf 纯函数"
```

---

### Task B1: 西方技术指标 + digest 三块 + candle/osc/flow 出图

**Files:**
- Modify: `scripts/stockchart.js`（新增纯函数 `:98-213` 区、digest `:214-262`、类型解析 `:267-273`、payload `:338-377`、`module.exports:394`）
- Test: `test/indicators.test.js`（扩）

**Interfaces:**
- Produces（全部导出，供测试与 digest 使用）：
  - `rsi(close: number[], n = 14): (number|null)[]`
  - `kdj(high, low, close, n = 9, m1 = 3, m2 = 3): { k, d, j }`（每项 `(number|null)[]`）
  - `boll(close, n = 20, k = 2): { mid, upper, lower }`
  - `atr(high, low, close, n = 14): (number|null)[]`
  - `adx(high, low, close, n = 14): { adx, plusDi, minusDi }`
  - `obv(close, vol): number[]`
  - `measureMove(rows, w = 5): { ok: true, dir: 'up'|'down', a: {index,date,value,kind}, b: {...}, measure, target, formula } | { ok: false }`
  - CLI 类型：`price|macd|candle|osc|flow|both|all`（可逗号分隔；`both`=price+macd；`all`=candle+osc+flow+macd）
  - 新图 payload（写 `charts/<code>_<type>.json`）：`candle` / `osc` / `flow`，字段见 Step 5
  - digest 新增三块（文本格式见 Step 4），供提示词与测试断言
- Consumes: 现有 `ma/ema/macdOf/nineTurn/swings/divergences/buildLevels`、缓存与 `chart.py` 调用逻辑不变。

- [ ] **Step 1: 写失败测试（`test/indicators.test.js` 追加）**

```js
const { rsi, kdj, boll, atr, adx, obv, measureMove } = require('../scripts/stockchart.js')

test('rsi：Wilder 平滑；常量 50、单边上涨 100、前 n 根为 null', () => {
  assert.equal(rsi(new Array(30).fill(10), 14)[29], 50)
  const up = Array.from({ length: 20 }, (_, i) => 10 + i)
  assert.equal(rsi(up, 14)[13], null)
  assert.equal(rsi(up, 14)[14], 100)
  const alt = Array.from({ length: 40 }, (_, i) => 10 + (i % 2))
  assert.ok(Math.abs(rsi(alt, 14)[39] - 50) < 1, '涨跌各半应回到 50 附近')
})

test('kdj：种子 50，单边上涨首根 K/D/J 可手算', () => {
  const n = 9
  const high = Array.from({ length: 12 }, (_, i) => 10 + i)
  const low = high.map((v) => v - 1)
  const close = high.slice() // 收盘=最高价 → i=8 时 RSV=100
  const { k, d, j } = kdj(high, low, close, n)
  assert.equal(k[7], null)
  // i=8：RSV=100 → K=2/3*50+1/3*100=66.667，D=2/3*50+1/3*66.667=55.556，J=3K-2D=88.889
  assert.ok(Math.abs(k[8] - 66.667) < 0.01)
  assert.ok(Math.abs(d[8] - 55.556) < 0.01)
  assert.ok(Math.abs(j[8] - 88.889) < 0.01)
  const flat = kdj(new Array(12).fill(10), new Array(12).fill(10), new Array(12).fill(10), n)
  assert.ok(Math.abs(flat.k[11] - 50) < 1e-9, '高低点相等时 RSV 取 50')
})

test('boll：1..20 的中轨 10.5、上下轨按总体标准差', () => {
  const { mid, upper, lower } = boll(Array.from({ length: 20 }, (_, i) => i + 1), 20, 2)
  assert.equal(mid[19], 10.5)
  assert.ok(Math.abs(upper[19] - (10.5 + 2 * Math.sqrt(33.25))) < 1e-9)
  assert.ok(Math.abs(lower[19] - (10.5 - 2 * Math.sqrt(33.25))) < 1e-9)
  assert.equal(upper[18], null)
})

test('atr：Wilder；固定 2 元振幅收敛到 2', () => {
  const high = new Array(20).fill(11), low = new Array(20).fill(9), close = new Array(20).fill(10)
  const a = atr(high, low, close, 14)
  assert.equal(a[13], null)
  assert.ok(Math.abs(a[14] - 2) < 1e-9)
  assert.ok(Math.abs(a[19] - 2) < 1e-9)
})

test('adx：常量序列全 0；单边上行 +DI > -DI 且 ADX > 0', () => {
  const flat = adx(new Array(40).fill(10), new Array(40).fill(10), new Array(40).fill(10), 14)
  assert.equal(flat.adx[39], 0)
  assert.equal(flat.plusDi[39], 0)
  const high = Array.from({ length: 40 }, (_, i) => 10 + i), low = high.map((v) => v - 1), close = high.map((v) => v - 0.5)
  const up = adx(high, low, close, 14)
  assert.ok(up.plusDi[39] > up.minusDi[39])
  assert.ok(up.adx[39] > 0)
})

test('obv：按收盘方向累加成交量', () => {
  assert.deepEqual(obv([10, 11, 10, 12], [100, 200, 300, 400]), [0, 200, -100, 300])
  assert.deepEqual(obv([10, 10], [100, 200]), [0, 0])
})

test('measureMove：最近一组异向摆动点给出 AB=CD 等幅目标', () => {
  const rows = []
  for (let i = 0; i < 60; i++) {
    const v = i <= 20 ? 10 + i * 0.5 : i <= 40 ? 20 - (i - 20) * 0.5 : 10 + (i - 40) * 0.2
    rows.push({ trade_date: '2026' + String(1000 + i), high: v + 0.2, low: v - 0.2, close: v })
  }
  const mm = measureMove(rows, 5)
  assert.equal(mm.ok, true)
  assert.equal(mm.dir, 'up')
  assert.ok(Math.abs(mm.measure - Math.abs(mm.a.value - mm.b.value)) < 0.01)
  assert.ok(Math.abs(mm.target - (mm.b.value + mm.measure)) < 0.01)
  assert.match(mm.formula, /B \+ AB/)
  assert.equal(measureMove(new Array(10).fill(0).map(() => ({ trade_date: '20260101', high: 1, low: 1, close: 1 })), 5).ok, false)
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test test/indicators.test.js`
Expected: FAIL —— `rsi is not a function`。

- [ ] **Step 3: 实现七个纯函数（插在 `buildLevels` 之后、`// ---------- 摘要 ----------` 之前）**

```js
// ---------- 西方技术指标（确定性，参数固定） ----------
function rsi(close, n = 14) {
  const out = new Array(close.length).fill(null)
  if (close.length <= n) return out
  let gain = 0, loss = 0
  for (let i = 1; i <= n; i++) { const d = close[i] - close[i - 1]; if (d > 0) gain += d; else loss -= d }
  let avgGain = gain / n, avgLoss = loss / n
  const calc = () => (avgLoss === 0 ? (avgGain === 0 ? 50 : 100) : 100 - 100 / (1 + avgGain / avgLoss))
  out[n] = calc()
  for (let i = n + 1; i < close.length; i++) {
    const d = close[i] - close[i - 1]
    avgGain = (avgGain * (n - 1) + (d > 0 ? d : 0)) / n
    avgLoss = (avgLoss * (n - 1) + (d < 0 ? -d : 0)) / n
    out[i] = calc()
  }
  return out
}

function kdj(high, low, close, n = 9, m1 = 3, m2 = 3) {
  const k = [], d = [], j = []
  let pk = 50, pd = 50
  for (let i = 0; i < close.length; i++) {
    if (i < n - 1) { k.push(null); d.push(null); j.push(null); continue }
    let hh = -Infinity, ll = Infinity
    for (let x = i - n + 1; x <= i; x++) { if (high[x] > hh) hh = high[x]; if (low[x] < ll) ll = low[x] }
    const rsv = hh === ll ? 50 : (close[i] - ll) / (hh - ll) * 100
    pk = (m1 - 1) / m1 * pk + 1 / m1 * rsv
    pd = (m2 - 1) / m2 * pd + 1 / m2 * pk
    k.push(pk); d.push(pd); j.push(3 * pk - 2 * pd)
  }
  return { k, d, j }
}

function boll(close, n = 20, k = 2) {
  const mid = ma(close, n)
  const upper = [], lower = []
  for (let i = 0; i < close.length; i++) {
    if (mid[i] === null) { upper.push(null); lower.push(null); continue }
    let s = 0
    for (let x = i - n + 1; x <= i; x++) s += (close[x] - mid[i]) ** 2
    const sd = Math.sqrt(s / n)
    upper.push(mid[i] + k * sd); lower.push(mid[i] - k * sd)
  }
  return { mid, upper, lower }
}

function atr(high, low, close, n = 14) {
  const out = new Array(close.length).fill(null)
  if (close.length <= n) return out
  const tr = [null]
  for (let i = 1; i < close.length; i++) {
    tr.push(Math.max(high[i] - low[i], Math.abs(high[i] - close[i - 1]), Math.abs(low[i] - close[i - 1])))
  }
  let sum = 0
  for (let i = 1; i <= n; i++) sum += tr[i]
  let prev = sum / n
  out[n] = prev
  for (let i = n + 1; i < close.length; i++) { prev = (prev * (n - 1) + tr[i]) / n; out[i] = prev }
  return out
}

function adx(high, low, close, n = 14) {
  const len = close.length
  const adxArr = new Array(len).fill(null), plus = new Array(len).fill(null), minus = new Array(len).fill(null)
  if (len <= 2 * n) return { adx: adxArr, plusDi: plus, minusDi: minus }
  const tr = [0], pdm = [0], mdm = [0]
  for (let i = 1; i < len; i++) {
    const up = high[i] - high[i - 1], dn = low[i - 1] - low[i]
    tr.push(Math.max(high[i] - low[i], Math.abs(high[i] - close[i - 1]), Math.abs(low[i] - close[i - 1])))
    pdm.push(up > dn && up > 0 ? up : 0)
    mdm.push(dn > up && dn > 0 ? dn : 0)
  }
  let sTr = 0, sP = 0, sM = 0
  for (let i = 1; i <= n; i++) { sTr += tr[i]; sP += pdm[i]; sM += mdm[i] }
  const dx = new Array(len).fill(null)
  for (let i = n; i < len; i++) {
    if (i > n) { sTr = sTr - sTr / n + tr[i]; sP = sP - sP / n + pdm[i]; sM = sM - sM / n + mdm[i] }
    const p = sTr === 0 ? 0 : 100 * sP / sTr
    const m = sTr === 0 ? 0 : 100 * sM / sTr
    plus[i] = p; minus[i] = m
    dx[i] = (p + m) === 0 ? 0 : 100 * Math.abs(p - m) / (p + m)
  }
  let sum = 0
  for (let i = n; i < 2 * n; i++) sum += dx[i]
  let prev = sum / n
  adxArr[2 * n - 1] = prev
  for (let i = 2 * n; i < len; i++) { prev = (prev * (n - 1) + dx[i]) / n; adxArr[i] = prev }
  return { adx: adxArr, plusDi: plus, minusDi: minus }
}

function obv(close, vol) {
  const out = [0]
  for (let i = 1; i < close.length; i++) {
    const v = Number(vol[i]) || 0
    out.push(out[i - 1] + (close[i] > close[i - 1] ? v : close[i] < close[i - 1] ? -v : 0))
  }
  return out
}

// 量度（AB=CD 等幅）：取最近一组异向摆动点，A=前一个、B=后一个
function measureMove(rows, w = 5) {
  const hi = rows.map((r) => Number(r.high)), lo = rows.map((r) => Number(r.low))
  const pts = [
    ...swings(hi, w, 'high').map((i) => ({ i, kind: 'high', v: hi[i] })),
    ...swings(lo, w, 'low').map((i) => ({ i, kind: 'low', v: lo[i] })),
  ].sort((a, b) => a.i - b.i)
  for (let k = pts.length - 1; k > 0; k--) {
    const b = pts[k], a = pts[k - 1]
    if (a.kind === b.kind) continue
    const measure = Math.abs(a.v - b.v)
    const dir = b.kind === 'low' ? 'up' : 'down'
    return {
      ok: true, dir,
      a: { index: a.i, date: String(rows[a.i].trade_date), value: round(a.v, 2), kind: a.kind },
      b: { index: b.i, date: String(rows[b.i].trade_date), value: round(b.v, 2), kind: b.kind },
      measure: round(measure, 2),
      target: round(dir === 'up' ? b.v + measure : b.v - measure, 2),
      formula: dir === 'up' ? '目标 = B + AB（AB=|A−B|，下跌段等幅反弹）' : '目标 = B − AB（AB=|A−B|，上涨段等幅回撤）',
    }
  }
  return { ok: false }
}
```

`module.exports`（`:394`）改为：`{ ma, ema, macdOf, nineTurn, swings, divergences, buildLevels, guessSuffix, rsi, kdj, boll, atr, adx, obv, measureMove }`

- [ ] **Step 4: digest 追加三块（`buildDigest` 内 `return lines.join('\n')` 之前）**

在 `buildDigest` 的 ctx 里新增 `ind`（`{rsi, kdj, boll, atr, adx, obv}` 各自末值与序列）与 `mm`（measureMove 结果），并追加：

```js
  // 技术指标表
  const lastOf = (arr) => (Array.isArray(arr) && arr.length ? arr[arr.length - 1] : null)
  const r = lastOf(ind.rsi), K = lastOf(ind.kdj.k), D = lastOf(ind.kdj.d), J = lastOf(ind.kdj.j)
  const bu = lastOf(ind.boll.upper), bm = lastOf(ind.boll.mid), bl = lastOf(ind.boll.lower)
  const at = lastOf(ind.atr), ax = lastOf(ind.adx.adx), pdi = lastOf(ind.adx.plusDi), mdi = lastOf(ind.adx.minusDi)
  const obvNow = lastOf(ind.obv), obvPrev = ind.obv.length > 20 ? ind.obv[ind.obv.length - 21] : null
  const obvDelta = (obvNow !== null && obvPrev !== null) ? obvNow - obvPrev : null
  const priceUp20 = pct(20) !== null && pct(20) > 0
  const f2v = (v) => (v === null || v === undefined || !isFinite(v)) ? '—' : Number(v).toFixed(2)
  const rsiState = r === null ? '—' : r >= 70 ? '超买' : r <= 30 ? '超卖' : r >= 50 ? '中性偏强' : '中性偏弱'
  const kdjState = J === null ? '—' : J >= 100 ? '超买' : J <= 0 ? '超卖' : K > D ? '多头区' : '空头区'
  const bollPos = (bu !== null && bl !== null && bu !== bl) ? (last - bl) / (bu - bl) : null
  const bollState = bollPos === null ? '—' : bollPos >= 1 ? '突破上轨' : bollPos >= 0.8 ? '贴近上轨' : bollPos <= 0 ? '跌破下轨' : bollPos <= 0.2 ? '贴近下轨' : '轨道内'
  const atrPct = (at !== null && last) ? at / last * 100 : null
  const atrState = atrPct === null ? '—' : atrPct >= 5 ? '波动大' : atrPct >= 2.5 ? '波动中等' : '波动小'
  const adxState = ax === null ? '—' : ax >= 25 ? (pdi > mdi ? '上升趋势' : '下降趋势') : ax >= 20 ? '趋势转弱' : '震荡'
  const obvState = obvDelta === null ? '—' : obvDelta > 0 ? '资金进场' : obvDelta < 0 ? '资金离场' : '持平'
  const obvNote = obvDelta === null ? '—' : ((obvDelta > 0) !== priceUp20 && obvDelta !== 0) ? '与价格方向背离，需警惕' : '与价格同向'
  lines.push('')
  lines.push('【技术指标表（脚本计算，直接引用，勿重算）】')
  lines.push('| 指标 | 当前值 | 阈值/区间 | 状态 | 含义 |')
  lines.push('|---|---|---|---|---|')
  lines.push('| RSI14 | ' + f2v(r) + ' | 30/70 | ' + rsiState + ' | >70 超买、<30 超卖 |')
  lines.push('| KDJ(9,3,3) | K ' + f2v(K) + ' / D ' + f2v(D) + ' / J ' + f2v(J) + ' | 20/80 | ' + kdjState + ' | J>100 超买、J<0 超卖 |')
  lines.push('| BOLL(20,2) | 上 ' + f2v(bu) + ' / 中 ' + f2v(bm) + ' / 下 ' + f2v(bl) + ' | 上下轨之间 | ' + bollState + ' | 突破上轨=强势、跌破下轨=弱势 |')
  lines.push('| ATR14 | ' + f2v(at) + '（占现价 ' + (atrPct === null ? '—' : atrPct.toFixed(1) + '%') + '） | — | ' + atrState + ' | 止损参考幅度 |')
  lines.push('| ADX14 | ' + f2v(ax) + '（+DI ' + f2v(pdi) + ' / -DI ' + f2v(mdi) + '） | 25 | ' + adxState + ' | >25 有趋势、<20 震荡 |')
  lines.push('| OBV | 20日变化 ' + (obvDelta === null ? '—' : Math.round(obvDelta)) + ' | 方向 | ' + obvState + ' | ' + obvNote + ' |')
  // 量度
  lines.push('')
  lines.push('【量度（measure move，脚本计算）】')
  if (mm && mm.ok) {
    lines.push('方向：' + (mm.dir === 'up' ? '反弹' : '回撤') + '｜A=' + mm.a.date + (mm.a.kind === 'high' ? ' 高 ' : ' 低 ') + f2v(mm.a.value)
      + '｜B=' + mm.b.date + (mm.b.kind === 'high' ? ' 高 ' : ' 低 ') + f2v(mm.b.value)
      + '｜AB=' + f2v(mm.measure) + '｜目标=' + f2v(mm.target) + '｜公式：' + mm.formula)
  } else {
    lines.push('无有效量度结构')
  }
  // 支撑/阻力表（区间高低/均线/整数关口 + 斐波那契 38.2/50/61.8）
  const strength = (label) => /日高|日低/.test(label) ? '强' : /MA|斐波那契/.test(label) ? '中' : '弱'
  const rowsLv = levels.map((l) => ({ value: l.value, source: l.label }))
  if (mm && mm.ok) {
    const base = Math.min(mm.a.value, mm.b.value)
    for (const ratio of [0.382, 0.5, 0.618]) rowsLv.push({ value: round(base + mm.measure * ratio, 2), source: '斐波那契 ' + (ratio * 100).toFixed(1) + '%' })
  }
  rowsLv.sort((a, b) => b.value - a.value)
  lines.push('')
  lines.push('【支撑/阻力表（脚本计算）】')
  lines.push('| 价位 | 来源 | 强度 |')
  lines.push('|---|---|---|')
  for (const l of rowsLv) lines.push('| ' + f2v(l.value) + ' | ' + l.source + ' | ' + strength(l.source) + ' |')
```

- [ ] **Step 5: 类型解析、指标计算与三种新 payload**

`:267-273` 的类型解析替换为：

```js
  const ALL_TYPES = ['price', 'macd', 'candle', 'osc', 'flow']
  let types = String(args[1] || 'both').toLowerCase()
  if (types === 'both') types = 'price,macd'
  if (types === 'all') types = 'candle,osc,flow,macd'
  const want = types.split(',').map((s) => s.trim()).filter(Boolean)
  if (!want.length || want.some((t) => !ALL_TYPES.includes(t))) die('types 只能是 price / macd / candle / osc / flow / both / all（可逗号分隔）')
```
（`die` 的用法文案同步改成 `node stockchart.js <ts_code> [price|macd|candle|osc|flow|both|all] [days]`。）

在 `const levels = buildLevels(...)` 之后计算：

```js
  const high = rows.map((r) => Number(r.high)), low = rows.map((r) => Number(r.low)), vol = rows.map((r) => Number(r.vol) || 0)
  const ind = {
    rsi: rsi(close, 14), kdj: kdj(high, low, close, 9, 3, 3), boll: boll(close, 20, 2),
    atr: atr(high, low, close, 14), adx: adx(high, low, close, 14), obv: obv(close, vol),
  }
  const mm = measureMove(rows, 5)
```

`flow` 的取数（新增函数，放在 `main` 之前）：

```js
// 主力资金（东财口径，单位万元）：优先读 fetch_pack 落的 pack 缓存，其次单独取并缓存
async function loadMoneyflow(token, code, startYmd, endYmd) {
  const key = code.replace(/\./g, '_')
  try {
    const files = fs.readdirSync(CACHE_DIR).filter((f) => f.startsWith('pack_' + key + '_') && f.endsWith('.json')).sort().reverse()
    for (const f of files) {
      const j = JSON.parse(fs.readFileSync(path.join(CACHE_DIR, f), 'utf8'))
      if (Array.isArray(j.moneyflow_dc) && j.moneyflow_dc.length) return j.moneyflow_dc.slice().sort((a, b) => String(a.trade_date).localeCompare(String(b.trade_date)))
    }
  } catch (e) { /* 缓存不可用则继续取数 */ }
  const cacheFile = path.join(CACHE_DIR, 'moneyflow_' + key + '_' + endYmd + '.json')
  if (fs.existsSync(cacheFile)) {
    try { const c = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); if (Array.isArray(c.rows) && c.rows.length) return c.rows } catch (e) { /* 缓存损坏则重取 */ }
  }
  const rows = toRows(await tushare(token, 'moneyflow_dc', { ts_code: code, start_date: startYmd, end_date: endYmd }))
  if (!rows.length) return []
  rows.sort((a, b) => String(a.trade_date).localeCompare(String(b.trade_date)))
  try { fs.writeFileSync(cacheFile, JSON.stringify({ code, endYmd, rows })) } catch (e) { /* 缓存失败不影响 */ }
  return rows
}
```

`for (const type of want)` 循环里，把原来兜底的 `else {`（macd 分支）改成 `else if (type === 'macd') {`，再在其后追加三支（`price` 分支不动）：

```js
    } else if (type === 'candle') {
      payload = {
        type: 'candle', title: (name || code) + ' ' + code + ' 蜡烛图 ' + stamp, code, name,
        dates, open: r2(rows.map((r) => Number(r.open))), high: r2(high), low: r2(low), close: r2(close), vol: r2(vol),
        ma5: r2(ma5), ma10: r2(ma10), ma20: r2(ma20), ma60: r2(ma60),
        boll: { upper: r2(ind.boll.upper), mid: r2(ind.boll.mid), lower: r2(ind.boll.lower) },
        levels, nine: nine.entries, width: 1000, height: 620,
      }
    } else if (type === 'osc') {
      payload = {
        type: 'osc', title: (name || code) + ' ' + code + ' 振荡指标 ' + stamp, code, name, dates,
        rsi: r2(ind.rsi), k: r2(ind.kdj.k), d: r2(ind.kdj.d), j: r2(ind.kdj.j),
        adx: r2(ind.adx.adx), plusDi: r2(ind.adx.plusDi), minusDi: r2(ind.adx.minusDi),
        width: 1000, height: 720,
      }
    } else if (type === 'flow') {
      const mf = (await loadMoneyflow(token, code, startYmd, endYmd)).slice(-20)
      if (!mf.length) { warnings.push('flow 图跳过：未取到 moneyflow_dc 数据'); continue }
      const net = mf.map((r) => Number(r.net_amount) || 0)
      const cum = []; let acc = 0
      for (const v of net) { acc += v; cum.push(acc) }
      payload = {
        type: 'flow', title: (name || code) + ' ' + code + ' 主力资金（近20日，万元） ' + mf[0].trade_date + '-' + mf[mf.length - 1].trade_date,
        code, name, dates: mf.map((r) => String(r.trade_date)), net: r2(net), cum: r2(cum), unit: '万元',
        width: 1000, height: 520,
      }
    }
```

SVG 体积兜底（蜡烛图 145 根可能超 40 万字符）：渲染成功后若 `fs.statSync(sPath).size > 380000` 且 `type === 'candle'`，把 payload 的各序列截到末 90 根重写 JSON 并重渲染一次，仍超则 `warnings.push('candle 图超体积上限，已降采样至 90 根')`。

`buildDigest` 调用处补 `ind` 与 `mm`：`buildDigest({ code, name, rows, close, maVals, macd, nine, levels, divs, days, ind, mm })`，并把 `ind`/`mm` 加进 `buildDigest` 的解构。

- [ ] **Step 6: 跑测试**

Run: `node --test test/indicators.test.js`
Expected: PASS（原有 7 个 + 新增 7 个）。

- [ ] **Step 7: 真实数据冒烟（只写 charts/ 与 cache/，不动账本与结论）**

Run: `node scripts/stockchart.js 600519.SH all`
Expected: stdout `ok:true`，`charts` 含 candle/osc/flow/macd 四个 svg；digest 含「技术指标表」「量度」「支撑/阻力表」三块；`warnings` 为空或仅缓存提示。

- [ ] **Step 8: 提交**

```bash
git add scripts/stockchart.js test/indicators.test.js
git commit -m "feat(chart): 新增 RSI/KDJ/BOLL/ATR/ADX/OBV/量度 与 candle/osc/flow 图型，digest 补三块表"
```

---

### Task B2: chart.py 七种新图型

**Files:**
- Modify: `scripts/chart.py`（新增 `build_candle/build_osc/build_flow/build_pct/build_radar/build_bar/build_pie`，`main()` 分派，`:94` 标签宽度修正）
- Test: `test/chart-types.test.js`（新建）

**Interfaces:**
- Consumes: B1 写出的 `candle`/`osc`/`flow` payload；B3 写出的 `pct`/`radar`/`bar`/`pie` payload（schema 见下）。
- Produces: `python scripts/chart.py <data.json> <out.svg>` → stdout `{"ok":true,"path":...,"bytes":...,"type":...}`（不变）。

**输入 schema（字段名固定，B1/B3 必须按此写 JSON）**

```
candle: {type,title,code,name,dates[],open[],high[],low[],close[],vol[],ma5[],ma10[],ma20[],ma60[],
         boll:{upper[],mid[],lower[]},levels:[{value,label}],nine:[{index,dir,count}],width:1000,height:620}
osc   : {type,title,code,name,dates[],rsi[],k[],d[],j[],adx[],plusDi[],minusDi[],width:1000,height:720}
flow  : {type,title,code,name,dates[],net[],cum[],unit:"万元",width:1000,height:520}
pct   : {type,title,code,name,industry,sample,items:[{label,value,pct|null,note?}],width:1000,height:420}
radar : {type,title,code,name,industry,sample,axes:[{label,pct}],width:640,height:560}
bar   : {type,title,asof,groups:[{label,unit,values:[{name,value|null}]}],width:1000,height:560}
pie   : {type,title,unit,note,slices:[{label,value}],width:640,height:480}
```

**每种图必须出现的元素（测试按此断言）**

| 图型 | 必须出现 |
|---|---|
| candle | 每根蜡烛一个 `<rect>`（`close>=open` 用 `C["up"]` 红、否则 `C["down"]` 绿）+ 影线 `<line>`；MA5/10/20/60 四条 `<path>`；BOLL 上/下轨 `<path stroke-dasharray>`；`levels` 虚线 + 标签；九转数字；底部成交量副图 `<rect>` 柱；图例含 `MA20` |
| osc | 三个上下排列面板（RSI / KDJ / ADX·DI）；RSI 面板有 30 与 70 两条阈值线；KDJ 有 20/80；ADX 有 25；三条面板标题文字含 `RSI`、`KDJ`、`ADX` |
| flow | 上格每日净流入 `<rect>` 柱（正红负绿）+ 零轴线；下格累计 `<path>` 折线；单位文字含 `万元` |
| pct | 每项一行横向条（`pct` 为 null 时不画条、改写「未校验」）；刻度 25/50/75；标题区含行业与「样本 N 只」 |
| radar | `<polygon>` 数据面 + 5 条轴线 + 25/50/75/100 四圈；每个轴标签带百分位数值 |
| bar | 每个指标一组横向条（组内按 `max|value|` 归一，负值从零轴向左）；指标名 + 单位；每条带数值文字；`value` 为 null 写「—」 |
| pie | 环形（外圆 + 内圆挖空的 `<path>` 扇区）；图例列出每个 `label` 与占比；中心写合计 |

**其他要求**
- 中文标签宽度：把 `:94` 的 `len(label) * 8` 换成 `text_w(label)`（ASCII 记 8、CJK 记 13），并在所有图例/标签定位里使用。
- 配色沿用现有 `C`，红涨绿跌（`C["up"]`/`C["down"]`），字体沿用 `main()` 里的 `font-family`。
- 空数据（`dates`/`items`/`axes`/`slices`/`groups` 为空）→ **`raise ValueError("data.?? 不能为空")`**（`main()` 的 `except Exception` 会回 `{"ok":false,...}` JSON；`price`/`macd` 现有的 `SystemExit` 保持不变）。
- `osc` 的阈值线必须同时写出数字标签文本（`30`/`70`/`20`/`80`/`25`）；`pct` 副标题固定格式 `行业 {industry} ｜ 样本 {sample} 只`；`radar` 轴标签固定 `{label} {pct.toFixed(1)}`；`flow` 在图内写一次 `unit` 文字。

- [ ] **Step 1: 写失败测试**

```js
// test/chart-types.test.js
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const CHART_PY = path.join(here, '..', 'scripts', 'chart.py')
const py = spawnSync('python', ['-c', 'pass'])
const skip = py.error ? '本机无 python，跳过 SVG 渲染测试' : false

const dates = Array.from({ length: 30 }, (_, i) => '202611' + String(i + 1).padStart(2, '0'))
const series = (fn) => dates.map((_, i) => fn(i))

function render(payload) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chart-types-'))
  const j = path.join(dir, 'd.json'), s = path.join(dir, 'o.svg')
  fs.writeFileSync(j, JSON.stringify(payload))
  const r = spawnSync('python', [CHART_PY, j, s], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stdout + r.stderr)
  const svg = fs.readFileSync(s, 'utf8')
  fs.rmSync(dir, { recursive: true, force: true })
  return svg
}

const candle = {
  type: 'candle', title: '测试 600519.SH 蜡烛图', code: '600519.SH', name: '测试', dates,
  open: series((i) => 10 + i * 0.1), high: series((i) => 10.5 + i * 0.1), low: series((i) => 9.5 + i * 0.1),
  close: series((i) => 10.2 + i * 0.1), vol: series((i) => 1000 + i * 10),
  ma5: series((i) => 10 + i * 0.1), ma10: series((i) => 10 + i * 0.1), ma20: series((i) => 10 + i * 0.1), ma60: series((i) => 10 + i * 0.1),
  boll: { upper: series((i) => 11 + i * 0.1), mid: series((i) => 10 + i * 0.1), lower: series((i) => 9 + i * 0.1) },
  levels: [{ value: 11.2, label: '60日高' }], nine: [{ index: 5, dir: 'sell', count: 5 }],
  width: 1000, height: 620,
}

test('candle：蜡烛实体/影线/均线/BOLL/关键价位/成交量副图', { skip }, () => {
  const svg = render(candle)
  assert.ok((svg.match(/<rect /g) || []).length >= 30 + 30, '应含 30 根蜡烛实体 + 30 根成交量柱')
  assert.ok((svg.match(/<line /g) || []).length >= 30, '应含影线')
  assert.match(svg, /MA20/)
  assert.match(svg, /60日高/)
  assert.match(svg, /stroke-dasharray/)
})

test('osc：三联面板 + 阈值线', { skip }, () => {
  const svg = render({
    type: 'osc', title: '测试 振荡指标', code: '600519.SH', name: '测试', dates,
    rsi: series((i) => 40 + i), k: series((i) => 50 + i), d: series((i) => 45 + i), j: series((i) => 60 + i),
    adx: series((i) => 20 + i * 0.5), plusDi: series((i) => 30), minusDi: series((i) => 20),
    width: 1000, height: 720,
  })
  for (const t of ['RSI', 'KDJ', 'ADX', '70', '30', '80', '20', '25']) assert.ok(svg.includes(t), '缺 ' + t)
})

test('flow：净流入柱 + 累计折线 + 单位', { skip }, () => {
  const svg = render({
    type: 'flow', title: '测试 主力资金', code: '600519.SH', name: '测试', dates,
    net: series((i) => (i % 2 ? 500 : -300)), cum: series((i) => i * 100), unit: '万元', width: 1000, height: 520,
  })
  assert.ok((svg.match(/<rect /g) || []).length >= 30)
  assert.match(svg, /<path /)
  assert.match(svg, /万元/)
})

test('pct：分位横条 + 未校验项 + 样本数', { skip }, () => {
  const svg = render({
    type: 'pct', title: '测试 行业分位', code: '600519.SH', name: '测试', industry: '白酒', sample: 42,
    items: [
      { label: 'PE_TTM', value: '12.3', pct: 35.2, note: '越低越好' },
      { label: 'ROE', value: '18.1%', pct: 72.5 },
      { label: '净利同比', value: '—', pct: null },
    ],
    width: 1000, height: 420,
  })
  assert.match(svg, /PE_TTM/)
  assert.match(svg, /未校验/)
  assert.match(svg, /样本 42 只/)
  assert.match(svg, /25/)
})

test('radar：polygon + 轴标签百分位', { skip }, () => {
  const svg = render({
    type: 'radar', title: '测试 五维', code: '600519.SH', name: '测试', industry: '白酒', sample: 42,
    axes: [{ label: '成长', pct: 72.5 }, { label: '估值', pct: 40.1 }, { label: '盈利质量', pct: 55 }, { label: '现金流', pct: 60.2 }, { label: '偿债', pct: 80.4 }],
    width: 640, height: 560,
  })
  assert.match(svg, /<polygon/)
  assert.match(svg, /成长/)
  assert.match(svg, /72\.5/)
})

test('bar：分组横向条 + 负值 + 空值', { skip }, () => {
  const svg = render({
    type: 'bar', title: '测试 对比', asof: '20261203',
    groups: [
      { label: 'PE_TTM', unit: '倍', values: [{ name: '甲', value: 12.3 }, { name: '乙', value: -4.5 }, { name: '丙', value: null }] },
      { label: 'ROE', unit: '%', values: [{ name: '甲', value: 18.1 }, { name: '乙', value: 9.2 }, { name: '丙', value: 15 }] },
    ],
    width: 1000, height: 560,
  })
  assert.match(svg, /PE_TTM/)
  assert.match(svg, /甲/)
  assert.match(svg, /—/)
})

test('pie：环形扇区 + 图例占比', { skip }, () => {
  const svg = render({
    type: 'pie', title: '测试 持仓权重', unit: '%', note: '',
    slices: [{ label: '中电鑫龙', value: 15.61 }, { label: '崇达技术', value: 20.4 }, { label: '现金', value: 8.2 }],
    width: 640, height: 480,
  })
  assert.ok((svg.match(/<path /g) || []).length >= 3)
  assert.match(svg, /中电鑫龙/)
  assert.match(svg, /现金/)
})

test('空数据报错而不是画空图', { skip }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chart-empty-'))
  const j = path.join(dir, 'd.json')
  fs.writeFileSync(j, JSON.stringify({ type: 'pie', title: 'x', slices: [] }))
  const r = spawnSync('python', [CHART_PY, j, path.join(dir, 'o.svg')], { encoding: 'utf8' })
  assert.match(r.stdout, /"ok":\s*false/)
  fs.rmSync(dir, { recursive: true, force: true })
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test test/chart-types.test.js`
Expected: FAIL —— `main()` 仍按 `type == "macd" ? build_macd : build_price` 分派，`pie` 会走 `build_price` 并因缺 `dates` 退出。

- [ ] **Step 3: 实现七个 builder + 分派**

在 `build_macd` 之后依次新增 `build_candle`、`build_osc`、`build_flow`、`build_pct`、`build_radar`、`build_bar`、`build_pie`，全部沿用 `build_price` 的结构（背景矩形 → 面板矩形 → 标题 → 图例 → 刻度 → 数据 → 轴标签）。要点：

```python
def text_w(s):
    """标签像素宽度：ASCII 8px、CJK 13px（现有 len()*8 会让长中文标签互相挤压）"""
    return sum(13 if ord(ch) > 0x2E7F else 8 for ch in str(s))

def build_candle(d, W, H):
    # 主面板占上 72%，成交量副图占下 22%；蜡烛宽度 = (px1-px0)/n*0.62
    # 实体：y 从 min(open,close) 到 max(open,close)，高度至少 1px；颜色 C["up"] if close>=open else C["down"]
    # 影线：x 居中，y 从 high 到 low，stroke 同色 width=1
    # 均线与 BOLL：path_of(xs, ys) 复用；BOLL 上下轨 stroke-dasharray="4 3"
    # levels / nine / 刻度 / 日期标签：与 build_price 同写法，y 轴按主面板换算
    # 成交量副图：柱高按 max(vol) 归一，颜色随当日涨跌

def build_osc(d, W, H):
    # 三格等高：RSI(0-100, 阈值 30/70)、KDJ(0-100 上下留白到 -20~120, 阈值 20/80)、ADX·DI(0-100, 阈值 25)
    # 每格：面板矩形 + 标题文字 + 阈值虚线 + 折线；ADX 格画 adx/plusDi/minusDi 三条

def build_flow(d, W, H):
    # 上格：每日净流入柱（正 C["up"]、负 C["down"]）+ 零轴线
    # 下格：累计折线（单条 path），y 轴按 cum 的 min/max

def build_pct(d, W, H):
    # 每项一行：左侧标签（text_w 定位）+ 轨道矩形（0-100 宽）+ 填充条（pct 宽）+ 右侧数值与分位
    # pct 为 None：不画填充条，在轨道上写「未校验」
    # 刻度：25/50/75 竖虚线 + 底部数字；标题下写「行业 X ｜ 样本 N 只」

def build_radar(d, W, H):
    # 圆心 (W/2, H/2+10)，半径 R=min(W,H)*0.32；轴角 = -90° + i*360/n
    # 四圈同心多边形（25/50/75/100）+ 轴线；数据面 <polygon points=...> 半透明填充
    # 轴标签：外侧 18px，文本 = label + ' ' + pct

def build_bar(d, W, H):
    # 每组一行块：组标题（label + 单位）；组内每只股票一条横向条
    # 组内 scale = max(abs(value))；零轴在条区 40% 处（负值向左）；value 为 None 写「—」

def build_pie(d, W, H):
    # 环形：外半径 R、内半径 R*0.58；每片 path = 外弧 + 内弧反向 + Z
    # 图例在右侧：色块 + label + 占比%（value/合计*100，保留 1 位）
    # 中心两行文字：合计 + unit
```

`main()` 分派替换为：

```python
        kind = d.get("type", "price")
        builders = {
            "price": build_price, "macd": build_macd, "candle": build_candle, "osc": build_osc,
            "flow": build_flow, "pct": build_pct, "radar": build_radar, "bar": build_bar, "pie": build_pie,
        }
        body = builders[kind](d, W, H) if kind in builders else build_price(d, W, H)
```

- [ ] **Step 4: 跑测试确认通过**

Run: `node --test test/chart-types.test.js`
Expected: PASS（8 个用例）。

- [ ] **Step 5: 提交**

```bash
git add scripts/chart.py test/chart-types.test.js
git commit -m "feat(chart): chart.py 新增 candle/osc/flow/pct/radar/bar/pie 七种图型"
```

---

### Task B3: viz.js（分位/雷达/资金结构/持仓权重/对比柱）+ 部署同步

**Files:**
- Create: `scripts/viz.js`
- Modify: `scripts/compare_pack.js:28,235-236`（`--max`）
- Modify: `tools/build.js:90`（`DEPLOY_SCRIPTS`）
- （`packages/dsh-invest/lib/index.js:456` 的 `RUNTIME_SCRIPTS` 由 Lead 在 Task D 追加，本任务**不改** index.js）
- Test: `test/viz-script.test.js`（新建）、`test/package-scripts.test.js:13,34`（七个脚本）

**Interfaces:**
- Produces: `node viz.js fundamentals <ts_code>` / `node viz.js portfolio` / `node viz.js compare <code> <code> [...] [--max=N]` → stdout 单行 JSON `{ok, charts:[{type,svg,json}], digest, warnings}`（与 `stockchart.js` 同形状）；写出 `charts/<code>_pct.svg`、`<code>_radar.svg`、`<code>_pie.svg`、`portfolio_weight.svg`、`compare_<asof>.svg` 及同名 `.json`。
- Consumes: `scripts/chart.py`（B2）、`.dsh-invest/cache/fundamentals/{basic,fina,db}_*.json`、`.dsh-invest/cache/pack/pack_<code>_*.json`、`.dsh-invest/持仓.json`、`scripts/compare_pack.js`。
- 关键约定：`CHART_PY = path.join(__dirname, 'chart.py')`（**不**沿用 `stockchart.js` 的 `BASE/scripts/chart.py`，否则测试用临时 BASE 时找不到渲染器）；`BASE = process.env.DSH_INVEST_BASE_DIR || path.resolve(__dirname, '..')`。

- [ ] **Step 1: 写失败测试**

```js
// test/viz-script.test.js
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const VIZ = path.join(here, '..', 'scripts', 'viz.js')
const py = spawnSync('python', ['-c', 'pass'])
const skip = py.error ? '本机无 python，跳过 viz 渲染测试' : false

function makeBase({ peers = 25, withDb = true, emptyLatestDb = false } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'viz-'))
  const fdir = path.join(base, '.dsh-invest', 'cache', 'fundamentals')
  fs.mkdirSync(fdir, { recursive: true })
  const codes = ['600519.SH']
  for (let i = 0; i < peers; i++) codes.push('0000' + String(i).padStart(2, '0') + '.SZ')
  fs.writeFileSync(path.join(fdir, 'basic_20261203.json'), JSON.stringify({
    rows: codes.map((c, i) => ({ ts_code: c, name: i === 0 ? '测试' : '同业' + i, industry: '白酒', market: '主板' })),
  }))
  fs.writeFileSync(path.join(fdir, 'fina_20260930.json'), JSON.stringify({
    rows: codes.map((c, i) => ({
      ts_code: c, ann_date: '20261010', end_date: '20260930',
      roe: 10 + i * 0.1, roe_yearly: 12 + i * 0.2, grossprofit_margin: 40 + i * 0.3, netprofit_margin: 20,
      netprofit_yoy: 5 + i, dt_netprofit_yoy: 4 + i, or_yoy: 3 + i, debt_to_assets: 60 - i * 0.5,
      current_ratio: 1.5, ocfps: 0.5 + i * 0.01, eps: 1, profit_dedt: 1, bps: 5,
    })),
  }))
  if (withDb) {
    const db = (d) => JSON.stringify({ rows: codes.map((c, i) => ({ ts_code: c, pe_ttm: 30 - i * 0.5, pb: 5 - i * 0.05, total_mv: 1000, dv_ttm: 2 })) })
    fs.writeFileSync(path.join(fdir, 'db_20261203.json'), db())
    if (emptyLatestDb) fs.writeFileSync(path.join(fdir, 'db_20261206.json'), JSON.stringify({ rows: [] }))
  }
  return base
}

function run(base, args) {
  const r = spawnSync('node', [VIZ, ...args], { encoding: 'utf8', env: { ...process.env, DSH_INVEST_BASE_DIR: base } })
  assert.equal(r.status, 0, r.stdout + r.stderr)
  return JSON.parse(String(r.stdout).trim().split('\n').filter(Boolean).pop())
}

test('fundamentals：正常快照 → pct + radar 出图，digest 含分位与样本数', { skip }, () => {
  const base = makeBase()
  const out = run(base, ['fundamentals', '600519.SH'])
  const types = out.charts.map((c) => c.type).sort()
  assert.deepEqual(types, ['pct', 'radar'])
  assert.match(out.digest, /行业分位/)
  assert.match(out.digest, /样本 26 只/)
  for (const c of out.charts) assert.ok(fs.existsSync(c.svg), '缺文件 ' + c.svg)
  fs.rmSync(base, { recursive: true, force: true })
})

test('fundamentals：同业 <20 → 不出图并标未校验', { skip }, () => {
  const base = makeBase({ peers: 10 })
  const out = run(base, ['fundamentals', '600519.SH'])
  assert.deepEqual(out.charts, [])
  assert.match(out.warnings.join('|'), /未校验/)
  assert.match(out.digest, /未校验/)
  fs.rmSync(base, { recursive: true, force: true })
})

test('fundamentals：最新 db 为空 rows → 回退到上一份非空快照', { skip }, () => {
  const base = makeBase({ emptyLatestDb: true })
  const out = run(base, ['fundamentals', '600519.SH'])
  assert.match(out.digest, /估值日 20261203/)
  fs.rmSync(base, { recursive: true, force: true })
})

test('fundamentals：快照全缺 → 不炸、无图、warnings 说明', { skip }, () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'viz-empty-'))
  const out = run(base, ['fundamentals', '600519.SH'])
  assert.equal(out.ok, false)
  assert.deepEqual(out.charts, [])
  assert.match(out.warnings.join('|'), /快照/)
  fs.rmSync(base, { recursive: true, force: true })
})

test('portfolio：持仓权重环形 + 现金', { skip }, () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'viz-pf-'))
  fs.mkdirSync(path.join(base, '.dsh-invest'), { recursive: true })
  fs.writeFileSync(path.join(base, '.dsh-invest', '持仓.json'), JSON.stringify({
    version: 1, positions: [
      { code: '002298.SZ', name: '中电鑫龙', weight_pct: 15.61, status: '持有' },
      { code: '002815.SZ', name: '崇达技术', weight_pct: 20.4, status: '持有' },
    ],
  }))
  const out = run(base, ['portfolio'])
  assert.deepEqual(out.charts.map((c) => c.type), ['pie'])
  assert.match(out.digest, /中电鑫龙/)
  assert.match(out.digest, /现金/)
  fs.rmSync(base, { recursive: true, force: true })
})

test('package-scripts：七个脚本在仓库与包内都在，build.js 清单覆盖', () => {
  const names = ['tushare_query.py', 'realtime_quote.py', 'holdings.py', 'chart.py', 'stockchart.js', 'fetch_pack.js', 'viz.js']
  for (const dir of ['scripts', path.join('packages', 'dsh-invest', 'scripts')]) {
    for (const n of names) assert.ok(fs.existsSync(path.join(here, '..', dir, n)), '缺 ' + dir + '/' + n)
  }
  const build = fs.readFileSync(path.join(here, '..', 'tools', 'build.js'), 'utf8')
  for (const n of names) assert.ok(build.includes("'" + n + "'"), 'build.js DEPLOY_SCRIPTS 缺 ' + n)
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test test/viz-script.test.js`
Expected: FAIL —— `scripts/viz.js` 不存在（`node` 退出码非 0）。

- [ ] **Step 3: 实现 `scripts/viz.js`**

骨架（照抄 `stockchart.js` 的输出形状与 `chart.py` 调用方式）：

```js
#!/usr/bin/env node
// -*- coding: utf-8 -*-
'use strict'
const fs = require('fs')
const path = require('path')
const { spawnSync } = require('child_process')

const BASE = process.env.DSH_INVEST_BASE_DIR || path.resolve(__dirname, '..')
const CHARTS_DIR = path.join(BASE, '.dsh-invest', 'charts')
const FUND_DIR = path.join(BASE, '.dsh-invest', 'cache', 'fundamentals')
const PACK_DIR = path.join(BASE, '.dsh-invest', 'cache', 'pack')
const HOLDINGS = path.join(BASE, '.dsh-invest', '持仓.json')
const CHART_PY = path.join(__dirname, 'chart.py')
const MIN_PEERS = 20   // 与 packages/dsh-invest/lib/fundamentals.js:13 同口径

const warnings = []
const die = (msg) => { warnings.push(String(msg)); console.log(JSON.stringify({ ok: false, error: String(msg).slice(0, 400), charts: [], digest: '', warnings })); process.exit(0) }
const num = (v) => { if (v === null || v === undefined || v === '') return null; const f = Number(v); return isFinite(f) ? f : null }
const round = (v, d = 2) => (v === null || !isFinite(v)) ? null : Math.round(v * 10 ** d) / 10 ** d

// 快照选取：basic/fina 取最新一份；db 取最新且 rows 非空的一份（实测 db_20261206.json 为 {"rows":[]}）
function pickSnapshot(prefix, requireRows) {
  let files = []
  try { files = fs.readdirSync(FUND_DIR).filter((f) => new RegExp('^' + prefix + '_\\d+\\.json$').test(f)).sort().reverse() } catch (e) { return null }
  for (const f of files) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(FUND_DIR, f), 'utf8'))
      if (Array.isArray(j.rows) && (!requireRows || j.rows.length)) return { file: f, date: (f.match(/_(\d+)\.json$/) || [])[1] || '', rows: j.rows }
    } catch (e) { /* 坏文件跳过 */ }
  }
  return null
}

// 分位：与 lib/fundamentals.js:96 percentileRank 同口径（低于自己的样本占比；higherIsBetter=false 时取 100-pct）
function percentileRank(values, value, higherIsBetter = true) {
  const mine = num(value)
  if (mine === null) return null
  const vals = (Array.isArray(values) ? values : []).map(num).filter((v) => v !== null)
  if (vals.length < MIN_PEERS) return null
  let below = 0
  for (const v of vals) if (v < mine) below += 1
  const pct = (below / vals.length) * 100
  return round(higherIsBetter ? pct : 100 - pct, 2)
}

const dedupeByCode = (rows) => {   // 同报告期多条按 ann_date 取最新
  const map = new Map()
  for (const r of rows) { const c = String(r.ts_code || '').toUpperCase(); if (!c) continue; const p = map.get(c); if (!p || String(r.ann_date || '0') > String(p.ann_date || '0')) map.set(c, r) }
  return map
}

function render(payload, name) {
  fs.mkdirSync(CHARTS_DIR, { recursive: true })
  const jPath = path.join(CHARTS_DIR, name + '.json'), sPath = path.join(CHARTS_DIR, name + '.svg')
  fs.writeFileSync(jPath, JSON.stringify(payload))
  const py = spawnSync('python', [CHART_PY, jPath, sPath], { encoding: 'utf8', timeout: 60000 })
  const out = String(py.stdout || '').trim()
  let ok = false, msg = ''
  try { const j = JSON.parse(out.split('\n').filter(Boolean).pop() || '{}'); ok = j.ok === true; msg = ok ? '' : String(j.error || '') } catch (e) { msg = 'chart.py 输出无法解析' }
  if (!ok) { warnings.push(name + ' 渲染失败: ' + msg.slice(0, 160)); return null }
  return { type: payload.type, svg: sPath.replace(/\\/g, '/'), json: jPath.replace(/\\/g, '/') }
}
```

`fundamentals(code)`：
1. `basic = pickSnapshot('basic')`、`fina = pickSnapshot('fina')`、`db = pickSnapshot('db', true)`；任一 basic/fina 缺失 → `die('缺少 cache/fundamentals 快照（basic/fina）')`。
2. 本股行业 `industry`；同业代码 = basic 中同 industry 的 ts_code。
3. `finaMap = dedupeByCode(fina.rows)`；`dbMap = db ? new Map(db.rows.map(r => [r.ts_code, r])) : new Map()`。
4. 指标定义（与 fundamentals.js 一致）：
   - `PE_TTM`（db.pe_ttm，反向）、`PB`（db.pb，反向）、`ROE`（fina.roe_yearly）、`净利同比`（fina.netprofit_yoy）、`营收同比`（fina.or_yoy）、`毛利率`（fina.grossprofit_margin）
   - 现金流轴 `经营现金流/EPS` = `ocfps/eps`（eps=0 或缺失 → null）
   - 偿债轴 `资产负债率`（fina.debt_to_assets，反向）
5. `peerCount = 同业代码数`；`< MIN_PEERS` → `warnings.push('同业样本 ' + n + ' 只（<' + MIN_PEERS + '），分位未校验')`，pct/radar 都不出图，digest 只写未校验说明。
6. 否则出 `pct`（6 项；db 缺失时 PE/PB 的 pct 为 null，图上写「未校验」）与 `radar`（5 轴：成长=净利同比、估值=PE_TTM 反向、盈利质量=ROE、现金流=经营现金流/EPS、偿债=资产负债率反向；非空轴 <3 → 跳过 radar + warning）。
7. `pie`（资金结构）：读 `PACK_DIR` 里最新 `pack_<code>_*.json` 的 `moneyflow_dc` 末行；四字段（`buy_elg_amount/buy_lg_amount/buy_md_amount/buy_sm_amount`）齐全 → 4 片（按绝对值占比，标签带符号净额，note 写「按绝对值占比，标签为净额（万元）」）；缺字段但有 `net_amount_rate` → 2 片（主力净流入占比 vs 其余）；都没有 → 跳过 + warning。
8. digest（模型直接引用）：
```
【基本面分位（脚本计算，直接引用，勿重算）】
600519.SH 贵州茅台 ｜ 行业 白酒 ｜ 同业样本 26 只 ｜ 财务期 20260930 ｜ 估值日 20261203
| 指标 | 本股 | 行业分位 | 样本 |
|---|---|---|---|
| PE_TTM | 30.00 | 3.85 | 26 |
...
【基本面五维（雷达轴，分位口径，不做加权打分）】
成长 3.85 ｜ 估值 3.85 ｜ 盈利质量 3.85 ｜ 现金流 3.85 ｜ 偿债 96.15
【资金结构（脚本计算）】
超大单 -1995.97 万 ｜ 大单 -3050.60 万 ｜ 中单 -143.47 万 ｜ 小单 5190.04 万
```

`portfolio()`：读 `持仓.json` 的 `positions`，取 `weight_pct > 0` 的作片；`现金 = 100 - 合计`（>0.5 才加片）；无持仓 → 无图 + warning「持仓为空」。digest：
```
【持仓权重（脚本计算）】
| 标的 | 权重 |
|---|---|
| 中电鑫龙 002298.SZ | 15.61% |
合计 36.01%，现金 63.99%
```

`compare(codes, max)`：`spawnSync('node', [path.join(__dirname, 'compare_pack.js'), ...codes, ...(max ? ['--max=' + max] : [])])` → 解析 stdout 末行 JSON → 6 组指标：`PE_TTM(倍, pe_ttm)`、`PB(倍, pb)`、`ROE(%, roe)`、`20日超额(%, excess20)`、`20日主力净流入(亿元, mf20_wan/10000)`、`距250日高回撤(%, drawdown_pct)`；`value` 为 null 保留 null。digest 为「标的 × 指标」markdown 表 + `asof` + `stale_codes` 提示。失败 → `die` 带出 `error`。

`main()`：按 `process.argv[2]` 分派；`--max=N` 只在 `compare` 生效（2..8，默认不传）。

- [ ] **Step 4: `compare_pack.js` 支持 `--max`**

`:28` `const MAX_STOCKS = 3` 改为 `const MAX_STOCKS = 3`（保留默认）+ 在 `main()` 里：

```js
  const maxArg = argv.find((a) => a.startsWith('--max='))
  const maxStocks = maxArg ? Math.max(2, Math.min(8, Number(maxArg.slice(6)) || 3)) : MAX_STOCKS
  if (raw.length < 2) die('用法: node compare_pack.js <code> <code> [code...] [--max=N]（默认 2–3 只，--max 最多 8）')
  if (raw.length > maxStocks) die('最多对比 ' + maxStocks + ' 只，收到 ' + raw.length + ' 只')
```
（`raw` 已在 `:234` 过滤掉 `--` 开头的参数，`--max=8` 不会被当成代码。默认路径的报错文案「最多对比 3 只」保持不变。）

- [ ] **Step 5: 部署三处同步**

- `tools/build.js:90`：`DEPLOY_SCRIPTS` 数组追加 `'viz.js'`。
- `test/package-scripts.test.js:13`：`NAMES` 追加 `'viz.js'`；`:34` 用例标题「六个」改「七个」。

- [ ] **Step 6: 构建 + 跑测试**

Run: `node tools/build.js`（把 `viz.js` 同步到包内与 `BASE_DIR/scripts`）→ `node --test test/viz-script.test.js test/package-scripts.test.js test/chart-types.test.js`
Expected: PASS。

- [ ] **Step 7: 真实数据冒烟**

Run: `node scripts/viz.js fundamentals 600519.SH` 与 `node scripts/viz.js portfolio`
Expected: `ok:true`；前者 charts 含 pct/radar（pie 视 pack 缓存而定）；后者出 `portfolio_weight.svg`；digest 含「行业分位」「样本 N 只」。

- [ ] **Step 8: 提交**

```bash
git add scripts/viz.js scripts/compare_pack.js tools/build.js packages/dsh-invest/lib/index.js test/viz-script.test.js test/package-scripts.test.js packages/dsh-invest/scripts
git commit -m "feat(viz): 新增 viz.js（分位/五维/资金结构/持仓权重/对比柱）并同步三处脚本清单"
```

---

### Task C1: 提示词（深度 15 节 + 图表契约 + 总结内联图）

**Files:**
- Modify: `src/prompts.js:15`（图表契约）、`:260-273`（P_DEEP 流程与输出格式）、`:381-382`（P_SUMMARY 图表规则）

**Interfaces:**
- Produces: `DATA_BASE`、`P_DEEP`、`P_SUMMARY` 新文本（下游 C2 的附录拼接依赖 `### 1`–`### 8` 标题约定）。
- 预算实测：改后 `P_DEEP` 7957（≤8000）、`P_SWING` 7922、`P_SELECT` 7694、`P_NEWS` 7207 —— **不要**再加字。

- [ ] **Step 1: 写失败测试（`test/prompt-budget.test.js` 追加）**

```js
test('深度分析师输出 15 节结构，且图表契约写明内联与图型', () => {
  const deep = prompts.P_DEEP
  for (const mark of ['### 1 蜡烛图形态', '8 measure move', '15 九转/MACD 背离', '每只 ≤5000 字', '合计 ≤20000 字']) {
    assert.ok(deep.includes(mark), 'P_DEEP 缺：' + mark)
  }
  assert.ok(!deep.includes('### 1.蜡烛图 ### 2.六维诊断'), '旧的十标题挤一行应已删除')
  const chartLine = prompts.DATA_BASE.split('\n').find((l) => l.includes('图表（强制')) || ''
  for (const mark of ['candle', 'osc', 'flow', 'viz.js', '≤12 张', 'E:/']) {
    assert.ok(chartLine.includes(mark), '图表契约缺：' + mark)
  }
  assert.ok(!/stockchart\.js" <ts_code> both/.test(chartLine), '旧的 both 唯一用法应已替换')
})

test('总结提示词要求图表内联一次，不再要求删除图表清单', () => {
  const s = prompts.P_SUMMARY
  assert.ok(s.includes('内联一次'), 'P_SUMMARY 应要求每张图内联一次')
  assert.ok(!s.includes('图表路径清单'), 'P_SUMMARY 不应再要求删除图表路径清单')
  assert.ok(s.includes('1200 字'), '总结字数上限不变')
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test test/prompt-budget.test.js`
Expected: FAIL（新断言不满足）。

- [ ] **Step 3: 替换 `DATA_BASE` 第 15 行（整行替换，字符串用单引号包裹、内部双引号转义）**

```
- 图表（强制，一条命令出图）：**严禁手写图表 JSON 或在命令行内联 SVG/长脚本**（会被截断）。用 pwsh 执行 node "{{BASE_DIR}}/scripts/stockchart.js" <ts_code> <candle|osc|flow|price|macd|both|all>（all=candle+osc+flow+macd）或 node "{{BASE_DIR}}/scripts/viz.js" <fundamentals <ts_code>|portfolio|compare <代码...>>。脚本一次完成取数与指标计算并产出 SVG，返回 {ok, charts:[{type,svg}], digest}；**digest 数字直接引用，禁止重算、禁止为画图重复取数**。【上限】单标的 1 次（多标的各 1 次），全报告 ≤12 张；已有【上游图表】清单时同类图直接引用其绝对路径，禁止重复生成。【绝对路径】正文提及图表必须写以 E:/ 开头的完整绝对路径
```

- [ ] **Step 4: 替换 `P_DEEP` 的 `# 分析流程` 到 `末尾附：仅供参考，不构成投资建议。`（`:260-273`）**

```
  '# 分析流程（每只独立输出）',
  '- 指标值/阈值/状态/量度/支撑阻力/分位只从 digest 引用，缺项写「未校验」',
  '# 输出格式（每只一节）',
  '## 0. 开仓强制Checklist',
  '## 深度分析：{名称}({代码})',
  '### 1 蜡烛图形态（射击之星/黄昏之星/看跌吞没/天量滞涨=预警）｜2 均线体系（MA5/10/20/60 值·排列·乖离）｜3 量价结构（量能·换手·量比·OBV）｜4 西方技术指标（RSI/KDJ/BOLL/ATR/ADX·DI/OBV，照 digest 指标表）｜5 资金面（5/20日主力净流入·大单结构）｜6 板块地位（板块涨跌·超额）｜7 支撑与阻力（照 digest 表）｜8 measure move 量度（起点/幅度/目标/公式；无结构写「无有效量度结构」）｜9 财务估值（照 viz.js 分位）｜10 目标价 L1-L4（通道/量度/突破/周线，标概率与触发条件）｜11 止损（判下跌性质：破位止损/缩量洗盘/系统性冲击；-3%预警 -5%执行 -8%强制）｜12 策略匹配｜13 评分与多空理由（S/A/B/C/D+各3条）｜14 风险提示｜15 九转/MACD 背离（只报状态）',
  '- 每节单独一行「### N 标题」（N=1..15）；1-8 每节必须配一张图（用 ![](E:/ 绝对路径) 内联一次）或一张表；多候选逐一输出不混排',
  '- 字数：每只 ≤5000 字，合计 ≤20000 字',
  '末尾附：仅供参考，不构成投资建议。',
```
（原 `:261-268` 的流程 1-7 与 `:270-272` 的十标题行整段删除；止损 -3/-5/-8 与 L1-L4、S/A/B/C/D 口径全部保留在 11/10/13 节里。）

- [ ] **Step 5: 改 `P_SUMMARY`（`:381-382`）**

`:382` 改为：
```
  '- 严禁重复展示：同一结论、同一数字、同一张表全文只出现一次；各阶段都写过的数据锚定、交易日说明、接口报错、免责声明、角色自述一律删除。',
```
并在其后新增一行：
```
  '- 图表：把输入里出现过的 E:/ 开头 .svg 绝对路径在对应小节用 ![](完整绝对路径) 内联一次，每张只内联一次，不得改路径、不得重复；没有图表就完全不写图表。',
```
（`:381` 的 1200 字、`:383-388` 全部不动。）

- [ ] **Step 6: 跑预算与提示词测试**

Run: `node --test test/prompt-budget.test.js`
Expected: PASS，且 `node -e "const p=require('./src/prompts.js');for(const k of ['P_SELECT','P_NEWS','P_DEEP','P_FINAL','P_SWING'])console.log(k,p[k].length)"` 输出 `P_DEEP 7957`（±5 以内）。

- [ ] **Step 7: 提交**

```bash
git add src/prompts.js test/prompt-budget.test.js
git commit -m "feat(prompt): 深度分析师改 15 节全写 + 图表契约扩图型与内联规则，总结改为内联图表"
```

---

### Task C2: 服务端（技术详版附录 + 上限调整 + 图表排序 + 日志预埋）

**Files:**
- Modify: `src/lib/pure.js`（新增 `buildTechAppendix`、`sortChartPaths` 并导出）
- Modify: `packages/dsh-invest/lib/index.js`：`:10` import、`:358` `MAX_CHARTS`、`:456`（B3 已改，勿动）、`:5749` SVG 上限、`:7833` 阶段文本上限、`:7614/7644` 图表排序、`:7948-7949` 深度分档、`:8125-8144` 报告组装、`:8246-8261` runLogLine
- Test: `test/report-assembly.test.js`（新建）、`test/run-log.test.js`（扩 2 个用例）

**Interfaces:**
- Produces（`src/lib/pure.js` 导出，`node tools/build.js` 生成到 `packages/dsh-invest/lib/pure.js`）：
  - `buildTechAppendix(outputs, summaryText): string`
  - `sortChartPaths(paths): string[]`
- Consumes: `outputs[].code === '深度'`、`outputs[].text`、`summaryText`（C1 的 `### 1`–`### 8` 标题约定）。

- [ ] **Step 1: 写失败测试**

```js
// test/report-assembly.test.js
const test = require('node:test')
const assert = require('node:assert/strict')
const { buildTechAppendix, sortChartPaths } = require('../src/lib/pure.js')

const deepText = [
  '## 深度分析：测试(600519.SH)',
  '### 1 蜡烛图形态',
  '| 形态 | 日期 |',
  '|---|---|',
  '| 看跌吞没 | 20261201 |',
  '![蜡烛](E:/x/.dsh-invest/charts/600519_SH_candle.svg)',
  '### 2 均线体系',
  'MA20 上方运行。',
  '### 8 measure move 量度',
  '目标 12.34。',
  '### 9 财务估值',
  'PE 12.3。',
].join('\n')

test('只取深度阶段 ### 1–### 8，原样保留表格与价位', () => {
  const out = buildTechAppendix([{ code: '深度', ok: true, text: deepText }], '')
  assert.match(out, /## 技术面详版/)
  assert.match(out, /### 1 蜡烛图形态/)
  assert.match(out, /\| 看跌吞没 \| 20261201 \|/)
  assert.match(out, /### 8 measure move 量度/)
  assert.ok(!out.includes('### 9 财务估值'), '9 之后不属技术详版')
  assert.ok(!out.includes('## 深度分析：测试'), '不重复阶段标题')
})

test('无深度阶段 / 深度阶段失败 → 空串', () => {
  assert.equal(buildTechAppendix([{ code: '选股', ok: true, text: '### 1 蜡烛图形态' }], ''), '')
  assert.equal(buildTechAppendix([{ code: '深度', ok: false, text: deepText }], ''), '')
  assert.equal(buildTechAppendix([], ''), '')
})

test('主报告已内联的图在附录里不重复', () => {
  const summary = '结论先行。\n![](E:/x/.dsh-invest/charts/600519_SH_candle.svg)\n'
  const out = buildTechAppendix([{ code: '深度', ok: true, text: deepText }], summary)
  assert.ok(!out.includes('600519_SH_candle.svg'), '已内联的图不应再出现')
  assert.match(out, /### 1 蜡烛图形态/, '小节本身仍保留')
})

test('单只超 5000 字截断并标注', () => {
  const long = '### 1 蜡烛图形态\n' + 'x'.repeat(6000) + '\n### 2 均线体系\n短。'
  const out = buildTechAppendix([{ code: '深度', ok: true, text: long }], '')
  assert.ok(out.length < 6000)
  assert.match(out, /技术详版已截断/)
  assert.ok(!out.includes('### 2 均线体系'), '超限后不再追加后续小节')
})

test('多只合计超 20000 字截断并标注', () => {
  const one = (tag) => ['### 1 蜡烛图形态', tag + 'x'.repeat(4500), '### 2 均线体系', 'y'.repeat(4500)].join('\n')
  const out = buildTechAppendix([
    { code: '深度', ok: true, text: one('A') },
    { code: '深度', ok: true, text: one('B') },
    { code: '深度', ok: true, text: one('C') },
  ], '')
  assert.ok(out.length <= 20100)
  assert.match(out, /技术详版已截断/)
})

test('sortChartPaths：技术面 → 基本面 → 组合，未知类型排最后', () => {
  const sorted = sortChartPaths([
    'E:/c/600519_SH_pie.svg', 'E:/c/600519_SH_radar.svg', 'E:/c/600519_SH_candle.svg',
    'E:/c/600519_SH_pct.svg', 'E:/c/600519_SH_osc.svg', 'E:/c/600519_SH_flow.svg',
    'E:/c/600519_SH_macd.svg', 'E:/c/600519_SH_price.svg', 'E:/c/compare_20261203.svg', 'E:/c/other.svg',
  ])
  assert.deepEqual(sorted.map((p) => p.split('/').pop()), [
    '600519_SH_candle.svg', '600519_SH_osc.svg', '600519_SH_flow.svg', '600519_SH_macd.svg', '600519_SH_price.svg',
    '600519_SH_pct.svg', '600519_SH_radar.svg', '600519_SH_pie.svg', 'compare_20261203.svg', 'other.svg',
  ])
})
```

`test/run-log.test.js` 追加两个用例（沿用文件内既有 harness）：

```js
test('运行日志：直接调用（无模板任务）时预埋字段为 null', async () => {
  resetState()
  await run({ mode: '个股', question: '预埋字段检查', roles: ['深度'] })
  const rec = JSON.parse(fs.readFileSync(runsLog, 'utf8').split('\n').filter(Boolean)[0])
  assert.equal(rec.templateId, null)
  assert.equal(rec.templateName, null)
  assert.equal(rec.roles, null)
})

test('运行日志：模板任务带上 templateId / templateName / roles', async () => {
  resetState()
  const created = await call('POST', '/dsh-invest/api/run', { templateId: 'stock-quick', code: '600519' })
  assert.equal(created.status, 202, JSON.stringify(created.json))
  const jobId = created.json.jobId
  // 不等排队执行（桩环境未必能跑完 job）：用同一个 callId 直接跑一次工具，jobStore 里已有模板信息
  await run({ mode: '个股', question: '模板预埋检查', roles: ['深度', '总判断'] }, jobId)
  const rec = fs.readFileSync(runsLog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((r) => r.callId === jobId)
  assert.ok(rec, '应以 callId=' + jobId + ' 写入运行日志')
  assert.equal(rec.templateId, 'stock-quick')
  assert.equal(rec.templateName, '个股快诊')
  assert.deepEqual(rec.roles, ['深度', '总判断'])
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test test/report-assembly.test.js`
Expected: FAIL —— `buildTechAppendix is not a function`。

- [ ] **Step 3: 在 `src/lib/pure.js` 实现并导出两个纯函数**

```js
/** 图表展示顺序：技术面 → 基本面 → 组合；未知文件名排最后 */
const CHART_ORDER = ['candle', 'osc', 'flow', 'macd', 'price', 'pct', 'radar', 'bar', 'pie']
function chartRank(p) {
  const m = String(p).match(/_([a-z]+)(?:_\d+)?\.svg$/i)
  const i = m ? CHART_ORDER.indexOf(m[1].toLowerCase()) : -1
  return i < 0 ? CHART_ORDER.length : i
}
function sortChartPaths(paths) {
  return (Array.isArray(paths) ? paths.slice() : []).sort((a, b) => chartRank(a) - chartRank(b) || String(a).localeCompare(String(b)))
}

const TECH_SECTION_RE = /^###\s*([1-8])(?![0-9])/
/** 把深度阶段文本切成 { title, body }：标题行匹配 ### 1–### 8，遇到下一个 1-3 级标题结束 */
function splitTechSections(text) {
  const lines = String(text || '').split('\n')
  const out = []
  let cur = null
  for (const line of lines) {
    if (TECH_SECTION_RE.test(line)) { cur = { title: line, body: [] }; out.push(cur); continue }
    if (/^#{1,3}\s/.test(line)) { cur = null; continue }
    if (cur) cur.body.push(line)
  }
  return out.map((s) => ({ title: s.title, body: s.body.join('\n').trim() }))
}

const SVG_PATH_RE = /E:[\\/][^\s"'<>)]+?\.svg/gi
/** 去掉已在主报告内联过的图引用（含整行只有图的情况） */
function stripInlinedCharts(body, inlined) {
  const kept = []
  for (const line of String(body).split('\n')) {
    const hit = (line.match(SVG_PATH_RE) || []).some((p) => inlined.has(p.replace(/\\/g, '/')))
    if (!hit) { kept.push(line); continue }
    const rest = line.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(SVG_PATH_RE, '').trim()
    if (rest) kept.push(rest)
  }
  return kept.join('\n').trim()
}

/**
 * 技术面详版附录：只取深度阶段（code === '深度'）输出的 ### 1–### 8，原样拼接、不经二次总结。
 * 单只 ≤5000 字、合计 ≤20000 字，超限按小节顺序截断并标注。
 */
function buildTechAppendix(outputs, summaryText) {
  const deep = (Array.isArray(outputs) ? outputs : []).filter((o) => o && o.code === '深度' && o.ok !== false && typeof o.text === 'string' && o.text)
  if (!deep.length) return ''
  const inlined = new Set()
  for (const m of String(summaryText || '').match(SVG_PATH_RE) || []) inlined.add(m.replace(/\\/g, '/'))
  const blocks = []
  let total = 0
  let truncated = false
  for (const o of deep) {
    let used = 0
    const picked = []
    for (const s of splitTechSections(o.text)) {
      const body = stripInlinedCharts(s.body, inlined)
      const chunk = s.title + '\n' + body
      if (used + chunk.length > 5000) { truncated = true; break }
      used += chunk.length
      picked.push(chunk)
    }
    if (!picked.length) continue
    const block = picked.join('\n\n')
    if (total + block.length > 20000) { truncated = true; break }
    total += block.length
    blocks.push(block)
  }
  if (!blocks.length && !truncated) return ''
  return ['## 技术面详版（深度分析师原文小节 1-8，未做二次总结）', '', blocks.join('\n\n---\n\n'), truncated ? '\n（技术详版已截断）' : ''].join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n'
}
```
并在 `module.exports` 里加上 `buildTechAppendix, sortChartPaths`（与现有导出并列）。

- [ ] **Step 4: 服务端接线（`packages/dsh-invest/lib/index.js`）**

1. `:10` 的 import 列表追加 `buildTechAppendix, sortChartPaths`。
2. `:358`：`const MAX_CHARTS = 6` → `const MAX_CHARTS = 12`。
3. `:5749`：`if (svg.length > 160000)` → `if (svg.length > 400000)`。
4. `:7833` 后加一行：`const DEEP_TEXT_MAX = 20000`；`:7948-7949` 改为：
```js
            const textMax = s.code === "深度" ? DEEP_TEXT_MAX : STAGE_TEXT_MAX
            const note = [rescued.note, full.length > textMax ? "正文过长，注入下游时截断至 " + textMax + " 字" : ""].filter(Boolean).join("；")
            return { stage: s.name, code: s.code, ok: true, elapsedMs: Date.now() - t0, route: routeLabel, text: full.slice(0, textMax), note, reasoning: String(both.reasoning).slice(0, 4000) }
```
5. `:7614` 与 `:7644` 的 `value.charts.slice(0, MAX_CHARTS)` 改为 `sortChartPaths(value.charts).slice(0, MAX_CHARTS)`（两处都要，render 与 presentationMeta 保持一致）。
6. 报告组装 `:8125-8144`：在 `if (summaryText) {...} else {...}` 之后、`if (allCharts.size) {...}` 之前插入附录与裁剪：
```js
          const appendix = summaryText ? buildTechAppendix(outputs, summaryText) : ""
          if (appendix) { lines.push(""); lines.push("---"); lines.push(""); lines.push(appendix) }
          const inlined = new Set()
          for (const t of [summaryText, appendix]) for (const m of String(t || "").match(/E:[\\/][^\s"'<>)]+?\.svg/gi) || []) inlined.add(m.replace(/\\/g, "/"))
          const ordered = sortChartPaths(Array.from(allCharts))
          const kept = ordered.slice(0, MAX_CHARTS)
          const dropped = ordered.length - kept.length
          const rest = kept.filter((c) => !inlined.has(String(c).replace(/\\/g, "/")))
          if (rest.length) {
            lines.push("")
            lines.push("## 图表（正文未内联）")
            for (const c of rest) lines.push("- " + c)
          }
          if (dropped > 0) lines.push("（另有 " + dropped + " 张图表未纳入本报告，见 .dsh-invest/charts/）")
```
并把原 `:8140-8144` 的 `if (allCharts.size) { ... "## 图表" ... }` 整段删除（已被上面替代）。
7. `runLogLine`（`:8246-8261`）：在 `question:` 之后加三行（`jobStore` 与 `callId` 同在闭包内）：
```js
            templateId: (callId && jobStore[callId]) ? jobStore[callId].templateId : null,
            templateName: (callId && jobStore[callId]) ? jobStore[callId].name : null,
            roles: (callId && jobStore[callId] && Array.isArray(jobStore[callId].roles)) ? jobStore[callId].roles : null,
```

- [ ] **Step 5: 构建 + 跑测试**

Run: `node tools/build.js` → `node --test test/report-assembly.test.js test/run-log.test.js test/pure.test.js test/pipeline-sequence.test.js`
Expected: PASS（含新增 6 + 2 个用例）。

- [ ] **Step 6: 提交**

```bash
git add src/lib/pure.js packages/dsh-invest/lib/index.js packages/dsh-invest/lib/pure.js test/report-assembly.test.js test/run-log.test.js
git commit -m "feat(report): 主报告加技术详版附录、图表排序与 12 张上限，深度文本上限 20000，运行日志预埋模板字段"
```

---

### Task C3: GUI 卡片 Markdown 渲染

**Files:**
- Modify: `src/client.js:11-34`（样式）、`:36-83`（`splitBlocks`/`StageBody` + 新组件）
- Test: `test/client-markdown.test.js`（新建；用 `vm` 执行 `src/client.js` 的工厂函数取 `splitBlocks`）

**Interfaces:**
- Produces: 卡片阶段正文渲染标题（`#`–`####` → `h3`–`h6`，避免卡片里出现超大标题）、加粗、行内代码、无序/有序列表、引用、代码块；表格逻辑不变；正文里的 `![](...)` 不渲染（卡片图表仍在顶部）。
- Consumes: `props.text`（阶段正文）、`props.reasoning`（保持纯文本）。

- [ ] **Step 1: 写失败测试**

```js
// test/client-markdown.test.js
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.join(here, '..', 'src', 'client.js')

// src/client.js 是「return {…}」形式的工厂体：用 vm 包一层函数取到内部纯函数
function loadSplitBlocks() {
  const body = fs.readFileSync(SRC, 'utf8')
  // src/client.js 是「return {…}」形式的工厂体：把顶层 return 改成赋值，才能在末尾把内部纯函数带出来
  const patched = body.replace(/^return \{/m, 'const __def = {') + '\n; return { def: __def, splitBlocks, inlineMd };'
  const factory = new vm.Script('(function(){ ' + patched + '\n})()', { filename: 'client.js' })
  const sandbox = { React: { createElement: (t, p, ...c) => ({ t, p, c }), Fragment: 'Fragment' }, console }
  vm.createContext(sandbox)
  return factory.runInContext(sandbox)
}

test('splitBlocks：标题/列表/引用/代码块/表格各自成块', () => {
  const { splitBlocks } = loadSplitBlocks()
  const blocks = splitBlocks([
    '## 深度分析：测试(600519.SH)',
    '### 1 蜡烛图形态',
    '- 射击之星',
    '- 黄昏之星',
    '1. 减仓',
    '2. 观察',
    '> 仅供参考',
    '```js',
    'const a = 1',
    '```',
    '| 指标 | 值 |',
    '|---|---|',
    '| RSI14 | 62.3 |',
    '正文 **加粗** 与 `代码`。',
  ].join('\n'))
  const kinds = blocks.map((b) => b.kind)
  assert.deepEqual(kinds, ['heading', 'heading', 'list', 'list', 'quote', 'code', 'table', 'text'])
  assert.equal(blocks[0].level, 2)
  assert.deepEqual(blocks[2].items, ['射击之星', '黄昏之星'])
  assert.equal(blocks[3].ordered, true)
  assert.equal(blocks[5].text, 'const a = 1')
  assert.deepEqual(blocks[6].rows[0], ['指标', '值'])
})

test('splitBlocks：表格与正文交替不串块；空文本返回空数组', () => {
  const { splitBlocks } = loadSplitBlocks()
  assert.deepEqual(splitBlocks(''), [])
  const blocks = splitBlocks('前\n| a | b |\n|---|---|\n| 1 | 2 |\n后')
  assert.deepEqual(blocks.map((b) => b.kind), ['text', 'table', 'text'])
})

test('inlineMd：加粗/行内代码成节点，内联图 token 被丢弃', () => {
  const { inlineMd } = loadSplitBlocks()
  const nodes = inlineMd('结论 **看多**，`RSI 62`，![图](E:/x/a.svg)')
  const flat = JSON.stringify(nodes)
  assert.match(flat, /看多/)
  assert.match(flat, /strong/)
  assert.match(flat, /code/)
  assert.ok(!flat.includes('a.svg'), '卡片正文不渲染内联图')
})
```

- [ ] **Step 2: 跑测试确认失败**

Run: `node --test test/client-markdown.test.js`
Expected: FAIL —— `splitBlocks` 未导出 / 只返回 `text`/`table` 两种块。

- [ ] **Step 3: 实现（`src/client.js`）**

先做结构调整：把 `isSepRow`、`splitBlocks`、`inlineMd` 三个纯函数**从 `apply(ctx)` 内部上移到工厂体顶层**（`return {` 之前），`apply` 内继续直接调用；`fmt`、`TableView`、`BlockView`、`StageBody`、`Card` 留在 `apply` 内（测试靠上移后的顶层函数 + vm 取用）。

样式数组（`:11-34`）追加：

```js
      '.invr-h3{font-size:15px;font-weight:700;margin:10px 0 4px;color:var(--dsh-alias-label-primary, inherit)}',
      '.invr-h4{font-size:14px;font-weight:600;margin:8px 0 3px;color:var(--dsh-alias-label-primary, inherit)}',
      '.invr-h5,.invr-h6{font-size:13px;font-weight:600;margin:6px 0 2px;color:var(--dsh-alias-label-secondary, rgba(128,128,128,.9))}',
      '.invr-list{margin:4px 0 4px 18px;padding:0}',
      '.invr-list li{margin:1px 0}',
      '.invr-quote{margin:6px 0;padding:4px 10px;border-left:3px solid var(--dsh-alias-border-l1, rgba(128,128,128,.4));color:var(--dsh-alias-label-secondary, rgba(128,128,128,.9))}',
      '.invr-code{margin:6px 0;padding:6px 10px;background:var(--dsh-alias-bg-hover, rgba(128,128,128,.12));border-radius:6px;font-family:ui-monospace,Consolas,monospace;font-size:12px;white-space:pre-wrap;overflow-x:auto}',
      '.invr-inline-code{background:var(--dsh-alias-bg-hover, rgba(128,128,128,.14));border-radius:4px;padding:0 4px;font-family:ui-monospace,Consolas,monospace;font-size:12px}',
      '.invr-strong{font-weight:700}',
```

`splitBlocks`（`:38-60`）替换为（表格识别逻辑逐字保留）：

```js
    function splitBlocks(text) {
      const lines = String(text).split('\n')
      const blocks = []
      let curText = []
      let curTable = []
      let curList = null
      let curQuote = []
      let inCode = false
      let codeLines = []
      const flushText = () => { if (curText.length) { blocks.push({ kind: 'text', text: curText.join('\n') }); curText = [] } }
      const flushTable = () => { if (curTable.length) { blocks.push({ kind: 'table', rows: curTable }); curTable = [] } }
      const flushList = () => { if (curList) { blocks.push(curList); curList = null } }
      const flushQuote = () => { if (curQuote.length) { blocks.push({ kind: 'quote', text: curQuote.join('\n') }); curQuote = [] } }
      const flushAll = () => { flushText(); flushTable(); flushList(); flushQuote() }
      for (const line of lines) {
        const t = line.trim()
        if (t.startsWith('```')) {
          flushAll()
          if (inCode) { blocks.push({ kind: 'code', text: codeLines.join('\n') }); codeLines = []; inCode = false }
          else inCode = true
          continue
        }
        if (inCode) { codeLines.push(line); continue }
        if (t.length > 2 && t.charAt(0) === '|' && t.charAt(t.length - 1) === '|') {
          const cells = t.slice(1, -1).split('|').map((c) => c.trim())
          if (isSepRow(cells)) continue
          flushText(); flushList(); flushQuote()
          curTable.push(cells)
          continue
        }
        const heading = t.match(/^(#{1,4})\s+(.+)$/)
        if (heading) { flushAll(); blocks.push({ kind: 'heading', level: heading[1].length, text: heading[2] }); continue }
        const ul = t.match(/^[-*+]\s+(.+)$/)
        const ol = t.match(/^\d+[.)]\s+(.+)$/)
        if (ul || ol) {
          flushText(); flushTable(); flushQuote()
          const ordered = Boolean(ol)
          if (!curList || curList.ordered !== ordered) { flushList(); curList = { kind: 'list', ordered, items: [] } }
          curList.items.push((ul || ol)[1])
          continue
        }
        if (t.startsWith('>')) { flushText(); flushTable(); flushList(); curQuote.push(t.replace(/^>\s?/, '')); continue }
        flushTable(); flushList(); flushQuote()
        curText.push(line)
      }
      if (inCode && codeLines.length) blocks.push({ kind: 'code', text: codeLines.join('\n') })
      flushAll()
      return blocks
    }
```

新增 `inlineMd` 与四个视图组件，`StageBody` 改为按块渲染：

```js
    // 行内标记：**加粗**、`代码`；内联图 ![](path) 在卡片里不渲染（图表统一在顶部）
    function inlineMd(text) {
      const out = []
      const re = /\*\*([^*]+)\*\*|`([^`]+)`|!\[[^\]]*\]\([^)]*\)/g
      let last = 0
      let m
      const pushText = (s) => { if (s) out.push(s) }
      while ((m = re.exec(String(text))) !== null) {
        pushText(String(text).slice(last, m.index))
        if (m[1] !== undefined) out.push(React.createElement('strong', { key: out.length, className: 'invr-strong' }, m[1]))
        else if (m[2] !== undefined) out.push(React.createElement('code', { key: out.length, className: 'invr-inline-code' }, m[2]))
        last = m.index + m[0].length
      }
      pushText(String(text).slice(last))
      return out
    }
    function BlockView(props) {
      const b = props.block
      if (b.kind === 'table') return React.createElement(TableView, { rows: b.rows })
      if (b.kind === 'heading') {
        const level = Math.min(6, b.level + 1)
        return React.createElement('div', { className: 'invr-h' + level }, inlineMd(b.text))
      }
      if (b.kind === 'list') {
        return React.createElement(b.ordered ? 'ol' : 'ul', { className: 'invr-list' },
          b.items.map((it, i) => React.createElement('li', { key: i }, inlineMd(it))))
      }
      if (b.kind === 'quote') return React.createElement('div', { className: 'invr-quote' }, inlineMd(b.text))
      if (b.kind === 'code') return React.createElement('pre', { className: 'invr-code' }, b.text)
      return React.createElement('div', { className: 'invr-text' }, inlineMd(b.text))
    }
```
`StageBody` 里的 `blocks` 映射改为 `React.createElement(BlockView, { key: i, block: b })`；`reasoning` 仍用 `invr-text` 纯文本。

- [ ] **Step 4: 跑测试 + 客户端 bundle 回归**

Run: `node --test test/client-markdown.test.js test/client-bundle.test.js`
Expected: PASS。

- [ ] **Step 5: 构建 + 提交**

```bash
node tools/build.js
git add src/client.js dist/invest-run.client.js test/client-markdown.test.js
git commit -m "feat(card): GUI 卡片阶段正文改 Markdown 渲染（标题/加粗/列表/引用/代码），表格不变"
```

---

### Task D: 集成验证与发版 0.89.0（Lead 执行）

**Files:**
- Modify: `packages/dsh-invest/package.json`、`package.json`、`package-lock.json`（两处）、`README.md`（两处）、`CHANGELOG.md`（新增首条）、`packages/dsh-invest/lib/whats-new.json`（生成）、`packages/dsh-invest/web-dist/*`（构建）

- [ ] **Step 0: 收口 B3 留下的 RUNTIME_SCRIPTS**

`packages/dsh-invest/lib/index.js:456` 的 `RUNTIME_SCRIPTS` 数组追加 `"viz.js"`；`test/package-scripts.test.js` 末尾追加：

```js
test('index.js RUNTIME_SCRIPTS 覆盖全部七个运行时脚本', () => {
  const idx = fs.readFileSync(path.join(pkgDir, 'lib', 'index.js'), 'utf8')
  for (const name of NAMES) assert.ok(idx.includes('"' + name + '"'), 'index.js RUNTIME_SCRIPTS 缺 ' + name)
})
```

- [ ] **Step 1: 全量构建与测试**

```bash
node tools/build.js
node --test
node tools/compat-check.mjs
npm --prefix web run build
```
Expected: 构建 ok；`node --test` 全绿（基线 813 + 新增用例）；compat-check 通过；web 构建成功且 `build-manifest.json` 版本已同步。

- [ ] **Step 2: 版本号同步到 0.89.0**

`packages/dsh-invest/package.json` → `"version": "0.89.0"`；根 `package.json` 同；`package-lock.json` 顶层 `version` 与 `packages[""].version` 同；`README.md` 顶部 `**当前版本：v0.89.0**` 与「版本与变更」段 `当前 **v0.89.0**`；`CHANGELOG.md` 首条：

```markdown
## v0.89.0（2026-12-06）

- 运行记录按任务类型分类：下拉与表格列由「运行模式」改为「任务类型」（8 个模板 + 四角色全流程/海选选股/消息扫描/个股深度/深度分析/组合总判断/波段 + 其他 + 报告归档），搜索串纳入类型名；`runs.jsonl` 预埋 `templateId/templateName/roles`（索引脚本透传后自动生效）。
- 图表体系扩容：新增 `candle`（真蜡烛 + 均线 + BOLL + 关键价位 + 成交量）、`osc`（RSI/KDJ/ADX 三联）、`flow`（主力资金柱 + 累计）、`pct`（行业内百分位横条）、`radar`（基本面五维，分位口径）、`bar`（多股同口径对比柱）、`pie`（持仓权重 / 资金结构）；新脚本 `viz.js` 产出分位/五维/资金结构/持仓权重/对比柱；全报告 ≤12 张、卡片 12 张、SVG 上限 40 万字符。
- 深度分析师全写：15 节结构（蜡烛图/均线/量价/西方指标/资金面/板块地位/支撑阻力/measure move/财务估值/目标价/止损/策略/评分/风险/九转背离），指标值与阈值全部来自脚本 digest，每个技术小节必须配图或配表；单只 ≤5000 字、合计 ≤20000 字。
- 报告呈现：主报告 = 结论先行的二次总结（图表在对应小节内联）+ 技术详版附录（深度阶段原文小节 1-8，代码拼接、不经总结）+ 正文未内联图表兜底清单；GUI 卡片阶段正文改 Markdown 渲染（标题/加粗/列表/引用/代码）。
- `stockchart.js` 新增并导出 `rsi/kdj/boll/atr/adx/obv/measureMove`，digest 增技术指标表、量度、支撑阻力表；`compare_pack.js` 支持 `--max=N`（≤8）。
```

- [ ] **Step 3: 生成更新说明并复跑守卫**

```bash
node tools/gen-whats-new.js
node --test test/version-sync.test.js test/web-build-version.test.js
```
Expected: PASS。

- [ ] **Step 4: 真实数据冒烟（只读账本，不写结论库）**

```bash
node scripts/stockchart.js 600519.SH all
node scripts/viz.js fundamentals 600519.SH
node scripts/viz.js portfolio
```
Expected: 三条命令 `ok:true`，`charts/` 下出现 `<code>_candle.svg`、`<code>_osc.svg`、`<code>_flow.svg`、`<code>_pct.svg`、`<code>_radar.svg`、`portfolio_weight.svg`；digest 含三块表与「行业分位」。

- [ ] **Step 5: 提交（不 push）**

```bash
git add -A
git commit -m "chore(release): v0.89.0 任务类型分类·图表扩容·深度全写"
```

- [ ] **Step 6: 验收与交接**

- 提醒用户：**重启 DSH** 后 `lib/` 改动才生效；然后在工作台「运行记录」确认下拉与列已是任务类型、在 GUI 里跑一次「个股体检」确认图表内联与技术详版附录（跑流水线会写结论库与标的档案，需用户同意后再跑）。
- 未 push：`git log origin/feat/trend-linkage..HEAD --oneline` 列出本轮提交。

## 自查（写计划时已核对）

- **规格覆盖**：§4.1 → A1（+ C2 的日志预埋）；§4.2 七种图型 + `viz.js` + 提示词契约 + 展示端上限 → B1/B2/B3/C1/C2；§4.3 → C1；§4.4 → C2/C3；§4.5 上限表 → C1/C2；§6 降级 → B1/B3（未校验/跳过）；§7 测试计划 → 各 Task 的测试文件。
- **与规格的三处偏差（均有实测依据）**：① 空 `stages` 不再强制落「其他」（253 条是探针/失败运行）；② 新增「深度分析（选股+深度）」类（`mode=深度分析` 9 条）；③ 资金结构环形图挂在 `viz.js fundamentals`（规格写在 `portfolio` 行，但数据是单股 pack 资金流）。
- **类型一致性**：`taskTypeOf(run: RunRow)`、`buildTechAppendix(outputs, summaryText)`、`sortChartPaths(paths)`、七个指标函数签名在测试与实现间逐字一致；`viz.js` 与 `stockchart.js` 输出形状一致（`{ok, charts:[{type,svg,json}], digest, warnings}`）。
- **无占位符**：所有代码步骤给出可粘贴实现；`chart.py` 七个 builder 给出逐元素绘制配方 + 断言（机械渲染代码由执行者按配方写，测试锁定元素与文本）。
