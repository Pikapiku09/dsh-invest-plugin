# 公众号日报 v2 实施计划

- 日期：2026-11-30
- 设计：`docs/superpowers/specs/2026-11-30-wechat-daily-v2-design.md`（用户已批准）
- 目标：近五个真实预测期次可切换；当天一张主预测图、两个模型总结板块、公开补充 B；全局幂等；每日 08:45 采集；底部可切换总结模型。
- 方法：严格 TDD。每个行为先写失败测试，再写最小实现，再运行相关测试。
- 边界：不新增依赖，不搬删旧文章，不改无关工作台，不回滚仓库已有改动，不自动 git commit／push。
- 执行状态（2026-11-30 10:10）：任务 1～6 已实现；独立复核后的回读、双板块角色、图片失败、空更新与直播链接问题均有反例测试并修复。全量 **458 pass / 0 fail**，前端 fingerprint `5cb504b71a3c`；真实页面目检、活跃会话模型生成和下一 08:45 准点观察仍待时间/用户窗口。任务 7 文档已更新，二次独立只读复核等待结果。

## 任务 1：期次与文章角色纯读模型

**文件**：
- 修改：`packages/dsh-invest/lib/wechat.js`
- 新建：`test/wechat-issues.test.js`

1. 先写失败测试 `node --test test/wechat-issues.test.js`，固定以下真实案例：
   - `sina-weibo-5370667318907247`《周一创业板预测图》+ 19:05 + 可本地化图片 → `primaryPrediction`，期次 `2026-11-30`。
   - `sina-weibo-5370667145103573`《周五一根大阳线》→ `qmReview`。
   - `sina-blog-4d89b834010302lh` → `xmStrategy`，同一来源可提供板块一的次日段落与板块二的当日结构段落。
   - `sina-weibo-5369883523285166`《本周股市预测图非常满意》→ `supplementDisplay` 或 `archived`，绝不成为主预测／前瞻补充。
   - 11-25～11-27 旧文不进入 11-29 发布窗口；没有图片的纯文字前瞻不冒充主预测。
2. 在 `wechat.js` 增加最小纯函数 `classifyIssueArticle()` 与 `buildIssueView()`：以主预测发布自然日为窗口，目标交易日为标签；缺失角色保持缺失，不拿旧文补位。
3. 导出函数供路由与测试复用，不新建分类服务或依赖。
4. 重跑测试，确认角色、窗口、缺失处理和最近五期过滤全部通过。

## 任务 2：全局幂等、期次读取与公开采集窗口

**文件**：
- 修改：`packages/dsh-invest/lib/wechat.js`
- 修改：`test/wechat.test.js`
- 修改：`test/wechat-sina.test.js`

1. 先补失败测试：
   - 同一 `sn` 第二天采集只保留一个 `locations[sn]`，仍指向原目录；`force` 更新原位置，不制造第二份逻辑文章。
   - 请求不存在期次返回带 `statusCode=404` 的错误，不回退 `days[0]`。
   - `readIndex()` 只返回最多五个真实主预测期次；当前一期就只有一期。
   - 公开列表超过五条时仍能读取当期文章；到 20 条安全上限必须产生警告，旧文越过窗口即停止。
2. 修改 `doCollect()`：保留 `days` 作采集审计，新增 `locations` 与 `issues`；写索引前用实际 `article.json` 重建受影响期次。旧文件原地保留。
3. 修改 `readDaily()`／`readIndex()`：返回期次视图，同时保留现有 `accounts` 数组作兼容；新增 `primaryPrediction`、`boards`、`supplements`、`publishWindow` 等字段。
4. 修改 `fetchSinaPublic()` 及列表解析：按发布时间向回取，默认窗口覆盖采集日及前一自然日，单账号 20 条硬上限并显式告警；不再固定五条。
5. 运行 `node --test test/wechat.test.js test/wechat-sina.test.js test/wechat-issues.test.js`，确认旧图片路由、安全与降级测试不破。

## 任务 3：08:45 单时段调度

**文件**：
- 修改：`packages/dsh-invest/lib/wechat.js` 的 `createWechatScheduler()`
- 修改：`test/wechat.test.js` 调度用例

1. 改测试时间：07:30、08:44、21:30 均不触发；08:45 后当天只成功一次，启动晚于 08:45 可补跑。
2. 保留失败 30 秒／2 分钟／5 分钟退避、最多四次尝试和下一自然日重置。
3. 最小修改时段计算为 `ymd(time) + ':0845'`，不引入 cron 或新配置系统。
4. 运行调度测试与完整 wechat 测试。

## 任务 4：双板块总结缓存、模型路由与投研简报

**文件**：
- 修改：`packages/dsh-invest/lib/wechat.js`
- 修改：`packages/dsh-invest/lib/index.js`
- 新建：`test/wechat-summary.test.js`
- 修改：`test/wechat.test.js` 路由清单与配置测试

1. 先写失败测试：
   - 板块一输入主预测、徐小明次日策略和 `supplementForward`；板块二输入全民复盘与徐小明当日结构；预测回顾和纯图片不进入模型正文。
   - 缓存状态覆盖 `missing/running/ok/stale/error/pending`；相同 `sourceHash` 不重复调用，相同任务并发只调用一次。
   - 来源、角色、promptVersion 或 summaryModel 改变会 `stale`；无父会话返回 `pending`；坏 JSON／超长输出不污染缓存。
   - 每板正文目标 250～350 字、最多 450 字，并保留实际来源 `sn`；不生成交易指令。
2. 在 `wechat.js` 实现缓存与注入式 `generate` 回调，模型调用由 `index.js` 提供，避免循环依赖。缓存落 `.dsh-invest/wechat/summaries/YYYY-MM-DD.json`。
3. 在 `index.js` 用现有 `runPromptSubagent()` 包装生成器；`summaryModel=inherit` 时不传 `agentOptions`，其他值用 `parseRoute()` 解析后传入。无活跃父 Agent 时直接返回 pending。
4. 新增 `POST /dsh-invest/api/wechat/summary`；扩展现有 `/wechat/config` 接收 `summaryModel`，非法模型路由返回 400，AK/SK 继续脱敏。
5. `brief()` 优先使用 ok 总结；缺失／pending／error 时回退有限真实原文，并继续提供主图本地绝对路径与来源说明。
6. 运行 `node --test test/wechat-summary.test.js test/wechat.test.js`，再跑全量后端测试。

## 任务 5：工作台精简页面与底部模型切换

**文件**：
- 修改：`web/src/types.ts`
- 修改：`web/src/api.ts`
- 修改：`web/src/state.ts`
- 修改：`web/src/main.ts`
- 修改：`web/src/wechat.ts`
- 修改：`web/src/style.css`

1. 更新类型与 API：期次、主预测、双板块、补充列表、总结状态；复用 `api.modelSettings()` 的 `modelOptions`。
2. 页面改为：最多五期按钮 → 一张可点击主预测图 → 板块一「次日策略与预测」→ 板块二「盘面结构与收盘复盘」→ 紧凑公开补充区。
3. 核心原文与补充原文默认 `<details>` 折叠；无当期补充隐藏整个区域；非公众号来源和「补充观点」必须显示。
4. 最新期次缺总结时异步请求，不阻塞文章与主图；历史期次只显示手动生成按钮。pending/error/stale 都有明确文案与重试。
5. 页面底部加「文章总结模型」下拉与「重新生成总结」；切换保存配置但不自动调用模型，旧总结显示 stale。
6. 保留立即采集、通道失败提示、图片新窗口原图；不再平铺全文文章墙。
7. 运行 `cd web && pnpm build`，要求 `tsc --noEmit` 与 vite 构建通过。

## 任务 6：真实数据迁移与端到端验证

**文件**：
- 验证时使用临时 `DSH_INVEST_BASE_DIR`，不先碰生产数据。
- 确认无误后才读取生产 `.dsh-invest/wechat/`；旧目录不搬不删。

1. 复制生产 wechat 数据到临时目录，运行期次重建与采集测试。
2. 验证 2026-11-30 期次：仅《周一创业板预测图》一张主图，11-25～11-27 七篇旧文不进入补充，预测成绩回顾不晋级。
3. 验证同一 `sn` 不再跨日重复，指定不存在日期返回 404，最近五期当前仅一期。
4. 再对生产数据执行加法迁移，保留原 `days` 审计；核对 `locations/issues` 与真实文件。
5. 重载插件后由用户目检 1440×900 页面，并在活跃宿主会话中生成一次双板块总结、切换一次模型验证 stale／重新生成。无法调用时记录 pending，不伪造模型结果。
6. 观察后续 08:45 准点或开机补跑，以及真实主预测从历史一期逐步累积；不到时间不提前宣称完成。

## 任务 7：文档、审查与最终回归

**文件**：
- 更新：`E:/Dsh_WorkSapce/0815-1120/公众号日报-接入手册.md`
- 更新：`E:/Dsh_WorkSapce/0815-1120/公众号日报-接口契约.md`
- 更新：本计划各任务完成状态与 timeline。

1. 文档同步 08:45、近五期、双板块、补充 B、缓存状态、模型下拉和排障方式。
2. 主 Agent 按变更逐行审查；当前工具无 subagent 创建入口时，明确记录未发生独立复核，不虚构 reviewer。
3. 运行 `node --test`、`cd web && pnpm build`、任务范围 `git -c core.whitespace=cr-at-eol diff --check`。
4. 汇总测试数、构建指纹、真实期次证据、模型实测状态与剩余时间性观察项。
5. 仅在代码、真实数据、页面与应执行验证全部达到后声明对应范围完成；跨日观察仍单列。
