// 悟道页自适应守卫（2026-11-24）
//
// 事故：`.dao-stage` 一度用 `height: calc(100vh - 30px)` 定高，只扣掉了 `.content`
// 的上下内边距（18+12），漏掉它上方那条 topbar（实测 58~70px）。于是文档总高恒为
// 「视口高 + topbar」，带来三个错位：
//   ① 页面级纵向滚动条常驻（用户："没必要用滚动条的竟然用了滚动条"）；
//   ② 底部抽屉与把手被顶到折线以下，展开就是"显示不全"；
//   ③ 嵌进 DSH 面板（iframe）或换窗口尺寸时比例全变，1080p 看着正常、高分屏错位。
//
// 修法：舞台不再自己算视口高度，改成从外壳一路拉下来的 flex 填充链——
//   .app-shell:has(.dao-stage) 定高 100dvh
//   → .app-main 纵向 flex
//   → .content  flex: 1 1 auto; min-height: 0
//   → .dao-stage flex: 1 1 auto; min-height: 0
// 四段缺一段，链条就断，高度又会回到"由内容决定"的老路。
//
// 本测试锁住这条链，防止有人图省事把 vh 高度写回去。
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const root = path.join(__dirname, '..')
const cssPath = path.join(root, 'web', 'src', 'dao.css')
const css = fs.readFileSync(cssPath, 'utf8')

/** 取出某个选择器的声明块（只认第一处定义，够用且够松）
 *  必须按「行首选择器 + {」定位：注释里也会提到选择器名，直接 indexOf 会串到隔壁规则。 */
function block(selector) {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const hit = new RegExp('^' + esc + '[ \\t]*\\{([\\s\\S]*?)\\}', 'm').exec(css)
  if (hit) return hit[1]
  const start = css.indexOf(selector)
  assert.ok(start >= 0, `dao.css 里找不到 ${selector}`)
  const open = css.indexOf('{', start)
  const close = css.indexOf('}', open)
  return css.slice(open + 1, close)
}

test('悟道舞台不许再用视口高度硬算（vh 高度会把 topbar 重复算一遍）', () => {
  const stage = block('.dao-stage {')
  assert.doesNotMatch(stage, /height\s*:\s*calc\(/, '.dao-stage 不许写 calc(100vh - ...)：漏扣 topbar 会让页面永远多出一截')
  assert.doesNotMatch(stage, /height\s*:\s*100vh/, '.dao-stage 不许写 100vh：它不在视口顶部')
  assert.match(stage, /flex:\s*1 1 auto/, '.dao-stage 必须靠 flex 撑开')
  assert.match(stage, /min-height:\s*0/, '.dao-stage 需要 min-height:0 才能被父级压缩')
})

test('自适应填充链的四段必须都在（缺一段高度就退回按内容算）', () => {
  assert.match(block('.app-shell:has(.dao-stage)'), /height:\s*100dvh/, '外壳要定高 100dvh')
  assert.match(block('.app-shell:has(.dao-stage) .app-main'), /flex-direction:\s*column/, '.app-main 要变成纵向 flex 容器')
  assert.match(block('.content:has(.dao-stage)'), /flex:\s*1 1 auto/, '.content 要吃掉 topbar 剩下的高度')
  assert.match(block('.content:has(.dao-stage)'), /min-height:\s*0/, '.content 需要 min-height:0')
})

test('底部抽屉有高度上限，展开不会把对话区挤没', () => {
  const dock = block('.dao-dock {')
  assert.match(dock, /max-height:\s*\d+%/, '.dao-dock 要写百分比上限')
  assert.match(dock, /display:\s*flex/, '.dao-dock 要是 flex 容器，把手/统计/列表才能各就各位')
  assert.match(block('.dao-dock-body'), /min-height:\s*0/, '.dao-dock-body 需要 min-height:0 才能在抽屉内滚动')
})

test('条目库卡片不会被 flex 压成一行；列表体自己滚动，头部筛选固定', () => {
  assert.match(css, /\.dao-card\s*\{[^}]*flex:\s*none/s, '卡片必须 flex:none，否则 5 条会被压成 5 行标题')
  assert.match(css, /\.dao-dock \.dao-list-body\s*\{[^}]*flex:\s*1 1 auto[^}]*min-height:\s*0[^}]*overflow-y:\s*auto/s, '滚动交给列表体，头部与底部说明不跟着滚')
  assert.match(css, /\.dao-dock \.dao-list\s*\{[^}]*overflow:\s*hidden/s, '外层列表不滚动，避免双层滚动')
})

test('900px 以下补齐移动壳层纵向填充链；条目库覆盖舞台并内部滚动', () => {
  const mobile = css.slice(css.indexOf('@media (max-width: 900px)'), css.indexOf('@media (max-width: 560px)'))
  assert.match(mobile, /\.app-shell:has\(\.dao-stage\)\s*\{\s*display:\s*flex;\s*flex-direction:\s*column/, 'style.css 在 900px 以下把壳层改成 block，悟道必须补回纵向 flex 才能撑满视口')
  assert.match(mobile, /\.dao-stage\.dock-open \.dao-dock\s*\{[^}]*position:\s*absolute[^}]*inset:\s*0[^}]*max-height:\s*none/s, '手机上条目库展开后应盖满舞台，不能长出视口')
  assert.match(mobile, /\.dao-dock-body\s*\{[^}]*display:\s*flex[^}]*overflow-y:\s*auto/s, '手机条目库由内部容器整体滚动')
})

test('对话区靠内层 min-height 做底部对齐（直接 justify-content:flex-end 会滚不到最早的消息）', () => {
  assert.match(css, /\.dao-thread-inner\s*\{[^}]*min-height:\s*100%/s, '.dao-thread-inner 需要 min-height:100%')
  assert.match(css, /\.dao-thread-inner\s*\{[^}]*justify-content:\s*flex-end/s, '.dao-thread-inner 负责底部对齐')
  assert.match(block('.dao-thread'), /overflow-y:\s*auto/, '.dao-thread 只在内容超高时才滚')
  assert.doesNotMatch(block('.dao-thread'), /max-height:\s*min\(44vh/, '对话区别再写死 44vh 上限——高度交还给填充链')
})

test('对话框钉在舞台正中（三行网格 + 补齐抽屉占掉的底边）', () => {
  // 用户反馈："对话框应该始终保持在中间"、"现在对话框是偏中上的情况了"。
  // 做法：舞台主区切成 1fr / auto / 1fr 三行，对话框独占中间那行，
  // 上下两行等分剩余空间，所以聊多少轮它都不动。
  const main = block('.dao-stage-main')
  assert.match(main, /display:\s*grid/, '.dao-stage-main 要换成网格，靠两段 1fr 把对话框夹在中间')
  assert.match(main, /grid-template-rows:\s*minmax\(0,\s*1fr\)\s+auto\s+minmax\(0,\s*1fr\)/, '三行：弹性 / 对话框 / 弹性')
  assert.match(block('.dao-composer-wrap'), /grid-row:\s*2/, '对话框要占中间那行')
  assert.match(block('.dao-stage-foot'), /grid-row:\s*3/, '页脚要占第三行，别把对话框挤上去')
  // 抽屉收起时占掉舞台底部一条边，若内边距对称，对话框会被整体抬起 20px（看着"偏中上"）。
  // 这里用上下内边距之差把它补回来，差值来自 --dao-dock-rest。
  assert.match(main, /padding:[^;]*var\(--dao-dock-rest/, '内边距要用 --dao-dock-rest 补掉抽屉占掉的那条底边')
  assert.match(main, /calc\(22px \+ var\(--dao-dock-rest/, '上内边距 = 下内边距 + 抽屉高度，对话框才落在舞台正中')
})

test('气泡内的 markdown 是深色孤岛（浅色主题的表格覆盖会漏进舞台）', () => {
  // 事故（2026-11-25）：用户截图里助手回复的表格表头是白底黑字。舞台是固定深色，
  // 但应用主题是浅色，style.css 的 `.theme-light .markdown-table th` 直接把表头刷成
  // #eef2f7。作用域选择器必须比它更"重"——三个类压两个类，否则改不动。
  const scoped = /\.dao-stage \.dao-bubble \.markdown-table th/
  assert.match(css, scoped, '表格样式要挂在 .dao-stage .dao-bubble 下才压得住 .theme-light')
  assert.match(css, /\.dao-stage \.dao-bubble \.markdown-table th \{[^}]*background:\s*rgba\(255, 255, 255, \.0/, '表头要改成半透明白，不能留浅色主题的 #eef2f7')
  assert.doesNotMatch(css, /\.dao-stage \.dao-bubble \.markdown-table th \{[^}]*#eef2f7/, '深色孤岛里不许出现浅色表头')
  // 窄屏自适应：字号与内边距要跟着收，别让表格把气泡顶破
  assert.match(css, /@media \(max-width: 720px\)[\s\S]{0,400}\.dao-stage \.dao-bubble \.markdown-table \{ font-size/, '窄屏要收表格字号')
})

test('等待回复时有占位气泡（慢可以接受，看不出在不在干活不行）', () => {
  assert.match(css, /\.dao-bubble\.dao-pending/, '等模型时要有一个占位气泡')
  assert.match(css, /@keyframes dao-typing/, '占位气泡要有跳动动画')
  assert.match(css, /\.dao-wait[^{]*\{[^}]*tabular-nums/s, '秒表要用等宽数字，不然宽度会抖')
})

test('对话态：输入条落到底部，对话区占满上方', () => {
  // 用户要求："点击进入悟道之后，对话框居中，不显示上次的对话内容；
  // 用户一旦发出对话内容，对话框优雅地滑下到最底部，对话区随之下滑。"
  // 收起态是 1fr / auto / 1fr（对话框居中）；对话态把下面那个 1fr 收成 auto，
  // 行数不变才能过渡得平滑。
  const conversing = block('.dao-stage.is-conversing .dao-stage-main')
  assert.match(conversing, /grid-template-rows:\s*minmax\(0,\s*1fr\)\s+auto\s+auto/, '对话态要收掉下半个 1fr，输入条才落到底')
  assert.match(block('.dao-stage.is-conversing .dao-thread'), /align-self:\s*stretch/, '对话区要占满整行')
  assert.match(css, /\.dao-stage\.is-conversing \.dao-stage-foot\s*\{[^}]*display:\s*none/s, '对话态不用再挂那句自我介绍')
  // 入场动画只挂在 .slide-in 上：不然每来一条回复，整段历史都重新淡入一次
  assert.match(css, /\.dao-stage\.slide-in \.dao-thread\s*\{[^}]*animation:/s, '切换那一刻给对话区挂一次入场动画')
  assert.match(css, /@keyframes dao-thread-in/, '入场动画要有 keyframes')
})

test('收起态留一个灰色的「查看上次内容」入口', () => {
  const reveal = block('.dao-reveal')
  assert.match(reveal, /display:\s*inline-flex/, '入口是文字按钮，不能是主按钮')
  const alpha = Number('0.' + ((/color:\s*rgba\(255,\s*255,\s*255,\s*\.(\d+)\)/.exec(reveal) || [0, '0'])[1]))
  assert.ok(alpha >= 0.6, `入口仍是灰色，但透明度要 ≥ 0.6 才可读（当前 ${alpha}）`)
  assert.match(css, /\.dao-reveal:hover/, 'hover 才提亮')
})

test('输入胶囊是一个整体：不要蓝框、不要自己的滚动条', () => {
  // 用户反馈："输入框多了一个蓝色边框，感觉输入框和后面的椭圆框是割裂的。"
  // 蓝框来自全局 style.css 的 `textarea:focus-visible`（特异性比 .dao-bar-input 高），
  // 竖条是 textarea 自己的滚动条。两条都要在这里按死。
  assert.match(
    css,
    /\.dao-bar-input:focus-visible\s*\{[^}]*outline:\s*none/s,
    '全局 :focus-visible 会画蓝框，必须在这里显式压掉',
  )
  assert.match(block('.dao-bar-input {'), /scrollbar-width:\s*none/, '输入区不要自己的滚动条')
  assert.match(css, /\.dao-bar-input::-webkit-scrollbar\s*\{[^}]*width:\s*0/s, 'webkit 下也要藏掉滚动条')
})

test('回答到达后滚到回答开头；没换回回答的提问要撤回', () => {
  const main = fs.readFileSync(path.join(root, 'web', 'src', 'main.ts'), 'utf8')
  // 对话区改成重绘后自己管滚动位置：进 SCROLL_KEEP 列表，别在切抽屉时跳回顶部
  assert.match(main, /SCROLL_KEEP_SELECTOR = '[^']*\.dao-thread/, '对话区要保留滚动位置')
  // 失败时撤回孤立的提问，否则重发一次就多一条一模一样的问题
  assert.match(main, /function dropLastDaoTurn\(\)/, '要能撤回最后一条提问')
  assert.match(main, /catch[\s\S]{0,400}?dropLastDaoTurn\(\)/, '对话失败时要撤回那句提问')
  // 回答来了滚到「这条回答的开头」，不是停在提问那一行
  assert.match(main, /function scrollDaoTurnToTop\(index: number\)/, '要有按条目定位的滚动')
  assert.match(main, /requestAnimationFrame\(\(\) => scrollDaoTurnToTop\(answerIndex\)\)/, '回答到达后要定位到它开头')
  // 定位靠 data-dao-turn：pending 气泡也在末尾，:last-child 会指错
  const dao = fs.readFileSync(path.join(root, 'web', 'src', 'dao.ts'), 'utf8')
  assert.match(dao, /data-dao-turn="\$\{index\}"/, '每条对话要有序号锚点')
})

test('下滑过场要慢下来、缓起缓落（520ms 直冲到底看着像闪一下）', () => {
  const main = fs.readFileSync(path.join(root, 'web', 'src', 'main.ts'), 'utf8')
  const slide = main.slice(main.indexOf('function playDaoComposerSlide'))
  assert.match(slide.slice(0, 900), /transform 760ms cubic-bezier\(\.4, 0, \.2, 1\)/, '输入条下滑要 760ms，起手要软')
  assert.match(slide.slice(0, 900), /willChange = 'transform'/, '提前声明 willChange，避免起手掉帧')
  // 撤标记的定时器要晚于动画本身，否则动画还没走完类就被摘了
  assert.match(main, /setTimeout\([^,]{0,40}, 980\)/, '清 daoSlideIn 要等 760ms 的滑行走完')
  // 对话区入场跟着一起慢下来，两个动作才像一件事
  assert.match(block('.dao-stage.slide-in .dao-thread') || '', /animation: dao-thread-in 700ms cubic-bezier\(\.4, 0, \.2, 1\)/, '对话区入场 700ms，与输入条同一条曲线')
  assert.match(css, /translateY\(24px\)/, '入场起点稍微拉远一点，缓起才看得出来')
})

test('悟道对话走「后端任务 + 凭 jobId 取答案」，切走不丢', () => {
  const main = fs.readFileSync(path.join(root, 'web', 'src', 'main.ts'), 'utf8')
  const api = fs.readFileSync(path.join(root, 'web', 'src', 'api.ts'), 'utf8')
  // 发起时只登记任务，不把答案押在这个请求上
  assert.match(api, /daoChatStart:/, '要有一个只回 jobId 的发起接口')
  assert.match(api, /async: true/, '发起时要显式标记异步')
  assert.match(main, /const started = await api\.daoChatStart\(/, '发送走异步发起')
  assert.match(main, /saveDaoJob\(started\.jobId\)/, '任务号要落盘，页面重载后还能认回来')
  assert.match(main, /function waitDaoJob\(/, '要轮询取答案')
  assert.match(main, /function resumeDaoJob\(/, '重载后要能接着取')
  assert.match(main, /void resumeDaoJob\(\)/, '启动时要试着续接')
  assert.match(main, /'dsh-invest\.daoJob'/, '任务号存 localStorage')
  // iframe 重载后至少回到上次那一页，而不是又掉回概览
  assert.match(main, /'dsh-invest\.view'/, '要记住停在哪一页')
})

test('产物里能查到这条链（改了 CSS 记得重建前端）', () => {
  const dist = process.env.DSH_INVEST_WEB_DIST || path.join(root, 'packages', 'dsh-invest', 'web-dist')
  const bundle = path.join(dist, 'workbench.css')
  if (!fs.existsSync(bundle)) return // 新克隆没有 dist，跳过
  const built = fs.readFileSync(bundle, 'utf8')
  assert.match(built, /\.app-shell:has\(\.dao-stage\)/, '产物缺少填充链：改完 dao.css 要重新构建')
  assert.match(built, /\.dao-thread-inner/, '产物缺少对话内层容器：改完 dao.ts 要重新构建')
  assert.match(built, /\.dao-stage \.dao-bubble \.markdown-table th/, '产物缺少深色表格孤岛：改完 dao.css 要重新构建')
  assert.match(built, /\.dao-bubble\.dao-pending/, '产物缺少等待占位气泡：改完 dao.css 要重新构建')
  assert.match(built, /\.dao-stage\.is-conversing/, '产物缺少对话态：改完 dao.css 要重新构建')
  assert.match(built, /\.dao-reveal/, '产物缺少「查看上次内容」入口：改完 dao.css 要重新构建')
  assert.match(built, /\.dao-bar-input:focus-visible/, '产物缺少输入框焦点压制：改完 dao.css 要重新构建')
  const js = path.join(dist, 'workbench.js')
  if (fs.existsSync(js)) {
    const code = fs.readFileSync(js, 'utf8')
    assert.match(code, /dsh-invest\.daoJob/, '产物里没有对话任务号：改完 main.ts 要重新构建')
    assert.match(code, /dsh-invest\.view/, '产物里没有记住页面：改完 main.ts 要重新构建')
  }
})
