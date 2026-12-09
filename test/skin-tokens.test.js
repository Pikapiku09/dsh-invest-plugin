// 皮肤守卫：颜色不许再散落、皮肤不许破坏语义与可读性
//
// 背景：换肤靠 CSS 变量驱动。变量定义块之外每多一个硬编码颜色，就多一处换肤时漏改的白块/黑字。
// 这里把三件事变成硬约束：
//   ① 变量块之外的颜色字面量不得超出基线白名单（新增即失败，提示改用 var(--x)）
//   ② 三套皮肤必须给全核心色板变量；--red 必须是红、--green 必须是绿（涨跌/成败语义不许被皮肤改掉）
//   ③ 正文与次要文字在各自底色上的对比度 ≥ 4.5:1，三级文字 ≥ 3:1
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const root = path.join(__dirname, '..')
const cssDir = path.join(root, 'web', 'src')
const FILES = ['style.css', 'page-updates.css', 'dao.css', 'skins.css']

const normHex = (h) => {
  let s = h.toLowerCase()
  if (s.length === 4) s = '#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3]
  if (s.length === 9) s = s.slice(0, 7)
  return s
}
const normRgba = (args) => {
  const parts = args.split(',').map((p) => p.trim())
  const nums = parts.slice(0, 3).map((p) => parseInt(p, 10))
  if (nums.some((n) => Number.isNaN(n))) return null
  const a = parts.length > 3 ? parseFloat(parts[3]) : 1
  return `rgba(${nums.join(',')},${Number.isNaN(a) ? 1 : a})`
}

/** 变量定义块：:root / .theme-light / [data-skin] 且含 --x 声明 */
function varBlocks(css) {
  const blocks = []
  const re = /([^{}]+)\{([^{}]*)\}/g
  let m
  while ((m = re.exec(css))) {
    const selector = m[1].trim().split('\n').pop().trim()
    if (/:root|theme-light|theme-dark|data-skin/.test(selector) && /--[a-zA-Z0-9-]+\s*:/.test(m[2])) {
      blocks.push({ selector, start: m.index, end: m.index + m[0].length, body: m[2] })
    }
  }
  return blocks
}

function varsOf(body) {
  // 先剥注释：声明后面的行尾注释会把下一条声明一起吞掉（split(';') 后不以 -- 开头就被跳过）
  const clean = body.replace(/\/\*[\s\S]*?\*\//g, '')
  const out = {}
  for (const piece of clean.split(';')) {
    const d = piece.trim()
    const i = d.indexOf(':')
    if (i < 0 || !d.startsWith('--')) continue
    out[d.slice(0, i).trim()] = d.slice(i + 1).trim()
  }
  return out
}

const readCss = (file) => fs.readFileSync(path.join(cssDir, file), 'utf8')

test('变量块之外不得出现新的硬编码颜色', () => {
  const allow = new Set(JSON.parse(fs.readFileSync(path.join(root, 'test', 'skin-allowlist.json'), 'utf8')).colors)
  const offenders = new Map()
  for (const file of FILES) {
    const css = readCss(file)
    const blocks = varBlocks(css)
    const inVar = (i) => blocks.some((b) => i >= b.start && i < b.end)
    const add = (value, index) => {
      if (allow.has(value)) return
      const line = css.slice(0, index).split('\n').length
      if (!offenders.has(value)) offenders.set(value, `${file}:${line}`)
    }
    const hexRe = /#[0-9a-fA-F]{3,8}\b/g
    let m
    while ((m = hexRe.exec(css))) if (!inVar(m.index)) add(normHex(m[0]), m.index)
    const rgbaRe = /rgba?\(([^)]*)\)/gi
    while ((m = rgbaRe.exec(css))) {
      if (inVar(m.index)) continue
      const n = normRgba(m[1])
      if (n) add(n, m.index)
    }
  }
  assert.deepEqual([...offenders.entries()].map(([value, where]) => `${value} @ ${where}`), [],
    '发现新的硬编码颜色：优先改成 var(--x)；确需保留时把值加进 test/skin-allowlist.json 并在提交里说明原因')
})

test('用到的 --x-rgb 三元组必须在 :root 与 .theme-light 里都有定义', () => {
  const used = new Set()
  for (const file of FILES) {
    const css = readCss(file)
    const re = /rgba?\(\s*var\((--[a-zA-Z0-9-]+-rgb)\)/gi
    let m
    while ((m = re.exec(css))) used.add(m[1])
  }
  assert.ok(used.size > 0, '应该已经有用到 --x-rgb 的地方')
  const style = readCss('style.css')
  const blocks = varBlocks(style)
  for (const name of used) {
    for (const selector of [':root', '.theme-light']) {
      const block = blocks.find((b) => b.selector === selector)
      assert.ok(block, `style.css 缺少 ${selector} 变量块`)
      assert.ok(name in varsOf(block.body), `${selector} 缺少 ${name} 定义`)
    }
  }
})

/** WCAG 相对亮度与对比度 */
function luminance(hex) {
  const channel = (v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4) }
  const r = parseInt(hex.slice(1, 3), 16), g = parseInt(hex.slice(3, 5), 16), b = parseInt(hex.slice(5, 7), 16)
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}
function contrast(a, b) {
  const la = luminance(a), lb = luminance(b)
  const [hi, lo] = la > lb ? [la, lb] : [lb, la]
  return (hi + 0.05) / (lo + 0.05)
}
const isReddish = (hex) => { const r = parseInt(hex.slice(1, 3), 16), g = parseInt(hex.slice(3, 5), 16), b = parseInt(hex.slice(5, 7), 16); return r > g && r > b }
const isGreenish = (hex) => { const r = parseInt(hex.slice(1, 3), 16), g = parseInt(hex.slice(3, 5), 16), b = parseInt(hex.slice(5, 7), 16); return g > r && g > b }

const REQUIRED = ['--bg', '--sidebar', '--surface', '--surface-2', '--surface-3', '--line', '--text', '--text-2', '--muted', '--accent', '--radius', '--shadow']

test('三套皮肤：核心色板变量齐全，涨跌/成败语义不变，对比度达标', () => {
  const skins = varBlocks(readCss('skins.css'))
  const ids = skins.map((b) => (b.selector.match(/data-skin="([^"]+)"/) || [])[1]).filter(Boolean)
  assert.deepEqual(ids.sort(), ['anthropic', 'linear', 'palantir'], 'skins.css 应恰好定义三套皮肤')

  const style = varBlocks(readCss('style.css'))
  const baseDark = varsOf(style.find((b) => b.selector === ':root').body)
  const baseLight = varsOf(style.find((b) => b.selector === '.theme-light').body)

  const themes = [
    { name: 'base-dark', vars: baseDark, isSkin: false },
    { name: 'base-light', vars: { ...baseDark, ...baseLight }, isSkin: false },
    ...skins.map((b) => ({ name: (b.selector.match(/data-skin="([^"]+)"/) || [])[1], vars: { ...baseDark, ...baseLight, ...varsOf(b.body) }, isSkin: true, body: b.body })),
  ]

  for (const theme of themes) {
    const v = theme.vars
    // 语义色：所有主题都要守住（基础两套也查，防止以后有人改坏）
    assert.ok(isReddish(v['--red']), `${theme.name} 的 --red 必须是红色系（失败/上涨语义）`)
    assert.ok(isGreenish(v['--green']), `${theme.name} 的 --green 必须是绿色系（成功/下跌语义）`)
    if (!theme.isSkin) continue
    // 核心色板与可读性只对三套皮肤强制：基础浅色的 --muted 现状 2.72:1 偏低，
    // 那是既有主题的问题，不在这次换肤范围内改（见交付说明）
    for (const key of REQUIRED) assert.ok(key in varsOf(theme.body), `${theme.name} 缺少 ${key}`)
    assert.ok(contrast(v['--text'], v['--bg']) >= 4.5, `${theme.name} 正文对比度不足：${contrast(v['--text'], v['--bg']).toFixed(2)}`)
    assert.ok(contrast(v['--text-2'], v['--bg']) >= 4.5, `${theme.name} 次要文字对比度不足：${contrast(v['--text-2'], v['--bg']).toFixed(2)}`)
    assert.ok(contrast(v['--muted'], v['--bg']) >= 3, `${theme.name} 三级文字对比度不足：${contrast(v['--muted'], v['--bg']).toFixed(2)}`)
  }
})
