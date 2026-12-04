// 「悟道」条目库：纯逻辑（无 I/O、无 ctx）
//
// 为什么单独成模块：这些条目每次投研运行都会拼进 prompt，选错条、拼脏字、超预算
// 都会直接影响模型输出，规则必须能被单测钉住；文件读写留在 index.js（那里才有 fs 服务），
// 这里只负责数据形状、排序、预算与提示词拼装。
const DAO_VERSION = 1
// 条目类型：纪律（必须遵守）/ 反思（我犯过的错）/ 复盘（一次交易的得失）/ 心得（一般认知）
const DAO_KINDS = ["纪律", "反思", "复盘", "心得"]
// 归属角色 + 通用；空 tags 等价于通用，即注入所有分析师
const DAO_ROLES = ["选股", "消息", "深度", "总判断", "波段", "通用"]
const DAO_MAX_ITEMS = 200
const DAO_ITEM_MAX_CHARS = 4000
// 注入时单条正文摘要长度：条目原文可能很长，注入只取能勾住模型记忆的那一段
const DAO_ITEM_IN_BLOCK_CHARS = 160
const DAO_INJECT_MAX_ITEMS = 8
const DAO_INJECT_MAX_CHARS = 1200

const z2 = (n) => String(n).padStart(2, "0")
const nowIso = () => new Date().toISOString()

// 展示用本地日期：时间是 ISO（UTC），但用户看到的日子应当是本地日历日
const localDate = (iso) => {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return String(iso || "").slice(0, 10)
  return d.getFullYear() + "-" + z2(d.getMonth() + 1) + "-" + z2(d.getDate())
}

const trimText = (v, max) => {
  const text = String(v == null ? "" : v).replace(/\r\n/g, "\n").trim()
  return max && text.length > max ? text.slice(0, max) : text
}

const normalizeTags = (tags) => {
  const list = Array.isArray(tags) ? tags : []
  const out = []
  for (const raw of list) {
    const tag = trimText(raw, 8)
    if (DAO_ROLES.includes(tag) && !out.includes(tag)) out.push(tag)
  }
  // 通用就是「注入所有角色」，再挂具体角色没有额外含义，收敛成单标签更不容易误读
  if (out.includes("通用")) return ["通用"]
  // 与前端草稿编辑一致：最多两个角色标签，条目与草稿同一口径
  return out.slice(0, 2)
}

const newId = () => "dao_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8)

// 归一化时不想把老条目的时间刷成「刚刚」，所以 keepTimes 单独一条路径
const buildItem = (input, now, existing, keepTimes) => {
  const src = input && typeof input === "object" ? input : {}
  const body = trimText(src.body, DAO_ITEM_MAX_CHARS)
  if (!body) throw new Error("条目正文不能为空")
  const title = trimText(src.title, 60) || body.slice(0, 20)
  const kind = DAO_KINDS.includes(src.kind) ? src.kind : "心得"
  const tags = normalizeTags(src.tags)
  const createdAt = keepTimes && trimText(src.created_at, 40) ? trimText(src.created_at, 40) : (existing && existing.created_at) || now
  const updatedAt = keepTimes && trimText(src.updated_at, 40) ? trimText(src.updated_at, 40) : now
  return {
    id: (keepTimes && trimText(src.id, 60)) || (existing && existing.id) || newId(),
    title,
    body,
    kind,
    tags,
    pinned: src.pinned === true,
    source: src.source === "chat" ? "chat" : "manual",
    persona: trimText(src.persona, 20),
    created_at: createdAt,
    updated_at: updatedAt,
  }
}

const sortItems = (items) => items.slice().sort((a, b) => {
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
  const byUpdated = String(b.updated_at || "").localeCompare(String(a.updated_at || ""))
  if (byUpdated !== 0) return byUpdated
  return String(b.created_at || "").localeCompare(String(a.created_at || ""))
})

// 脏文件（手工改坏、写到一半）不该让页面打不开：丢掉坏条目，保留能救的
const normalizeDaoStore = (raw) => {
  const now = nowIso()
  const src = raw && typeof raw === "object" ? raw : {}
  const seen = new Set()
  const items = []
  for (const it of Array.isArray(src.items) ? src.items : []) {
    try {
      const item = buildItem(it, now, null, true)
      if (seen.has(item.id)) continue
      seen.add(item.id)
      items.push(item)
    } catch (e) { /* 缺正文的条目直接跳过 */ }
  }
  return {
    version: DAO_VERSION,
    updated_at: trimText(src.updated_at, 40) || (items[0] && items[0].updated_at) || "",
    items: sortItems(items),
  }
}

const sanitizeDaoItem = (input, opts) => {
  const o = opts || {}
  const now = o.now || nowIso()
  return buildItem(input, now, o.existing || null, false)
}

const upsertDaoItem = (store, input, now) => {
  const base = normalizeDaoStore(store)
  const stamp = now || nowIso()
  const id = trimText(input && input.id, 60)
  const existing = id ? base.items.find((item) => item.id === id) : null
  if (id && !existing) throw new Error("条目不存在或已被删除，刷新页面后再试")
  const item = sanitizeDaoItem(Object.assign({}, input, { id: id || undefined }), { now: stamp, existing })
  const items = existing ? base.items.map((one) => (one.id === item.id ? item : one)) : [item].concat(base.items)
  if (items.length > DAO_MAX_ITEMS) throw new Error("条目已达上限 " + DAO_MAX_ITEMS + " 条，先删掉不再适用的再新增")
  return { store: { version: DAO_VERSION, updated_at: stamp, items: sortItems(items) }, item }
}

const deleteDaoItem = (store, id) => {
  const base = normalizeDaoStore(store)
  const target = trimText(id, 60)
  const items = base.items.filter((item) => item.id !== target)
  const removed = base.items.length - items.length
  return { store: { version: DAO_VERSION, updated_at: removed ? nowIso() : base.updated_at, items }, removed }
}

// 命中规则：没打标签 / 标了通用 / 标了该角色；置顶与最近更新已在 normalize 时排好
const selectDaoEntries = (store, role, opts) => {
  const o = opts || {}
  const maxItems = o.maxItems || DAO_INJECT_MAX_ITEMS
  const maxChars = o.maxChars || DAO_INJECT_MAX_CHARS
  const target = trimText(role, 12)
  const matched = normalizeDaoStore(store).items.filter((item) => {
    if (!item.tags.length) return true
    return item.tags.includes("通用") || (target ? item.tags.includes(target) : false)
  })
  const picked = []
  let used = 0
  for (const item of matched) {
    if (picked.length >= maxItems) break
    const cost = String(item.title || "").length + Math.min(String(item.body || "").length, DAO_ITEM_IN_BLOCK_CHARS) + 24
    // 第一条无条件收（哪怕超预算），之后严格按预算截断：宁可少一条，也不把前一条砍半
    if (picked.length && used + cost > maxChars) break
    picked.push(item)
    used += cost
  }
  return picked
}

const buildDaoBlock = (entries, role) => {
  const list = Array.isArray(entries) ? entries.filter(Boolean) : []
  if (!list.length) return ""
  const title = "【我的悟道·交易纪律（用户长期沉淀，逐条对照，不得违反取数铁律与工具红线）】"
  const meta = "（命中角色「" + (trimText(role, 12) || "通用") + "」，共 " + list.length + " 条 ｜ 按置顶与最近更新排序）"
  const lines = list.map((item, i) => {
    const flag = item.pinned ? "·置顶" : ""
    const digest = String(item.body || "").replace(/\s*\n+\s*/g, " ").slice(0, DAO_ITEM_IN_BLOCK_CHARS)
    return (i + 1) + ". [" + item.kind + flag + "] " + item.title + " —— " + localDate(item.updated_at) + "\n   " + digest
  })
  return [title, meta].concat(lines).concat(["如与本次行情数据或事实冲突，以数据为准，但必须在结论里点出这处冲突。"]).join("\n")
}

// 一次运行要按本次角色各拼一份；放在纯层是为了让「角色 → 注入内容」能被单测钉住
const buildDaoBlocks = (store, roles) => {
  const blocks = {}
  const counts = {}
  for (const role of Array.isArray(roles) ? roles : []) {
    const picked = selectDaoEntries(store, role)
    blocks[role] = buildDaoBlock(picked, role)
    counts[role] = picked.length
  }
  return { blocks, counts }
}

const daoStats = (store) => {
  const items = normalizeDaoStore(store).items
  const byRole = {}
  const byKind = {}
  for (const item of items) {
    const roles = item.tags.length ? item.tags : ["通用"]
    for (const role of roles) byRole[role] = (byRole[role] || 0) + 1
    byKind[item.kind] = (byKind[item.kind] || 0) + 1
  }
  return { total: items.length, pinned: items.filter((item) => item.pinned).length, byRole, byKind }
}

const briefEntries = (entries, maxChars) => {
  const list = Array.isArray(entries) ? entries.filter(Boolean) : []
  if (!list.length) return ""
  const budget = maxChars || 2000
  const lines = []
  let used = 0
  for (const item of list) {
    const line = "- [" + item.kind + "] " + item.title + "：" + String(item.body || "").replace(/\s*\n+\s*/g, " ").slice(0, 140)
    if (used + line.length > budget) break
    lines.push(line)
    used += line.length
  }
  return lines.join("\n")
}

// 2026-12-04 用户改名：前台统一叫「悟道大师」。旧值（教练 / 悟道教练）仍要认，
// 否则 dao.json 与历史回合里存的老标签会被当成「某个分析师视角」，口吻就变了。
const DAO_COACH_LABEL = "悟道大师"
const DAO_COACH_LEGACY = ["教练", "悟道教练"]
const isCoachPersona = (name) => {
  const tag = trimText(name, 20)
  return !tag || tag === DAO_COACH_LABEL || DAO_COACH_LEGACY.indexOf(tag) >= 0
}

// 固定回答准则：优先用 prompts/dao-coach.md（或 .dsh-invest/dao-coach.md 覆盖），
// 文件读不到时用这段精简版兜底——任何安装形态下，悟道都得有稳定的说话方式。
// 没有这一段，模型会本能地把「知道的都摆出来」：小标题、要点列表、三列大表，
// 看着全面，实际上把判断稀释掉了。
// 2026-12-04 用户要求：持仓/档案分析最多占三分之一，其余篇幅用来引导、探究、讨论。
const DEFAULT_COACH_GUIDE = [
  "① 结论先行：第一行就是判断，加粗；不写开场白、不复述问题。",
  "② 一条回答只讲一件事：最多三条依据，每条一句话。",
  "③ 持仓账本与标的档案的分析最多占全文三分之一，且只在与本轮问题直接相关时才写；不要逐条复述仓位、止损、买入区间。",
  "④ 其余篇幅必须是引导性、探究性、讨论性的内容：反问他的假设、指出他话里的矛盾、给一个可检验的判断标准、追问他的下一步。",
  "⑤ 结尾给一个具体的下一步追问或可检验的判断标准；只有在他明确要动作时才给一条今天能执行的动作。",
  "⑥ 不罗列、不堆要点；表格只在两个以上对象需要多维度对比时用，最多 3 列、最多一张，表后必须有自己的结论。",
  "⑦ 引用用户自己的条目原文（加引号）指出冲突，不要泛泛说「你之前也说过」。",
  "⑧ 默认 400 字以内；不确定就说不确定，并说明还缺什么信息。",
].join("\n")

// 标的档案 → 一行一只的注入块。教练要能回答「这只票我止损放哪、为什么买」，
// 所以买入区/止盈止损/最近结论/逻辑/失效条件都得给；但已清仓、已移除的不占位。
const ARCHIVE_KEEP_STATES = ["观察", "持有"]
const ARCHIVE_MAX_ITEMS = 20
const ARCHIVE_FIELD_CHARS = 60
const archiveNum = (v) => {
  if (v === null || v === undefined || v === "") return null
  const n = typeof v === "number" ? v : Number(String(v).trim())
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null
}
const archiveText = (v) => String(v === null || v === undefined ? "" : v).replace(/\s*\n+\s*/g, " ").trim()
const buildArchiveBlock = (items) => {
  const list = (Array.isArray(items) ? items : [])
    .filter((it) => it && ARCHIVE_KEEP_STATES.includes(String(it.state || "").trim()))
    .slice(0, ARCHIVE_MAX_ITEMS)
  if (!list.length) return ""
  const f = (v) => { const n = archiveNum(v); return n === null ? "-" : String(n) }
  const pct = (v) => { const n = archiveNum(v); return n === null ? "" : "（" + (n > 0 ? "+" : "") + n + "%）" }
  return list.map((it) => {
    const w = it.watch || {}, pos = it.position || {}, m = it.monitor || {}
    const state = String(it.state || "").trim()
    const parts = [String(it.code || "-") + " " + String(it.name || ""), state, "现价 " + f(m.current_price)]
    if (state === "持有") {
      parts.push("成本 " + f(pos.cost))
      parts.push("止损 " + f(pos.stop) + pct(m.dist_stop_pct))
      parts.push("止盈 " + f(pos.target))
    } else {
      const none = archiveNum(w.buy_low) === null && archiveNum(w.buy_high) === null
      parts.push("买入区 " + (none ? "-" : f(w.buy_low) + "~" + f(w.buy_high)) + pct(m.dist_buy_pct))
      parts.push("止损 " + f(w.stop))
      parts.push("止盈 " + f(w.target))
    }
    // last_conclusion_ts 为空时不能走 localDate：new Date(null) 是 1970-01-01
    const ts = archiveText(w.last_conclusion_ts)
    parts.push("最近结论：" + (archiveText(w.stance) || "-") + (ts ? "（" + localDate(ts) + "）" : ""))
    parts.push("逻辑：" + (archiveText(w.thesis).slice(0, ARCHIVE_FIELD_CHARS) || "-"))
    parts.push("失效条件：" + (archiveText(w.invalidate_if).slice(0, ARCHIVE_FIELD_CHARS) || "-"))
    return "- " + parts.join("｜")
  }).join("\n")
}

// 对话人格：不复用分析型 persona（P_DEEP 那些含取数铁律、工具约定、输出模板，
// 拿来聊天会一直要求「先跑取数脚本」，把对话带成流水线）
const buildCoachPrompt = (opts) => {
  const o = opts || {}
  const personaName = trimText(o.personaName, 20) || DAO_COACH_LABEL
  const isCoach = isCoachPersona(personaName)
  // 角色简码与显示名不一定同形（市场重点消息获取师 / 总判断师），由调用方显式给，别靠截字符串
  const role = isCoach ? "" : (trimText(o.personaRole, 12) || personaName)
  const guide = trimText(o.guide, 6000) || DEFAULT_COACH_GUIDE
  const history = (Array.isArray(o.messages) ? o.messages : []).slice(-8)
    .map((turn) => (turn && turn.role === "assistant" ? "助手：" : "我：") + trimText(turn && turn.text, 1200))
    .join("\n")
  const entries = briefEntries(o.entries, 2000)
  // 持仓账本与标的档案：用户既定事实，答「仓位/止损/为什么买」时不能反问用户。
  // 账本块末尾的「账本使用规则」要求用 pwsh 落账，与教练的只读约定冲突，注入前剔除。
  const portfolio = trimText(String(o.portfolio || "").split("\n")
    .filter((line) => !line.startsWith("【账本使用规则】")).join("\n"), 4000)
  const archive = trimText(o.archive, 3000)
  // 作者方法片段（徐小明/倩男游神，待验证）：只作思考框架参考，不覆盖用户条目与已验证规则
  const methods = trimText(o.methods, 1200)
  const identity = isCoach
    ? "你是「悟道大师」，陪用户复盘交易认知与纪律。你的价值是把模糊的感受逼成可执行的动作，不是替用户选股，也不给具体点位（买点、止损、目标价）。"
    : "你是「悟道大师」里的" + personaName + "，以" + role + "的视角与用户聊交易心得，只谈方法论、纪律与复盘；涉及具体标的只讲判断框架，不给点位。"
  return [
    identity,
    "账本与档案里的仓位、止损、买入区间是用户既定事实：可以引用，也可以指出它与纪律的冲突，但不主动给新的买点、止损或目标价。",
    "硬约束：① 只依据用户说的事实、下面的持仓账本与标的档案、悟道条目，以及你用工具查到的真实数据；不编造行情、财报、消息；② 不确定就直说不确定，并说明需要什么信息；"
      + "③ 篇幅分配：持仓账本与标的档案的分析最多占全文三分之一，且只写与本轮问题直接相关的部分；其余篇幅必须用来引导、探究、讨论（反问假设、指出矛盾、给可检验的判断标准、追问下一步），不要把回答写成持仓复盘报告；"
      + "④ 工具：可用 read/glob/grep 读本地文件、用隐藏窗口的 pwsh 跑只读命令与取数脚本（scripts/tushare_query.py、realtime_quote.py）、用 web_search/read_page 联网查询；工具查到的数字必须标来源与日期。"
      + "严禁桌面自动化（mcp__wincu__*、任何弹窗或抢键鼠）；严禁写、改、删任何文件（账本、档案、报告、悟道条目都不写——需要落账时只提示用户去持仓工作区确认）；"
      + "严禁递归调用 invest_run、子代理或 workflow。注入块里已有的事实不要重复取数。",
    "【回答准则】（优先级高于任何默认文风）\n" + guide,
    methods ? "【作者方法参考（待验证，只作思考框架；与用户条目冲突时以条目原文指出，与已验证规则冲突时以已验证规则为准）】\n" + methods : "",
    portfolio ? "【我的持仓账本（用户已确认的实盘持仓；数字以账本为准，账本外标的按空仓处理。背景事实：不必逐条复述）】\n" + portfolio : "",
    archive ? "【我的标的档案（观察/持有；买入区、止盈止损、逻辑与失效条件都是用户自己定的。背景事实：不必逐条复述）】\n" + archive : "",
    entries ? "【我的悟道条目（用户沉淀，可引用）】\n" + entries : "",
    history ? "【对话历史】\n" + history : "",
    "【本轮问题】" + trimText(o.question, 1500),
  ].filter(Boolean).join("\n\n")
}

// P3 之后前台只剩一个教练身份：旧版还能传「深度」「总判断」「教练」等值，
// 一律归一，免得路由层为历史值维护分支、模型因 persona 分叉换回分析口吻。
const normalizeCoachPersona = (name) => DAO_COACH_LABEL

// 自动视角路由：一句话只归到一个主视角，模棱两可一律回通用教练。
// 为什么不并行：悟道答的是「我该怎么想」，多角色同台会把判断稀释成流水线；
// 关键词只做保守提示，宁可选错口吻也不给用户安上他没要的分析师。
const DAO_PERSPECTIVES = {
  选股: { personaName: "选股分析师", personaRole: "选股" },
  消息: { personaName: "消息获取师", personaRole: "消息" },
  深度: { personaName: "深度分析师", personaRole: "深度" },
  总判断: { personaName: "总判断师", personaRole: "总判断" },
  波段: { personaName: "波段管理师", personaRole: "波段" },
}
const DAO_PERSPECTIVE_KEYWORDS = [
  ["选股", ["选股", "海选", "强势股", "候选股", "候选名单", "买什么", "挑股", "筛股", "短线选股", "打板"]],
  ["消息", ["消息", "新闻", "公告", "政策", "利好", "利空", "传闻", "事件驱动", "舆情", "题材", "突发"]],
  ["深度", ["深度分析", "基本面", "财报", "估值", "护城河", "产业链", "商业模式", "业绩预告"]],
  // 决策意图：止盈止损、加减仓、大盘、抄底这些问的都是「该不该动手」，天然归总判断
  ["总判断", ["总判断", "该不该买", "该不该卖", "要不要买", "要不要卖", "值不值得", "仓位", "怎么操作", "能不能买", "能不能卖", "止损", "止盈", "加仓", "减仓", "加减仓", "补仓", "大盘", "抄底", "追高", "套牢", "被套", "解套", "割肉"]],
  ["波段", ["波段", "波段池", "中长线", "中线", "持有几周", "拿几个月", "建池", "趋势票", "持股周期"]],
]
// 决策意图压过题材词：「政策利好能不能买」问的是要不要买，不是要一份消息综述
const DAO_DECISION_WORDS = DAO_PERSPECTIVE_KEYWORDS.find(([role]) => role === "总判断")[1]
const DAO_GENERAL_PERSPECTIVE = { personaName: DAO_COACH_LABEL, personaRole: "", roleTag: "通用" }

// 草稿的来源人格：前台入口恒为悟道大师，但后台自动路由选出的实际视角要保留进草稿，
// 否则每条待审批都标着「悟道大师」，用户看不出这条经验是哪个视角说的话。
// 只认五个实际视角（角色简码或显示名），通用/空/历史杂值一律回教练——宁缺勿错。
const DAO_DRAFT_PERSONAS = {
  选股: "选股分析师", 选股分析师: "选股分析师",
  消息: "消息获取师", 消息获取师: "消息获取师",
  深度: "深度分析师", 深度分析师: "深度分析师",
  总判断: "总判断师", 总判断师: "总判断师",
  波段: "波段管理师", 波段管理师: "波段管理师",
}
const normalizeDraftPersona = (name) => {
  const tag = trimText(name, 20)
  if (!tag || tag === "通用" || tag === DAO_COACH_LABEL) return DAO_COACH_LABEL
  return DAO_DRAFT_PERSONAS[tag] || DAO_COACH_LABEL
}

const perspectiveOf = (role) => {
  const meta = DAO_PERSPECTIVES[role]
  return { personaName: meta.personaName, personaRole: meta.personaRole, roleTag: role }
}

// 命中计数：长词先占位，短词不再重复计分（「短线选股」已含「选股」、「波段池」已含「波段」），
// 否则同一个词写得长一点，就能把同句里别的视角压下去。
const countKeywordHits = (text, words) => {
  const marked = new Array(text.length).fill(false)
  let hits = 0
  for (const word of words.slice().sort((a, b) => b.length - a.length)) {
    let from = 0
    for (;;) {
      const at = text.indexOf(word, from)
      if (at < 0) break
      let covered = false
      for (let i = at; i < at + word.length; i++) if (marked[i]) { covered = true; break }
      if (!covered) {
        hits++
        for (let i = at; i < at + word.length; i++) marked[i] = true
      }
      from = at + word.length
    }
  }
  return hits
}

// 同一句里命中多个角色时不投票并存：决策意图先定调，其余只取唯一最高分，打平即意图不明
const routeDaoPerspective = (question) => {
  const text = String(question == null ? "" : question).toLowerCase()
  if (!text.trim()) return Object.assign({}, DAO_GENERAL_PERSPECTIVE)
  // 「政策利好能不能买」问的是要不要动手，不是要一份消息综述：意图优先于内容词
  if (DAO_DECISION_WORDS.some((word) => text.includes(word))) return perspectiveOf("总判断")
  let best = ""
  let bestScore = 0
  let tied = false
  for (const [role, words] of DAO_PERSPECTIVE_KEYWORDS) {
    if (role === "总判断") continue // 已在上面按意图处理，不再参与打分
    const score = countKeywordHits(text, words)
    if (score > bestScore) { best = role; bestScore = score; tied = false }
    else if (score === bestScore && score > 0) tied = true
  }
  if (!best || bestScore === 0 || tied) return Object.assign({}, DAO_GENERAL_PERSPECTIVE)
  return perspectiveOf(best)
}

const buildDistillPrompt = (opts) => {
  const o = opts || {}
  const personaName = trimText(o.personaName, 20) || DAO_COACH_LABEL
  const turns = (Array.isArray(o.messages) ? o.messages : []).slice(-6)
    .map((turn) => (turn && turn.role === "assistant" ? "助手：" : "我：") + trimText(turn && turn.text, 1500))
    .join("\n\n")
  return [
    "请把下面这段对话里最值得复用的经验，提炼成 1-3 条原子「悟道」条目（每条只讲一件事，宁少勿凑），只输出 JSON 数组，不要任何解释或代码块。",
    '格式：[{"title":"不超过 24 字","body":"不超过 600 字，第一人称，写清触发条件与具体做法","kind":"纪律或反思或复盘或心得","tags":["深度"]}]',
    "tags 从 选股/消息/深度/总判断/波段/通用 里选，最多 2 个；与具体角色无关就填 通用。",
    "【对话（来源人格：" + personaName + "）】\n" + turns,
  ].filter(Boolean).join("\n\n")
}

// 模型很爱在 JSON 外面裹一句「好的，这是提炼结果：」甚至 ```json 代码块，
// 这里只认第一个 { 到最后一个 }，解析失败交给调用方降级成原文草稿
const parseDistillJson = (text) => {
  const s = String(text || "")
  const start = s.indexOf("{")
  const end = s.lastIndexOf("}")
  if (start < 0 || end <= start) return null
  try {
    const obj = JSON.parse(s.slice(start, end + 1))
    if (!obj || typeof obj !== "object") return null
    return {
      title: trimText(obj.title, 60),
      body: trimText(obj.body, DAO_ITEM_MAX_CHARS),
      kind: DAO_KINDS.includes(obj.kind) ? obj.kind : "心得",
      tags: normalizeTags(obj.tags),
    }
  } catch (e) { return null }
}

// 多条提炼的模型输出花样更多（数组/包裹对象/代码块/前后废话），但坏草稿必须当场剔除：
// 草稿会直接进待审批列表，用户点一次「入库」就把垃圾写进每次运行都注入的 prompt。
const draftFromRaw = (raw, persona) => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  const body = trimText(raw.body, DAO_ITEM_MAX_CHARS)
  if (!body) return null
  return {
    title: trimText(raw.title, 60) || body.slice(0, 24),
    body,
    kind: DAO_KINDS.includes(raw.kind) ? raw.kind : "心得",
    tags: normalizeTags(raw.tags),
    source: "chat",
    persona,
  }
}

const draftsFromParsed = (parsed) => {
  if (Array.isArray(parsed)) return parsed
  if (parsed && typeof parsed === "object") {
    for (const key of ["drafts", "items", "entries"]) {
      if (Array.isArray(parsed[key])) return parsed[key]
    }
    return [parsed]
  }
  return []
}

// 只取第一个 [ 或 { 到最后一个 ] 或 }：模型习惯在 JSON 外面裹一句话或代码块
const parseDistillDrafts = (text, opts) => {
  const o = opts || {}
  const persona = normalizeDraftPersona(o.persona)
  const s = String(text || "")
  const opens = [s.indexOf("["), s.indexOf("{")].filter((i) => i >= 0)
  if (!opens.length) return []
  const start = Math.min.apply(null, opens)
  const end = Math.max(s.lastIndexOf("]"), s.lastIndexOf("}"))
  if (end <= start) return []
  let parsed
  try { parsed = JSON.parse(s.slice(start, end + 1)) } catch (e) { return [] }
  const out = []
  for (const raw of draftsFromParsed(parsed)) {
    const draft = draftFromRaw(raw, persona)
    if (!draft) continue
    out.push(draft)
    if (out.length >= 3) break
  }
  return out
}

const draftFromText = (text) => {
  const body = trimText(text, DAO_ITEM_MAX_CHARS)
  if (!body) return null
  const first = body.split("\n").map((line) => line.replace(/^[#>*\-\s]+/, "").trim()).filter(Boolean)[0] || body
  return { title: first.slice(0, 24), body, kind: "心得", tags: [] }
}

export {
  DAO_VERSION, DAO_KINDS, DAO_ROLES, DAO_MAX_ITEMS, DAO_ITEM_MAX_CHARS,
  DAO_ITEM_IN_BLOCK_CHARS, DAO_INJECT_MAX_ITEMS, DAO_INJECT_MAX_CHARS,
  DAO_COACH_LABEL,
  normalizeDaoStore, sanitizeDaoItem, upsertDaoItem, deleteDaoItem,
  selectDaoEntries, buildDaoBlock, buildDaoBlocks, daoStats,
  briefEntries, buildCoachPrompt, buildArchiveBlock, buildDistillPrompt, normalizeCoachPersona, routeDaoPerspective, parseDistillJson, parseDistillDrafts, draftFromText, localDate,
}
