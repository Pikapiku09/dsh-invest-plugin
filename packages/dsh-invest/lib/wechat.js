// 公众号日报：把外部已过风控的公众号通道（默认 we-mp-rss）拉回来的文章
// 规范化、落盘（正文 Markdown + 图片本地化），供工作台大屏与投研流水线注入使用。
// 换源只改 fetchArticles() 一处：它负责把任意通道的返回变成 RawItem[]。
import { promises as fsp } from "node:fs"
import { createHash } from "node:crypto"
import { dirname, join, normalize as pathNormalize } from "node:path"

const BASE_DIR = (typeof process !== "undefined" && process.env && process.env.DSH_INVEST_BASE_DIR) || "E:/Dsh_WorkSapce/Dify_Agents"
const WECHAT_DIR = BASE_DIR + "/.dsh-invest/wechat"
const CONFIG_FILE = WECHAT_DIR + "/config.json"
const STATE_FILE = WECHAT_DIR + "/state.json"
const INDEX_FILE = WECHAT_DIR + "/index.json"

const DEFAULT_CONFIG = {
  channel: "none",
  baseUrl: "",
  ak: "",
  sk: "",
  summaryModel: "inherit",
  accounts: [], // [{ name: "全民操盘手", feedId: "MP_WXS_xxx" }]
}

const ymd = (d) => {
  const t = d instanceof Date ? d : new Date(d)
  const p = (n) => String(n).padStart(2, "0")
  return t.getFullYear() + "-" + p(t.getMonth() + 1) + "-" + p(t.getDate())
}
const today = () => ymd(new Date())
const sha = (s) => createHash("sha1").update(String(s)).digest("hex")

async function readJson(file, fallback) {
  let text
  // 读失败（含 ENOENT）直接回退，不改名——轮询期间的一次瞬时 EPERM 不该把好文件当成坏文件
  try { text = await fsp.readFile(file, "utf8") } catch { return fallback }
  try { return JSON.parse(text) } catch {
    // 内容确实坏了才隔离留证，避免下次写入把唯一的现场覆盖掉
    try { await fsp.rename(file, file + ".corrupt-" + Date.now()) } catch { /* 隔离失败也继续回退 */ }
    return fallback
  }
}
async function writeJson(file, value) {
  await fsp.mkdir(dirname(file), { recursive: true })
  // 先写临时文件再 rename：进程被杀/断电时不会留下半截 JSON（公众号索引与配置都是唯一真相）
  const tmp = file + ".tmp-" + process.pid + "-" + Date.now()
  try {
    await fsp.writeFile(tmp, JSON.stringify(value, null, 2), "utf8")
    await fsp.rename(tmp, file)
  } catch (e) {
    try { await fsp.unlink(tmp) } catch { /* ignore */ }
    throw e
  }
}

function normalizeAccounts(accounts) {
  return (Array.isArray(accounts) ? accounts : []).filter((a) => a && String(a.name || "").trim()).map((a) => {
    const sourceUrl = String(a.sourceUrl || "").trim()
    const source = ["sina-weibo", "sina-blog"].includes(a.source) ? a.source : "wemp-rss"
    return { name: String(a.name).trim(), feedId: String(a.feedId || "").trim(), source, sourceUrl: /^https?:\/\//i.test(sourceUrl) ? sourceUrl : "" }
  })
}
function isWechatConfigured(cfg) {
  const accounts = Array.isArray(cfg && cfg.accounts) ? cfg.accounts : []
  return Boolean(accounts.length && accounts.every((a) => {
    const publicReady = ["sina-weibo", "sina-blog"].includes(a.source) && /^https?:\/\//i.test(a.sourceUrl || "")
    const feed = String(a.feedId || "")
    return publicReady || /^https?:/i.test(feed) || Boolean(cfg.baseUrl && feed)
  }))
}
async function loadConfig() {
  const c = await readJson(CONFIG_FILE, null)
  if (!c || typeof c !== "object") return Object.assign({}, DEFAULT_CONFIG)
  return Object.assign({}, DEFAULT_CONFIG, c, { accounts: normalizeAccounts(c.accounts) })
}
async function saveConfig(patch) {
  const cur = await loadConfig()
  const next = Object.assign(cur, patch && typeof patch === "object" ? patch : {})
  next.accounts = normalizeAccounts(next.accounts)
  await writeJson(CONFIG_FILE, next)
  return next
}

// ---------- HTML → Markdown（够用即可：段落/标题/加粗/列表/图片/链接/换行） ----------
const ENT = { "&nbsp;": " ", "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&ldquo;": "“", "&rdquo;": "”", "&mdash;": "—", "&hellip;": "…" }
function decodeEntities(s) {
  return String(s).replace(/&[a-z#0-9]+;/gi, (m) => ENT[m.toLowerCase()] ?? (m[0] === "&" && m[1] === "#" ? (() => {
    const n = m[2] === "x" || m[2] === "X" ? parseInt(m.slice(3, -1), 16) : parseInt(m.slice(2, -1), 10)
    return Number.isFinite(n) ? String.fromCodePoint(n) : m
  })() : m))
}
const stripTags = (s) => decodeEntities(String(s).replace(/<[^>]+>/g, "")).replace(/[ \t]+/g, " ").trim()

function htmlToMarkdown(html) {
  let s = String(html || "")
  s = s.replace(/<!--[\s\S]*?-->/g, "")
  s = s.replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, "")
  // 图片先抽出来，避免后面被当普通标签删掉
  s = s.replace(/<img\b[^>]*>/gi, (tag) => {
    const src = (tag.match(/\bdata-src\s*=\s*["']([^"']+)["']/i) || tag.match(/\bsrc\s*=\s*["']([^"']+)["']/i) || [])[1] || ""
    const alt = (tag.match(/\balt\s*=\s*["']([^"']*)["']/i) || [])[1] || ""
    return src ? "\n\n![".concat(alt, "](", decodeEntities(src), ")\n\n") : ""
  })
  s = s.replace(/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (m, href, inner) => {
    const t = stripTags(inner)
    return t ? "[" + t + "](" + decodeEntities(href) + ")" : ""
  })
  s = s.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (m, lv, inner) => "\n\n" + "#".repeat(Number(lv)) + " " + stripTags(inner) + "\n\n")
  s = s.replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, (m, _t, inner) => "**" + stripTags(inner) + "**")
  s = s.replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, (m, _t, inner) => "*" + stripTags(inner) + "*")
  s = s.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (m, inner) => "\n- " + stripTags(inner))
  s = s.replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (m, inner) => "\n\n> " + stripTags(inner) + "\n\n")
  s = s.replace(/<br\s*\/?>/gi, "\n")
  s = s.replace(/<\/(p|div|section|table|tr|h[1-6]|li|blockquote)>/gi, "\n\n")
  s = s.replace(/<[^>]+>/g, "")
  s = decodeEntities(s)
  s = s.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").replace(/^\s+|\s+$/g, "")
  return s
}

// ---------- 外部通道：we-mp-rss ----------
// 返回 RawItem[]：{ account, title, url, publishedAt, html, digest, sn }
function authHeaders(cfg) {
  const headers = {
    Accept: "text/html,application/json,application/rss+xml,application/xml,text/xml;q=0.9,*/*;q=0.8",
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/142 Safari/537.36",
  }
  if (cfg.ak) headers.Authorization = "AK-SK " + cfg.ak + ":" + (cfg.sk || "")
  return headers
}

async function fetchText(url, cfg, timeoutMs = 25000) {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), timeoutMs)
  try {
    const r = await fetch(url, { headers: authHeaders(cfg), signal: ctl.signal })
    const body = await r.text()
    if (!r.ok) throw new Error("HTTP " + r.status + "：" + body.slice(0, 120))
    return body
  } finally { clearTimeout(timer) }
}

function parseRssItems(xml, account) {
  const out = []
  const items = String(xml).match(/<item\b[\s\S]*?<\/item>/gi) || []
  const pick = (block, tag) => {
    const m = block.match(new RegExp("<" + tag + "\\b[^>]*>([\\s\\S]*?)</" + tag + ">", "i"))
    if (!m) return ""
    return decodeEntities(m[1].replace(/^<!\[CDATA\[|\]\]>$/g, "").trim())
  }
  for (const block of items) {
    const link = pick(block, "link")
    const html = pick(block, "content:encoded") || pick(block, "description")
    out.push({
      account,
      title: stripTags(pick(block, "title")),
      url: /^https?:/i.test(link) ? link : "",
      publishedAt: pick(block, "pubDate"),
      html,
      digest: stripTags(pick(block, "description")).slice(0, 200),
      // we-mp-rss 的 guid 是文章 URL，真 sn 藏在 /s/<sn> 里；拿不到再退回整条 guid／内容哈希
      sn: (/\/s\/([A-Za-z0-9_-]{6,})/.exec(pick(block, "guid") || link) || [])[1] || pick(block, "guid") || sha(account + link),
    })
  }
  // 通道有新→旧也有旧→新的：按 pubDate 倒序，解析不出的排末尾并保持原顺序（否则 limit 会取到旧文章）
  const ts = out.map((it) => Date.parse(it.publishedAt))
  if (ts.some(Number.isFinite)) {
    const order = out.map((_, i) => i)
    order.sort((a, b) => (Number.isFinite(ts[b]) ? ts[b] : -Infinity) - (Number.isFinite(ts[a]) ? ts[a] : -Infinity) || a - b)
    return order.map((i) => out[i])
  }
  return out
}

function absoluteHttpUrl(href, base) {
  try { const u = new URL(href, base); return /^https?:$/.test(u.protocol) ? u.href : "" } catch { return "" }
}
function publicSourceMeta(source) {
  return source === "sina-blog"
    ? { sourceLabel: "徐小明 · 新浪博客公开同源" }
    : { sourceLabel: "倩男游神 · 新浪公开同源" }
}

function articlePublishDate(article) {
  const explicit = String(article?.remoteSource?.publishDate || "").slice(0, 10)
  if (/^20\d{2}-\d{2}-\d{2}$/.test(explicit)) return explicit
  const raw = String(article?.publishedAt || article?.fetchedAt || "")
  if (/^20\d{2}-\d{2}-\d{2} \d{2}:\d{2}/.test(raw)) return raw.slice(0, 10)
  const time = Date.parse(raw)
  return Number.isFinite(time) ? new Date(time + 8 * 3600000).toISOString().slice(0, 10) : ""
}

function nextWeekday(date) {
  if (!/^20\d{2}-\d{2}-\d{2}$/.test(date)) return ""
  const d = new Date(date + "T00:00:00.000Z")
  do { d.setUTCDate(d.getUTCDate() + 1) } while (d.getUTCDay() === 0 || d.getUTCDay() === 6)
  return d.toISOString().slice(0, 10)
}

export function classifyIssueArticle(article) {
  if (article?.account === "投资明见") {
    const text = String(article?.title || "") + "\n" + String(article?.markdown || article?.digest || "")
    return /操作策略|明天|明日|次日|下周|后市|接下来/.test(text) ? "xmStrategy" : "xmReview"
  }
  if (article?.account !== "全民操盘手") return "supplementDisplay"
  const text = String(article?.title || "") + "\n" + String(article?.markdown || article?.digest || "")
  const predictionReview = /预测图[\s\S]{0,24}(?:满意|回顾|复盘|验证|准确(?!率不高)|命中)|(?:满意|回顾|验证|准确(?!率不高)|命中)[\s\S]{0,24}预测图|(?:昨天|昨日|上周|此前)[\s\S]{0,50}预测图/.test(text)
  if (/预测图/.test(text) && !predictionReview) return (Array.isArray(article?.images) && article.images.length) || (Array.isArray(article?.imageErrors) && article.imageErrors.length) ? "primaryPrediction" : "supplementForward"
  if (predictionReview) return "supplementDisplay"
  return /明日|明天|次日|下周|后市|接下来|操作策略/.test(text) ? "supplementForward" : "qmReview"
}

function xmBoardText(article, board) {
  const text = plainText(article?.markdown || article?.digest || "")
  if (article?.role === "xmReview") return board === "review" ? text : ""
  if (article?.role !== "xmStrategy") return text
  const parts = text.split(/(?<=[。！？；])|\n+/).map((part) => part.trim()).filter((part) => part && !/盘中(?:即时|同步)?直播|点击进入/.test(part))
  if (board === "forecast") {
    const picked = parts.filter((part) => /明天|明日|次日|下周|后市|接下来/.test(part))
    return picked.join("\n")
  }
  return parts.filter((part) => /今天|今日|当日|收盘|盘面|结构|分化|量能|反弹|调整|上涨|下跌|整理|大涨|大跌|底部|顶部|昨天|昨日|上周/.test(part)).join("\n")
}

function emptyIssue(date) {
  return { date, primaryPrediction: null, publishWindow: null, articles: [], supplements: [], boards: { forecast: { articleSns: [] }, review: { articleSns: [] } } }
}

export function buildIssueView(date, articles) {
  const classified = (Array.isArray(articles) ? articles : []).map((article) => Object.assign({}, article, { role: classifyIssueArticle(article) }))
  const candidates = classified.filter((article) => article.role === "primaryPrediction" && nextWeekday(articlePublishDate(article)) === date)
    .sort((a, b) => String(b.publishedAt || "").localeCompare(String(a.publishedAt || "")))
  if (!candidates.length) return emptyIssue(date)
  const primaryPrediction = candidates[0]
  const publishDate = articlePublishDate(primaryPrediction)
  const candidateSns = new Set(candidates.map((article) => article.sn))
  const windowArticles = classified.filter((article) => articlePublishDate(article) === publishDate && !candidateSns.has(article.sn))
  const qmReview = windowArticles.find((article) => article.role === "qmReview") || null
  const xmStrategy = windowArticles.find((article) => article.role === "xmStrategy") || null
  const xmReview = windowArticles.find((article) => article.role === "xmReview") || null
  const coreSns = new Set([primaryPrediction.sn, qmReview?.sn, xmStrategy?.sn, xmReview?.sn].filter(Boolean))
  const supplements = windowArticles.filter((article) => !coreSns.has(article.sn) && (article.role === "supplementForward" || article.role === "supplementDisplay"))
  const forwardSns = supplements.filter((article) => article.role === "supplementForward").map((article) => article.sn)
  const selected = [primaryPrediction, qmReview, xmStrategy, xmReview, ...supplements].filter(Boolean)
  return {
    date,
    primaryPrediction,
    publishWindow: { date: publishDate, start: publishDate + " 00:00", end: publishDate + " 23:59", timeZone: "Asia/Shanghai" },
    articles: selected,
    supplements,
    boards: {
      forecast: { articleSns: [primaryPrediction.sn, xmStrategy?.sn, ...forwardSns].filter(Boolean) },
      review: { articleSns: [qmReview?.sn, xmReview?.sn, xmStrategy && xmBoardText(xmStrategy, "review") ? xmStrategy.sn : null].filter(Boolean) },
    },
  }
}

export function buildIssueIndex(articles, limit = 5) {
  const list = Array.isArray(articles) ? articles : []
  const dates = [...new Set(list.filter((article) => classifyIssueArticle(article) === "primaryPrediction")
    .map((article) => nextWeekday(articlePublishDate(article))).filter(Boolean))]
    .sort((a, b) => b.localeCompare(a)).slice(0, Math.max(1, Math.min(5, Number(limit) || 5)))
  return dates.map((date) => {
    const view = buildIssueView(date, list)
    return {
      date, publishDate: view.publishWindow.date, sn: view.primaryPrediction.sn,
      title: view.primaryPrediction.title, imageCount: view.primaryPrediction.images.length,
      fetchedAt: Math.max(0, ...view.articles.map((article) => Number(article.savedAt) || 0)) || null,
      accounts: view.articles.map((article) => ({ sn: article.sn, account: article.account, title: article.title, imageCount: article.images.length })),
      boards: view.boards,
    }
  })
}

function parseSinaWeiboList(html, account, listUrl) {
  const out = []
  for (const m of String(html).matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    if (!/post-link/.test(m[1])) continue
    const href = (m[1].match(/\bhref\s*=\s*["']([^"']+)["']/i) || [])[1] || ""
    const url = absoluteHttpUrl(href, listUrl)
    const id = (url.match(/\/news\/detail\/(\d+)\.html/) || [])[1]
    if (!id) continue
    const textBlock = (m[2].match(/<div\b[^>]*class=["'][^"']*post-text[^"']*["'][^>]*>([\s\S]*?)<\/div>/i) || [])[1] || ""
    const text = stripTags(textBlock).replace(/\s+/g, " ").trim()
    if (!/预测图|复盘|股市|创业板|A股|午评|点评|策略|底背离|顶背离|男哥|大阳线|指数|筹码|MACD/i.test(text)) continue
    const timeBlock = (m[2].match(/<div\b[^>]*class=["'][^"']*time[^"']*["'][^>]*>([\s\S]*?)<\/div>/i) || [])[1] || ""
    const publishedAt = (stripTags(timeBlock).match(/20\d{2}-\d{2}-\d{2} \d{2}:\d{2}/) || [])[0] || ""
    out.push({
      account, title: text.split(/[，。！？\r\n]/)[0].trim().slice(0, 80) || "倩男游神股市分析",
      url, publishedAt, digest: text.slice(0, 200), sn: "sina-weibo-" + id,
      source: "sina-weibo", ...publicSourceMeta("sina-weibo"), isPrediction: /预测图/.test(text),
    })
  }
  return out
}

function parseSinaBlogList(html, account, listUrl) {
  const out = []
  for (const m of String(html).matchAll(/<div\b[^>]*class=["'][^"']*articleCell[^"']*["'][^>]*>([\s\S]*?)<\/div>/gi)) {
    const block = m[1]
    const href = (block.match(/<span\b[^>]*class=["'][^"']*atc_title[^"']*["'][^>]*>[\s\S]*?<a\b[^>]*href=["']([^"']+)["']/i) || [])[1] || ""
    const url = absoluteHttpUrl(href, listUrl)
    const id = (url.match(/\/blog_([A-Za-z0-9]+)\.html/) || [])[1]
    if (!id) continue
    const titleBlock = (block.match(/<span\b[^>]*class=["'][^"']*atc_title[^"']*["'][^>]*>([\s\S]*?)<\/span>/i) || [])[1] || ""
    const title = stripTags(titleBlock)
    if (!title || /盘中(?:即时|同步)?直播/.test(title)) continue
    const publishedAt = (stripTags(block).match(/20\d{2}-\d{2}-\d{2} \d{2}:\d{2}/) || [])[0] || ""
    out.push({ account, title, url, publishedAt, digest: title, sn: "sina-blog-" + id, source: "sina-blog", ...publicSourceMeta("sina-blog"), isPrediction: false })
  }
  return out
}

function sinaArticleBody(html, source) {
  let body = ""
  if (source === "sina-blog") {
    body = String(html).split("<!-- 正文开始 -->")[1]?.split("<!-- 正文结束 -->")[0] || ""
    if (!/articalContent/.test(body)) return ""
    body = body.replace(/\b(src|href)\s*=\s*(["'])\/\//gi, "$1=$2https://")
  } else {
    body = (String(html).match(/<article\b[^>]*class=["'][^"']*article-content[^"']*["'][^>]*>([\s\S]*?)<\/article>/i) || [])[1] || ""
    body = body.replace(/<div\b[^>]*class=["'][^"']*publish-info[^"']*["'][^>]*>[\s\S]*?<\/div>/gi, "")
    body = body.replace(/https?:\/\/(wx\d\.sinaimg\.cn)\/(?:thumbnail|middle|bmiddle)\//gi, "https://$1/large/")
  }
  if (stripTags(body).length < 10 && !/<img\b/i.test(body)) throw new Error("页面中未找到有效正文")
  return body
}

async function fetchSinaPublic(account, cfg, limit, collectionDate, knownSns, force) {
  const source = account.source === "sina-blog" ? "sina-blog" : "sina-weibo"
  const listUrl = String(account.sourceUrl || "").trim()
  const listHtml = await fetchText(listUrl, cfg)
  const list = source === "sina-blog" ? parseSinaBlogList(listHtml, account.name, listUrl) : parseSinaWeiboList(listHtml, account.name, listUrl)
  if (!list.length) throw new Error("公开同源列表没有可用股市文章")
  const items = []
  const errors = []
  const warnings = []
  let selected = list
  if (/^20\d{2}-\d{2}-\d{2}$/.test(collectionDate || "")) {
    const from = new Date(Date.parse(collectionDate + "T00:00:00.000Z") - 86400000).toISOString().slice(0, 10)
    const known = knownSns instanceof Set ? knownSns : new Set()
    const backfill = known.size > 0
    selected = []
    let capped = false
    for (const item of list.slice().sort((a, b) => String(b.publishedAt).localeCompare(String(a.publishedAt)))) {
      const day = String(item.publishedAt || "").slice(0, 10)
      if (day > collectionDate) continue
      if (backfill && known.has(item.sn) && !force) break
      if (!backfill && day < from) break
      if (selected.length >= 20) { capped = true; break }
      selected.push(item)
    }
    if (capped) warnings.push(account.name + "：采集窗口文章达到 20 条保护上限，剩余文章未读取")
  } else selected = list.slice(0, limit)
  for (const item of selected) {
    try {
      const detail = await fetchText(item.url, cfg)
      const html = sinaArticleBody(detail, source)
      items.push(Object.assign({}, item, { html, digest: stripTags(html).slice(0, 200) }))
    } catch (e) {
      errors.push(account.name + "：" + item.url + " 正文抓取失败（" + String(e && e.message ? e.message : e).slice(0, 120) + "）")
    }
  }
  return { items, errors, warnings, noUpdates: selected.length === 0 }
}

async function fetchRssAccount(account, cfg, limit) {
  const feed = String(account.feedId || "").trim()
  if (!feed) throw new Error("缺少 feedId")
  const base = String(cfg.baseUrl || "").replace(/\/+$/, "")
  const urls = /^https?:/i.test(feed) ? [feed] : [base + "/feed/" + encodeURIComponent(feed) + ".xml", base + "/rss/" + encodeURIComponent(feed)]
  let lastErr = ""
  for (const u of urls) {
    try {
      const xml = await fetchText(u, cfg)
      const items = parseRssItems(xml, account.name).map((item) => Object.assign({}, item, { source: "wemp-rss", sourceLabel: "微信公众号 · we-mp-rss", isPrediction: /预测图/.test(item.title) }))
      if (items.length) return items.slice(0, limit)
      lastErr = "返回里没有 <item>"
    } catch (e) { lastErr = String(e && e.message ? e.message : e).slice(0, 160) }
  }
  throw new Error(lastErr || "抓取失败")
}

export async function fetchArticles(cfg, opts = {}) {
  const limit = Number(opts.limit) > 0 ? Number(opts.limit) : 5
  const accounts = Array.isArray(cfg.accounts) ? cfg.accounts : []
  if (!accounts.length) throw new Error("未配置订阅账号（config.json 的 accounts）")
  if (!cfg.baseUrl && !accounts.some((a) => a.sourceUrl || /^https?:/i.test(a.feedId || ""))) throw new Error("未配置通道地址（.dsh-invest/wechat/config.json 的 baseUrl 或 sourceUrl）")
  const out = []
  const errors = []
  const warnings = []
  for (const a of accounts) {
    let got = false
    let lastErr = ""
    const usePublic = a.sourceUrl && ["sina-weibo", "sina-blog"].includes(a.source)
    if (usePublic) {
      try {
        const result = await fetchSinaPublic(a, cfg, limit, opts.date, opts.knownByAccount && opts.knownByAccount.get(a.name), opts.force)
        warnings.push(...(result.warnings || []))
        if (result.items.length) { out.push(...result.items); errors.push(...result.errors); got = true }
        else if (result.noUpdates && !result.errors.length) got = true
        else lastErr = result.errors.join("；") || "公开同源没有可用文章"
      } catch (e) { lastErr = String(e && e.message ? e.message : e).slice(0, 160) }
    }
    if (!got && (cfg.baseUrl || /^https?:/i.test(a.feedId || ""))) {
      try {
        const items = await fetchRssAccount(a, cfg, limit)
        out.push(...items)
        got = true
        if (usePublic) errors.push(a.name + "：公开源不可用，已回退微信原文通道（" + lastErr + "）")
      } catch (e) {
        const rssErr = String(e && e.message ? e.message : e).slice(0, 160)
        lastErr = lastErr ? lastErr + "；微信备用：" + rssErr : rssErr
      }
    }
    if (!got) errors.push(a.name + "：" + (lastErr || "缺少可用通道或 feedId"))
  }
  if (!out.length && errors.length) throw new Error(errors.join("；"))
  return { items: out, errors, warnings }
}

// ---------- 落盘 ----------
// 目录键用 sn（微信文章 sn 全局唯一）；万一两号发出同 sn，后落盘的会覆盖前者
const artDir = (date, sn) => WECHAT_DIR + "/" + date + "/" + sn.replace(/[^\w-]/g, "").slice(0, 40)
const imageUrl = (date, sn, name) => "/dsh-invest/api/wechat/image?date=" + encodeURIComponent(date) + "&sn=" + encodeURIComponent(sn) + "&name=" + encodeURIComponent(name)

async function downloadImages(markdown, dir, date, sn, source) {
  const images = []
  const imageErrors = []
  const re = /!\[([^\]]*)\]\(([^)\s]+)\)/g
  let out = markdown
  let idx = 0
  const tasks = []
  for (const m of markdown.matchAll(re)) {
    const [whole, caption, src] = m
    if (!/^https?:/i.test(src)) { continue }
    idx += 1
    const name = idx + guessExt(src)
    tasks.push((async () => {
      try {
        const ctl = new AbortController()
        const timer = setTimeout(() => ctl.abort(), 20000)
        const referer = String(source || "").startsWith("sina-") ? "https://www.sina.cn/" : "https://mp.weixin.qq.com/"
        const r = await fetch(src, { headers: { "User-Agent": "Mozilla/5.0", Referer: referer }, signal: ctl.signal })
        clearTimeout(timer)
        if (!r.ok) throw new Error("HTTP " + r.status)
        const type = String(r.headers.get("content-type") || "")
        if (!/^image\//i.test(type)) throw new Error("非图片：" + type.slice(0, 40))
        const buf = Buffer.from(await r.arrayBuffer())
        if (buf.length > 12 * 1024 * 1024) throw new Error("图片过大")
        await fsp.writeFile(join(dir, "images", name), buf)
        images.push({ name, caption: String(caption || ""), src })
        out = out.split(whole).join("![" + (caption || "") + "](" + imageUrl(date, sn, name) + ")")
      } catch (e) {
        imageErrors.push({ name, src, error: String(e && e.message ? e.message : e).slice(0, 160) })
        // 单张图失败不阻断正文；失败原因写入 article.json 和采集健康状态。
      }
    })())
  }
  await Promise.all(tasks)
  images.sort((a, b) => Number(a.name) - Number(b.name))
  return { markdown: out, images, imageErrors }
}
function guessExt(url) {
  const m = String(url).match(/wx_fmt=([a-z]+)/i) || String(url).match(/\.(jpe?g|png|gif|webp)(?:$|\?)/i)
  const fmt = (m && m[1] ? m[1] : "jpg").toLowerCase()
  return fmt === "jpeg" ? ".jpg" : "." + fmt
}

export async function saveArticle(item, date) {
  const account = String(item.account || "未知")
  const sn = String(item.sn || sha(item.url || account + item.title)).slice(0, 40)
  const dir = artDir(date, sn)
  await fsp.mkdir(join(dir, "images"), { recursive: true })
  const body = htmlToMarkdown(item.html)
  // 首次采集时间只记第一次：force 重采会重写 savedAt，趋势快照据此判断证据截止，必须用不变的那一个
  const prev = await readJson(join(dir, "article.json"), null)
  const { markdown, images, imageErrors } = await downloadImages(body, dir, date, sn, item.source)
  const article = {
    sn, account, date,
    source: String(item.source || "wemp-rss"),
    sourceLabel: String(item.sourceLabel || "微信公众号 · we-mp-rss"),
    isPrediction: Boolean(item.isPrediction),
    title: String(item.title || "").slice(0, 200),
    url: String(item.url || ""),
    publishedAt: String(item.publishedAt || ""),
    digest: String(item.digest || "").slice(0, 300),
    markdown,
    textLength: markdown.length,
    images,
    imageErrors,
    savedAt: Date.now(),
    firstCollectedAt: Number(prev && (prev.firstCollectedAt || prev.savedAt)) || Date.now(),
  }
  await writeJson(join(dir, "article.json"), article)
  await fsp.writeFile(join(dir, "body.md"), markdown, "utf8")
  return article
}

function locationsFromDays(days, existing) {
  const locations = Object.assign({}, existing && typeof existing === "object" ? existing : {})
  for (const day of days) for (const entry of day.accounts || []) {
    if (!locations[entry.sn]) locations[entry.sn] = { date: day.date, account: entry.account, title: entry.title, imageCount: entry.imageCount || 0 }
  }
  return locations
}

async function readStoredArticles(index) {
  const days = Array.isArray(index.days) ? index.days : []
  const locations = locationsFromDays(days, index.locations)
  const articles = []
  for (const [sn, location] of Object.entries(locations)) {
    try {
      const article = JSON.parse(await fsp.readFile(join(artDir(location.date, sn), "article.json"), "utf8"))
      article.date = article.date || location.date
      article.images = (Array.isArray(article.images) ? article.images : []).map((image) => ({
        name: image.name, caption: image.caption || "", width: image.width ?? null, height: image.height ?? null,
        url: imageUrl(article.date, article.sn, image.name),
      }))
      articles.push(article)
    } catch { /* 目录被清理过，跳过 */ }
  }
  return articles
}

export async function readDaily(date, opts = {}) {
  const wanted = String(date || "").trim() || today()
  const index = await readJson(INDEX_FILE, { days: [] })
  const days = Array.isArray(index.days) ? index.days : []
  const articles = await readStoredArticles(index)
  const view = buildIssueView(wanted, articles)
  const legacyDay = days.find((day) => day && day.date === wanted) || null
  if (!view.primaryPrediction && !legacyDay) {
    const error = new Error("没有找到 " + wanted + " 期公众号日报")
    error.statusCode = 404
    throw error
  }
  const legacySns = new Set((legacyDay?.accounts || []).map((entry) => entry.sn))
  const accounts = view.primaryPrediction ? view.articles : articles.filter((article) => legacySns.has(article.sn))
  const issueMeta = (Array.isArray(index.issues) ? index.issues : []).find((issue) => issue.date === wanted)
  const daily = Object.assign({}, view, {
    requestedDate: wanted,
    fetchedAt: issueMeta?.fetchedAt || legacyDay?.fetchedAt || Math.max(0, ...accounts.map((article) => Number(article.savedAt) || 0)) || null,
    accounts,
    status: await status(),
  })
  if (opts.includeSummary === false) return daily
  return Object.assign(daily, { summary: await getSummaryState(wanted, daily) })
}

// 趋势快照用：目标交易日前几天内发布的全部文章（含角色分类）。是否计票由 trend.js 逐条判定，这里不做取舍。
export async function readTrendArticles(tradeDate, lookbackDays = 4) {
  const index = await readJson(INDEX_FILE, { days: [] })
  const articles = await readStoredArticles(index)
  const to = String(tradeDate)
  const from = new Date(Date.parse(to + 'T00:00:00Z') - Math.max(1, lookbackDays) * 86400000).toISOString().slice(0, 10)
  return articles
    .map((article) => Object.assign({}, article, { role: classifyIssueArticle(article) }))
    .filter((article) => { const d = articlePublishDate(article); return Boolean(d) && d >= from && d <= to })
}

// ---------- 双板块模型总结：真实原文与模型归纳分开缓存 ----------
const SUMMARY_PROMPT_VERSION = "v2-board-2"
const SUMMARY_DIR = WECHAT_DIR + "/summaries"
const summaryInFlight = new Map()

export function buildBoardInputs(view) {
  const select = (roles) => (view.articles || []).filter((article) => roles.includes(article.role))
  const make = (board, title, articles) => {
    articles = articles.map((article) => article.role === "xmStrategy" || article.role === "xmReview"
      ? Object.assign({}, article, { markdown: xmBoardText(article, board) }) : article)
      .filter((article) => !["xmReview", "xmStrategy"].includes(article.role) || article.markdown || (board === "forecast" && article.role === "xmStrategy"))
    const material = articles.map((article) => {
      const images = (article.images || []).slice(0, 3).map((image) => join(artDir(article.date || view.date, article.sn), "images", image.name))
      return [
        "来源：" + (article.sourceLabel || article.source || "未知") + "｜作者/账号：" + article.account,
        "sn：" + article.sn + "｜标题：" + article.title,
        images.length ? "图片本地绝对路径（可用图像读取工具查看）：" + images.join(" , ") : "无图片",
        "正文：" + plainText(article.markdown).slice(0, 6000),
      ].join("\n")
    }).join("\n\n---\n\n")
    const prompt = [
      "你负责公众号日报的「" + title + "」板块。只归纳下面列出的真实来源，不使用其他记忆，不补造数字、点位或原文没有的判断。",
      "输出严格 JSON：{\"text\":\"正文\",\"sources\":[\"实际参考的sn\"]}。正文目标 250～350 字，最多 450 字。",
      "区分事实、作者观点与你的归纳；不提供买卖指令，不承诺收益，不代替实时行情。sources 只能使用材料中的 sn。",
      material ? "材料：\n" + material : "本期没有可归纳材料。",
    ].join("\n\n")
    return { board, title, articles, prompt }
  }
  return {
    forecast: make("forecast", "次日策略与预测", select(["primaryPrediction", "xmStrategy", "supplementForward"])),
    review: make("review", "当日结构与收盘复盘", select(["qmReview", "xmReview", "xmStrategy"])),
  }
}

function summarySourceHash(boards, model) {
  const material = Object.fromEntries(Object.entries(boards).map(([key, board]) => [key, board.articles.map((article) => ({
    sn: article.sn, role: article.role, title: article.title, markdown: article.markdown,
    images: (article.images || []).map((image) => image.name),
  }))]))
  return sha(JSON.stringify({ promptVersion: SUMMARY_PROMPT_VERSION, model, material }))
}

function summaryStateFrom(cache, date, sourceHash, model, running) {
  const boards = {}
  for (const key of ["forecast", "review"]) {
    const previous = cache && cache.boards && cache.boards[key] ? cache.boards[key] : {}
    const same = cache && cache.sourceHash === sourceHash
    let status = previous.status || "missing"
    if (running) status = "running"
    else if (!same) status = previous.text ? "stale" : "missing"
    else if (status === "running") status = previous.text ? "stale" : "error"
    boards[key] = Object.assign({}, previous, {
      status, text: String(previous.text || ""), sources: Array.isArray(previous.sources) ? previous.sources : [],
      error: status === "error" || status === "pending" ? String(previous.error || "") : "",
    })
  }
  return { date, model, promptVersion: SUMMARY_PROMPT_VERSION, sourceHash, boards }
}

export async function getSummaryState(date, view) {
  const daily = view || await readDaily(date, { includeSummary: false })
  const cfg = await loadConfig()
  const model = String(cfg.summaryModel || "inherit")
  const sourceHash = summarySourceHash(buildBoardInputs(daily), model)
  const cache = await readJson(SUMMARY_DIR + "/" + daily.date + ".json", {})
  return summaryStateFrom(cache, daily.date, sourceHash, model, summaryInFlight.has(daily.date + ":" + sourceHash))
}

function parseSummaryResponse(raw) {
  const text = String(raw || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "")
  let data
  try { data = JSON.parse(text) } catch { throw new Error("模型没有返回有效 JSON") }
  if (!data || typeof data.text !== "string" || !data.text.trim()) throw new Error("模型 JSON 缺少 text")
  const summary = data.text.trim()
  if (summary.length > 450) throw new Error("模型总结超长（最多 450 字）")
  return summary
}

export async function ensureSummaries(date, opts = {}) {
  const daily = await readDaily(date, { includeSummary: false })
  const cfg = await loadConfig()
  const model = String(opts.model || cfg.summaryModel || "inherit")
  const inputs = buildBoardInputs(daily)
  const sourceHash = summarySourceHash(inputs, model)
  const flightKey = daily.date + ":" + sourceHash
  if (summaryInFlight.has(flightKey)) return summaryInFlight.get(flightKey)
  const promise = (async () => {
    const file = SUMMARY_DIR + "/" + daily.date + ".json"
    const previous = await readJson(file, {})
    if (!opts.force && previous.sourceHash === sourceHash && ["forecast", "review"].every((key) => previous.boards?.[key]?.status === "ok")) {
      return summaryStateFrom(previous, daily.date, sourceHash, model, false)
    }
    const running = { date: daily.date, model, promptVersion: SUMMARY_PROMPT_VERSION, sourceHash, updatedAt: Date.now(), boards: {} }
    for (const key of ["forecast", "review"]) {
      const old = previous.boards?.[key] || {}
      running.boards[key] = Object.assign({}, old, {
        status: inputs[key].articles.length ? "running" : "ok",
        text: inputs[key].articles.length ? String(old.text || "") : "当期没有足够的同源文章，未生成总结。",
        sources: inputs[key].articles.length ? (old.sources || []) : [], error: "",
      })
    }
    await writeJson(file, running)
    const generated = await Promise.all(["forecast", "review"].map(async (key) => {
      if (!inputs[key].articles.length) return [key, running.boards[key]]
      const old = previous.boards?.[key] || {}
      try {
        if (typeof opts.generate !== "function") throw new Error("未注入模型生成器")
        const raw = await opts.generate(inputs[key].prompt, { board: key, date: daily.date, model })
        const text = parseSummaryResponse(raw)
        return [key, { status: "ok", text, sources: inputs[key].articles.map((article) => article.sn), model, generatedAt: Date.now(), error: "" }]
      } catch (e) {
        return [key, Object.assign({}, old, {
          status: e && e.code === "NO_PARENT" ? "pending" : "error",
          text: String(old.text || ""), sources: Array.isArray(old.sources) ? old.sources : [],
          error: String(e && e.message ? e.message : e).slice(0, 300),
        })]
      }
    }))
    const final = Object.assign(running, { updatedAt: Date.now(), boards: Object.fromEntries(generated) })
    await writeJson(file, final)
    return summaryStateFrom(final, daily.date, sourceHash, model, false)
  })()
  summaryInFlight.set(flightKey, promise)
  try { return await promise } finally { summaryInFlight.delete(flightKey) }
}

export async function readIndex(limit = 14) {
  const index = await readJson(INDEX_FILE, { days: [] })
  const days = (Array.isArray(index.days) ? index.days : []).slice(0, Math.max(1, limit))
  const issues = buildIssueIndex(await readStoredArticles(index))
  return { days, issues, status: await status() }
}

export async function status() {
  const cfg = await loadConfig()
  const st = await readJson(STATE_FILE, {})
  const last = Number(st.lastCollectAt) || null
  const staleDays = last ? Math.max(0, Math.round((Date.now() - last) / 86400000)) : null
  const accounts = cfg.accounts || []
  const hasPublic = accounts.some((a) => a.sourceUrl)
  return {
    channel: hasPublic && cfg.baseUrl ? "sina-public+wemp-rss" : hasPublic ? "sina-public" : cfg.baseUrl ? "wemp-rss" : "none",
    configured: isWechatConfigured(cfg),
    healthy: Boolean(st.lastOk) && !String(st.lastError || ""),
    lastCollectAt: last,
    lastError: String(st.lastError || ""),
    staleDays: staleDays === null ? 0 : staleDays,
    accounts: accounts.map((a) => ({ name: a.name, sn: a.feedId || "", source: a.source || "wemp-rss", sourceUrl: a.sourceUrl || "" })),
  }
}

let collectInFlight = null
export function collect(opts = {}) {
  const date = String(opts.date || "").trim() || today()
  // 同日期共享；不同日期排队，避免并发写 index.json 丢文章。
  if (collectInFlight) {
    if (collectInFlight.date === date) return collectInFlight.promise
    return collectInFlight.promise.then(() => collect(opts))
  }
  const promise = doCollect(Object.assign({}, opts, { date })).finally(() => { collectInFlight = null })
  collectInFlight = { date, promise }
  return promise
}

async function doCollect(opts = {}) {
  const date = String(opts.date || "").trim() || today()
  const cfg = await loadConfig()
  const st = await readJson(STATE_FILE, {})
  const saved = []
  const skipped = []
  try {
    const index = await readJson(INDEX_FILE, { days: [] })
    const days = Array.isArray(index.days) ? index.days.filter((day) => day && day.date) : []
    const locations = locationsFromDays(days, index.locations)
    const knownByAccount = new Map()
    for (const [sn, entry] of Object.entries(locations)) {
      if (!knownByAccount.has(entry.account)) knownByAccount.set(entry.account, new Set())
      knownByAccount.get(entry.account).add(sn)
    }
    const { items, errors, warnings } = await fetchArticles(cfg, { limit: opts.limit, date, knownByAccount, force: opts.force })
    let day = days.find((entry) => entry.date === date)
    if (!day) { day = { date, fetchedAt: null, accounts: [] }; days.unshift(day) }
    for (const item of items) {
      const sn = String(item.sn).slice(0, 40)
      if (locations[sn] && !opts.force) { skipped.push({ account: item.account, sn, reason: "已采集（全局幂等）" }); continue }
      const originalDate = locations[sn]?.date || date
      const art = await saveArticle(item, originalDate)
      if (art.imageErrors.length) errors.push(art.account + "《" + art.title + "》" + art.imageErrors.length + " 张图片本地化失败（" + art.imageErrors[0].error + "）")
      const entry = { sn: art.sn, account: art.account, title: art.title, imageCount: art.images.length }
      locations[sn] = Object.assign({}, entry, { date: originalDate, publishedAt: art.publishedAt })
      for (const auditDay of days) auditDay.accounts = (auditDay.accounts || []).filter((existing) => existing.sn !== sn)
      let originalDay = days.find((entry) => entry.date === originalDate)
      if (!originalDay) { originalDay = { date: originalDate, fetchedAt: null, accounts: [] }; days.push(originalDay) }
      originalDay.accounts.push(entry)
      originalDay.fetchedAt = Date.now()
      saved.push({ account: art.account, sn: art.sn, title: art.title, images: art.images.length, date: art.date })
    }
    day.fetchedAt = Date.now()
    const nextDays = days.sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, 60)
    const storedArticles = await readStoredArticles({ days: nextDays, locations })
    const issues = buildIssueIndex(storedArticles)
    const unresolvedImageErrors = storedArticles.filter((art) => (art.imageErrors || []).length).map((art) => art.account + "《" + art.title + "》" + art.imageErrors.length + " 张图片本地化失败（" + art.imageErrors[0].error + "）")
    const allErrors = [...new Set([...(errors || []), ...unresolvedImageErrors])]
    await writeJson(INDEX_FILE, { updatedAt: Date.now(), days: nextDays, locations, issues })
    await writeJson(STATE_FILE, Object.assign({}, st, { lastCollectAt: Date.now(), lastOk: !allErrors.length, lastError: allErrors.join("；"), lastWarning: (warnings || []).join("；") }))
    return { ok: true, date, saved, skipped, warnings: warnings || [], status: await status() }
  } catch (e) {
    const msg = String(e && e.message ? e.message : e).slice(0, 300)
    await writeJson(STATE_FILE, Object.assign({}, st, { lastCollectAt: Date.now(), lastOk: false, lastError: msg }))
    return { ok: false, date, saved, skipped, error: msg, status: await status() }
  }
}

// 投研注入用：把当天两号浓缩成一段可放进提示词的块（含预测图本地绝对路径）
function plainText(md) {
  return String(md || "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^[#>\-\*\s]+/gm, "")
    .replace(/\*\*/g, "")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{2,}/g, "\n")
    .trim()
}
export async function brief(opts = {}) {
  const perAccount = Number(opts.perAccount) || 700
  const daily = await readDaily(opts.date || "")
  if (!daily.accounts.length) return null
  const lines = ["【公众号日报（外部观点，非本流水线产出）】日期 " + daily.date]
  const summaryBoards = daily.summary && daily.summary.boards ? daily.summary.boards : {}
  const titles = { forecast: "次日策略与预测", review: "当日结构与收盘复盘" }
  for (const key of ["forecast", "review"]) {
    const board = summaryBoards[key]
    if (board && board.status === "ok" && board.text) lines.push("- 【模型归纳｜" + titles[key] + "】" + board.text + "（来源 sn：" + (board.sources || []).join("、") + "）")
  }
  const completeSummary = ["forecast", "review"].every((key) => summaryBoards[key] && summaryBoards[key].status === "ok" && summaryBoards[key].text)
  for (const art of daily.accounts) {
    const imgs = (art.images || []).slice(0, 3).map((im) => join(artDir(art.date || daily.date, art.sn), "images", im.name))
    lines.push("- " + art.account + "《" + art.title + "》｜来源：" + (art.sourceLabel || "微信公众号") + (imgs.length ? "；配图(本地绝对路径，可用 read_image 看图)：" + imgs.join(" , ") : "；无配图"))
    const body = plainText(art.markdown)
    if (!completeSummary && body) lines.push("  正文要点：" + body.slice(0, perAccount).replace(/\n/g, " / "))
  }
  lines.push("用法：预测图与观点仅作辅助；与你自己取到的实时数据冲突时以实时数据为准；引用须注明作者及「微信原文/公开同源」来源，公开同源内容不冒充微信逐字原文。")
  return lines.join("\n")
}

// 图片路由用：只允许 wechat 目录内的文件
export function resolveImagePath(date, sn, name) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ""))) return null
  if (!/^[\w-]{1,40}$/.test(String(sn || ""))) return null
  if (!/^[\w.-]{1,40}\.(jpe?g|png|gif|webp)$/i.test(String(name || ""))) return null
  const p = join(WECHAT_DIR, String(date), String(sn), "images", String(name))
  const norm = pathNormalize(p).split("\\").join("/")
  return norm.startsWith(WECHAT_DIR.split("\\").join("/")) ? p : null
}

// 每日 08:45 首次 + 30s/2min/5min 三次重试；成功或四次失败后等下一自然日。
export function createWechatScheduler(run, summarize) {
  const delays = [30000, 120000, 300000]
  let currentSlot = ""
  let attempts = 0
  let nextAt = 0
  let running = false
  return async (now = new Date()) => {
    const time = now instanceof Date ? now : new Date(now)
    const mins = time.getHours() * 60 + time.getMinutes()
    if (mins < 8 * 60 + 45) return false
    const slot = ymd(time) + ":0845"
    if (slot !== currentSlot) { currentSlot = slot; attempts = 0; nextAt = time.getTime() }
    if (running || attempts > delays.length || time.getTime() < nextAt) return false
    running = true
    try {
      const result = await run()
      if (!result || result.ok === false || (result.status && result.status.healthy === false)) throw new Error((result && result.error) || "collect failed")
      if (typeof summarize === 'function') await summarize(result.date || ymd(time))
      attempts = delays.length + 1
      return true
    } catch {
      nextAt = time.getTime() + delays[Math.min(attempts, delays.length - 1)]
      attempts += 1
      return false
    } finally { running = false }
  }
}

function publicConfig(cfg) {
  const { ak, sk, ...safe } = cfg || {}
  return Object.assign(safe, { hasAk: Boolean(ak), hasSk: Boolean(sk) })
}

export { WECHAT_DIR, CONFIG_FILE, STATE_FILE, INDEX_FILE, htmlToMarkdown, ymd, isWechatConfigured, loadConfig, saveConfig, publicConfig }
