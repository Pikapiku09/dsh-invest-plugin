#!/usr/bin/env node
// 一次性清洗脚本：把标的档案（store/watchlist.json）里「高于现价」的止损位改回账本口径。
//
// 背景：观察期的「买入区间下限」曾被误写进 position.stop，导致：
//   ① 工作台显示「已破 xx%」的假破位；② 每天固定推一条假的【止损提醒】。
// 判断层（buildLiveSnapshot / evalWatchSignal）与同步层（syncWatchlistFromHoldings）
// 已加兜底与「以账本为准」的同步，本脚本只负责把历史脏值改干净。
//
// 用法：
//   node tools/fix-stop-levels.mjs            # 只预览，不写盘（默认）
//   node tools/fix-stop-levels.mjs --dry-run  # 同上，显式写法
//   node tools/fix-stop-levels.mjs --write    # 备份后写盘
//   node tools/fix-stop-levels.mjs --write --base "E:/Dsh_WorkSapce/Dify_Agents"
//
// 只改 position.stop，不动 watch.stop（失效价/结论口径），不动账本。
import { promises as fs } from "node:fs"

const DEFAULT_BASE = "E:/Dsh_WorkSapce/Dify_Agents"

const argv = process.argv.slice(2)
const WRITE = argv.includes("--write")
const baseIdx = argv.indexOf("--base")
const BASE = (baseIdx >= 0 && argv[baseIdx + 1]) || process.env.DSH_INVEST_BASE || DEFAULT_BASE

const HOLDINGS_FILE = BASE + "/.dsh-invest/持仓.json"
const WATCHLIST_FILE = BASE + "/.dsh-invest/store/watchlist.json"
const BACKUP_DIR = BASE + "/.dsh-invest/store/backups"

const numOrNull = (v) => {
  if (v === null || v === undefined) return null
  if (typeof v === "number") return Number.isFinite(v) ? v : null
  const s = String(v).replace(/[,，\s]/g, "")
  if (!s) return null
  const n = Number(s)
  return Number.isFinite(n) ? n : null
}

const z2 = (n) => String(n).padStart(2, "0")
const stamp = () => {
  const d = new Date()
  return String(d.getFullYear()) + z2(d.getMonth() + 1) + z2(d.getDate()) + "_" + z2(d.getHours()) + z2(d.getMinutes()) + z2(d.getSeconds())
}

const readJson = async (file, fallback) => {
  try {
    return JSON.parse(await fs.readFile(file, "utf8"))
  } catch (e) {
    if (e && e.code === "ENOENT") return fallback
    throw e
  }
}

const byCode = (positions) => {
  const map = new Map()
  for (const p of positions || []) {
    const code = String(p.code || p.ts_code || "").trim()
    if (code) map.set(code, p)
  }
  return map
}

const main = async () => {
  const ledger = await readJson(HOLDINGS_FILE, null)
  if (!ledger) {
    console.error("找不到账本：" + HOLDINGS_FILE)
    process.exitCode = 1
    return
  }
  const doc = await readJson(WATCHLIST_FILE, null)
  if (!doc || !Array.isArray(doc.items)) {
    console.error("找不到档案：" + WATCHLIST_FILE)
    process.exitCode = 1
    return
  }
  const positions = byCode(ledger.positions)

  const plans = []
  const skipped = []
  for (const it of doc.items) {
    const code = String(it.code || "").trim()
    const pos = it.position || {}
    const stop = numOrNull(pos.stop)
    if (stop === null) continue
    const price = numOrNull((it.monitor || {}).current_price) ?? numOrNull((positions.get(code) || {}).current_price)
    const cost = numOrNull(pos.cost)

    // 只在「止损高于现价」时动手；正常止损与移动止损一律不动
    if (price === null || stop <= price) continue

    const ledgerStop = numOrNull((positions.get(code) || {}).stop)
    if (ledgerStop !== null && ledgerStop < price && (cost === null || ledgerStop < cost)) {
      plans.push({ code, name: it.name || "", from: stop, to: ledgerStop, fromSrc: "档案", price, cost })
    } else {
      skipped.push({
        code,
        name: it.name || "",
        stop,
        price,
        reason: ledgerStop === null ? "账本没有止损记录" : "账本止损 " + ledgerStop + " 同样不合理（不低于现价或成本）",
      })
    }
  }

  console.log("账本：" + HOLDINGS_FILE)
  console.log("档案：" + WATCHLIST_FILE)
  console.log("模式：" + (WRITE ? "写入（先备份）" : "预览（不写盘）"))
  console.log("")

  if (plans.length === 0) {
    console.log("没有需要清洗的止损位。")
  } else {
    console.log("计划修改 " + plans.length + " 条：")
    for (const p of plans) {
      console.log(
        "  " + p.code + " " + p.name +
        "  止损 " + p.from + " → " + p.to +
        "（现价 " + p.price + "，成本 " + (p.cost === null ? "—" : p.cost) +
        "，原值高于现价 " + (((p.from - p.price) / p.price) * 100).toFixed(2) + "%）"
      )
    }
  }
  if (skipped.length > 0) {
    console.log("")
    console.log("需人工处理 " + skipped.length + " 条（脚本不动它们）：")
    for (const s of skipped) {
      console.log("  " + s.code + " " + s.name + "  止损 " + s.stop + "  现价 " + s.price + "  —— " + s.reason)
    }
  }

  if (!WRITE) {
    console.log("")
    console.log("以上为预览。确认无误后加 --write 落盘（会先备份档案到 store/backups/）。")
    return
  }
  if (plans.length === 0) return

  await fs.mkdir(BACKUP_DIR, { recursive: true })
  const backup = BACKUP_DIR + "/watchlist_" + stamp() + ".json"
  await fs.copyFile(WATCHLIST_FILE, backup)
  console.log("")
  console.log("已备份：" + backup)

  const planMap = new Map(plans.map((p) => [p.code, p]))
  for (const it of doc.items) {
    const p = planMap.get(String(it.code || "").trim())
    if (p) {
      it.position = it.position || {}
      it.position.stop = p.to
    }
  }
  doc.updated_at = new Date().toISOString()
  await fs.writeFile(WATCHLIST_FILE, JSON.stringify(doc, null, 2), "utf8")
  console.log("已写入：" + WATCHLIST_FILE + "（修改 " + plans.length + " 条）")
}

main().catch((e) => {
  console.error("失败：" + (e && e.stack ? e.stack : String(e)))
  process.exitCode = 1
})
