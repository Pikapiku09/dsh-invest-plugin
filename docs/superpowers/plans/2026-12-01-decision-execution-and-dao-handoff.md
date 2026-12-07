# 决策执行与悟道改造：暂停交接单

> 时间：2026-12-01 11:02（Asia/Shanghai）
> 状态：**用户要求暂停；当前是恢复中的安全节点，不是可发布版本。**
> 原授权：用户 m00847 批准按规格执行；用户 m01529 要求下一个安全节点暂停并交接。

## 1. 当前版本与绝对边界

- 仓库：`E:\Dsh_WorkSapce\Dify_Agents\dsh-invest-plugin`。
- HEAD：`15bad89 feat(watch): 止盈止损带技术依据，触发即高亮（v0.85.0）`。
- 本目标所有改动均**未提交、未 push**；上一条已发布版本仍是 v0.85.0。
- 规格：`docs/superpowers/specs/2026-12-01-decision-execution-and-dao-design.md`。
- 实施计划：`docs/superpowers/plans/2026-12-01-decision-execution-and-dao.md`。
- Timeline：`tree-8527284e494a004e`，p1/p2/p3/release 已记录为 paused。
- 不得自动下单、改真实账本、自动放宽止损、自动入库、push。

## 2. 为什么现在不能验收或发布

task-21 施工时，`packages/dsh-invest/lib/index.js` 曾被误截成 807 行。已恢复为7,363 行，且 `node --check packages/dsh-invest/lib/index.js` 已通过。

但**语法完整不等于行为恢复完整**。lead 在恢复后实测仍有：

- `test/decision-api.test.js`：多例报 `路由未注册：/dsh-invest/api/decisions`，说明 decisions 路由注册尚未重放。
- `test/live-watch-api.test.js:130`：盘中 tick 后行动评估记录 `0 !== 1`。
- `test/live-watch-api.test.js:172`：watch-daily 行动评估记录 `0 !== 1`。
- `test/dao-api.test.js` 在事故前仍有参数校验、自动视角、多 drafts、异步 persona 等 RED；恢复后必须重新跑，不能沿用旧通过数字。

因此：**不得启动 GUI 验收、不得宣称完成、不得升版本、不得 commit。**

### 恢复 owner 停手时的精确状态（11:03）

- agent-1 已确认停手并结束，不再写文件。
- `index.js` 当前 **7,363 行**，`node --check` 通过；相对 HEAD 为 **+292/−27**。
- 已重放：evalWatchSignal 观察分支、syncWatchlistFromConclusions 观察态、watchlist/update 的 watch_until/trigger 校验、conclusionsPersist 与 runs.jsonl 诊断、decisions 纯推导层。
- 最后通过：conclusions-normalize + conclusions-persist-diag + watchlist-sync-guard + watchlist-signals **37/37**；decision-api 签名与触发 **2/2**；live-watch-api 脏区间 **1/1**。
- 仍 RED：decision-api **7 例**（路由未注册）；live-watch-api **2 例**（tick/daily 评估记录 0≠1）。原因是路由与钩子未接，不是已证明其他逻辑失败。
- 未动：观察仓日检模板六态与 watch_until/trigger 提示、dao 段、task-15 返修、task-17；未 build、未 commit。

## 3. 必须保留的恢复现场

以下文件在仓库根目录，未完成恢复与独立核验前**一律不要删**：

- `_truncated-index.bak.js`：事故后的截断现场。
- `_head.js`、`_head-index.js`、`_head2000.js`、`_head807.js`：HEAD/分段恢复参考。
- `_region.diff.txt`、`_splice.cjs`、`_probe_draft.mjs`：恢复与调试辅助。

恢复完成、task-36 独立核验通过后，才能清理这些调试产物；它们不得进入版本提交。

## 4. 已完成、可复用的模块

| 范围 | 文件 | 已见证据 | 状态 |
|---|---|---|---|
| 行动判定 | `packages/dsh-invest/lib/decision.js`；`test/decision-engine.test.js` | 27/27，task-18 独立 PASS | 纯逻辑完成 |
| 机会成本 | `packages/dsh-invest/lib/opportunity.js`；`test/opportunity-cost.test.js` | 30/30，task-19 最终 PASS | 纯逻辑完成 |
| 止损复核 | `packages/dsh-invest/lib/stop-review.js`；`test/stop-review.test.js` | 19/19，task-25 PASS | 纯逻辑完成 |
| 市场节奏 | `packages/dsh-invest/lib/market-regime.js`；`test/market-regime.test.js` | 14/14；task-33 对拍 1600 例 PASS | 纯逻辑完成 |
| 悟道多草稿 | `packages/dsh-invest/lib/dao.js`；`test/dao-coach.test.js` | task-8 PASS | 纯逻辑完成，服务端接线未完成 |
| 悟道视角路由 | `packages/dsh-invest/lib/dao.js` 中 `routeDaoPerspective`；task-27 | 独立 PASS | 纯逻辑完成 |
| 今日行动前端 | `web/src/decision.ts`、`overview.ts`、`main.ts` 等 | task-20 二次 PASS | 前端完成，依赖服务端恢复 |
| 悟道审批前端 | `web/src/dao-distill.ts`、`dao.ts`、`state.ts` 等 | task-26 PASS | 前端完成，依赖服务端恢复 |
| P0 档案前端 | `web/src/watch-execution.ts`、`archive.ts` | task-9 PASS | 完成 |

历史「612/612」「616/616」只是事故前某一时刻的结果，**不能作为当前验收证据**。

## 5. 同事接续顺序（不要跳步）

### A. 先恢复 `index.js`，不要扩大需求

1. 确认没有 agent/同事仍在写该文件；保留第 3 节全部现场。
2. 禁止「默认上限读取后整文件盲写」。用精确局部替换，单次改动后 `node --check`。
3. 按测试重放 task-4/15/21 的预期块：结论归一与持久化、watchlist 同步、decisions 模块与路由、live/daily 钩子、悟道服务端契约。
4. 当前最优先补：decisions 路由注册、盘中 tick 行动评估、watch-daily 行动评估。
5. 跑定向直到全绿：`node --test test/conclusions-normalize.test.js test/conclusions-persist-diag.test.js test/watchlist-sync-guard.test.js test/watchlist-signals.test.js test/decision-api.test.js test/live-watch-api.test.js test/dao-api.test.js test/dao-coach.test.js`。

### B. 完成 P1 复核返修

task-34 曾 FAIL，以下均属于本轮范围，不得 deferred：

- GET decisions 必须走 `requireSession`。
- 非交易时段不得 matched，也不得因已接受就变成可试仓。
- bearish stance 必须参与行动判定。
- 留痕报价时间与数量计算公式。
- `evalWatchSignal` 拒绝 `2026-99-99` 等非法日历。
- 「不交易」状态必须可达，并补齐前端类型。
- confirm 空理由返回 400；按 signature + decision 分行，允许保留改主意历史。

完成后重跑 task-34；前端 task-20 已二次 PASS，除非接口变更，不要重写。

### C. 独立恢复核验 task-36

- `node --check`；`git diff HEAD` 只能含本目标预期改动。
- 特别检查 v0.85.0 已有的止盈止损、路由、回测、日报代码没有意外丢失。
- 跑 `node tools/compat-check.mjs` 与上述关键测试。
- 通过后才清理 `_head*`、`_truncated*`、`_probe*`、`_splice*`、`_region*`、`_dao.log`。

### D. P2 串行集成

1. task-17 服务端：接入市场节奏、止损人工复核、机会成本；删除旧局部 regimeAt，复用纯模块；止损建档必须带 `decisionSignature`。
2. task-35 前端：展示市场节奏、止损复核、机会成本；使用 opportunity summary，`capitalBlocked` 与 `holdingBlocked` 分列。
3. 每次改 `web/` 后必须 `npm --prefix web run build`。

### E. task-31 全量规格验收

- 对照规格逐项验收，不只看测试数量。
- 所有独立 review 必须 PASS；无未解释的 RED、跳过或调试产物。
- 真实 DSH GUI 验收需在功能恢复后进行；浏览器独立标签若 401/forbidden 不能当作验收。

### F. task-32 v0.86.0 版本交付

只有 task-31 通过后才允许：

1. 版本升为 v0.86.0：根 `package.json`、lock、`packages/dsh-invest/package.json`。
2. 更新 `CHANGELOG.md`、`packages/dsh-invest/lib/whats-new.json`、README 版本说明。
3. 改版本后重新 `npm --prefix web run build`，保证 build-manifest 一致。
4. 最终门禁：`node --test`、`npm --prefix web run build`、`node tools/compat-check.mjs`、`git diff --check`、`git status --short`。
5. commit 前核对不含 `_head*`、`_truncated*`、探针、临时 diff、运行数据。
6. **只 commit，不 push；提交后报告 hash、测试数、改动文件数与剩余风险。**

## 6. 下三次编辑的精确落点

1. 在 `/dsh-invest/api/watchlist/update` 之前插 GET `/decisions`（`await buildDecisions()`）与 POST `/decisions/confirm`：code 正则、signature 非空、decision ∈ 接受/放弃/延后复核；放弃与延后 reason 非空；签名失效 400；同签名去重 `duplicate:true`；调用 `writeDecisionIntent`。
2. `runWatchDaily` 算完 hits 且 `if (!hits.length)` 之前：`recordDecisionEval("watch-daily", { requireSession:false })`。
3. `liveTick` 在 appendLiveLog 循环后、llmExplain 前：`recordDecisionEval("live-tick", { requireSession:true })`。
4. 上述完成后才继续日检六态模板与 dao 段。

## 7. 任务板接续索引

- task-15：今日行动 API 与盘中重决策，pending；含 task-34 返修。
- task-21：悟道服务端契约，暂停时不能视为完成；同时承担 index 恢复。
- task-17 / task-35：P2 服务端与前端，pending。
- task-36：index 恢复独立核验，pending。
- task-31：最终规格验收，pending。
- task-32：版本与提交，pending。

## 8. 当前最重要的一句话

**先把服务端行为恢复并通过定向测试，再谈全量验收与 v0.86.0；当前工作树是可继续修复的现场，不是交付物。**
