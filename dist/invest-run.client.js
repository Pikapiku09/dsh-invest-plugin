// 本文件由 tools/build.js 自动生成（node tools/build.js），请勿手动修改
// 用法：将本文件内容作为 cordis_define 的 code.client 函数体
// 定位：动态插件形态只做「研究 + 结论落库」，不含工作台、不做标的档案同步；
// 档案同步与分批股数校验只在常规插件（packages/dsh-invest）里，两条路的结论行口径一致。

// dsh-invest 纯函数集合（无副作用、无外部依赖，可独立单测）
// 双形态共享：dist 由 tools/build.js 内联；packages/lib/pure.js 由 build.js 转换为 ESM 后 import
// 修改后重新执行 `node tools/build.js` 同步到 dist 与 packages/lib

const z2 = (n) => (n < 10 ? '0' : '') + n

const localYmd = () => {
  const d = new Date()
  return '' + d.getFullYear() + z2(d.getMonth() + 1) + z2(d.getDate())
}

// 报告头展示用时间：人类可读 + 带周几，例 2026-11-27（周四）20:26:35
// 注意：归档目录/文件名仍用无歧义的紧凑 stamp（20261127_202635_abcd），不要混用
const WEEKDAY_CN = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
const prettyStamp = (d) => {
  const t = d instanceof Date ? d : new Date()
  return '' + t.getFullYear() + '-' + z2(t.getMonth() + 1) + '-' + z2(t.getDate())
    + '（' + WEEKDAY_CN[t.getDay()] + '）'
    + z2(t.getHours()) + ':' + z2(t.getMinutes()) + ':' + z2(t.getSeconds())
}

// 报告头模型行：把「角色=路由」平铺压成一行；全部继承宿主时只留一句
// entries: [{ code, route }]，route 为 formatRoute 结果（继承时为 'inherit'）
function summarizeModelLine(entries, hostLabel) {
  const list = Array.isArray(entries) ? entries : []
  const custom = list.filter((e) => e && String(e.route == null ? '' : e.route).trim() !== 'inherit')
  if (!custom.length) return '全部继承宿主' + (hostLabel ? '（' + hostLabel + '）' : '')
  const tail = custom.length < list.length ? '，其余继承宿主' : ''
  return custom.map((e) => e.code + '=' + String(e.route).trim()).join(' ｜ ') + tail
}

// 报告头降级行：路由提示里只保留真正影响结果的降级，其余（预检失败明细、并行调度提示）只进 runs.jsonl
// 返回 '' 表示无需显示；否则返回形如「2 项：消息、总判断」
function degradationSummary(notes) {
  const list = (Array.isArray(notes) ? notes : []).filter((n) => /已降级|已回退继承宿主|已切换备选/.test(String(n)))
  if (!list.length) return ''
  const names = []
  for (const n of list) {
    const code = String(n).split('：')[0].trim()
    if (code && names.indexOf(code) < 0) names.push(code)
  }
  return names.length + ' 项：' + names.join('、')
}

// 多头止损位合理性判定。判据不是「高于现价」而是「高于现价且不低于成本」：
//   · 止损 < 成本且 > 现价 = 价格已经跌破止损，这是正常破位，必须照常提醒；
//   · 止损 >= 成本且 > 现价 = 数学上不成立，一定是配置错误
//     （典型来源：把观察期的买入区间下限误写进 position.stop）。
// 返回 { flag, reason }，flag 取值：
//   none         未设止损
//   ok           正常（含「已跌破但低于成本」的正常破位）
//   above_cost   高于成本但低于现价 —— 移动止损上移，仅提示不阻断
//   above_price  高于现价且不低于成本 —— 配置错误，不得判定「已跌破」、不得推止损提醒
function stopLevelFlag(effStop, price, cost) {
  const stop = Number(effStop)
  if (!Number.isFinite(stop) || stop <= 0) return { flag: 'none', reason: '未设止损' }
  const p = Number(price)
  const c = Number(cost)
  const hasPrice = Number.isFinite(p) && p > 0
  const costValid = Number.isFinite(c) && c > 0
  if (hasPrice && stop > p) {
    // 高于现价：只有同时不低于成本才是配置错误；否则是价格跌破止损的正常状态
    if (costValid && stop >= c) return { flag: 'above_price', reason: '止损位高于现价且不低于成本' }
    return { flag: 'ok', reason: '价格已跌破止损' }
  }
  if (costValid && stop >= c) return { flag: 'above_cost', reason: '止损位已上移至成本之上' }
  return { flag: 'ok', reason: '' }
}

// 从子代理 result 提取纯文本与推理过程（容错：非 JSON / 解析失败时原样当作 text）
function extractBoth(raw) {
  let s = raw
  if (typeof raw !== 'string') s = JSON.stringify(raw)
  try {
    const obj = JSON.parse(s)
    if (obj && Array.isArray(obj.output)) {
      const texts = obj.output.filter((b) => b && b.type === 'text' && b.text).map((b) => b.text)
      const reasons = obj.output.filter((b) => b && b.type === 'reasoning' && b.text).map((b) => b.text)
      if (texts.length) return { text: texts.join('\n'), reasoning: reasons.join('\n') }
    }
  } catch (e) { /* ignore */ }
  return { text: s, reasoning: '' }
}

// 从文本中收集完整绝对路径的 SVG 图表（E:/.../xxx.svg，去重、统一正斜杠）
function collectCharts(t) {
  const re = /E:[\\/][^\s"'<>]+?\.svg/gi
  const set = new Set()
  const m = String(t).match(re)
  if (m) m.forEach((x) => set.add(x.replace(/\\/g, '/')))
  return Array.from(set)
}

// 由角色简码数组构建分组：①选股∥消息∥波段 并行 → ②深度 → ③总判断（缺失角色跳过）
// roleMap 形如 { '选股': {name, persona}, '消息': {...}, '深度': {...}, '总判断': {...}, '波段': {...} }
// 显式 sequence 时：每个角色各成一段、严格按该顺序串行；sequence 中不属于本次 roles 的忽略，
// 未被 sequence 覆盖的角色按默认优先级补在末尾（不丢弃）。
// opts.parallelDeep=true（问题已明确指定标的时）：深度并入第一组与选股/消息/波段并行，
// 总判断仍在最后——深度对指定标的自己取数（fetch_pack/stockchart 一条命令），不必等上游候选名单。
function buildGroups(roleCodes, roleMap, sequence, opts) {
  const has = (c) => roleCodes.includes(c)
  const valid = (c) => typeof c === 'string' && has(c) && roleMap[c]
  const seq = Array.isArray(sequence)
    ? sequence.filter((c, i) => valid(c) && sequence.indexOf(c) === i)
    : []
  if (seq.length) {
    const groups = seq.map((c) => [roleMap[c]])
    ;['选股', '消息', '波段', '深度', '总判断'].forEach((c) => {
      if (valid(c) && !seq.includes(c)) groups.push([roleMap[c]])
    })
    return groups
  }
  const parallelDeep = opts && opts.parallelDeep === true
  const groups = []
  // 早盘异动：消息 → 选股 串行接力；其余模式仍沿用选股∥消息∥波段并行
  if (roleCodes.length === 2 && has('消息') && has('选股')) return [[roleMap['消息']], [roleMap['选股']]]
  const a = []
  if (has('选股')) a.push(roleMap['选股'])
  if (has('消息')) a.push(roleMap['消息'])
  if (has('波段')) a.push(roleMap['波段'])
  if (a.length) groups.push(a)
  if (has('深度')) {
    if (parallelDeep && groups.length >= 1) groups[0].push(roleMap['深度'])
    else groups.push([roleMap['深度']])
  }
  if (has('总判断')) groups.push([roleMap['总判断']])
  return groups
}

// 仅允许 loopback + 同源浏览器访问（常规插件路由安全围栏）
//
// 2026-11-28 起额外放行「同网段私有地址」：手机直连工作台上传持仓截图是用户显式选择的方式，
// 而网络可达性本身由 webserver 的 host 绑定控制——host 仍是 127.0.0.1 时外部根本连不进来，
// 只有用户主动改成 0.0.0.0（tools/switch-host.ps1 lan）才会暴露。此时同源校验依旧生效。
const PRIVATE_IPV4_RE = /^(?:::ffff:)?(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/
function isLoopbackRequest(request) {
  const address = String(request.socket.remoteAddress || '')
  const isLoopback = address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
  // 来源可以是本机，或同网段私有地址（只有 host 绑 0.0.0.0 时才连得进来）；公网来源一律拒绝
  if (!isLoopback && !PRIVATE_IPV4_RE.test(address)) return false
  const host = request.headers.host
  if (typeof host !== 'string') return false
  let hostUrl
  try {
    hostUrl = new URL(`http://${host}`)
  } catch {
    return false
  }
  // Host 头必须是本机或私有地址（防 DNS rebinding / 跨站伪造 Host）
  const hostIsLocal = hostUrl.hostname === '127.0.0.1' || hostUrl.hostname === 'localhost' || hostUrl.hostname === '[::1]'
  if (!hostIsLocal && !PRIVATE_IPV4_RE.test(hostUrl.hostname)) return false
  if (request.headers['sec-fetch-site'] === 'cross-site') return false
  const origin = request.headers.origin
  if (origin === undefined) return true
  try {
    return new URL(origin).host === hostUrl.host
  } catch {
    return false
  }
}

// 「打开浏览器显示」：只接受 loopback Host（防参数注入），返回各平台调用默认浏览器的命令
function browserOpenCommand(platform, host) {
  if (typeof host !== 'string' || !/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i.test(host)) return null
  const url = 'http://' + host + '/dsh-invest/app'
  if (platform === 'win32') return { cmd: 'cmd', args: ['/c', 'start', '', url], url }
  if (platform === 'darwin') return { cmd: 'open', args: [url], url }
  return { cmd: 'xdg-open', args: [url], url }
}

// 系统默认浏览器没有 DSH 登录 Cookie：仅对本机回环来源放行插件路由，其余来源保持 DSH 登录校验
function localAnonymousAuth(request) {
  const address = String((request && request.socket && request.socket.remoteAddress) || '')
  const host = String((request && request.headers && request.headers.host) || '')
  const loopback = address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
  return loopback && /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i.test(host) ? 'anonymous' : 'required'
}

// 耗时格式化（毫秒 → 秒字符串，空值返回空串）
const fmt = (ms) => (ms === undefined || ms === null || ms === '') ? '' : (ms / 1000).toFixed(1) + 's'

// Markdown 表格分隔行判断（| --- | :---: | 等）
const isSepRow = (cells) => cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c))

// 把 Markdown 文本拆成 text/table 块（| 开头的连续行视为表格，分隔行丢弃）
function splitBlocks(text) {
  const lines = String(text).split('\n')
  const blocks = []
  let curText = []
  let curTable = []
  const flushText = () => { if (curText.length) { blocks.push({ kind: 'text', text: curText.join('\n') }); curText = [] } }
  const flushTable = () => { if (curTable.length) { blocks.push({ kind: 'table', rows: curTable }); curTable = [] } }
  for (const line of lines) {
    const t = line.trim()
    if (t.length > 2 && t.charAt(0) === '|' && t.charAt(t.length - 1) === '|') {
      const cells = t.slice(1, -1).split('|').map((c) => c.trim())
      if (isSepRow(cells)) continue
      flushText()
      curTable.push(cells)
    } else {
      flushTable()
      curText.push(line)
    }
  }
  flushText()
  flushTable()
  return blocks
}

// 从文本提取 A 股代码（排除时间戳、hex、8 位日期；转债/基金不入索引）
function extractInvestCodes(text) {
  const re = /(?<![\dA-Za-z_])(?:sh|sz|bj)?(\d{6})(?:\.(SH|SZ|BJ))?(?![\dA-Za-z_])/gi
  const out = []
  const seen = new Set()
  let m
  while ((m = re.exec(String(text || '')))) {
    const digits = m[1]
    let suffix = m[2] ? m[2].toUpperCase() : ''
    if (!suffix) {
      if (/^[69]/.test(digits)) suffix = 'SH'
      else if (/^[023]/.test(digits)) suffix = 'SZ'
      else if (/^[48]/.test(digits)) suffix = 'BJ'
      else continue
    }
    const code = digits + '.' + suffix
    if (!seen.has(code)) { seen.add(code); out.push(code) }
  }
  return out
}

// 解析角色报告末尾的【结论结构化】{"code":...} 行；坏行跳过，不影响主流程
function parseConclusionBlocks(text) {
  const out = []
  const s = String(text || '')
  const marker = '【结论结构化】'
  let i = 0
  while ((i = s.indexOf(marker, i)) >= 0) {
    let j = i + marker.length
    while (j < s.length) {
      const cc = s.charCodeAt(j)
      if (cc === 32 || cc === 9 || cc === 10 || cc === 13 || cc === 42 || cc === 96) j++
      else break
    }
    if (s.charAt(j) !== '{') { i += marker.length; continue }
    let depth = 0, inStr = false, esc = false, end = -1
    for (let k = j; k < s.length; k++) {
      const c = s.charAt(k)
      if (esc) { esc = false; continue }
      if (c.charCodeAt(0) === 92) { esc = true; continue }
      if (inStr) { if (c === '"') { inStr = false } continue }
      if (c === '"') { inStr = true; continue }
      if (c === '{') { depth++ } else if (c === '}') { depth--; if (depth === 0) { end = k; break } }
    }
    if (end > 0) {
      try {
        const obj = JSON.parse(s.slice(j, end + 1))
        if (obj && typeof obj.code === 'string' && obj.code) out.push(obj)
      } catch (e) { /* 坏 JSON 忽略 */ }
    }
    i += marker.length
  }
  return out
}

// 结论归一（P0 执行契约）：立场别名收敛、期限校验、触发条件结构化
// 为什么集中在一处：结论库同时有「看多/买入」「观察/观望」「减仓/回避」等写法，
// 消费方（方向统计、档案同步、行动层）各猜一遍必然对不上；期限与触发条件此前根本没结构，
// 行动层无法判断「等什么、等到哪天」。诊断信息随值返回，调用方决定是写库还是报给用户。
const STANCE_ALIASES = {
  看多: '看多', 买入: '看多', 加仓: '看多', 看涨: '看多', 增持: '看多', 做多: '看多',
  观察: '观察', 观望: '观察', 中性: '观察', 等待: '观察', 关注: '观察',
  持有: '持有', 继续持有: '持有', 持仓: '持有', 不加仓: '持有',
  减仓: '减仓', 减持: '减仓', 回避: '减仓', 降低仓位: '减仓', 部分减仓: '减仓', 部分减持: '减仓',
  离场: '离场', 卖出: '离场', 清仓: '离场', 退出: '离场',
  拒绝: '拒绝', 拒绝买入: '拒绝', 不买: '拒绝', 放弃: '拒绝',
}
const STANCE_SPLIT_RE = /[/／、，,；;+&]|\s*并\s*/
const TRIGGER_KINDS = ['zone', 'pullback_confirm']

const pad2 = (n) => (n < 10 ? '0' : '') + n

// 只接受真实存在的日历日；2026-02-30 / 2026-13-01 / 「下周三」一律拒绝，不猜
function normalizeYmd(raw) {
  const s = String(raw == null ? '' : raw).trim()
  // 带分隔符（2026-12-31 / 2026/12/31 / 2026年12月31日）或纯 8 位（20261231）；
  // 6 位（202611）既不是完整日期也没有分隔，不许按 2026-01-01 猜
  const m = s.match(/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/) || s.match(/^(\d{4})(\d{2})(\d{2})$/)
  if (!m) return null
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3])
  if (mo < 1 || mo > 12 || d < 1) return null
  const dt = new Date(y, mo - 1, d)
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null
  return y + '-' + pad2(mo) + '-' + pad2(d)
}

const toNum = (v) => {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

// 触发条件：zone（价格落到区间）/ pullback_confirm（突破后回踩确认，须带 reference 参考位）
// 无依据不造条件：买区与 trigger 都没有时返回 null，不算错误
function normalizeTrigger(raw, buyLow, buyHigh, issues) {
  let src = raw
  if (src === undefined || src === null) {
    const low = toNum(buyLow), high = toNum(buyHigh)
    if (low === null && high === null) return null
    src = { kind: 'zone', low, high }
  }
  if (typeof src === 'string') {
    try { src = JSON.parse(src) } catch (e) { issues.push('trigger 无法解析为对象，已丢弃'); return null }
  }
  if (!src || typeof src !== 'object' || Array.isArray(src)) { issues.push('trigger 不是对象，已丢弃'); return null }
  const kind = String(src.kind || '').trim()
  if (TRIGGER_KINDS.indexOf(kind) < 0) { issues.push('trigger.kind 只能是 ' + TRIGGER_KINDS.join('/') + '，收到「' + kind + '」，已丢弃'); return null }
  const rawRef = src.reference
  const refProvided = rawRef !== undefined && rawRef !== null && String(rawRef).trim() !== ''
  const low = toNum(src.low), high = toNum(src.high), reference = toNum(rawRef)
  if (low === null || high === null) { issues.push('trigger 缺少 low/high 价格，已丢弃'); return null }
  // 非正价格会变成「现价永远落在区间内」的假买入信号，必须挡在入库前
  if (!(low > 0) || !(high > 0)) { issues.push('trigger 价格必须大于 0，收到 low=' + low + '、high=' + high + '，已丢弃'); return null }
  if (low >= high) { issues.push('trigger 区间下沿 ' + low + ' 不小于上沿 ' + high + '，已丢弃'); return null }
  // 缺参考位只是信息不全：保留区间，reference 留空，让计划照常入库
  if (kind === 'pullback_confirm' && !refProvided) return { kind, low, high, reference: null }
  // 0/-5/NaN/Infinity 不是突破位：按无参考位处理，区间照常保留，只留非致命诊断
  if (kind === 'pullback_confirm' && !(reference > 0)) {
    issues.push('trigger.reference 不是有效正数（收到 ' + String(rawRef) + '），按无参考位处理，区间保留')
    return { kind, low, high, reference: null }
  }
  return { kind, low, high, reference: kind === 'pullback_confirm' ? reference : null }
}

// 返回 { conclusion, issues }：conclusion 为 null 表示这条结论不可用（缺 code 等硬伤）
function normalizeConclusion(obj) {
  const issues = []
  // notices：不影响结论可用性的提示（如买入计划待补），与 issues（数据有问题/被丢弃）分开，免得调用方把提示当错误
  const notices = []
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { conclusion: null, issues: ['结论不是对象，已丢弃'], notices }
  const code = String(obj.code || '').trim().toUpperCase()
  if (!code) return { conclusion: null, issues: ['结论缺少 code，已丢弃'], notices }
  const out = Object.assign({}, obj, { code })

  const rawStance = String(obj.stance == null ? '' : obj.stance).trim()
  const composite = STANCE_SPLIT_RE.test(rawStance)
  let stance = STANCE_ALIASES[rawStance] || null
  // 复合写法兜底（2026-12-03 B）：按分隔符拆词逐个查别名，
  // 只有所有子词都识别、且收敛到同一个六态时才采用（「减仓/回避」→ 减仓）。
  // 「持有/部分减仓」这类两个不同动作的写法仍不猜，维持 null + composite。
  if (!stance && composite) {
    const tokens = rawStance.split(STANCE_SPLIT_RE).map((s) => s.trim()).filter(Boolean)
    const mapped = tokens.map((t) => STANCE_ALIASES[t] || null)
    if (tokens.length > 1 && mapped.every(Boolean) && new Set(mapped).size === 1) stance = mapped[0]
  }
  out.stance = stance
  if (!stance) {
    out.stance_raw = rawStance || null
    // 复合写法（持有/部分减仓、减仓/回避）不按首词猜：主立场必须是单一枚举，动作细节走 action_note
    if (composite) out.stance_composite = true
    issues.push(composite
      ? '立场「' + rawStance + '」是复合写法：主立场只能是单一枚举（看多/观察/持有/减仓/离场/拒绝），动作细节写进 action_note；不按首词猜测'
      : '立场「' + (rawStance || '空') + '」不在六态内（看多/观察/持有/减仓/离场/拒绝）')
  } else if (composite) {
    // 收敛成功的复合写法：主立场可用，但原文与「复合」标记仍要留痕，界面/审计能看出这不是模型直接写的六态。
    out.stance_raw = rawStance
    out.stance_composite = true
  } else { delete out.stance_raw; delete out.stance_composite }

  // 动作说明：只是展示用的短文本，不参与任何判定；非字符串丢弃，超长截断
  if (typeof obj.action_note === 'string' && obj.action_note.trim()) out.action_note = obj.action_note.trim().slice(0, 80)
  else delete out.action_note

  const rawUntil = obj.watch_until
  if (rawUntil === undefined || rawUntil === null || String(rawUntil).trim() === '') out.watch_until = null
  else {
    const ymd = normalizeYmd(rawUntil)
    out.watch_until = ymd
    if (!ymd) issues.push('期限「' + String(rawUntil).slice(0, 20) + '」不是合法日期（要 YYYY-MM-DD）')
  }

  out.trigger = normalizeTrigger(obj.trigger, obj.buy_low, obj.buy_high, issues)
  // 新增仓位计划（看多/观察）才要求触发条件与有效期；持有/减仓/离场/拒绝不因此被判无效。
  // 只提示「待补」，绝不用买区或默认交易日数补造
  if (stance === '看多' || stance === '观察') {
    const miss = []
    if (!out.trigger) miss.push('触发条件')
    if (!out.watch_until) miss.push('有效期')
    if (miss.length) notices.push('买入计划待补：缺少' + miss.join('、') + '（不补造，行动卡将提示待补）')
  }
  // 买区与最终 trigger 对齐：trigger 被丢（倒挂等）时买区一并置空，
  // 否则库里留着半截旧区间，行动层仍会按它报警
  // 只在观察/看多计划（或显式给了 trigger）时对齐；持有期的买区是加仓区，
  // 由档案同步的区间校验与审计处理，不在这里抹平
  const planStance = stance === '观察' || stance === '看多' || obj.trigger != null
  if (out.trigger) { out.buy_low = out.trigger.low; out.buy_high = out.trigger.high }
  else if (planStance && ('buy_low' in out || 'buy_high' in out)) { out.buy_low = null; out.buy_high = null }
  return { conclusion: out, issues, notices }
}

// 东财交割单 CSV 解析（成交流水）：取每只股票最新「股份余额」，成本按买入加权均价估算
function parseEastmoneyCsv(text) {
  const rows = []
  let row = [], cell = '', quoted = false
  const s = String(text || '').replace(/^\uFEFF/, '')
  for (let i = 0; i <= s.length; i++) {
    const c = i < s.length ? s[i] : '\n'
    if (c === '"') {
      if (quoted && s[i + 1] === '"') { cell += '"'; i++ } else quoted = !quoted
    } else if (c === ',' && !quoted) { row.push(cell); cell = '' }
    else if ((c === '\n' || c === '\r') && !quoted) {
      if (c === '\r' && s[i + 1] === '\n') i++
      row.push(cell); cell = ''
      if (row.some((x) => x.trim())) rows.push(row)
      row = []
    } else cell += c
  }
  const clean = (v) => String(v == null ? '' : v).trim().replace(/^=\s*/, '').replace(/"/g, '').trim()
  const num = (v) => { const n = Number(clean(v)); return Number.isFinite(n) ? n : null }
  const codeOf = (v, market) => {
    const d = clean(v).replace(/\D/g, '')
    if (!/^\d{6}$/.test(d)) return ''
    const m = clean(market)
    if (m.includes('沪')) return d + '.SH'
    if (m.includes('深')) return d + '.SZ'
    if (m.includes('北')) return d + '.BJ'
    if (/^[69]/.test(d)) return d + '.SH'
    if (/^[023]/.test(d)) return d + '.SZ'
    if (/^159/.test(d)) return d + '.SZ'
    if (/^[458]/.test(d)) return d + '.SH'
    return ''
  }
  if (!rows.length) return { positions: [], account: {}, warnings: ['CSV 无有效数据'] }
  const header = rows[0].map(clean)
  const col = (names, fallback) => {
    const i = header.findIndex((h) => names.includes(h))
    return i >= 0 ? i : fallback
  }
  const idx = {
    date: col(['发生日期', '交收日期', '成交日期'], 0), time: col(['发生时间', '成交时间'], 2),
    code: col(['证券代码'], 3), name: col(['证券名称'], 4), type: col(['交易类别', '摘要', '业务名称'], 5),
    qty: col(['成交数量'], 6), price: col(['成交均价'], 7),
    balance: col(['股份余额', '股票余额'], 14), cash: col(['资金余额'], 15),
    market: col(['交易市场', '市场'], 19),
  }
  const trades = []
  for (const r of rows.slice(1)) {
    const code = codeOf(r[idx.code], r[idx.market])
    if (!code) continue
    const date = clean(r[idx.date])
    const time = clean(r[idx.time])
    trades.push({
      code, name: clean(r[idx.name]), type: clean(r[idx.type]),
      qty: num(r[idx.qty]) || 0, price: num(r[idx.price]) || 0,
      balance: num(r[idx.balance]), cash: num(r[idx.cash]),
      date, time, sortKey: date.replace(/\D/g, '') + time.replace(/\D/g, ''),
    })
  }
  const groups = new Map()
  for (const t of trades) {
    if (!groups.has(t.code)) groups.set(t.code, [])
    groups.get(t.code).push(t)
  }
  const positions = []
  let cash = null
  let latestSort = ''
  let latestName = ''
  for (const t of trades) if (t.cash !== null && t.sortKey >= latestSort) { latestSort = t.sortKey; cash = t.cash; latestName = t.type }
  for (const [code, list] of groups) {
    list.sort((a, b) => a.sortKey.localeCompare(b.sortKey))
    let qty = 0, cost = 0
    for (const t of list) {
      if (t.type.includes('买入')) {
        const next = qty + t.qty
        cost = next > 0 ? (qty * cost + t.qty * t.price) / next : 0
        qty = next
      } else if (t.type.includes('卖出')) {
        qty = Math.max(0, qty - t.qty)
        if (qty === 0) cost = 0
      }
    }
    const latest = list[list.length - 1]
    const shares = latest.balance !== null ? latest.balance : qty
    if (shares > 0) positions.push({
      code, name: latest.name, pool: '实盘', source: 'eastmoney-csv',
      shares, weight_pct: null, cost: cost > 0 ? Math.round(cost * 1000) / 1000 : latest.price,
      status: '持有', stop: null, target: null, note: '',
    })
  }
  const dates = trades.map((t) => t.date).filter(Boolean).sort()
  const warnings = ['成本价为交割单买入加权均价估算；若导出区间不含完整历史，请在确认页人工修正。']
  if (latestName) warnings.push('现金取最后一笔「' + latestName + '」后的资金余额。')
  return {
    positions,
    account: cash === null ? {} : { cash },
    warnings,
    meta: { trades: trades.length, firstDate: dates[0] || '', lastDate: dates[dates.length - 1] || '' },
  }
}

// 工作台静态服务路径校验：必须位于指定根目录内，且拒绝 .. 目录穿越
function isSafeServePath(p, root) {
  const s = String(p || '')
  return s.length > 0 && !s.includes('..') && s.startsWith(String(root || ''))
}

// —— 对比页（v0.77.x）实时价选取 ——
// 口径：只有「不早于该票 as-of 交易日」的实时价才允许覆盖收盘价。
// 更旧、无时间、时间无法解析、价格非法、或不在本次对比里的票，一律丢弃——
// 宁可退回日线收盘，也不能拿更旧的价格盖掉较新的收盘。
// 时间串兼容腾讯的 20261125103000 与 2026-11-25 10:30:00 两种写法，取前 8 位数字比日期。
function pickLiveQuotes(stocks, quotes) {
  const out = {}
  const list = Array.isArray(stocks) ? stocks : []
  const qs = Array.isArray(quotes) ? quotes : []
  const digits = (v) => String(v == null ? '' : v).replace(/\D/g, '')
  for (const s of list) {
    const code = String((s && s.code) || '')
    const asof = digits((s && s.asof) || '').slice(0, 8)
    const want = digits(code).slice(0, 6)
    if (!code || asof.length !== 8 || want.length !== 6) continue
    for (const q of qs) {
      if (!q || digits(q.code).slice(0, 6) !== want) continue
      const price = Number(q.price)
      if (!Number.isFinite(price) || price <= 0) continue
      const time = String(q.time == null ? '' : q.time)
      const day = digits(time).slice(0, 8)
      if (day.length !== 8 || day < asof) continue
      const chg = (q.change_pct === null || q.change_pct === undefined || q.change_pct === '') ? null : Number(q.change_pct)
      out[code] = { price, chg_pct: Number.isFinite(chg) ? chg : null, time }
      break
    }
  }
  return out
}

// 图表路径白名单：与 /api/dsh-invest/chart 同一口径（svg/png、拒绝 ..、必须落在 charts 目录内），
// 供服务端在把脚本产出的图交给前端之前先过滤一遍。
function isSafeChartPath(p, chartsDir) {
  const norm = (v) => String(v == null ? '' : v).replace(/\\/g, '/')
  const wanted = norm(p)
  const dir = norm(chartsDir)
  if (!wanted || !dir) return false
  if (!/\.(svg|png)$/i.test(wanted)) return false
  if (/(^|\/)\.\.(\/|$)/.test(wanted)) return false
  return wanted.startsWith(dir.endsWith('/') ? dir : dir + '/')
}

// 规则版解释：模型超时/不可用时的兜底，保证「超时不等于没内容」。
// 只用同口径事实与规则判定，不做任何模型推断；价格一律用对比页的现价口径。
function buildCompareRuleAnswer(facts, reason) {
  const f = facts || {}
  const stocks = Array.isArray(f.stocks) ? f.stocks : []
  const verdict = f.verdict || {}
  const dims = Array.isArray(verdict.dims) ? verdict.dims : []
  const gates = Array.isArray(verdict.gates) ? verdict.gates : []
  const score = verdict.score || {}
  const nameOf = (code) => {
    const hit = stocks.find((x) => x && x.code === code)
    return (hit && hit.name) || code || '不判'
  }
  const num = (v, d) => {
    const n = Number(v)
    if (v === null || v === undefined || !Number.isFinite(n)) return '—'
    return n.toLocaleString('zh-CN', { minimumFractionDigits: d, maximumFractionDigits: d })
  }
  const hard = gates.filter((g) => g && g.level !== 'info')
  const leader = stocks.slice().sort((a, b) => (score[b.code] || 0) - (score[a.code] || 0))[0]
  const lines = []
  lines.push('【规则版解释（模型未返回：' + String(reason || '未知原因') + '）】以下全部由同口径事实与规则直接生成，不含模型推断。')
  lines.push('① 结论卡：' + (verdict.tied ? '六维打平' : (leader ? nameOf(leader.code) + ' 领先' : '无法判定'))
    + '；' + (hard.length ? hard.length + ' 条硬约束需先处理' : '没有触发硬约束') + '。')
  lines.push('② 维度胜负：' + (dims.length
    ? dims.map((d) => ((d && d.label) || '—') + '→' + (d && d.winner ? nameOf(d.winner) : ((d && d.note) || '不判'))).join('；')
    : '无') + '。')
  if (hard.length) lines.push('③ 硬约束：' + hard.map((g) => '[' + g.rule + ']' + g.name + '：' + g.text).join(' / '))
  lines.push((hard.length ? '④' : '③') + ' 计划：' + stocks.map((s) => {
    const p = (s && s.plan) || {}
    return (s && s.name) + ' 现价 ' + num(s && s.price, 3)
      + '、止损 ' + (p.eff_stop === null || p.eff_stop === undefined ? '未设' : num(p.eff_stop, 3))
      + '、目标 ' + (p.target === null || p.target === undefined ? '未设' : num(p.target, 3))
      + '、赔率 ' + (p.odds === null || p.odds === undefined ? '—' : num(p.odds, 2) + ':1')
  }).join('；') + '。')
  lines.push((hard.length ? '⑤' : '④') + ' 失效条件：'
    + stocks.map((s) => (s && s.name) + '：' + (((s && s.plan) || {}).invalidate_if || '未登记')).join('；') + '。')
  return lines.join('\n')
}

// 语义化版本比较（v0.50.0）：a 比 b 新返回 1，相同 0，更旧 -1。忽略前缀 v 与 prerelease 后缀。
// 只用于「有没有新版」判断，不参与任何依赖解析。
// 注意：本函数必须留在 src/ 里 —— 曾经只存在于 lib/pure.js 的产品中，
// 一次 `node tools/build.js` 就把它冲掉，导致 index.js 报
// `does not provide an export named 'cmpVersion'`，整个插件加载失败。
function cmpVersion(a, b) {
  const norm = (v) => String(v || '').trim().replace(/^v/i, '').split('-')[0]
    .split('.').map((n) => parseInt(n, 10) || 0)
  const x = norm(a), y = norm(b)
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const p = x[i] || 0, q = y[i] || 0
    if (p > q) return 1
    if (p < q) return -1
  }
  return 0
}

// 主题集中度（v0.52）：把持仓按 themes.json 的主题归类，算各主题权重与超限情况。
// 纯函数无 IO：positions 来自账本，themesDoc 来自 .dsh-invest/store/themes.json。
// 口径：① 一票可属多个主题 → 计入每个所属主题（取最严）；② exempt 内宽基ETF/指数不计入上限；
// ③ 无法归类或市值缺失的标的进 unclassified 并单列，绝不当 ok（宁可报脏也不能假装查过）。
function computeThemeExposure(positions, themesDoc, totalAsset) {
  const list = Array.isArray(positions) ? positions : []
  const doc = (themesDoc && typeof themesDoc === 'object') ? themesDoc : null
  const caps = (doc && doc.caps && typeof doc.caps === 'object') ? doc.caps : {}
  const themePct = (typeof caps.theme_pct === 'number' && caps.theme_pct > 0) ? caps.theme_pct : 40

  let total = (typeof totalAsset === 'number' && Number.isFinite(totalAsset) && totalAsset > 0) ? totalAsset : null

  const mvOf = (p) => {
    const mv = Number(p.market_value)
    if (Number.isFinite(mv) && mv > 0) return mv
    const sh = Number(p.shares), px = Number(p.current_price)
    if (Number.isFinite(sh) && Number.isFinite(px) && sh > 0 && px > 0) return sh * px
    return null
  }
  const norm = (c) => String(c || '').toUpperCase().trim()

  const themes = (doc && doc.themes && typeof doc.themes === 'object') ? doc.themes : {}
  const codeToThemes = Object.create(null)
  for (const name of Object.keys(themes)) {
    const codes = (themes[name] && Array.isArray(themes[name].codes)) ? themes[name].codes : []
    for (const c of codes) {
      const k = norm(c)
      if (!k) continue
      if (!codeToThemes[k]) codeToThemes[k] = []
      if (!codeToThemes[k].includes(name)) codeToThemes[k].push(name)
    }
  }
  const exemptSrc = (doc && doc.exempt && Array.isArray(doc.exempt.codes)) ? doc.exempt.codes : []
  const exempt = new Set(exemptSrc.map(norm))

  const mvByTheme = Object.create(null)
  const holdersByTheme = Object.create(null)
  for (const name of Object.keys(themes)) { mvByTheme[name] = 0; holdersByTheme[name] = [] }

  let marketValue = 0
  const unclassified = []
  for (const p of list) {
    if (!p || typeof p !== 'object') continue
    const code = norm(p.code)
    const mv = mvOf(p)
    if (mv === null) { if (code) unclassified.push(code); continue }
    marketValue += mv
    if (exempt.has(code)) continue
    const names = codeToThemes[code]
    if (!names || !names.length) { unclassified.push(code); continue }
    for (const n of names) { mvByTheme[n] += mv; holdersByTheme[n].push(code) }
  }
  if (total === null) total = marketValue > 0 ? marketValue : null

  const rows = Object.keys(themes).map((name) => {
    const mv = Math.round(mvByTheme[name] * 100) / 100
    const weight = (total && total > 0) ? Math.round((mv / total) * 10000) / 100 : null
    const over = (weight === null) ? null : Math.round((weight - themePct) * 100) / 100
    let level = 'ok'
    if (weight === null) level = 'unknown'
    else if (weight > themePct) level = 'bad'
    else if (weight > themePct * 0.9) level = 'warn'
    return { name, mv, weight_pct: weight, cap_pct: themePct, over_pct: over, level, codes: holdersByTheme[name].slice() }
  }).sort((a, b) => b.mv - a.mv)

  // code → 所属主题名（含**未持有**的成员）：门禁要能判断「这只空仓股属于哪个已满主题」，
  // 只靠持仓反推是不够的——那会把所有新建仓机会都放过。
  const members = {}
  for (const k of Object.keys(codeToThemes)) members[k] = codeToThemes[k].slice()

  return {
    checked: Object.keys(themes).length > 0,
    cap_pct: themePct,
    total_asset: total,
    market_value: Math.round(marketValue * 100) / 100,
    themes: rows,
    members,
    over: rows.filter((r) => r.level === 'bad').map((r) => r.name),
    unclassified: Array.from(new Set(unclassified)),
  }
}

// 账本持仓的计算列（权重口径唯一来源）。权重分母：现金 + Σ市值 优先（随刷新现价一起动），
// 缺现金或全部取不到现价时回退导入快照 total_asset。与 web/src/holdings.ts 的
// holdingsTotalAsset 同一口径——改这里就要同步改那里，否则界面与提示词又是两个权重。
function recalcPositions(positions, account) {
  const num = (v) => (v === null || v === undefined || v === '') ? null : (Number.isFinite(Number(v)) ? Number(v) : null)
  const round2 = (n) => Math.round(n * 100) / 100
  const round3 = (n) => Math.round(n * 1000) / 1000
  const acc = (account && typeof account === 'object') ? account : {}
  const list = Array.isArray(positions) ? positions : []
  const partial = list.map((p) => {
    const shares = num(p && p.shares)
    const cp = num(p && p.current_price)
    const cost = num(p && p.cost)
    return {
      p,
      market_value: (shares !== null && cp !== null) ? round2(shares * cp) : null,
      pnl: (shares !== null && cp !== null && cost !== null) ? round2(shares * (cp - cost)) : null,
      pnl_pct: (cp !== null && cost !== null && cost > 0) ? round3((cp - cost) / cost * 100) : null,
    }
  })
  const cash = num(acc.cash)
  const hasMarket = partial.some((x) => x.market_value !== null)
  let totalAsset = (cash !== null && hasMarket)
    ? cash + partial.reduce((s, x) => s + (x.market_value || 0), 0)
    : null
  if (!(totalAsset !== null && totalAsset > 0)) totalAsset = num(acc.total_asset)
  return partial.map(({ p, market_value, pnl, pnl_pct }) => Object.assign({}, p, {
    market_value, pnl, pnl_pct,
    weight_pct: (market_value !== null && totalAsset !== null && totalAsset > 0)
      ? round2(market_value / totalAsset * 100) : null,
  }))
}

// 买卖的现金结算（口径唯一来源）。清仓/减仓按成交价把钱退回现金——成交价优先用用户填的，
// 没填用现价，现价也没有就用成本（保本，总资产仍不变）；建仓/加仓按成本价从现金里扣。
// 现金为 null 时不动账户，只把明细交给调用方去提示。total_asset 由调用方在 recalcPositions
// 之后用 syncAccountTotal 同步，这里不碰。
function settleHoldings(prevPositions, nextPositions, account, sellPrices) {
  const num = (v) => (v === null || v === undefined || v === '') ? null : (Number.isFinite(Number(v)) ? Number(v) : null)
  const round2 = (n) => Math.round(n * 100) / 100
  const key = (p) => String((p && p.code) || '').toUpperCase().trim()
  const prev = new Map()
  for (const p of Array.isArray(prevPositions) ? prevPositions : []) { const k = key(p); if (k) prev.set(k, p) }
  const next = new Map()
  for (const p of Array.isArray(nextPositions) ? nextPositions : []) { const k = key(p); if (k) next.set(k, p) }
  const prices = (sellPrices && typeof sellPrices === 'object') ? sellPrices : {}
  const settlements = []
  const warnings = []
  let cashDelta = 0
  for (const code of new Set([...prev.keys(), ...next.keys()])) {
    const before = prev.get(code)
    const after = next.get(code)
    const prevShares = before ? (num(before.shares) || 0) : 0
    const nextShares = after ? (num(after.shares) || 0) : 0
    const delta = nextShares - prevShares
    if (delta === 0) continue
    const name = String((after && after.name) || (before && before.name) || '')
    const label = code + (name ? ' ' + name : '')
    if (delta < 0) {
      const sold = Math.abs(delta)
      const userPrice = num(prices[code])
      const cur = before ? num(before.current_price) : null
      const cost = before ? num(before.cost) : null
      const price = userPrice !== null ? userPrice : (cur !== null ? cur : cost)
      const source = userPrice !== null ? 'user' : (cur !== null ? 'current' : (cost !== null ? 'cost' : null))
      if (price === null) { warnings.push(label + ' 卖出 ' + sold + ' 股，但既无成交价也无现价/成本，现金未结算，请手工核对'); continue }
      const amount = round2(sold * price)
      cashDelta += amount
      settlements.push({ code, name, side: 'sell', shares: sold, price, price_source: source, amount })
    } else {
      const cost = after ? num(after.cost) : null
      const cur = after ? num(after.current_price) : null
      const price = cost !== null ? cost : cur
      const source = cost !== null ? 'cost' : (cur !== null ? 'current' : null)
      if (price === null) { warnings.push(label + ' 新增 ' + delta + ' 股，但既无成本也无现价，现金未扣减，请手工核对'); continue }
      const amount = round2(delta * price)
      cashDelta -= amount
      settlements.push({ code, name, side: 'buy', shares: delta, price, price_source: source, amount: -amount })
    }
  }
  const acc = (account && typeof account === 'object') ? account : {}
  const cash = num(acc.cash)
  if (cash === null && settlements.length) warnings.push('账本没有可用现金（account.cash 为空），本次结算未写入现金，请手工补录')
  const settled = cash === null ? null : round2(cash + cashDelta)
  const nextAccount = cash === null ? Object.assign({}, acc) : Object.assign({}, acc, { cash: settled, available_cash: settled })
  return { account: nextAccount, settlements, warnings, cashDelta: cash === null ? null : round2(cashDelta) }
}

// 结算后把导入快照口径的 total_asset 同步成「现金 + Σ市值」：否则 holdings.py 的权重分母、
// 提示词与悟道看到的总资产都停在清仓前的旧值。任一持仓取不到现价时不动（宁可留旧值也不造数）。
function syncAccountTotal(account, positions) {
  const num = (v) => (v === null || v === undefined || v === '') ? null : (Number.isFinite(Number(v)) ? Number(v) : null)
  const acc = (account && typeof account === 'object') ? account : {}
  const cash = num(acc.cash)
  if (cash === null) return Object.assign({}, acc)
  const mvs = (Array.isArray(positions) ? positions : []).map((p) => num(p && p.market_value))
  if (mvs.some((v) => v === null)) return Object.assign({}, acc)
  const total = Math.round((cash + mvs.reduce((s, v) => s + v, 0)) * 100) / 100
  return Object.assign({}, acc, { total_asset: total })
}

// 观察标的「已经没用」的规则判定（零成本、确定性）。命中任一条就打标，状态仍由用户决定：
//   far        现价高出买区上沿 ≥ farPct，且已连续 farDays 个日检日（monitor.stale_days 由日检维护）
//   expired    观察期限 watch_until 已过期
//   incomplete 缺触发条件或缺有效期——日检与行动层都无法判断，等于挂着空计划
function staleWatchReason(item, opts) {
  const o = (opts && typeof opts === 'object') ? opts : {}
  const farPct = Number.isFinite(Number(o.farPct)) ? Number(o.farPct) : 20
  const farDays = Number.isFinite(Number(o.farDays)) ? Number(o.farDays) : 5
  const today = normalizeYmd(o.today) || String(o.today || localYmd())
  const it = (item && typeof item === 'object') ? item : {}
  if (String(it.state || '') !== '观察') return null
  const w = it.watch || {}
  const m = it.monitor || {}
  const num = (v) => (v === null || v === undefined || v === '') ? null : (Number.isFinite(Number(v)) ? Number(v) : null)
  const price = num(m.current_price)
  const anchor = num(w.buy_high) !== null ? num(w.buy_high) : num(w.buy_low)
  const dist = (price !== null && anchor !== null && anchor > 0)
    ? Math.round(((price - anchor) / anchor) * 10000) / 100 : null
  const reasons = []
  if (dist !== null && dist >= farPct && (num(m.stale_days) || 0) >= farDays) {
    reasons.push({ kind: 'far', dist_pct: dist, since: normalizeYmd(m.stale_since) || String(m.stale_since || today), days: num(m.stale_days) || 0 })
  }
  // 观察期限必须先归一成 YYYY-MM-DD 再比：localYmd() 是紧凑的 20261204，直接字符串比会把 2026-12-31 判成已过期
  const until = normalizeYmd(w.watch_until)
  if (until && until < today) reasons.push({ kind: 'expired', watch_until: until })
  if (!w.trigger || !until) reasons.push({ kind: 'incomplete' })
  return reasons.length ? reasons : null
}

/** 图表展示顺序：技术面 → 基本面 → 组合；未知文件名排最后 */
const CHART_ORDER = ['candle', 'osc', 'flow', 'macd', 'price', 'pct', 'radar', 'bar', 'pie', 'compare', 'portfolio']
function chartRank(p) {
  const s = String(p)
  const base = s.split(/[\\/]/).pop()
  // 先看后缀（600519_SH_candle.svg → candle），再看整名开头（portfolio_weight.svg → portfolio）
  const tail = s.match(/_([a-z]+)(?:_\d+)?\.svg$/i)
  const head = base.match(/^([a-z]+)(?:_[a-z0-9]+)*\.svg$/i)
  for (const name of [tail && tail[1], head && head[1]]) {
    const i = name ? CHART_ORDER.indexOf(name.toLowerCase()) : -1
    if (i >= 0) return i
  }
  return CHART_ORDER.length
}
function sortChartPaths(paths) {
  return (Array.isArray(paths) ? paths.slice() : []).sort((a, b) => chartRank(a) - chartRank(b) || String(a).localeCompare(String(b)))
}

const TECH_SECTION_RE = /^#{2,3}\s*([1-8])(?![0-9])/
/**
 * 把深度阶段文本切成 { title, body, stock }：标题行匹配 ##/### 1–8，遇到下一个 1-3 级标题结束。
 * stock 记最近一个 ## 标题（如「## 深度分析：贵州茅台(600519.SH)」）——一次运行只有一个深度阶段，
 * 所有标的都写在同一个输出里，附录必须靠它告诉读者这段小节属于哪只票。
 */
function splitTechSections(text) {
  const lines = String(text || '').split('\n')
  const out = []
  let cur = null
  let stock = ''
  for (const line of lines) {
    if (TECH_SECTION_RE.test(line)) { cur = { title: line, body: [], stock }; out.push(cur); continue }
    if (/^#{1,3}\s/.test(line)) {
      cur = null
      if (/^##\s/.test(line)) stock = line
      continue
    }
    if (cur) cur.body.push(line)
  }
  return out.map((s) => ({ title: s.title, body: s.body.join('\n').trim(), stock: s.stock }))
}

const SVG_PATH_RE = /E:[\\/][^\s"'<>)]+?\.svg/gi
/** 收集文本里的完整绝对路径 SVG（E:/ 开头），统一成正斜杠 */
function collectSvgPaths(text) {
  const m = String(text || '').match(SVG_PATH_RE)
  return m ? m.map((p) => p.replace(/\\/g, '/')) : []
}
/** 去掉已在主报告内联过的图引用（含整行只有图的情况） */
function stripInlinedCharts(body, inlined) {
  const kept = []
  for (const line of String(body).split('\n')) {
    const hit = collectSvgPaths(line).some((p) => inlined.has(p))
    if (!hit) { kept.push(line); continue }
    const rest = line.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(SVG_PATH_RE, '').trim()
    if (rest) kept.push(rest)
  }
  return kept.join('\n').trim()
}

/**
 * 技术面详版附录：只取深度阶段（code === '深度'）输出的 ### 1–### 8，原样拼接、不经二次总结。
 * 单只 ≤5000 字（换票即归零，超限只跳这只票的后续小节）、合计 ≤20000 字（超限整篇到此为止），截断均标注。
 */
function buildTechAppendix(outputs, summaryText) {
  const deep = (Array.isArray(outputs) ? outputs : []).filter((o) => o && o.code === '深度' && o.ok !== false && typeof o.text === 'string' && o.text)
  if (!deep.length) return ''
  const inlined = new Set()
  for (const p of collectSvgPaths(summaryText)) inlined.add(p)
  const picked = []
  let total = 0
  let truncated = false
  let stop = false
  for (const o of deep) {
    let prevStock = null
    let used = 0
    let over = false
    for (const s of splitTechSections(o.text)) {
      const first = s.stock !== prevStock
      if (first) { prevStock = s.stock; used = 0; over = false }
      if (over) continue
      const head = (first && s.stock) ? s.stock + '\n' : ''
      const body = stripInlinedCharts(s.body, inlined)
      const chunk = head + s.title + '\n' + body
      if (used + chunk.length > 5000) { truncated = true; over = true; continue }
      if (total + chunk.length > 20000) { truncated = true; stop = true; break }
      used += chunk.length
      total += chunk.length
      picked.push(chunk)
    }
    if (stop) break
  }
  // 有深度阶段但一条技术小节都切不出来：如实说，不要静默返回空串（读者会以为本来就没有技术面）
  if (!picked.length && !truncated) return '## 技术面详版\n\n（深度阶段输出未按 ### 1–### 8 分节，技术详版未生成）\n'
  return ['## 技术面详版（深度分析师原文小节 1-8，未做二次总结）', '', picked.join('\n\n'), truncated ? '\n（技术详版已截断）' : ''].join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n'
}

// ---- 妙想（东方财富）外部数据源：请求构造与响应解析（工作台「外部数据源」区块用）----
// 口径与官方 mx-data / mx-search / mx-xuangu / mx-zixuan 脚本一致，但只取展示需要的字段，
// 不落 xlsx、不依赖 python：工作台直接由 Node 调同一批接口。
const MX_API_BASE = "https://mkapi2.dfcfs.com/finskillshub/api/claw"
const MX_CAPABILITIES = {
  data: { path: "/query", body: (q) => ({ toolQuery: q }), needsQuery: true },
  search: { path: "/news-search", body: (q) => ({ query: q }), needsQuery: true },
  xuangu: { path: "/stock-screen", body: (q) => ({ keyword: q }), needsQuery: true },
  zixuan: { path: "/self-select/get", body: () => ({}), needsQuery: false },
}
const MX_SEARCH_TYPES = { REPORT: "研报", NEWS: "新闻", ANNOUNCEMENT: "公告", NOTICE: "公告" }

/** 能力 + 问句 → { url, body }；未知能力或需要问句却没给 → null */
function mxRequestFor(capability, query) {
  const cap = MX_CAPABILITIES[capability]
  if (!cap) return null
  const q = String(query === null || query === undefined ? "" : query).trim()
  if (cap.needsQuery && !q) return null
  return { url: MX_API_BASE + cap.path, body: cap.body(q) }
}

const mxText = (v) => {
  if (v === null || v === undefined) return ""
  if (typeof v === "object") return JSON.stringify(v)
  return String(v)
}

/** 指标编码 → 中文列名：nameMap 优先，其次 returnCodeMap，纯数字编码无映射时丢弃 */
const mxLabel = (key, nameMap, codeMap) => {
  const k = String(key)
  const mapped = (nameMap && (nameMap[k] !== undefined ? nameMap[k] : nameMap[Number(k)])) || (codeMap ? codeMap[k] : undefined)
  if (mapped !== undefined && mapped !== null && mapped !== "") return mxText(mapped)
  return /^\d+$/.test(k) ? "" : k
}

/** dataTableDTOList 单块 → { title, columns, rows }；headName 是日期列，一行一个日期 */
function mxTableBlock(block) {
  const table = block && block.table && typeof block.table === "object" && !Array.isArray(block.table) ? block.table : {}
  const nameMap = block && block.nameMap && typeof block.nameMap === "object" && !Array.isArray(block.nameMap) ? block.nameMap : {}
  const codeMap = block && block.returnCodeMap && typeof block.returnCodeMap === "object" ? block.returnCodeMap : {}
  const order = []
  const seen = new Set()
  for (const key of (block && block.indicatorOrder) || []) {
    const k = String(key)
    if (k !== "headName" && k in table && !seen.has(k)) { order.push(k); seen.add(k) }
  }
  for (const key of Object.keys(table)) {
    if (key !== "headName" && !seen.has(key)) { order.push(key); seen.add(key) }
  }
  const title = mxText((block && (block.title || block.entityName)) || "数据表")
  const head = Array.isArray(table.headName) ? table.headName : []
  if (head.length) {
    const columns = ["date"]
    for (const k of order) { const label = mxLabel(k, nameMap, codeMap); if (label) columns.push(label) }
    const rows = head.map((h, i) => {
      const row = { date: mxText(h) }
      for (const k of order) {
        const label = mxLabel(k, nameMap, codeMap)
        if (!label) continue
        const vals = table[k]
        row[label] = mxText(Array.isArray(vals) ? vals[i] : "")
      }
      return row
    })
    return { title, columns, rows }
  }
  // 没有日期列（单值指标）：一行一个指标
  const rows = []
  for (const k of order) {
    const label = mxLabel(k, nameMap, codeMap)
    if (!label) continue
    const vals = table[k]
    rows.push({ 指标: label, 值: mxText(Array.isArray(vals) ? vals[0] : vals) })
  }
  return { title, columns: ["指标", "值"], rows }
}

/** columns[] + dataList[] → 中文表头行（选股 / 自选股） */
function mxRowsFromDataList(columns, dataList, title) {
  const nameMap = {}
  const order = []
  for (const col of Array.isArray(columns) ? columns : []) {
    if (!col || typeof col !== "object") continue
    const key = col.field || col.name || col.key
    if (key === undefined || key === null) continue
    const k = String(key)
    order.push(k)
    const cn = mxText(col.displayName || col.title || col.label || "")
    nameMap[k] = col.dateMsg ? cn + " " + mxText(col.dateMsg) : cn
  }
  const first = (dataList[0] && typeof dataList[0] === "object") ? dataList[0] : {}
  const header = order.concat(Object.keys(first).filter((k) => !order.includes(k)))
  const rows = dataList.filter((r) => r && typeof r === "object").map((r) => {
    const row = {}
    for (const k of header) {
      if (!(k in r)) continue
      row[nameMap[k] || k] = mxText(r[k])
    }
    return row
  })
  const cols = header.filter((k) => rows.some((r) => (nameMap[k] || k) in r)).map((k) => nameMap[k] || k)
  return { title, columns: cols, rows }
}

/** partialResults 的 Markdown 表格 → 行（选股接口的兜底数据源） */
function mxRowsFromMarkdown(text) {
  const lines = String(text || "").trim().split("\n").map((l) => l.trim()).filter(Boolean)
  if (!lines.length) return null
  const cells = (line) => line.split("|").map((c) => c.trim()).filter((c) => c !== "")
  const head = cells(lines[0])
  if (!head.length) return null
  let start = 1
  if (lines[start] && /^[\s|\-]+$/.test(lines[start])) start = 2
  const rows = []
  for (let i = start; i < lines.length; i++) {
    const vals = cells(lines[i])
    const row = {}
    head.forEach((h, idx) => { row[h] = vals[idx] === undefined ? "" : vals[idx] })
    rows.push(row)
  }
  return rows.length ? { title: "选股结果", columns: head, rows } : null
}

/** 妙想响应 → { ok, kind:'table'|'items', tables|items, error }；失败一律给可读原因，不返回空成功 */
function mxParse(capability, payload) {
  if (!payload || typeof payload !== "object") return { ok: false, error: "响应不是 JSON 对象" }
  const status = payload.status
  // 自选股接口用 code 判成功，其余用 status；两者都不是 0 才算失败
  if (status !== 0 && payload.code !== 0) {
    const msg = mxText(payload.message || payload.msg || "")
    return { ok: false, error: "接口错误：状态码 " + mxText(status) + (msg ? " " + msg : "") }
  }
  if (capability === "data") {
    const dto = payload.data && payload.data.data && payload.data.data.searchDataResultDTO
    const list = dto && dto.dataTableDTOList
    if (!Array.isArray(list) || !list.length) return { ok: false, error: "接口返回中无 dataTableDTOList" }
    const tables = list.map(mxTableBlock).filter((t) => t.rows.length)
    if (!tables.length) return { ok: false, error: "dataTableDTOList 中无有效表格数据" }
    return { ok: true, kind: "table", tables }
  }
  if (capability === "search") {
    const resp = payload.data && payload.data.data && payload.data.data.llmSearchResponse
    const items = resp && resp.data
    if (!Array.isArray(items) || !items.length) return { ok: false, error: "未找到相关资讯" }
    return {
      ok: true,
      kind: "items",
      items: items.map((it) => ({
        title: mxText(it && it.title) || "无标题",
        date: mxText(it && it.date).split(" ")[0],
        type: MX_SEARCH_TYPES[it && it.informationType] || mxText(it && it.informationType),
        org: mxText(it && it.insName),
        rating: mxText(it && it.rating),
        entity: mxText(it && it.entityFullName),
        content: mxText(it && it.content),
      })),
    }
  }
  const root = capability === "zixuan" ? payload.data : payload.data && payload.data.data
  const result = root && root.allResults && root.allResults.result
  const dataList = result && result.dataList
  if (Array.isArray(dataList) && dataList.length) {
    const table = mxRowsFromDataList(result.columns, dataList, capability === "zixuan" ? "我的自选股" : "选股结果")
    if (table.rows.length) return { ok: true, kind: "table", tables: [table] }
  }
  const fallback = root && root.partialResults
  if (typeof fallback === "string" && fallback.trim()) {
    const table = mxRowsFromMarkdown(fallback)
    if (table) return { ok: true, kind: "table", tables: [table] }
  }
  return { ok: false, error: "返回中无有效数据" }
}

// DSH 动态插件 Client 半部（invest_run 专属工具卡片：分阶段标签页 + 推理过程折叠 + 图表渲染/放大 + Markdown 表格）
// 由 tools/build.js 复制为 dist/invest-run.client.js
// 依赖：ctx（Cordis）、React、host、styles、timer（Client 内建/服务）
// 与另一份卡片实现保持一致，改动需两边同步（src/client.js 供 dist 形态，lib/client.js 供挂载形态）

// 顶层符号一律加 card 前缀：tools/build.js 会把 src/lib/pure.js 的 pureCore（含 isSepRow / splitBlocks）
// 与本文件平铺拼进同一个 code.client 函数体，同名声明会直接 SyntaxError
const cardIsSepRow = (cells) => cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c))
// 把 Markdown 文本拆成 heading/list/quote/code/table/text 块（| 开头的连续行视为表格）
function cardSplitBlocks(text) {
  if (!text) return []
  const lines = String(text).split('\n')
  const blocks = []
  let curText = []
  let curTable = []
  let curList = null
  let curQuote = []
  let inCode = false
  let codeLines = []
  // 最后一个围栏行号：进入 code 态前据此预扫是否存在配对的闭合围栏
  let lastFence = -1
  lines.forEach((l, i) => { if (l.trim().startsWith('```')) lastFence = i })
  const flushText = () => { if (curText.length) { blocks.push({ kind: 'text', text: curText.join('\n') }); curText = [] } }
  const flushTable = () => { if (curTable.length) { blocks.push({ kind: 'table', rows: curTable }); curTable = [] } }
  const flushList = () => { if (curList) { blocks.push(curList); curList = null } }
  const flushQuote = () => { if (curQuote.length) { blocks.push({ kind: 'quote', text: curQuote.join('\n') }); curQuote = [] } }
  const flushAll = () => { flushText(); flushTable(); flushList(); flushQuote() }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const t = line.trim()
    if (t.startsWith('```')) {
      // 孤立围栏（后面没有配对闭合）按普通文本处理，否则整段后续正文会被吞进同一个 <pre>
      if (!inCode && i >= lastFence) { flushTable(); flushList(); flushQuote(); curText.push(line); continue }
      flushAll()
      if (inCode) { blocks.push({ kind: 'code', text: codeLines.join('\n') }); codeLines = []; inCode = false }
      else inCode = true
      continue
    }
    if (inCode) { codeLines.push(line); continue }
    if (t.length > 2 && t.charAt(0) === '|' && t.charAt(t.length - 1) === '|') {
      const cells = t.slice(1, -1).split('|').map((c) => c.trim())
      if (cardIsSepRow(cells)) continue
      flushText(); flushList(); flushQuote()
      curTable.push(cells)
      continue
    }
    const heading = t.match(/^(#{1,4})\s+(.+)$/)
    if (heading) { flushAll(); blocks.push({ kind: 'heading', level: heading[1].length, text: heading[2] }); continue }
    const ul = t.match(/^[-*+]\s+(.+)$/)
    const ol = t.match(/^\d{1,2}[.)]\s+(.+)$/)
    if (ul || ol) {
      flushText(); flushTable(); flushQuote()
      const ordered = Boolean(ol)
      if (!curList || curList.ordered !== ordered) {
        flushList()
        curList = { kind: 'list', ordered, items: [] }
        // 记下首个序号，渲染成 <ol start>，避免从 3. 开始的列表序号被重置成 1
        if (ordered) curList.start = Number(t.match(/^(\d+)/)[1])
      }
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
function TableView(props) {
  const rows = props.rows
  const header = rows[0]
  const body = rows.slice(1)
  const ths = header.map((c, i) => React.createElement('th', { key: i }, inlineMd(c)))
  const trs = body.map((r, i) => React.createElement('tr', { key: i }, r.map((c, j) => React.createElement('td', { key: j }, inlineMd(c)))))
  return React.createElement('table', { className: 'invr-table' },
    React.createElement('thead', null, React.createElement('tr', null, ths)),
    React.createElement('tbody', null, trs))
}
function BlockView(props) {
  const b = props.block
  if (b.kind === 'table') return React.createElement(TableView, { rows: b.rows })
  if (b.kind === 'heading') {
    const level = Math.min(6, b.level + 2)
    return React.createElement('div', { className: 'invr-h' + level }, inlineMd(b.text))
  }
  if (b.kind === 'list') {
    const listProps = b.ordered ? { className: 'invr-list', start: b.start } : { className: 'invr-list' }
    return React.createElement(b.ordered ? 'ol' : 'ul', listProps,
      b.items.map((it, i) => React.createElement('li', { key: i }, inlineMd(it))))
  }
  if (b.kind === 'quote') return React.createElement('div', { className: 'invr-quote' }, inlineMd(b.text))
  if (b.kind === 'code') return React.createElement('pre', { className: 'invr-code' }, b.text)
  // 内联图被丢弃后可能什么都不剩：此时不渲染空 div，避免正文里出现只有外边距的空白块
  const nodes = inlineMd(b.text)
  return nodes.length ? React.createElement('div', { className: 'invr-text' }, nodes) : null
}

return {
  name: 'invest-run-card',
  inject: ['timer'],
  apply(ctx) {
    const slots = ctx.get('slots')
    if (slots === undefined) return
    ctx.effect(() => styles.insert([
      '.invr-card{background:var(--dsw-alias-bg-subtle, rgba(128,128,128,.06));border:1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.28));border-radius:10px;padding:10px 12px;margin:2px 0;font-size:13px;line-height:1.5}',
      '.invr-head{display:flex;align-items:center;gap:8px;cursor:pointer;user-select:none}',
      '.invr-title{font-weight:600;color:var(--dsw-alias-label-primary, inherit)}',
      '.invr-hint{color:var(--dsw-alias-label-secondary, rgba(128,128,128,.9));font-size:12px}',
      '.invr-tabs{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}',
      '.invr-tab{background:var(--dsw-alias-bg-hover, rgba(128,128,128,.14));border:1px solid transparent;border-radius:6px;padding:2px 10px;font-size:12px;color:var(--dsw-alias-label-secondary, rgba(128,128,128,.9));cursor:pointer;user-select:none}',
      '.invr-tab:hover{border-color:var(--dsw-alias-border-l1, rgba(128,128,128,.4))}',
      '.invr-tab.active{background:var(--dsw-alias-bg-active, rgba(128,128,128,.24));color:var(--dsw-alias-label-primary, inherit);font-weight:600}',
      '.invr-tab.ok{color:var(--dsw-alias-state-success-primary, #2f9e44)}',
      '.invr-tab.fail{color:var(--dsw-alias-state-error-primary, #e03131)}',
      '.invr-charts{display:flex;flex-direction:column;gap:8px;margin-top:8px}',
      '.invr-chart{width:100%;border:1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.3));border-radius:8px;background:#ffffff;cursor:zoom-in}',
      '.invr-charterr{color:var(--dsw-alias-state-error-primary, #e03131);font-size:12px}',
      '.invr-zoom{position:fixed;inset:0;background:rgba(0,0,0,.65);display:flex;align-items:center;justify-content:center;z-index:9999;padding:24px;cursor:zoom-out}',
      '.invr-zoomimg{max-width:94vw;max-height:90vh;background:#ffffff;border-radius:8px;box-shadow:0 8px 40px rgba(0,0,0,.4)}',
      '.invr-table{border-collapse:collapse;width:100%;margin:6px 0;font-size:12px}',
      '.invr-table th,.invr-table td{border:1px solid var(--dsw-alias-border-l1, rgba(128,128,128,.25));padding:3px 8px;text-align:left}',
      '.invr-table th{background:var(--dsw-alias-bg-hover, rgba(128,128,128,.12));font-weight:600}',
      '.invr-text{white-space:pre-wrap;margin:6px 0}',
      '.invr-reason{margin-top:8px;border:1px dashed var(--dsw-alias-border-l1, rgba(128,128,128,.35));border-radius:8px;padding:6px 10px;background:var(--dsw-alias-bg-base, transparent)}',
      '.invr-reason summary{cursor:pointer;color:var(--dsw-alias-label-secondary, rgba(128,128,128,.9));font-size:12px;user-select:none}',
      '.invr-stagehead{font-weight:600;margin:8px 0 2px;color:var(--dsw-alias-label-primary, inherit)}',
      '.invr-h3{font-size:15px;font-weight:700;margin:10px 0 4px;color:var(--dsw-alias-label-primary, inherit)}',
      '.invr-h4{font-size:14px;font-weight:600;margin:8px 0 3px;color:var(--dsw-alias-label-primary, inherit)}',
      '.invr-h5,.invr-h6{font-size:13px;font-weight:600;margin:6px 0 2px;color:var(--dsw-alias-label-secondary, rgba(128,128,128,.9))}',
      '.invr-list{margin:4px 0 4px 18px;padding:0}',
      '.invr-list li{margin:1px 0}',
      '.invr-quote{margin:6px 0;padding:4px 10px;border-left:3px solid var(--dsw-alias-border-l1, rgba(128,128,128,.4));color:var(--dsw-alias-label-secondary, rgba(128,128,128,.9));white-space:pre-wrap}',
      '.invr-code{margin:6px 0;padding:6px 10px;background:var(--dsw-alias-bg-hover, rgba(128,128,128,.12));border-radius:6px;font-family:ui-monospace,Consolas,monospace;font-size:12px;white-space:pre-wrap;overflow-x:auto}',
      '.invr-inline-code{background:var(--dsw-alias-bg-hover, rgba(128,128,128,.14));border-radius:4px;padding:0 4px;font-family:ui-monospace,Consolas,monospace;font-size:12px}',
      '.invr-strong{font-weight:700}',
    ].join('\n')))
    const fmt = (ms) => (ms === undefined || ms === null || ms === '') ? '' : (ms / 1000).toFixed(1) + 's'
    function StageBody(props) {
      const text = props.text
      const reasoning = props.reasoning
      const blocks = text ? cardSplitBlocks(text).map((b, i) => React.createElement(BlockView, { key: i, block: b })) : []
      const reasonNode = (reasoning && reasoning.trim())
        ? React.createElement('details', { className: 'invr-reason' },
            React.createElement('summary', null, '💭 推理过程（思考内容，' + String(reasoning.length) + ' 字符）'),
            React.createElement('div', { className: 'invr-text' }, reasoning))
        : null
      return React.createElement('div', null, blocks, reasonNode)
    }
    function Card(props) {
      const block = props.block
      const [open, setOpen] = React.useState(false)
      const [charts, setCharts] = React.useState([])
      const [prog, setProg] = React.useState(null)
      const [zoomIdx, setZoomIdx] = React.useState(-1)
      const [stageIdx, setStageIdx] = React.useState(0)
      const isDone = block !== undefined && block !== null && block.kind === 'tool-result'
      React.useEffect(() => {
        // 折叠时不拉图：MAX_CHARTS 12 × SVG 40 万字符最坏约 4.8 MB，展开时才值得取
        if (!isDone || !open) return
        const meta = block.meta
        const paths = (meta && Array.isArray(meta.charts)) ? meta.charts.map((c) => (c && typeof c.path === 'string') ? c.path : null).filter(Boolean) : []
        if (paths.length === 0) return
        setCharts(paths.map((p) => ({ path: p, src: null, err: null })))
        let dead = false
        paths.forEach((p, i) => {
          host.call('chart-content', { path: p }).then((res) => {
            if (dead) return
            // data URI 在这里拼好存进 state，渲染与放大镜直接用 c.src，不再每次重编码
            const svg = (res && typeof res.svg === 'string') ? res.svg : null
            setCharts((prev) => prev.map((c, j) => (j === i ? { path: p, src: svg !== null ? 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg) : null, err: (res && res.error) ? String(res.error) : null } : c)))
          }).catch((e) => {
            if (dead) return
            setCharts((prev) => prev.map((c, j) => (j === i ? { path: p, src: null, err: String(e).slice(0, 140) } : c)))
          })
        })
        return () => { dead = true }
      }, [block, isDone, open])
      React.useEffect(() => {
        if (isDone) return
        const tick = () => {
          host.call('progress', { callId: props.callId }).then((res) => {
            if (res && !res.none) setProg(res)
          }).catch(() => {})
        }
        tick()
        const stop = ctx.interval(tick, 2000)
        return stop
      }, [isDone, props.callId])
      const meta = (isDone && block.meta && typeof block.meta === 'object') ? block.meta : null
      const stages = (meta && Array.isArray(meta.stages)) ? meta.stages : []
      const modeText = meta && typeof meta.mode === 'string' ? meta.mode : ''
      const bodyText = isDone && Array.isArray(block.content) && block.content[0] && block.content[0].type === 'text' ? block.content[0].text : ''
      // 分节优先 meta.stages（阶段名/顺序/文本来自 tool-private 完整报告，可信）；
      // 旧调用无 meta 时回退到 render 文本按 === 阶段名 === 分界切分
      const sections = []
      if (stages.length) {
        for (let i = 0; i < stages.length; i++) {
          const st = stages[i]
          if (st && typeof st.stage === 'string') sections.push({ key: st.stage, text: (typeof st.text === 'string' && st.text) ? st.text : '' })
        }
      }
      if (!sections.length) {
        const re = /=== ([^=\n]+?) ｜ [^=]*? ===\n/g
        let m
        let lastIdx = -1
        let lastKey = null
        const raw = bodyText
        while ((m = re.exec(raw)) !== null) {
          if (lastKey !== null) sections.push({ key: lastKey, text: raw.slice(lastIdx, m.index) })
          lastKey = m[1]
          lastIdx = m.index + m[0].length
        }
        if (lastKey !== null) sections.push({ key: lastKey, text: raw.slice(lastIdx) })
      }
      const chartNodes = charts.map((c, i) => React.createElement('div', { key: i },
        c.src !== null ? React.createElement('img', { className: 'invr-chart', alt: c.path, src: c.src, onClick: () => setZoomIdx(i) })
          : c.err !== null ? React.createElement('div', { className: 'invr-charterr' }, '图表加载失败：' + c.err)
            : React.createElement('div', { className: 'invr-hint' }, '图表加载中…')))
      const safeIdx = sections.length > 0 ? Math.min(Math.max(stageIdx, 0), sections.length - 1) : 0
      const tabs = sections.map((s, i) => {
        const st = stages[i]
        const cls = 'invr-tab ' + (i === safeIdx ? 'active' : '') + (st ? (st.ok ? ' ok' : ' fail') : '')
        return React.createElement('span', { key: i, className: cls, onClick: () => setStageIdx(i) },
          (i + 1) + '. ' + s.key + (st ? (st.route ? ' · ' + String(st.route).split('/').pop() : '') + ' · ' + fmt(st.elapsedMs) : ''))
      })
      const curSection = sections[safeIdx]
      // 优先使用 meta 携带的完整报告文本（tool-private，不进模型 token）；旧调用回退到 render 文本
      const metaText = stages[safeIdx] && typeof stages[safeIdx].text === 'string' && stages[safeIdx].text ? stages[safeIdx].text : ''
      const curText = metaText || (curSection ? curSection.text : '')
      const curReasoning = stages[safeIdx] && typeof stages[safeIdx].reasoning === 'string' ? stages[safeIdx].reasoning : ''
      if (!isDone) {
        let runMode = ''
        try {
          const a = JSON.parse(block.argsRaw || '{}')
          if (a && typeof a.mode === 'string') runMode = a.mode
        } catch (e) { /* ignore */ }
        const doneList = (prog && Array.isArray(prog.done)) ? prog.done : []
        const doneBadges = doneList.map((d, i) => React.createElement('span', { key: 'd' + i, className: 'invr-tab ok' },
          d.stage + (d.route ? ' · ' + String(d.route).split('/').pop() : '') + ' · ' + fmt(d.ms)))
        const line = (prog && typeof prog.total === 'number' && prog.total > 0)
          ? '进行中 ' + prog.index + '/' + prog.total + '：' + prog.stage
          : '子代理启动中…'
        return React.createElement('div', { className: 'invr-card' },
          React.createElement('div', { className: 'invr-head' },
            React.createElement('span', { className: 'invr-title' }, 'invest_run 投研流水线' + (runMode ? ' · ' + runMode : '')),
            React.createElement('span', { className: 'invr-hint' }, line)),
          doneBadges.length ? React.createElement('div', { className: 'invr-tabs' }, doneBadges) : null)
      }
      return React.createElement('div', { className: 'invr-card' },
        React.createElement('div', { className: 'invr-head', onClick: () => setOpen((o) => !o) },
          React.createElement('span', { className: 'invr-title' }, '投研流水线 · ' + modeText + '（' + sections.length + ' 个阶段，点击标签查看每个 Agent 输出）'),
          React.createElement('span', { className: 'invr-hint' }, open ? '收起' : '展开')),
        tabs.length ? React.createElement('div', { className: 'invr-tabs' }, tabs) : null,
        open ? React.createElement('div', null,
          charts.length ? React.createElement('div', { className: 'invr-charts' }, chartNodes) : null,
          curSection ? React.createElement('div', null,
            React.createElement('div', { className: 'invr-stagehead' }, '【' + curSection.key + '】完整报告' + (stages[safeIdx] && stages[safeIdx].route ? ' · ' + String(stages[safeIdx].route).split('/').pop() : '')),
            React.createElement(StageBody, { text: curText, reasoning: curReasoning })) : null) : null,
        zoomIdx >= 0 && charts[zoomIdx] && charts[zoomIdx].src !== null ? React.createElement('div', { className: 'invr-zoom', onClick: () => setZoomIdx(-1) },
          React.createElement('img', { className: 'invr-zoomimg', src: charts[zoomIdx].src, alt: charts[zoomIdx].path })) : null)
    }
    slots.inject('tool.call.toolview', () => slots.register(
      { name: 'tool.call.toolview', key: 'invest_run' },
      (props) => React.createElement(Card, props),
    ))
  },
}

