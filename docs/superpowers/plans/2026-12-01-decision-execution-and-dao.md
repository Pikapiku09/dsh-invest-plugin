# 决策执行层与悟道教练实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Each production change follows superpowers:test-driven-development: write the failing test, run it and capture RED, then write the minimum implementation and capture GREEN. Steps use checkbox (`- [ ]`) syntax for tracking. Fresh implementer and independent reviewer per task; the lead keeps the task ledger and integrates the shared linked workspace.

**Goal:** 按 `docs/superpowers/specs/2026-12-01-decision-execution-and-dao-design.md` 完成 P0→P3：让观察结论带有效期与触发条件、概览给出可解释行动、盘中触发重新校验、机会成本覆盖全部观察样本，悟道只留一个教练并支持多条最终稿逐条审批。

**Architecture:** 保留现有 Vite/React 页面、Node 路由和本地 JSON/JSONL 存储，不增加导航或依赖。服务端归一结论并持久化执行契约；`src/lib/pure.js` 或独立纯模块计算动作、止损复核与机会成本；前端负责展示和人工确认。所有成交、入库与止损延期仍需用户确认。

**Tech Stack:** Node.js ESM + node:test；TypeScript + Vite；现有 PowerShell/Python 取数与本地存储；无新依赖。

**Execution constraints:** 在当前 `main` 链接工作区串行集成；同一时刻只有一个前端 build；改 `src/` 后必须 `node tools/build.js`；改 `web/` 后必须 `npm --prefix web run build`；最终全量 `node --test` 与 `node tools/compat-check.mjs`。不自动下单、不修改账本、不自动入库、不放宽风险纪律、不 push。

---

## P0｜执行契约与数据底座

### Task 1：后端归一、提示词与持久化

**Files:**
- Modify: `src/lib/pure.js:215-246`（`parseConclusionBlocks` 后增加归一函数）
- Modify: `src/prompts.js:19`（结论结构化字段，压缩冗余保持预算）
- Modify: `packages/dsh-invest/lib/index.js:663-727,899-975`（持久化、档案同步与同步失败可观测）
- Test: `test/pure.test.js`、`test/prompt-budget.test.js`、`test/conclusion-*.test.js`、`test/watchlist-sync-guard.test.js`（按现有 suite 就近放）
- Generated: `packages/dsh-invest/lib/pure.js`、`packages/dsh-invest/lib/prompts.js`（只由 build 生成）

- [ ] **Step 1: 写失败测试**：`观察/观望/持有/减仓/离场/看多/买入/中性` 映射；无依据不造触发；非法日期、倒挂区间、非法 kind 被丢弃；同标的日检覆盖盘中；同步失败返回非零/可观测错误。运行指定 suite，确认因缺少归一字段/行为而 RED。
- [ ] **Step 2: 最小实现**：服务端归一 `stance/trigger/watch_until`；合法 trigger 保存为 `{kind:'zone'|'pullback_confirm',low,high,reference}`；持久化执行契约；同步异常不得静默伪装成功。
- [ ] **Step 3: 构建并验证**：`node tools/build.js`，重跑指定 suite 全 GREEN；独立 reviewer 查契约兼容、旧结论回放和提示词预算；修复后提交 Task 1。

### Task 2：前端类型与档案执行规则

**Files:**
- Modify: `web/src/types.ts:38-58,976-1025`
- Modify: `web/src/archive.ts`（观察事实卡、编辑表单）
- Modify: `web/src/page-updates.css`（确有新样式才加）
- Test: `test/web-build-version.test.js` + 新增前端纯函数测试（若逻辑进纯模块）

- [ ] **Step 1: 写失败断言**：类型/渲染夹具要求显示有效期、`回踩确认` 与参考条件；旧档案无 trigger 时显示「待补」，不伪造。构建确认 RED（类型缺失或断言失败）。
- [ ] **Step 2: 最小实现**：WatchRules 增加执行字段，观察档案展示与编辑；不做新导航。
- [ ] **Step 3: 构建验证**：前端 build，指定测试 GREEN；独立 reviewer 查 XSS 转义、空值、编辑白名单链路。

## P1｜今日行动与盘中重新校验

### Task 3：行动纯函数与 decisions 日志

**Files:**
- Create: `packages/dsh-invest/lib/decision.js`（手写服务端纯模块，与 dao.js 同归口；不纳入 src 构建）
- Modify: `packages/dsh-invest/lib/index.js`（只读行动 API/日志 append）
- Test: 新建 `test/decision-engine.test.js`、`test/decision-api.test.js`

- [ ] **Step 1: 写失败测试**：`evaluateAction(input)` 覆盖五态、缺买区、数据>15分钟、触发缺失、计划过期、现金/股数取整、触发重决策；无计划不伪造股数。运行确认 RED。
- [ ] **Step 2: 最小实现**：服务端推导 action/blockers/reasons/planQty/planAmount/reviewAt；首次试仓默认目标资金5%，实际数量再受现金、100股取整与风险上限约束；追加 `.dsh-invest/store/decisions.jsonl`（原子写、坏行容错、长度上限），只记计划/触发/人工决定，不写成交易。
- [ ] **Step 3: 构建/测试/review/commit**。

### Task 4：概览今日行动卡与人工确认

**Files:**
- Modify: `web/src/overview.ts`、`web/src/api.ts`、`web/src/types.ts`、`web/src/main.ts`、必要样式
- Test: 行动选择器/纯函数 suite + web build suite

- [ ] **Step 1: 写失败测试**：排序为禁止执行→可试仓→计划失效→等待触发；空态、无持仓现金、无触发均不报错；「已执行/放弃」必须调用确认接口而非直接改账。
- [ ] **Step 2: 最小实现**：在现有概览顶部插入行动区，保留原时间线折叠；卡片只显示条件、数量、止损、到期与理由；人工决定落 decisions 日志。
- [ ] **Step 3: 前端 build + 指定测试 + 独立 review + commit**。

### Task 5：盘中触发与日检重决策

**Files:**
- Modify: `packages/dsh-invest/lib/index.js`（live-watch tick 与 watch-daily 完成点）
- Modify: `web/src/main.ts:503-515,1080-1095`（手动刷新后重取行动）
- Test: `test/live-watch-api.test.js`、`test/watch-daily*.test.js`、行动 API suite

- [ ] **Step 1: 写失败测试**：进入买区只生成一次触发/重决策，confirmTicks 沿用；未触发不调用 LLM；任务失败保留可诊断错误；日检使用收盘数据并刷新行动。
- [ ] **Step 2: 最小实现**：服务端按快照事件重算行动；需要 LLM 复核才调用，快照硬闸门优先；前端任务完成后重新拉取行动。
- [ ] **Step 3: 验证、review、commit**。

## P2｜市场状态、止损复核与机会成本

### Task 6：市场状态只调节奏

**Files:**
- Modify: `packages/dsh-invest/lib/index.js`（读取最近20交易日指数）
- Modify: `src/prompts.js`（注入市场状态）
- Test: `test/market-regime*.test.js` 或就近新 suite

- [ ] **Step 1: 写失败测试**：指数数据不足/陈旧时 `unknown` 且禁止加仓；反弹/震荡/单边下跌只改节奏，不能突破单票、主题、赔率、追高、止损纪律。
- [ ] **Step 2: 最小实现**：复用现有指数取数，缓存最近20交易日，派生 regime 并注入；不新增自动交易。
- [ ] **Step 3: build/test/review/commit**。

### Task 7：止损人工复核留痕

**Files:**
- Modify: `packages/dsh-invest/lib/index.js`（复核 API + 审计）
- Modify: `web/src/archive.ts`、`web/src/api.ts`、`web/src/main.ts`（持仓档案复核入口）
- Test: `test/stop-review.test.js` + 前端 build

- [ ] **Step 1: 写失败测试**：理由、新失效条件、复核期限缺一不可；复核不自动改 stop；延期到期后重新报警；旧 stop 与新建议均留痕。
- [ ] **Step 2: 最小实现**：人工提交复核记录，明确「保持原止损/延期观察」；任何价格修改仍走现有人工编辑与校验。
- [ ] **Step 3: 验证、review、commit**。

### Task 8：全样本机会成本与展示

**Files:**
- Modify/Create: `src/lib/opportunity.js` 或现有绩效纯模块；服务端取数路由；`web/src/real-performance.ts` 或概览现有绩效区
- Modify: `web/src/shadow-trades.ts`（只复用口径，不改历史定义）
- Test: `test/opportunity-cost.test.js`、API suite、前端 build

- [ ] **Step 1: 写失败测试**：观察/拒绝/放弃全样本；只有实际触发才假设成交；费用滑点、100股取整、资金上限、5/20日、相对上证、最大回撤；无买区或过期标「不可评估」；禁止只统计上涨样本。
- [ ] **Step 2: 最小实现**：服务端输出样本数、可评估数、实际触发数、组合/分标的统计；前端突出「错过≠错误」与不交易收益。
- [ ] **Step 3: 验证、review、commit**。

## P3｜单一悟道教练与多条最终稿

### Task 9：后端单教练与多条提炼

**Files:**
- Modify: `packages/dsh-invest/lib/dao.js:200-288`（教练身份、1-3条 JSON、解析归一）
- Modify: `packages/dsh-invest/lib/index.js:2053-2171,5321-5402`
- Test: `test/dao*.test.js`

- [ ] **Step 1: 写失败测试**：前台 persona 不传/旧值均归一为悟道教练；一次提炼1-3条原子草稿；数组/包裹对象/代码块可解析；坏草稿剔除；返回完整正文、tags、source/persona，不入库。
- [ ] **Step 2: 最小实现**：保留后端旧 persona 输入兼容，但统一 coach prompt；`daoDistill` 返回 `{drafts}`，可保留首个 `draft` 做短期兼容；最终稿仍走原 `/dao/entry` 逐条审批。
- [ ] **Step 3: 测试、独立 review、commit**。

### Task 10：前端单入口与逐条审批

**Files:**
- Modify: `web/src/state.ts:20-40,393-468`、`web/src/dao.ts:130-254`、`web/src/main.ts`（dao actions/fields）、`web/src/api.ts`、`web/src/types.ts`、必要 CSS
- Test: 前端 build + 状态/纯函数断言

- [ ] **Step 1: 写失败断言**：页面没有分析师 select；固定「悟道教练」；完整正文不截240字；1-3条卡片可编辑、自动标签、逐条入库/放弃；未确认不入库。
- [ ] **Step 2: 最小实现**：`daoDrafts: DaoDraft[]` 与当前编辑索引，保留条目库单条编辑器；对话历史兼容旧 persona 但新会话固定教练。
- [ ] **Step 3: build/test/review/commit**。

## 集成、验收与交付

### Task 11：版本、全量回归与交付

- [ ] **Step 1:** 更新插件版本、CHANGELOG 与 whats-new（沿用仓库现行发布流程），重建 `src/` 与 `web/` 全部产物。
- [ ] **Step 2:** 运行 `node --test`、`node tools/compat-check.mjs`，检查生成物 hash、路由兼容、git diff；修复所有回归。
- [ ] **Step 3:** 独立最终 reviewer 按规格逐项验收：P0契约、P1行动/重决策、P2节奏/复核/机会成本、P3教练/审批；没有证据不得声称完成。
- [ ] **Step 4:** 提交全部源码、测试、文档与生成物，确认工作树状态；不 push。交付重启/刷新要求、真实 LLM 与行情未覆盖边界、Ponytail 跳过项。