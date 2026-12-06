# 运行记录按任务类型分类 · 图表体系扩容 · 深度报告全写（设计稿）

- 日期：2026-12-06
- 状态：**待用户复核**（5 项拍板已确认，尚未改任何业务代码）
- 目标版本：v0.89.0（提交但不 push）
- 判级：L2 跨职能（前端 UI + 图表脚本 + 提示词/报告组装）；实施时按三块不重叠写作用域并行

## 0. 决策记录（用户 2026-12-06 拍板）

| # | 议题 | 决定 |
|---|---|---|
| Q1 | 运行记录分类形态 | 下拉改成「任务类型」+ 表格列改成「任务类型」；前端纯函数判定；`runs.jsonl` 预埋 `templateId/templateName/roles`；**不改**仓库外的 `tools/index_store.py` |
| Q2 | 图表范围 | P0 七种：`candle` `osc` `flow` `pct` `radar` `bar` `pie`；P1：`line`（超额/估值分位历史）、`treemap`（行业或主题） |
| Q3 | 深度内容保留 | 主报告 = 二次总结（1200 字不变）+ **技术面详版附录**（深度阶段原文小节由代码拼接，不经总结）+ 图表内联 |
| Q4 | 提示词预算 | 精简 `P_DEEP` 现有重复措辞腾空间 + 指标细则下沉到脚本 digest；**不改** 8000 字警戒线与 `test/prompt-budget.test.js` |
| Q5 | GUI 卡片 | 一起改成 Markdown 渲染（标题/加粗/列表/引用/代码），表格保留 |

## 1. 背景与根因（已核实）

| 现象 | 根因 | 证据 |
|---|---|---|
| 运行记录按「运行模式」分类 | 下拉选项来自 `run.mode` 去重 | `web/src/runs.ts:50`、筛选 `:57`、列 `:37` |
| 历史运行无法精确归类 | `runs.jsonl` 无 `templateId`（464 行实测 0 条）；索引只透传固定字段 | `lib/index.js:8246-8261`；`E:\Dsh_WorkSapce\Dify_Agents\tools\index_store.py:309-316`（仓库外） |
| 图表只有两种，且不是 K 线 | `chart.py` 只有 `build_price`（收盘折线+均线+关键价位+九转）与 `build_macd` | `scripts/chart.py:67,127,191-195` |
| 没有任何西方指标 | `stockchart.js` 只算 MA/EMA/MACD/九转/背离/关键价位 | `scripts/stockchart.js:98-213`、类型白名单 `:270-273` |
| 深度分析写得极简 | 10 个技术章节挤在一行；六维只一句；指标只提 MACD/BOLL/RSI；全库无 measure move/KDJ/ADX/OBV/斐波那契 | `src/prompts.js:261-273`（`:264` 的「量度」只是 L2 目标价四个字） |
| 主报告没有图、没有技术细节 | 总结被要求 1200 字且「图表路径清单一律删除」；主报告只在末尾列路径 | `src/prompts.js:381-382`；`lib/index.js:8125-8144` |
| 工作台其实能内联图和表 | 能力已有，只是没人往正文放 | `web/src/markdown.ts:47-49`（路径→img）、`:79-88`（表格） |
| GUI 卡片观感差 | 阶段正文只把 `\|` 表格渲染成表，其余纯文本 pre-wrap | `src/client.js:38-83` |
| 卡片最多 6 张图 | `MAX_CHARTS = 6` | `lib/index.js:358, 7614, 7644` |

## 2. 目标与成功标准

1. **运行记录**：下拉与列按任务类型；460 条历史全部归类（判不出的进「其他（自由提问）」，不硬塞）；新运行带 `templateId`。
2. **图表**：单标的深度报告至少 5 张（`candle`/`osc`/`flow`/`pct`/`radar`），多股对比有 `bar`，组合/资金结构有 `pie`；全部由脚本生成，正文内联。
3. **深度分析师**：六维拆 6 小节 + measure move + 西方指标表 + 支撑阻力表；每个技术小节至少配一张图或一张表；数字全部来自 digest。
4. **呈现**：主报告结论先行 + 技术详版附录 + 图表内联；GUI 卡片 Markdown 渲染。
5. **不回归**：`node --test` 全绿、`node tools/compat-check.mjs` 通过、`P_DEEP ≤ 8000` 字、前端 stamp 同步。

## 3. 明确不做

- 不做前端自绘/交互图表（GUI 卡片看不到、历史报告不可用，且违反「脚本算数字、模型只引用」纪律）。
- 不让模型手写图表 JSON/SVG，不让模型重算指标。
- 不改仓库外 `tools/index_store.py`（Q1 决定）；不改提示词预算规则（Q4 决定）。
- 不改「个股快诊」的精简定位（300 字，`lib/index.js:3024`）。
- 不动买入闸门、止损止盈、悟道、投资纪律等既有口径。

## 4. 设计

### 4.1 运行记录按任务类型分类

**类型枚举与判定优先级**（自上而下，命中即停）：

| 优先级 | 条件 | 类型 |
|---|---|---|
| 1 | `run.backfilled === true` | 报告归档 |
| 2 | `run.templateId` 存在（将来索引透传后生效） | 模板名（8 选 1） |
| 3 | `question` 命中模板常量前缀 | 模板名 |
| 4 | `mode` + `stages` 组合 | 非模板六类 |
| 5 | 都不命中 | 其他（自由提问） |

**模板前缀表**（取自 `lib/index.js:3022-3032`，用区分度高的子串而非开头）：

| 类型 | 判定子串 |
|---|---|
| 个股体检 | `做深度体检` |
| 个股快诊 | `做快速诊断` |
| 深度对比 | `做同口径深度对比` |
| 组合体检 | `复盘当前持仓账本` |
| 早盘异动 | `扫描隔夜消息` |
| 波段周检 | `执行本周波段池周检` |
| 观察仓日检 | `执行观察仓日检` |
| 海选·全流程 | `全市场海选全流程` |

**非模板推断**：`mode=选股` 且 stages 含四角色 → 四角色全流程；`mode=选股` → 海选选股；`mode=消息` → 消息扫描；`mode=个股` 且 stages 含深度 → 个股深度；`mode=总判断|组合` → 组合总判断；`mode=波段池` → 波段；`mode=all` → 四角色全流程；`stages` 为空（`recovered` 补写行）→ 走前缀表，判不出即「其他」。

**数据预埋**：`lib/index.js:8246` 的 `runLogLine` 增加 `templateId`、`templateName`、`roles`（`jobStore[callId]` 反查；`:3887` 已用 `callId: job.id` 调工具）。索引脚本未透传前，前端仍走启发式。

**UI**：`runs.ts` 下拉改「任务类型」（固定顺序 + 每类计数）；表格「模式」列改「任务类型」列，`mode` 降为单元格 `title`；搜索串拼入类型名；「清除过滤」条件同步。`state.ts` 新增 `runTaskType`（默认 `all`）。

**改动文件**：`web/src/run-history.ts`（新增导出纯函数 `taskTypeOf`、`TASK_TYPES`）、`web/src/runs.ts`、`web/src/state.ts`、`web/src/main.ts`、`web/src/types.ts`（`RunRecord` 可选 `templateId/templateName/roles`）、`lib/index.js`（预埋字段）。

### 4.2 图表体系

**图型清单**

| 图型 | 展示什么 | 数据来源 | 生成入口 | 输出文件名 | 档 |
|---|---|---|---|---|---|
| `candle` | 真蜡烛（OHLC）+ MA5/10/20/60 + BOLL(20,2) 轨 + 关键价位 + 成交量副图 + 九转标记 | `stockchart.js` 已取日线 | `stockchart.js` | `<code>_candle.svg` | P0 |
| `osc` | RSI14 / KDJ(9,3,3) / ADX14+DI± 三联面板，带阈值线 | 日线收盘（新增纯函数） | `stockchart.js` | `<code>_osc.svg` | P0 |
| `flow` | 近 20 日主力净流入柱 + 累计净流入折线 | 优先读 `cache/pack/pack_<code>_<endYmd>.json` 的 `moneyflow_dc` 行；没有则单独调 `moneyflow_dc`（带缓存）；都不可用则跳过并标「未校验」 | `stockchart.js`（`flow` 类型时才取） | `<code>_flow.svg` | P0 |
| `pct` | PE_TTM / PB / ROE / 净利同比 / 营收同比 / 毛利率 的**行业内百分位横条**（含样本数） | `cache/fundamentals/{basic,fina,db}_*.json` 最新非空快照 | `viz.js fundamentals` | `<code>_pct.svg` | P0 |
| `radar` | 基本面五维雷达（成长/估值/盈利质量/现金流/偿债），轴为**百分位**（估值取反向），不做加权打分 | 同上 | `viz.js fundamentals` | `<code>_radar.svg` | P0 |
| `bar` | 多股同口径对比柱（评分/赔率/PE/PB/ROE/20 日超额） | `scripts/compare_pack.js`（默认 ≤3，`--max` 显式放开到 ≤8） | `viz.js compare` | `compare_<asof>.svg` | P0 |
| `pie` | 持仓权重环形图 / 资金结构环形图 | `持仓.json`（`weight_pct`）；资金结构用 `moneyflow_dc` 的大单/超大单/中单/小单净流入字段，字段缺失时退化为「主力净流入占比」单环，再缺则跳过 | `viz.js portfolio` | `portfolio_weight.svg` | P0 |
| `line` | 相对强度超额曲线、PE_TTM 历史分位 | pack + `daily_basic` 历史 | `viz.js` | `<code>_line.svg` | P1 |
| `treemap` | 行业或主题市值树图（涨跌着色） | `sw_daily` / `store/themes.json` + 账本 | `viz.js sector` | `sector_treemap.svg` | P1 |

**脚本落点**

- `scripts/chart.py`：新增 `build_candle` / `build_osc` / `build_flow` / `build_pct` / `build_radar` / `build_bar` / `build_pie`（P1 再加 `build_line` / `build_treemap`），沿用现有配色 `C`、字体 `-apple-system,Segoe UI,Microsoft YaHei,sans-serif`、尺寸默认 1000×520；`main()` 按 `d["type"]` 分派；长中文标签按 `len(label)*8` 之外再按 CJK 宽度修正（现 `:94` 只按 8px/字符，长标签会挤）。
- `scripts/stockchart.js`：类型白名单扩为 `price|macd|candle|osc|flow|both|all`（`:270-273`）；新增并**导出**纯函数 `rsi` `kdj` `boll` `atr` `adx` `obv` `measureMove`（`module.exports` 已有先例，`:394`）；digest（`:214`）新增三块：**技术指标表**（指标｜值｜阈值｜状态）、**量度（measure move）**、**支撑/阻力表**（价位｜来源｜强度）。参数固定：RSI14、KDJ(9,3,3)、BOLL(20,2)、ATR14、ADX14、OBV 累计、量度取最近一组摆动高低点。
- `scripts/viz.js`（**新增**）：`node viz.js fundamentals <code>` / `portfolio` / `compare <code...>` / `sector`；读快照与账本（`compare` 通过子进程调用 `scripts/compare_pack.js` 取同口径 JSON）→ 写 `charts/<name>.json` → 调 `chart.py` → stdout 返回 `{ok, charts:[{type,svg}], digest, warnings}`，与 `stockchart.js` 同形状。百分位算法与 `lib/fundamentals.js:96 percentileRank` 同口径；行业 peers < 20（`fundamentals.js:13 MIN_PEERS`）时输出「未校验」。快照选取规则：`basic_*.json` 取最新，`fina_*.json` 取最新报告期，`db_*.json` 取**最新且 `rows` 非空**的一份（实测 `db_20261206.json` 为 `{"rows":[]}`）。
- 同步：`tools/build.js:90-118`（repo→包→`BASE_DIR/scripts`）与 `test/package-scripts.test.js`（六个脚本被钉死，新增第七个要同步该测试）。

**提示词契约**（替换 `src/prompts.js:15` 要点，保留原纪律）

- 允许图型清单与各自用途；`stockchart.js` 类型语义：`price`/`macd` 保持原样，`both` = `price`+`macd`（向后兼容），`all` = `candle`+`osc`+`flow`+`macd`。
- 保留：严禁手写 SVG/JSON、严禁为画图重复取数、digest 数字直接引用、报告正文写 `E:/` 绝对路径。
- 新增：**每张图必须在正文对应小节用 `![](绝对路径)` 内联一次**，不得重复引用、不得改路径。
- 「上游图表清单」规则不变：同类图表引用上游绝对路径，不重复生成。

**数量规则**（防止图表泛滥；全报告 ≤12 张，超出按「与最终结论相关度」裁剪并在报告标「其余图表见 `.dsh-invest/charts/`」）

| 任务 | 每只标的 | 组合级 | 合计 |
|---|---|---|---|
| 个股体检 / 深度对比 | `candle`+`osc`+`flow`+`pct`+`radar`（5） | 深度对比加 `bar`（1） | ≤11 |
| 海选·全流程 | 深度只对 3-4 只：每只 `candle`+`osc`+`pct`（3） | 候选评分 `bar`（1） | ≤12 |
| 组合体检 | 每只 `candle`+`pct`（2，最多 4 只） | `pie`（1） | ≤9 |
| 波段周检 / 早盘异动 / 观察仓日检 | 沿用现有 `price`+`macd` | — | 不新增 |

**展示端上限**：`MAX_CHARTS` 6→12（`lib/index.js:358`）；`/api/dsh-invest/chart` 的 SVG 上限 16 万→40 万字符（`:5749`）；卡片图表顺序按「技术面 → 基本面 → 组合」排序；文件名保留 6 位代码以进个股画廊（`:6024`）。

### 4.3 深度分析师内容

**新章节结构**（替换 `src/prompts.js:270-272`）

```
## 0. 开仓强制Checklist
## 深度分析：{名称}({代码})
### 1. 蜡烛图形态          （表：形态｜日期｜位置｜含义｜是否预警）
### 2. 均线体系            （表：MA5/10/20/60/120｜值｜斜率｜排列｜乖离）
### 3. 量价结构            （表：量能 vs 20 日均量｜换手｜量比｜OBV 趋势）
### 4. 西方技术指标        （表：指标｜当前值｜阈值/区间｜状态｜含义；RSI/KDJ/BOLL/ATR/ADX·DI/OBV/斐波那契 38.2·50·61.8）
### 5. 资金面              （表：5/20 日主力净流入｜超大单/大单结构｜净占比）
### 6. 板块地位            （表：所属板块｜板块涨跌｜相对强度超额）
### 7. 支撑与阻力          （表：价位｜来源｜强度）
### 8. measure move 量度目标（AB=CD：起点/量度幅度/目标/公式与数值；无结构写「无有效量度结构」）
### 9. 财务估值
### 10. 目标价(L1-L4)      （与 8 的量度目标对应）
### 11. 止损
### 12. 策略匹配
### 13. 评分与多空理由
### 14. 风险提示
### 15. 九转/MACD 背离      （仍只报状态）
```

**硬规则**：每个技术小节（1-8）**必须配一张图或一张表**；所有指标值、阈值、状态、量度线、支撑阻力价位**只能来自 `stockchart.js` / `viz.js` 的 digest**，禁止重算；digest 缺项写「未校验」。

**提示词精简项**（Q4：为扩章腾预算，目标 `P_DEEP ≤ 8000`）

- 合并「分析流程 1-8」与「输出格式」的重复表述（流程已列章节，输出格式又列一遍）。
- 「十个标题挤一行」改为按需展开（章节清单移到 digest 侧或压缩为一句）。
- 删过时/重复措辞：与 `DATA_BASE` 重复的取数提醒、与 `CHECKLIST` 重复的止损口径。
- 指标阈值/状态判定规则**不写进提示词**，全部由 digest 给出（提示词只写「整理成表并解读」）。

### 4.4 报告组装与呈现

**主报告结构**（`lib/index.js:8125-8144` 改造）

```
# 投研流水线报告
（头信息：模式/时间/问题/模型/趋势/降级/取数通道）
[二次总结正文：六节，1200 字，图表在对应小节内联]
---
## 技术面详版（深度阶段原文小节，代码拼接，不经总结）
[深度阶段 text 中 `### 1`–`### 8` 原文，去重，单只上限 6000 字]
---
## 图表（兜底清单：正文未内联的图）
---
仅供参考，不构成投资建议。
```

- 总结 prompt（`src/prompts.js:381-382`）：删除「图表路径清单一律删除」，改为「每张图在对应小节用 `![](绝对路径)` 内联一次；不得重复；不得改路径」；保留 1200 字与去重规则。
- 附录拼接规则：只取深度阶段（`code === "深度"`）输出里的技术小节（`### 1`–`### 8`）；原样保留表格与价位；已在内联图中出现过的图不重复；单只上限 5000 字、附录合计 ≤20000 字，超限时按小节顺序截断并在末尾标「（技术详版已截断）」。
- 无深度阶段（消息/选股/波段等）不加附录。

**GUI 卡片 Markdown 渲染**（`src/client.js:38-83`）：`splitBlocks` 扩展识别标题（`#`–`####`）、加粗、无序/有序列表、引用、代码块、行内代码；表格逻辑不变；正文内联图不渲染（卡片图表仍在顶部）。

### 4.5 上限与预算调整汇总

| 项 | 现值 | 新值 | 位置 |
|---|---|---|---|
| 阶段文本上限（深度） | 9000 字截断 | 20000 字 | `lib/index.js:7833`（按 `s.code === "深度"` 分档） |
| 阶段输出字数（深度） | 2500 字 | 每只 5000 字、合计 ≤20000 字（≤4 只，与海选「3-4 只」一致） | `src/prompts.js:20` |
| 卡片图表数 | 6 | 12 | `lib/index.js:358` |
| 全报告图表数 | 无上限 | ≤12（超出裁剪并标注） | 提示词契约 + 组装时校验 |
| SVG 字符上限 | 160000 | 400000 | `lib/index.js:5749` |
| 总结字数 | 1200 | 不变 | `src/prompts.js:381` |
| `P_DEEP` 预算 | ≤8000（现 7954） | ≤8000（精简后扩章） | `test/prompt-budget.test.js:11-14` |
| 个股快诊 | 300 字 | 不变 | `lib/index.js:3024` |
| `compare_pack` 只数 | ≤3 | 默认 3，`--max` ≤8 | `scripts/compare_pack.js` |

## 5. 数据流（端到端）

```
阶段子代理（pwsh）
  ├─ node stockchart.js <code> candle,osc,flow  → charts/<code>_{candle,osc,flow}.svg + digest(指标表/量度/支撑阻力)
  ├─ node viz.js fundamentals <code>            → charts/<code>_{pct,radar}.svg + digest(分位/五维)
  ├─ node viz.js compare <code...>              → charts/compare_<asof>.svg
  └─ node viz.js portfolio                      → charts/portfolio_weight.svg
        ↓ 正文写 E:/ 绝对路径 + 内联引用
runStage → rescueStageText（v0.88.8）→ allCharts（collectCharts 正则）
        ↓
二次总结（内联图 + 六节结论）→ 主报告 + 技术详版附录 + 图表兜底清单
        ↓
工作台 reader（markdown.ts 内联 SVG/表格）｜GUI 卡片（client.js Markdown + 顶部图）
```

## 6. 降级与错误处理

| 情况 | 处理 |
|---|---|
| `cache/fundamentals` 快照缺失或 `db_*.json` 为空（如 `db_20261206.json` 实测 `rows: []`） | 取最新非空快照；仍无则 `pct`/`radar` 输出「未校验」并跳过该图，不编造、不额外取数 |
| 行业 peers < 20 | 标「样本不足，未校验」（与 `fundamentals.js:13` 同口径） |
| `sw_daily` / `ths_*` 无权限 | 跳过 `treemap`，报告标「未校验」 |
| 图表脚本失败 | 沿用 `stockchart.js` 现有 `warnings` 通道；报告头标「图表生成失败：<原因>」 |
| SVG 超 40 万字符 | 先降采样（K 线根数 145→90），仍超则拆图 |
| 深度文本超 20000 字 | 保留结论与表格，按小节顺序截断并标「已截断」 |
| 深度阶段失败 | 不拼附录；主报告照常，报告头标阶段失败 |

## 7. 测试计划

| 测试 | 断言 |
|---|---|
| `test/runs-task-type.test.js`（新） | 8 个模板前缀各自命中；非模板六类按 mode+stages 推断；`stages` 空 → 其他；回填行 → 报告归档；`templateId` 优先 |
| `test/indicators.test.js`（扩） | `rsi`/`kdj`/`boll`/`atr`/`adx`/`obv`/`measureMove` 的已知序列硬断言（照现有 `ma`/`ema`/`macdOf` 写法） |
| `test/chart-types.test.js`（新） | 固定 JSON → 每种图型生成 SVG，含关键文本/元素（蜡烛 rect、阈值线、扇区 path、雷达 polygon、分位条宽度） |
| `test/viz-script.test.js`（新） | 快照缺失/空 db/peers 不足 → 「未校验」且不出图；正常快照 → 出图 + digest 含分位与样本数 |
| `test/report-assembly.test.js`（新） | 总结内联图被保留；技术详版附录只取深度阶段 `### 1`–`### 8`；无深度阶段不加附录；附录不重复内联图 |
| `test/prompt-budget.test.js`（现有） | `P_DEEP ≤ 8000` 仍成立 |
| `test/package-scripts.test.js`（改） | 七个脚本两处都在 |
| `test/stage-output-rescue.test.js`（现有） | 不回归 |
| 全量 | `node --test`、`node tools/compat-check.mjs`、`npm --prefix web run build` |

## 8. 分期

- **P0（v0.89.0）**：4.1 全部；4.2 的七种图型 + `viz.js` + 提示词契约 + 展示端上限；4.3 全部；4.4 全部；4.5 全部；测试。
- **P1**：`line`、`treemap`；索引脚本透传 `templateId`（仓库外，需另行同意）；深度报告导出 PDF/长图（可选）。

## 9. 风险与回退

| 风险 | 缓解 |
|---|---|
| 提示词扩章挤爆 8000 字预算 | 先精简重复措辞；细则下沉 digest；`prompt-budget` 测试兜底 |
| 报告变长、阅读负担 | 主报告仍结论先行，技术细节隔离在附录；单只上限 6000 字 |
| 指标口径漂移 | 参数固定并写进 digest；`indicators.test.js` 硬断言 |
| 图表数量/体积超限 | 单标的技术 3 张 + 基本面 2 张；`MAX_CHARTS` 12；SVG 40 万；超限降采样 |
| 分位/雷达数据不可用 | 只读快照、缺失即「未校验」，绝不编造 |
| 卡片 Markdown 渲染回归 | 表格渲染逻辑不动；新增块类型各有单测 |
| 回退 | 单提交发版；`git revert` 即可回到 v0.88.8 |
