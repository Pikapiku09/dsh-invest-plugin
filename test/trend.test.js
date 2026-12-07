import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as T from '../packages/dsh-invest/lib/trend.js'

const cal = T.createCalendar({ closed: ['2026-10-01'] })
const at = (s) => T.parseShanghaiTime(s)
// 2026-11-29 周日；11-30 周一；12-01 周二；12-05 周六
const art = (over = {}) => Object.assign({
  sn: 'a1', account: '全民操盘手', title: '周一看法', role: 'supplementForward',
  publishedAt: '2026-11-29 19:08', savedAt: at('2026-11-29 19:10'), markdown: '明天创业板偏多反弹，上证也偏多。',
}, over)
const xu = (over = {}) => art(Object.assign({ sn: 'x1', account: '投资明见', publishedAt: '2026-11-29 19:39', savedAt: at('2026-11-29 19:40') }, over))
const ctx = { asOfMs: at('2026-11-30 10:30'), tradeDate: '2026-11-30', calendar: cal }
const item = (scope, direction, quote = '明天创业板偏多', horizon = '次日', revision = false) =>
  ({ scope, horizon, direction, quote, revision, evidence: { field: 'markdown', normalized: true, start: 0, end: quote.length, quote } })
const sig = (article, it, c = ctx) => T.finalizeSignal(it, article, c)
const quoteUp = { 创业板: { price: 2100, prevClose: 2000, quoteAt: '2026-11-30 10:25', source: 'test' }, 上证: { price: 3300, prevClose: 3200, quoteAt: '2026-11-30 10:25', source: 'test' } }

test('目标日解析：周末发布的明天指向下一个交易日，原文明示优先，回顾日期不当目标', () => {
  const r = (o) => T.resolveTargetDate(Object.assign({ title: '', quote: '', publishedAtMs: at('2026-11-29 19:08'), calendar: cal }, o))
  assert.equal(r({ quote: '明天继续反弹' }).date, '2026-11-30')
  assert.equal(r({ title: '2026年11月30号股市预测图' }).date, '2026-11-30')
  assert.equal(r({ title: '2026年11月30号股市预测图' }).basis, 'explicit_title')
  assert.equal(r({ publishedAtMs: at('2026-11-27 19:00'), quote: '明天' }).date, '2026-11-30')
  assert.equal(r({ quote: '11月16号整个CPO板块处于新低' }).reason, 'unresolved_date')
  const weekend = r({ title: '12月5号预测' })
  assert.equal(weekend.date, '2026-12-05')
  assert.equal(weekend.reason, 'non_trade_day')
  assert.equal(r({ quote: '下周三有变化' }).date, '2026-12-02')
  assert.equal(r({ publishedAtMs: at('2026-11-30 11:37'), quote: '下午能不能起来' }).date, '2026-11-30')
  assert.equal(r({ publishedAtMs: NaN === 1 ? 0 : null }).reason, 'time_unparsed')
})

test('抽取校验：证据必须能在原文找到，且记录位置', () => {
  const article = art({ markdown: '周一 创业板\n大概率反弹。' })
  const raw = JSON.stringify([
    { scope: '创业板', horizon: '次日', direction: '偏多', quote: '周一创业板大概率反弹' },
    { scope: '创业板', horizon: '次日', direction: '偏多', quote: '编造的句子' },
    { scope: '科创', horizon: '次日', direction: '偏多', quote: '周一' },
  ])
  const r = T.validateExtraction('```json\n' + raw + '\n```', article)
  assert.equal(r.items.length, 1)
  assert.deepEqual(r.rejected.map((x) => x.reason), ['evidence_not_found', 'bad_scope'])
  assert.equal(r.items[0].evidence.start, 0)
  assert.equal(r.items[0].evidence.end, T.normText('周一创业板大概率反弹').length)
  assert.equal(T.validateExtraction('不是 JSON', article).rejected[0].reason, 'invalid_json')
})

test('信号定稿：截止时间、角色、周期、目标日各自写明未加权原因', () => {
  const base = item('创业板', '偏多')
  assert.equal(sig(xu(), base).weighted, true)
  assert.equal(sig(xu({ publishedAt: '2026-11-30 11:00' }), base).unweightedReason, 'after_cutoff')
  assert.equal(sig(xu({ savedAt: at('2026-11-30 11:00') }), base).unweightedReason, 'collected_after_cutoff')
  assert.equal(sig(xu({ savedAt: 0 }), base).unweightedReason, 'missing_collect_time')
  assert.equal(sig(xu({ role: 'qmReview' }), base).unweightedReason, 'role_not_forward')
  const weekly = sig(xu(), item('上证', '偏多', '明天', '周线'))
  assert.equal(weekly.unweightedReason, 'long_horizon')
  assert.equal(weekly.research, true)
  assert.equal(sig(xu({ account: '某号' }), base).unweightedReason, 'unknown_author')
  assert.equal(sig(xu({ publishedAt: '2026-11-27 19:00', markdown: '明天看多' }), item('创业板', '偏多', '明天看多')).unweightedReason, '')
  assert.equal(sig(xu({ title: '2026年12月5号', markdown: '看多' }), item('创业板', '偏多', '看多')).unweightedReason, 'non_trade_day')
  assert.equal(sig(xu({ markdown: '看多', title: '' }), item('创业板', '偏多', '看多')).unweightedReason, 'unresolved_date')
})

test('同作者同范围同周期最多一票；自相矛盾记 0，明确修正取最新', () => {
  const a = sig(xu({ publishedAt: '2026-11-29 18:00' }), item('创业板', '偏多'))
  const b = sig(xu({ publishedAt: '2026-11-29 19:00' }), item('创业板', '偏空'))
  const dup = sig(xu({ publishedAt: '2026-11-29 20:00' }), item('创业板', '偏多'))
  const conflict = T.tallyVotes([a, b])
  assert.equal(conflict.length, 1)
  assert.equal(conflict[0].vote, 0)
  assert.equal(conflict[0].reason, 'author_conflict')
  const fixed = T.tallyVotes([a, sig(xu({ publishedAt: '2026-11-29 19:00' }), item('创业板', '偏空', '明天创业板偏多', '次日', true))])
  assert.equal(fixed[0].vote, -1)
  assert.equal(T.tallyVotes([a, dup]).length, 1)
  assert.equal(T.tallyVotes([a, dup])[0].vote, 1)
})

test('两位作者同向且行情同向 → 偏强/偏弱；单源、分歧、未确认回基线', () => {
  const both = [sig(xu(), item('创业板', '偏多')), sig(art(), item('创业板', '偏多'))]
  const snap = T.buildSnapshot({ tradeDate: ctx.tradeDate, asOfMs: ctx.asOfMs, signals: both, quotes: quoteUp, calendar: cal })
  assert.equal(snap.effects.创业板.applied, true)
  assert.equal(snap.effects.创业板.level, '偏强')
  assert.equal(snap.effects.上证.applied, false)
  assert.equal(snap.status, 'active')

  const weak = [sig(xu(), item('创业板', '偏空')), sig(art(), item('创业板', '偏空'))]
  const down = { 创业板: { price: 1900, prevClose: 2000, quoteAt: '2026-11-30 10:25', source: 'test' } }
  assert.equal(T.buildSnapshot({ tradeDate: ctx.tradeDate, asOfMs: ctx.asOfMs, signals: weak, quotes: down, calendar: cal }).effects.创业板.level, '偏弱')

  const single = T.buildSnapshot({ tradeDate: ctx.tradeDate, asOfMs: ctx.asOfMs, signals: [both[0]], quotes: quoteUp, calendar: cal })
  assert.equal(single.effects.创业板.reason, 'single_source')
  const split = T.buildSnapshot({ tradeDate: ctx.tradeDate, asOfMs: ctx.asOfMs, signals: [both[0], sig(art(), item('创业板', '偏空'))], quotes: quoteUp, calendar: cal })
  assert.equal(split.effects.创业板.reason, 'divergent')
  const against = T.buildSnapshot({ tradeDate: ctx.tradeDate, asOfMs: ctx.asOfMs, signals: weak, quotes: quoteUp, calendar: cal })
  assert.equal(against.effects.创业板.reason, 'not_confirmed')
  const off = T.buildSnapshot({ tradeDate: ctx.tradeDate, asOfMs: ctx.asOfMs, signals: both, quotes: quoteUp, calendar: cal, enabled: false })
  assert.equal(off.status, 'disabled')
  assert.equal(off.effects.创业板.reason, 'disabled')
})

test('宽基观点要求上证和创业板同向', () => {
  const wide = [sig(xu(), item('宽基', '偏多')), sig(art(), item('宽基', '偏多'))]
  const mixed = { 上证: quoteUp.上证, 创业板: { price: 1990, prevClose: 2000, quoteAt: '2026-11-30 10:25', source: 'test' } }
  assert.equal(T.buildSnapshot({ tradeDate: ctx.tradeDate, asOfMs: ctx.asOfMs, signals: wide, quotes: mixed, calendar: cal }).effects.宽基.reason, 'not_confirmed')
  assert.equal(T.buildSnapshot({ tradeDate: ctx.tradeDate, asOfMs: ctx.asOfMs, signals: wide, quotes: quoteUp, calendar: cal }).effects.宽基.applied, true)
})

test('行情验证：盘前待验证、盘中报价过期/超前/缺失、盘后需已发布日线', () => {
  const run = (asOf, extra = {}) => T.evaluateConfirmation(Object.assign({ tradeDate: '2026-11-30', asOfMs: at(asOf) }, extra))
  assert.ok(run('2026-11-30 08:50').every((r) => r.result === 'pending'))
  assert.ok(run('2026-11-29 20:00').every((r) => r.result === 'pending'))
  const stale = run('2026-11-30 10:30', { quotes: { 上证: { price: 1, prevClose: 1, quoteAt: '2026-11-30 10:14' } } })
  assert.equal(stale[0].result, 'stale')
  const edge = run('2026-11-30 10:30', { quotes: { 上证: { price: 3, prevClose: 2, quoteAt: '2026-11-30 10:15' } } })
  assert.equal(edge[0].result, 'valid')
  assert.equal(edge[0].direction, 'up')
  const future = run('2026-11-30 10:30', { quotes: { 上证: { price: 3, prevClose: 2, quoteAt: '2026-11-30 10:32' } } })
  assert.equal(future[0].result, 'invalid')
  assert.equal(run('2026-11-30 10:30')[1].result, 'missing')
  assert.equal(run('2026-11-30 15:30')[0].result, 'missing')
  const bars = { 上证: { tradeDate: '2026-11-30', close: 3100, preClose: 3200, source: 'tushare' }, 创业板: { tradeDate: '2026-11-27', close: 1, preClose: 1 } }
  const post = run('2026-11-30 15:30', { dailyBars: bars })
  assert.equal(post[0].direction, 'down')
  assert.equal(post[1].result, 'missing')
  const flat = run('2026-11-30 10:30', { quotes: { 上证: { price: 2, prevClose: 2, quoteAt: '2026-11-30 10:28' } } })
  assert.equal(flat[0].direction, 'flat')
})

test('周末与休市日：活动期次取下一个交易日', () => {
  assert.equal(T.activeTradeDate(at('2026-11-28 12:00'), cal), '2026-11-30')
  assert.equal(T.activeTradeDate(at('2026-11-30 12:00'), cal), '2026-11-30')
  assert.equal(T.activeTradeDate(at('2026-10-01 12:00'), cal), '2026-10-02')
  assert.equal(cal.degraded, false)
  assert.equal(T.createCalendar().degraded, true)
})

test('快照存取：同源不升版、验证变化升版、重启按交易日校验恢复、坏缓存丢弃', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'trend-'))
  const now = () => at('2026-11-30 10:30')
  const store = T.createTrendStore({ dir, calendar: cal, now })
  const both = [sig(xu(), item('创业板', '偏多')), sig(art(), item('创业板', '偏多'))]
  const mk = (quotes) => T.buildSnapshot({ tradeDate: '2026-11-30', asOfMs: now(), signals: both, quotes, calendar: cal })
  const v1 = await store.publish(mk(quoteUp))
  assert.equal(v1.snapshot.version, 1)
  assert.equal(Object.isFrozen(v1.snapshot), true)
  const same = await store.publish(mk({ 创业板: { price: 2200, prevClose: 2000, quoteAt: '2026-11-30 10:29', source: 'test' }, 上证: quoteUp.上证 }))
  assert.equal(same.changed, false)
  assert.equal(same.snapshot.version, 1)
  const v2 = await store.publish(mk({ 创业板: { price: 1900, prevClose: 2000, quoteAt: '2026-11-30 10:29', source: 'test' } }))
  assert.equal(v2.snapshot.version, 2)
  assert.equal(v1.snapshot.effects.创业板.applied, true)
  assert.equal(store.active().version, 2)

  const reborn = T.createTrendStore({ dir, calendar: cal, now })
  assert.deepEqual(await reborn.restore(), { restored: true, tradeDate: '2026-11-30', version: 2 })
  assert.equal(reborn.active().sourceHash, v2.snapshot.sourceHash)
  assert.deepEqual(await reborn.publish(mk({ 创业板: { price: 1900, prevClose: 2000, quoteAt: '2026-11-30 10:29', source: 'test' } })).then((r) => r.changed), false)

  const path = join(dir, '2026-11-30.json')
  const raw = JSON.parse(await readFile(path, 'utf8'))
  raw.signals[0].direction = '偏空'
  await writeFile(path, JSON.stringify(raw))
  assert.equal((await T.createTrendStore({ dir, calendar: cal, now }).restore()).reason, 'hash_mismatch')
  await writeFile(path, '{坏')
  assert.equal((await T.createTrendStore({ dir, calendar: cal, now }).restore()).reason, 'bad_cache')
  raw.tradeDate = '2026-12-01'
  await writeFile(path, JSON.stringify(raw))
  assert.equal((await T.createTrendStore({ dir, calendar: cal, now }).restore()).reason, 'trade_date_mismatch')
  assert.equal((await T.createTrendStore({ dir, calendar: cal, now: () => at('2026-12-01 09:00') }).restore()).reason, 'no_cache')
})

test('按标的取影响：指数范围不匹配回基线，宽基适用所有标的', () => {
  const fake = (effects) => ({ version: 3, tradeDate: '2026-11-30', effects })
  const on = (scope, level) => ({ scope, applied: true, level, reason: 'confirmed' })
  const off = (scope) => ({ scope, applied: false, level: '无', reason: 'single_source' })
  const s1 = fake({ 上证: on('上证', '偏弱'), 创业板: off('创业板'), 宽基: off('宽基') })
  assert.equal(T.effectForCode(s1, '600519.SH').level, '偏弱')
  assert.equal(T.effectForCode(s1, '300750.SZ').reason, 'scope_mismatch')
  assert.equal(T.effectForCode(s1, '688981.SH').reason, 'scope_mismatch')
  assert.equal(T.effectForCode(s1, '600519.SH').snapshotVersion, 3)
  const s2 = fake({ 上证: off('上证'), 创业板: off('创业板'), 宽基: on('宽基', '偏强') })
  assert.equal(T.effectForCode(s2, '688981.SH').level, '偏强')
  const s3 = fake({ 上证: on('上证', '偏弱'), 创业板: off('创业板'), 宽基: on('宽基', '偏强') })
  assert.equal(T.effectForCode(s3, '600519.SH').reason, 'scope_conflict')
  assert.equal(T.effectForCode(null, '600519.SH').reason, 'no_snapshot')
  assert.equal(T.effectForCode(s1, 'abc').applied, false)
})

test('提示词摘要只含已确认结论和原文证据', () => {
  const both = [sig(xu(), item('创业板', '偏多')), sig(art(), item('创业板', '偏多'))]
  const draft = T.buildSnapshot({ tradeDate: '2026-11-30', asOfMs: ctx.asOfMs, signals: both, quotes: quoteUp, calendar: cal })
  const brief = T.trendBrief(Object.assign({ version: 1 }, draft))
  assert.match(brief, /创业板：偏强/)
  assert.match(brief, /原文：明天创业板偏多/)
  assert.match(brief, /上证：未加权/)
  assert.equal(T.trendBrief(null), null)
})
