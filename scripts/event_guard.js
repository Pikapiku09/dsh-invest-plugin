#!/usr/bin/env node
// 防守型事件排雷卡 CLI：node event_guard.js <code...> → 输出 JSON 卡（缺源显式 unknown/【待核实】）
// 同一文件同时放在插件 scripts/ 与工作区 scripts/，用动态 import 兼容两种目录与 CJS/ESM 宿主。
(async () => {
  const path = await import("node:path")
  const fs = await import("node:fs")
  const url = await import("node:url")
  const here = path.dirname(path.resolve(process.argv[1] || "."))
  const candidates = [
    path.resolve(here, "../lib/guard.js"),
    path.resolve(here, "../packages/dsh-invest/lib/guard.js"),
    path.resolve(here, "../dsh-invest-plugin/packages/dsh-invest/lib/guard.js"),
  ]
  const guardPath = candidates.find((p) => fs.existsSync(p))
  if (!guardPath) {
    console.error("event_guard: 找不到 guard.js")
    process.exit(1)
  }
  const { fetchEventCards } = await import(url.pathToFileURL(guardPath).href)
  const codes = process.argv.slice(2).filter((a) => a && !a.startsWith("-"))
  if (!codes.length) {
    console.error("用法: node event_guard.js <code...>（如 600519.SH 002815.SZ）")
    process.exit(1)
  }
  const rawTimeout = Number(process.env.DSH_INVEST_EVENT_TIMEOUT_MS)
  const timeoutMs = Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : 6000
  const cards = await fetchEventCards(codes, { timeoutMs })
  process.stdout.write(JSON.stringify(cards, null, 2) + "\n")
})().catch((e) => {
  console.error("event_guard 失败：" + String(e && e.message || e))
  process.exit(1)
})
