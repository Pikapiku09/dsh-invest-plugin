// 由 src/lib/recommendations.js 转换（CommonJS → ESM），与 src 同源
// 模型推荐引擎：给 5 个分析师角色 + 8 个一键任务出一份「在当前宿主账号已有模型里选谁」的建议。
//
// 设计要点（2026-11-27 与用户确认）：
// 1. 推荐是**基于宿主实时模型清单**算的，不是仓库里写死的常量——用户换账号/加模型后推荐要跟着对。
// 2. 但一旦算出来就**固化到文件**，之后永远读缓存：不做每次打开的浮动推荐，否则用户每次看到的都不一样，
//    且会持续产生 LLM 调用成本。清单本身变了（sourceHash 变）只把状态标成 stale 并提示，不自动重算。
// 3. 生成优先用 LLM（能读懂模型名里的定位差异），LLM 不可用或输出不合法时退回本地规则画像（pro/flash 等判轻重），
//    并把 source 标成 fallback，前端据此显示「规则推断」而不是假装是模型判断。
//
// 本文件是纯函数模块（CommonJS → 由 tools/build.js 转 ESM），不引入任何依赖，也不读文件、不调网络。

const EFFORT_VALUES = ['default', 'off', 'low', 'medium', 'high', 'max']

const PRESET_IDS = ['inherit', 'fast', 'budget', 'balanced', 'quality', 'deepseek-only']

// 角色画像：weight 决定优先挑「重推理」还是「轻快」的模型，effort 是规则兜底时的推荐强度
const ROLE_BIAS = {
  选股: { weight: 'light', effort: 'low', duty: '全市场海选，候选多、结论只做粗筛，速度与成本优先' },
  消息: { weight: 'light', effort: 'low', duty: '收集与汇总消息面，检索型工作，不需要重推理' },
  深度: { weight: 'heavy', effort: 'high', duty: '单票深度诊断，要读大量行情与财务数据，是全链路质量关键路径' },
  总判断: { weight: 'heavy', effort: 'max', duty: '汇总各阶段给最终结论；与深度选不同厂商可避免同源自证' },
  波段: { weight: 'heavy', effort: 'high', duty: '中长周期波段池建池与跟踪，看趋势延续与纪律执行' },
}

// 一键任务的默认预设：多阶段 + 要出结论的走 inherit（跟角色配置走），单点扫描类用轻档
const TEMPLATE_BIAS = {
  'stock-review': { preset: 'inherit', duty: '消息→深度→总判断三阶段串联，每段都要质量' },
  'stock-quick': { preset: 'fast', duty: '只要一个快速结论，不值得上重模型' },
  'compare-deep': { preset: 'inherit', duty: '两只票同口径深研，数据一致性要求高' },
  'portfolio-review': { preset: 'inherit', duty: '要看全局持仓与调仓优先级，结论质量优先' },
  'morning-news': { preset: 'fast', duty: '早盘时效性要求高，深度推理来不及' },
  'swing-weekly': { preset: 'inherit', duty: '每周一次，频率低，值得用好模型' },
  'watch-daily': { preset: 'balanced', duty: '每天跑，频率与质量折中' },
  'market-screen-full': { preset: 'balanced', duty: '四角色全流程串行，耗时长，均衡档更现实' },
}

const HEAVY_HINTS = ['pro', 'max', 'ultra', 'opus', 'think', 'reason']
const LIGHT_HINTS = ['flash', 'mini', 'lite', 'turbo', 'small', 'air', 'nano']

/** 稳定短哈希（FNV-1a 32 位）：只用来判断模型清单有没有变，不是安全用途 */
function hashString(input) {
  let h = 0x811c9dc5
  const s = String(input == null ? '' : input)
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0
  }
  return ('00000000' + h.toString(16)).slice(-8)
}

/** 清单指纹：只看可选的 provider/model（排除 inherit），排序后哈希，与顺序无关 */
function recommendationSourceHash(modelOptions) {
  const list = (Array.isArray(modelOptions) ? modelOptions : [])
    .filter((o) => o && o.value && o.value !== 'inherit')
    .map((o) => String(o.value))
    .sort()
  return hashString(list.join('\n'))
}

/** 把宿主模型清单按「重推理 / 轻快 / 未知」分三档，供规则兜底和信息展示使用 */
function classifyModels(modelOptions) {
  const all = (Array.isArray(modelOptions) ? modelOptions : [])
    .filter((o) => o && o.value && o.value !== 'inherit')
    .map((o) => {
      const id = String(o.model || String(o.value).split('/').slice(1).join('/') || o.value)
      const lower = id.toLowerCase()
      let weight = 'mid'
      if (HEAVY_HINTS.some((k) => lower.includes(k))) weight = 'heavy'
      else if (LIGHT_HINTS.some((k) => lower.includes(k))) weight = 'light'
      return { value: String(o.value), provider: String(o.provider || String(o.value).split('/')[0]), model: id, label: String(o.label || o.value), weight }
    })
  return {
    all,
    heavy: all.filter((m) => m.weight === 'heavy'),
    light: all.filter((m) => m.weight === 'light'),
    mid: all.filter((m) => m.weight === 'mid'),
  }
}

/** 按倾向挑一个池子：heavy 不足时退到 mid，再退到全部 */
function pickPool(classified, weight) {
  if (weight === 'light') {
    return classified.light.length ? classified.light : (classified.mid.length ? classified.mid : classified.all)
  }
  if (classified.heavy.length) return classified.heavy
  return classified.mid.length ? classified.mid : classified.all
}

/**
 * 规则兜底推荐：纯靠模型名画像 + 角色倾向推，不调 LLM。
 * 总判断会尽量挑与深度**不同 provider** 的重模型（避免同源自证），没有可换的才用同一个。
 */
function fallbackRecommendations(modelOptions, roleCodes) {
  const rolesIn = (Array.isArray(roleCodes) && roleCodes.length ? roleCodes : Object.keys(ROLE_BIAS))
  const classified = classifyModels(modelOptions)
  const out = { roles: {}, templates: {} }
  const picked = {}
  for (const code of rolesIn) {
    const bias = ROLE_BIAS[code] || { weight: 'heavy', effort: 'medium', duty: '' }
    let pool = pickPool(classified, bias.weight)
    // 总判断要的是「另一个脑子」，不是「更大的脑子」：把 heavy+mid 一起当候选，
    // 否则清单里的非重推理模型（如 glm-5.3）永远进不了视野，异构就无从谈起。
    if (code === '总判断') {
      const wide = classified.heavy.concat(classified.mid)
      if (wide.length) pool = wide
    }
    if (!pool.length) { out.roles[code] = { route: 'inherit', effort: bias.effort, reason: '当前清单里没有可选的模型，先继承宿主' }; continue }
    let chosen = pool[0]
    if (code === '总判断' && picked['深度'] && picked['深度'].provider === chosen.provider) {
      const alt = pool.find((m) => m.provider !== chosen.provider)
      if (alt) chosen = alt
    }
    picked[code] = chosen
    // 理由必须描述**实际结果**：没换成异构的还写「避免同源自证」就是在误导用户
    const why = code === '总判断'
      ? (picked['深度'] && picked['深度'].provider !== chosen.provider ? '与深度异构，避免同源自证' : '清单里没有可与深度异构的重模型，暂用同厂')
      : bias.duty
    out.roles[code] = { route: chosen.value, effort: bias.effort, reason: why }
  }
  const templateIds = Object.keys(TEMPLATE_BIAS)
  for (const id of templateIds) {
    const b = TEMPLATE_BIAS[id]
    out.templates[id] = { preset: b.preset, reason: b.duty }
  }
  out.summary = '按模型名画像推断：重推理档给深度/总判断/波段，轻快档给选股/消息。'
  return out
}

/** 生成给 LLM 的推荐提示词：把清单、角色职责、任务职责、输出格式一次说清 */
function buildRecommendPrompt(modelOptions, roleCodes, templateIds) {
  const rolesIn = (Array.isArray(roleCodes) && roleCodes.length ? roleCodes : Object.keys(ROLE_BIAS))
  const templatesIn = (Array.isArray(templateIds) && templateIds.length ? templateIds : Object.keys(TEMPLATE_BIAS))
  const list = (Array.isArray(modelOptions) ? modelOptions : []).filter((o) => o && o.value && o.value !== 'inherit')
  const modelLines = list.map((o) => '- ' + o.value + (o.label && o.label !== o.value ? '（' + o.label + '）' : '')).join('\n') || '- （清单为空）'
  const roleLines = rolesIn.map((c) => {
    const b = ROLE_BIAS[c] || { duty: '通用分析角色' }
    return '- ' + c + '：' + b.duty
  }).join('\n')
  const templateLines = templatesIn.map((id) => {
    const b = TEMPLATE_BIAS[id] || { duty: '' }
    return '- ' + id + '：' + b.duty
  }).join('\n')
  return [
    '你在为 A 股投研流水线（dsh-invest）推荐模型配置。只能从下面这份宿主账号已有的模型清单里选，不许编造模型名。',
    '',
    '【可选模型（值 = provider/model）】',
    modelLines,
    '',
    '【分析师角色与职责】',
    roleLines,
    '',
    '【一键任务与职责】',
    templateLines,
    '',
    '【输出要求】',
    '1. 每个角色给 route（必须是清单里的某个值，或 inherit 表示跟随宿主）与 effort（' + EFFORT_VALUES.join('/') + '）。',
    '2. 每个一键任务给 preset（' + PRESET_IDS.join('/') + '）。',
    '3. reason 不超过 30 字，说清「为什么这个角色/任务配这一档」，不要复述角色职责。',
    '4. 总判断尽量与深度选不同厂商的模型，避免同源自证；若清单里只有一家厂商就照实选。',
    '5. 只输出一个 JSON 对象，不要任何解释文字、不要 Markdown 代码围栏。',
    '',
    '【JSON 结构】',
    '{"roles":{' + rolesIn.map((c) => '"' + c + '":{"route":"...","effort":"...","reason":"..."}').join(',') + '},',
    '"templates":{' + templatesIn.map((id) => '"' + id + '":{"preset":"...","reason":"..."}').join(',') + '},',
    '"summary":"一句话总说明"}',
  ].join('\n')
}

/** 从 LLM 输出里捞出 JSON：优先代码围栏，其次第一个平衡的 {...} */
function extractJsonObject(text) {
  const raw = String(text == null ? '' : text)
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidates = []
  if (fenced) candidates.push(fenced[1])
  candidates.push(raw)
  for (const c of candidates) {
    const start = c.indexOf('{')
    if (start < 0) continue
    let depth = 0
    let inStr = false
    let esc = false
    for (let i = start; i < c.length; i++) {
      const ch = c[i]
      if (inStr) {
        if (esc) esc = false
        else if (ch === '\\') esc = true
        else if (ch === '"') inStr = false
        continue
      }
      if (ch === '"') { inStr = true; continue }
      if (ch === '{') depth++
      else if (ch === '}') {
        depth--
        if (depth === 0) {
          try { return JSON.parse(c.slice(start, i + 1)) } catch (e) { break }
        }
      }
    }
  }
  return null
}

/**
 * 校验并归一 LLM 输出。
 * 容错策略：单个条目不合法就丢掉那条（用 fallback 补），不让一条脏数据废掉整份推荐；
 * issues 里记下问题，前端可以据此显示「部分条目已回退规则」。
 */
function normalizeRecommendations(obj, modelOptions, roleCodes, templateIds) {
  const rolesIn = (Array.isArray(roleCodes) && roleCodes.length ? roleCodes : Object.keys(ROLE_BIAS))
  const templatesIn = (Array.isArray(templateIds) && templateIds.length ? templateIds : Object.keys(TEMPLATE_BIAS))
  const allowed = new Set((Array.isArray(modelOptions) ? modelOptions : []).filter((o) => o && o.value).map((o) => String(o.value)))
  allowed.add('inherit')
  const fb = fallbackRecommendations(modelOptions, rolesIn)
  const issues = []
  const out = { roles: {}, templates: {} }
  const srcRoles = (obj && obj.roles) || {}
  for (const code of rolesIn) {
    const r = srcRoles[code]
    if (!r || typeof r !== 'object') { out.roles[code] = fb.roles[code]; issues.push(code + '：模型未给建议，已用规则补'); continue }
    const route = String(r.route == null ? '' : r.route).trim()
    const effort = String(r.effort == null ? '' : r.effort).trim()
    const reason = String(r.reason == null ? '' : r.reason).trim().slice(0, 60)
    const routeOk = allowed.has(route)
    const effortOk = EFFORT_VALUES.indexOf(effort) >= 0
    if (!routeOk) issues.push(code + '：模型给了清单外的 ' + (route || '空值') + '，已用规则补')
    if (!effortOk && routeOk) issues.push(code + '：思考强度 ' + (effort || '空值') + ' 不合法，已改' + fb.roles[code].effort)
    out.roles[code] = {
      route: routeOk ? route : fb.roles[code].route,
      effort: effortOk ? effort : fb.roles[code].effort,
      reason: reason || fb.roles[code].reason,
    }
  }
  const srcTemplates = (obj && obj.templates) || {}
  for (const id of templatesIn) {
    const t = srcTemplates[id]
    const preset = t && typeof t === 'object' ? String(t.preset == null ? '' : t.preset).trim() : ''
    if (PRESET_IDS.indexOf(preset) < 0) {
      if (t) issues.push(id + '：预设 ' + (preset || '空值') + ' 不合法，已用规则补')
      out.templates[id] = fb.templates[id]
      continue
    }
    out.templates[id] = { preset, reason: String((t.reason || '')).trim().slice(0, 60) || fb.templates[id].reason }
  }
  out.summary = String((obj && obj.summary) || '').trim().slice(0, 120) || fb.summary
  return { data: out, issues }
}

/** 解析 LLM 原始输出为可用推荐；解析不出来时整体退回规则 */
function parseRecommendations(text, modelOptions, roleCodes, templateIds) {
  const obj = extractJsonObject(text)
  if (!obj) {
    return { ok: false, data: fallbackRecommendations(modelOptions, roleCodes), issues: ['模型输出不是合法 JSON，整份改用规则推断'] }
  }
  const { data, issues } = normalizeRecommendations(obj, modelOptions, roleCodes, templateIds)
  return { ok: true, data, issues }
}

/** 缓存是否还匹配当前清单 */
function isCacheFresh(cache, modelOptions) {
  if (!cache || typeof cache !== 'object') return false
  // 落盘文档形如 { sourceHash, data: { roles, templates } }；兼容早期扁平写法（顶层直接是 roles）
  if (!(cache.data && cache.data.roles) && !cache.roles) return false
  return String(cache.sourceHash || '') === recommendationSourceHash(modelOptions)
}

export {
  EFFORT_VALUES,
  PRESET_IDS,
  ROLE_BIAS,
  TEMPLATE_BIAS,
  hashString,
  recommendationSourceHash,
  classifyModels,
  fallbackRecommendations,
  buildRecommendPrompt,
  extractJsonObject,
  normalizeRecommendations,
  parseRecommendations,
  isCacheFresh,
}