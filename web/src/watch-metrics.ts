// 标的档案距离口径（概览面板 / 档案监控卡片 / 实时持仓栏共用）
// 语义：正值 = 尚有空间。持有标的按「相对现价的百分点」计算；观察标的按买区下沿计算。
import type { WatchAlert, WatchlistItem } from './types';

export type WatchDistMode = 'target' | 'stop';

/** 买入类提醒（用计划买入股数）；其余为持有类提醒（用持仓股数） */
const BUY_KINDS = new Set(['buy', 'invalidate']);

/**
 * 提醒的购买仓位数。
 * v0.27.0 之后触发的提醒自带 qty；更早的历史提醒没有该字段，
 * 这里按「当前档案」的持仓 / 计划仓位补一个展示值（调用方需标注「当前」以免误读为触发时仓位）。
 */
export function alertQty(alert: WatchAlert, items: WatchlistItem[]): number | null {
  if (typeof alert.qty === 'number' && Number.isFinite(alert.qty)) return alert.qty;
  const item = items.find((candidate) => candidate.code === alert.code);
  if (!item) return null;
  const raw = BUY_KINDS.has(alert.kind) ? item.watch?.buy_qty : item.position?.shares;
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
}

/**
 * 止盈/止损的执行股数文案：填了用填的，没填按整仓并注明，两者都缺才说待录。
 * 只有价位没有数量时，「止盈 17.06」这句无法转成下单动作。
 */
export function exitQtyLabel(planned: number | null | undefined, shares: number | null | undefined): string {
  const total = typeof shares === 'number' && Number.isFinite(shares) && shares > 0 ? shares : null;
  const explicit = typeof planned === 'number' && Number.isFinite(planned) && planned > 0 ? planned : null;
  const use = explicit ?? total;
  if (use === null) return '股数待录';
  if (total === null) return `${use} 股`;
  const pct = Math.round((use / total) * 100);
  return pct < 100 ? `${use} 股（${pct}%）` : `${use} 股（整仓）`;
}

/** 止盈/止损类提醒补一句「要动多少股」，其余类型不追加 */
function exitSuffix(alert: WatchAlert, items: WatchlistItem[]): string {
  if (alert.kind !== 'target' && alert.kind !== 'stop') return '';
  const pos = items.find((candidate) => candidate.code === alert.code)?.position;
  if (!pos) return '';
  const label = exitQtyLabel(alert.kind === 'target' ? pos.target_qty : pos.stop_qty, pos.shares);
  return label === '股数待录' ? '' : ` → ${alert.kind === 'target' ? '卖出' : '止损'} ${label}`;
}

/** 该提醒是否为「历史提醒 + 当前仓位」的补全值（需在界面上标注「当前」） */
export function alertQtyIsCurrent(alert: WatchAlert): boolean {
  return !(typeof alert.qty === 'number' && Number.isFinite(alert.qty));
}

/** 提醒正文：历史提醒缺仓位数时追加「当前持仓 N 股」；新提醒原文已含则不重复 */
export function alertMessageWithQty(alert: WatchAlert, items: WatchlistItem[]): string {
  const message = String(alert.message || '');
  const suffix = exitSuffix(alert, items);
  if (/仓位数/.test(message)) return message + suffix;   // 原文的「仓位数」是持仓总量，仍需补执行股数
  const qty = alertQty(alert, items);
  if (qty === null) return message + suffix;
  return message + (BUY_KINDS.has(alert.kind) ? `（计划买入 ${qty} 股 · 当前档案）` : `（当前持仓 ${qty} 股）`) + suffix;
}

export const WATCH_DIST_MODES: { id: WatchDistMode; label: string }[] = [
  { id: 'target', label: '距止盈' },
  { id: 'stop', label: '距止损' },
];

const r2 = (n: number): number => Math.round(n * 100) / 100;
const positive = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};

/**
 * 持有期「止盈目标」是否语义合理（v0.53.0）：必须高于成本、且高于止损价。
 * 多次分析后回踩位 / 减仓参考价可能被误写进止盈字段，出现
 * 「止盈 16.68 < 止损 17.35 < 成本 18.855」。这种脏数据不能再参与距离计算，
 * 否则界面会显示「距止盈 -4.3%」这种既错误又像结论的数字。
 */
export function positionTargetSane(it: WatchlistItem): boolean {
  const pos = it.position || {};
  const target = positive(pos.target);
  if (target === null) return false;
  const cost = positive(pos.cost);
  const stop = positive(pos.stop);
  if (cost !== null && target <= cost) return false;
  if (stop !== null && target <= stop) return false;
  return true;
}

/**
 * 现价是否已触达止盈/止损（2026-11-30）：与 watchDistance 同源判定，
 * 免得「距离列已经翻负、提醒却还没响」。止盈仍受 positionTargetSane 约束——
 * 价位倒挂时不许喊止盈，只能先修数据。
 */
export function levelHit(it: WatchlistItem): { target: boolean; stop: boolean } {
  const price = positive(it.monitor?.current_price);
  if (price === null || it.state !== '持有') return { target: false, stop: false };
  const pos = it.position || {};
  const target = positionTargetSane(it) ? positive(pos.target) : null;
  const stop = positive(pos.stop);
  return { target: target !== null && price >= target, stop: stop !== null && price <= stop };
}

/** 分批止盈的一档：价、该档股数、卖出金额、相对成本盈亏 */
export interface TargetTier {
  tier: 1 | 2 | 3;
  price: number | null;
  qty: number | null;
  amount: number | null;
  pnl: number | null;
  /** 价位顺序或语义异常：照常算钱，但界面标红（不阻止保存） */
  issue: string;
}

export interface TargetPlan {
  tiers: TargetTier[];
  /** 已排股数 / 金额 / 盈亏（有价有量的档位合计） */
  totalQty: number;
  totalAmount: number | null;
  totalPnl: number | null;
  /** 未排股数 = 持仓 − 已排；>0 表示还有票没排计划 */
  restQty: number | null;
  /** 超排股数 = 已排 − 持仓；>0 表示计划卖超了 */
  overQty: number;
  /** 止损全清亏损（负数）；缺成本或止损价时 null */
  stopLoss: number | null;
}

/**
 * 分批止盈计划：第 1 档＝target（留空股数时吃下「其余」——没有 2/3 档即整仓），
 * 第 2/3 档留空股数＝这一档不排。金额＝价×股，盈亏＝(价−成本)×股。
 * 只做算术与提示，价位顺序异常不阻止保存（用户 2026-11-30 明确要求）。
 */
export function targetPlan(it: WatchlistItem): TargetPlan {
  const pos = it.position || {};
  const shares = positive(pos.shares);
  const cost = positive(pos.cost);
  const laterQty = (positive(pos.target_2_qty) ?? 0) + (positive(pos.target_3_qty) ?? 0);
  const firstQty = positive(pos.target_qty) ?? (shares !== null ? Math.max(shares - laterQty, 0) : null);
  const raw: Array<[1 | 2 | 3, number | null, number | null]> = [
    [1, positive(pos.target), firstQty],
    [2, positive(pos.target_2), positive(pos.target_2_qty)],
    [3, positive(pos.target_3), positive(pos.target_3_qty)],
  ];
  const tiers: TargetTier[] = [];
  let prev = 0;
  let totalQty = 0;
  let totalAmount = 0;
  let totalPnl = 0;
  let priced = false;
  for (const [tier, price, qty] of raw) {
    if (price === null && qty === null) continue;
    let issue = '';
    if (price === null) issue = '缺价位';
    else if (prev > 0 && price <= prev) issue = '低于上一档 ' + prev;
    else if (tier === 1 && !positionTargetSane(it)) issue = '价位倒挂（低于成本或止损）';
    let amount: number | null = null;
    let pnl: number | null = null;
    if (price !== null && qty !== null) {
      amount = r2(price * qty);
      if (cost !== null) pnl = r2((price - cost) * qty);
      priced = true;
      totalQty += qty;
      totalAmount += amount;
      if (pnl !== null) totalPnl += pnl;
    }
    if (price !== null) prev = price;
    tiers.push({ tier, price, qty, amount, pnl, issue });
  }
  const stop = positive(pos.stop);
  return {
    tiers,
    totalQty,
    totalAmount: priced ? r2(totalAmount) : null,
    totalPnl: priced && cost !== null ? r2(totalPnl) : null,
    restQty: shares !== null ? Math.max(shares - totalQty, 0) : null,
    overQty: shares !== null ? Math.max(totalQty - shares, 0) : 0,
    stopLoss: stop !== null && cost !== null && shares !== null ? r2((stop - cost) * shares) : null,
  };
}

/** 返回距离百分点；缺现价 / 缺阈值 / 非观察持有状态 → null */
export function watchDistance(it: WatchlistItem, mode: WatchDistMode): number | null {
  const price = positive(it.monitor?.current_price);
  if (price === null) return null;
  if (it.state === '观察') {
    const w = it.watch || {};
    const anchor = positive(w.buy_low) ?? positive(w.buy_high);
    return anchor === null ? null : r2(((price - anchor) / anchor) * 100);
  }
  if (it.state === '持有') {
    if (mode === 'target' && !positionTargetSane(it)) return null;
    const level = positive(mode === 'target' ? it.position?.target : it.position?.stop);
    if (level === null) return null;
    return mode === 'target'
      ? r2(((level - price) / price) * 100)   // 还需上涨多少到止盈
      : r2(((price - level) / price) * 100); // 还有多少缓冲到止损
  }
  return null;
}

export function watchDistLabel(it: WatchlistItem, mode: WatchDistMode): string {
  if (it.state === '观察') return '距买点';
  if (mode === 'target' && !positionTargetSane(it)) return '距止盈（价位异常）';
  return mode === 'target' ? '距止盈' : '距止损';
}

/** 距离口径切换控件（概览面板与档案监控卡片共用同一 state，联动） */
export function watchDistSwitch(mode: WatchDistMode, extraClass = ''): string {
  return '<div class="watch-mode-switch ' + extraClass + '"><span>距离口径</span>'
    + WATCH_DIST_MODES.map((m) => '<button class="watch-mode-btn' + (mode === m.id ? ' active' : '')
      + '" data-action="watch-dist-mode" data-mode="' + m.id + '">' + m.label + '</button>').join('')
    + '</div>';
}
