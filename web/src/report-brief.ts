// 报告阅读器「方案二」视图模型：纯函数解析报告 Markdown，无 DOM 依赖，便于单测。
// 主报告 = 二次总结；阶段原文 = _raw 归档或回退报告正文中的阶段段。

export interface ReportMeta {
  mode: string;
  time: string;
  question: string;
  models: Array<{ role: string; route: string }>;
  summaryStatus: 'ok' | 'failed-fallback' | 'off';
  summaryError: string;
  degradeNotes: string[];
  anchorDate: string;
  realtimeTime: string;
}

export interface ReportStage {
  key: 'select' | 'news' | 'deep' | 'final' | 'other';
  label: string;
  name: string;
  route: string;
  elapsedSec: number | null;
  ok: boolean;
  markdown: string;
}

export interface CandidateBrief {
  rank: string;
  code: string;
  name: string;
  stance: string;
  displayStance: string;
  score?: number;
  price?: number;
  priceLabel?: string;
  buyLow?: number;
  buyHigh?: number;
  stop?: number;
  target?: number;
  maxPosition?: string;
  thesis?: string;
  actionNote?: string;
  invalidation?: string;
  triggerText?: string;
  watchUntil?: string;
  basis?: { target?: string; stop?: string };
  reasons?: string;
}

export interface ReportBrief {
  meta: ReportMeta;
  title: string;
  headerTitle: string;
  summaryMarkdown: string;
  fullMarkdown: string;
  technicalMarkdown: string;
  hasSummary: boolean;
  hero: {
    verdict: string;
    headline: string;
    detail: string;
    metrics: Array<{ label: string; value: string; note?: string; tone?: 'neutral' | 'warn' | 'good' }>;
    nextStep: string;
  };
  candidates: CandidateBrief[];
  actions: string[];
  risksMarkdown: string;
  diffMarkdown: string;
  pendingMarkdown: string;
  stages: ReportStage[];
  charts: string[];
  universeCount?: number;
}

const STAGE_DEFS: Array<{ name: string; key: ReportStage['key']; label: string }> = [
  { name: '选股分析师', key: 'select', label: '选股扫描' },
  { name: '市场重点消息获取师', key: 'news', label: '消息核验' },
  { name: '股票深度分析师', key: 'deep', label: '深度分析' },
  { name: '总判断师', key: 'final', label: '总判断' },
  { name: '波段池管理师', key: 'other', label: '波段池' },
];

function stripMd(raw: string): string {
  return String(raw || '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^#+\s*/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function numOf(raw: string | undefined): number | undefined {
  if (raw === undefined || raw === null) return undefined;
  const s = String(raw).replace(/[,，]/g, '').trim();
  if (!s || /^[—\-–待补]+$/.test(s)) return undefined;
  const m = s.match(/-?\d+(?:\.\d+)?/);
  if (!m) return undefined;
  const n = Number(m[0]);
  return Number.isFinite(n) ? n : undefined;
}

function parseYmd(raw: string): string {
  const m = String(raw || '').match(/(\d{4})[-/.]?(\d{2})[-/.]?(\d{2})/);
  if (!m) return '';
  return `${m[1]}-${m[2]}-${m[3]}`;
}

function toDateText(ymd: string): string {
  if (!ymd) return '';
  const m = ymd.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${Number(m[2])}月${Number(m[3])}日` : ymd;
}

function toMdText(ymd: string): string {
  if (!ymd) return '待确认';
  const m = ymd.match(/^\d{4}-(\d{2})-(\d{2})$/);
  return m ? `${m[1]}-${m[2]}` : ymd;
}

function parseHeader(text: string): Record<string, string> {
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  const out: Record<string, string> = {};
  let current = '';
  let started = false;
  for (const line of lines) {
    if (/^##\s+/.test(line)) {
      if (started) break;
      continue;
    }
    if (!started && !/^-\s+/.test(line)) continue;
    started = true;
    const m = line.match(/^-\s+([^：:]+)[：:]\s*(.*)$/);
    if (m) {
      current = m[1].trim();
      out[current] = m[2].trim();
    } else if (current) {
      out[current] = (out[current] ? out[current] + '\n' : '') + line.trim();
    }
  }
  return out;
}

function parseModels(raw: string): Array<{ role: string; route: string }> {
  return String(raw || '')
    .split(/\s*[｜|]\s*/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const eq = part.indexOf('=');
      return eq > 0 ? { role: part.slice(0, eq).trim(), route: part.slice(eq + 1).trim() } : { role: '', route: part };
    });
}

function splitSections(markdown: string): Array<{ title: string; body: string }> {
  const lines = String(markdown || '').replace(/\r\n?/g, '\n').split('\n');
  const out: Array<{ title: string; body: string }> = [];
  let current: { title: string; lines: string[] } | null = null;
  let inFence = false;
  for (const line of lines) {
    if (/^\s*```/.test(line)) inFence = !inFence;
    const h = !inFence ? line.match(/^##\s+(.+?)\s*$/) : null;
    if (h) {
      if (current) out.push({ title: current.title, body: current.lines.join('\n').trim() });
      current = { title: h[1].trim(), lines: [] };
    } else if (current) {
      current.lines.push(line);
    }
  }
  if (current) out.push({ title: current.title, body: current.lines.join('\n').trim() });
  return out;
}

function firstParagraph(markdown: string): string {
  const lines = String(markdown || '').replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let started = false;
  for (const line of lines) {
    if (!line.trim()) {
      if (started) break;
      continue;
    }
    if (/^(#|\||<!--|>|\s*[-*+]\s|\s*\d+[.)]\s)/.test(line)) {
      if (started) break;
      if (/^\|/.test(line) || /^<!--/.test(line)) continue;
    }
    started = true;
    out.push(line);
  }
  return out.join(' ').trim();
}

function splitHeadline(text: string): { headline: string; detail: string } {
  const raw = String(text || '').trim();
  const bold = raw.match(/^\*\*([\s\S]+?)\*\*\s*([\s\S]*)$/);
  if (bold) return { headline: stripMd(bold[1]), detail: bold[2].trim() };
  const sentence = raw.match(/^(.+?[。！？!?])\s*([\s\S]*)$/);
  if (sentence) return { headline: stripMd(sentence[1]), detail: sentence[2].trim() };
  return { headline: stripMd(raw).slice(0, 80), detail: '' };
}

function tableRows(body: string): string[][] {
  const rows: string[][] = [];
  for (const line of String(body || '').split('\n')) {
    if (!/^\s*\|/.test(line)) continue;
    const cells = line.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
    if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue;
    rows.push(cells);
  }
  return rows;
}

function isShadowRow(name: string): boolean {
  return /组合|账户|市场|大盘|指数|事项|备注|合计|整体/.test(name);
}

function displayStance(raw: string): string {
  const s = stripMd(raw).replace(/[（(].*?[）)]/g, '').trim();
  if (!s) return '待确认';
  if (s === '观察') return '观望';
  if (s.includes('看多') || s === '买入') return '看多';
  return s;
}

function extractCandidateBlock(markdown: string, code: string, name: string): string {
  const text = String(markdown || '');
  const marker = new RegExp('<!--stock:' + code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\|[^>]*-->([\\s\\S]*?)<!--/stock-->');
  const m = text.match(marker);
  if (m) return m[1].trim();
  const lines = text.split('\n');
  const idx = lines.findIndex((line) => line.includes(name) && (line.includes('优先级') || /^#{2,4}\s/.test(line)));
  if (idx < 0) return '';
  const out: string[] = [];
  for (let i = idx; i < lines.length; i++) {
    if (i > idx && /^<!--stock:/.test(lines[i])) break;
    if (i > idx && /^##\s+(?:五|六|与上次|待核实|风险)/.test(lines[i])) break;
    out.push(lines[i]);
  }
  return out.join('\n');
}

function parseCandidates(summary: string): CandidateBrief[] {
  const sections = splitSections(summary);
  const overview = sections.find((s) => /观点速览|结论速览/.test(s.title));
  const overviewBody = overview ? overview.body : '';
  const rows = tableRows(overviewBody);
  if (!rows.length) return [];
  const headers = rows[0].map(stripMd);
  const col = (names: string[]): number => headers.findIndex((h) => names.some((n) => h.includes(n)));
  const idxName = col(['标的', '名称', '股票']);
  const idxStance = col(['立场', '动作', '结论']);
  const idxTarget = col(['目标']);
  const idxStop = col(['止损']);
  const idxReason = col(['理由', '说明', '逻辑']);

  const nameToCode = new Map<string, string>();
  for (const m of summary.matchAll(/<!--stock:(\d{6}\.(?:SH|SZ|BJ))\|([^>]+?)-->/g)) nameToCode.set(m[2].trim(), m[1]);

  const out: CandidateBrief[] = [];
  for (const row of rows.slice(1)) {
    const rawName = stripMd(row[idxName >= 0 ? idxName : 0] || '');
    if (!rawName || isShadowRow(rawName)) continue;
    const cell = (i: number): string => (i >= 0 ? String(row[i] || '') : '');
    const codeMatch = rawName.match(/\d{6}\.(?:SH|SZ|BJ)/);
    const name = rawName.replace(/[（(].*?[）)]/g, '').replace(/\d{6}\.(?:SH|SZ|BJ)/, '').trim();
    const code = codeMatch ? codeMatch[0] : (nameToCode.get(name) || '');
    if (!code) continue;
    const block = extractCandidateBlock(summary, code, name);
    const stanceRaw = stripMd(cell(idxStance));
    const target = numOf(cell(idxTarget));
    const stop = numOf(cell(idxStop));
    const blockBuy = block.match(/执行买区(?:收紧至|收窄并下移至|下移至|收窄至|为)?\s*([0-9]+(?:\.[0-9]+)?)\s*[–—\-~至]\s*([0-9]+(?:\.[0-9]+)?)/)
      || block.match(/只在\s*([0-9]+(?:\.[0-9]+)?)\s*[–—\-~]\s*([0-9]+(?:\.[0-9]+)?)\s*回踩/);
    const priceMatch = block.match(/(?:实时|现价)\s*([0-9]+(?:\.[0-9]+)?)/);
    const maxPos = block.match(/(?:条件首仓|首仓)[^，。；\n]*?≤\s*总资产\s*\**([0-9]+(?:\.[0-9]+)?%)/) || block.match(/≤\s*总资产\s*\**([0-9]+(?:\.[0-9]+)?%)/);
    const priority = block.match(/优先级\s*(\d+)/);
    const inv = block.match(/失效[：:]\s*([^\n]+)/);
    const risk = block.match(/风险与失效\*\*[：:]\s*([^\n]+)/);
    const rankNum = priority ? Number(priority[1]) : (out.length + 1);
    const thesis = stripMd(cell(idxReason)) || stripMd(block.match(/\*\*依据\*\*[：:]\s*([^\n]+)/)?.[1] || '');
    out.push({
      rank: 'P' + rankNum,
      code,
      name,
      stance: stanceRaw.replace(/[（(].*?[）)]/g, '').trim() || '观察',
      displayStance: displayStance(stanceRaw),
      target,
      stop,
      buyLow: blockBuy ? Number(blockBuy[1]) : undefined,
      buyHigh: blockBuy ? Number(blockBuy[2]) : undefined,
      price: priceMatch ? Number(priceMatch[1]) : undefined,
      priceLabel: priceMatch ? '实时参考' : undefined,
      maxPosition: maxPos ? '≤ ' + maxPos[1].replace(/\s+/g, '') : undefined,
      thesis,
      invalidation: inv ? stripMd(inv[1]) : (risk ? stripMd(risk[1]) : undefined),
      triggerText: blockBuy ? `回踩 ${blockBuy[1]}–${blockBuy[2]} 缩量企稳，且满足触发条件` : undefined,
    });
  }
  out.sort((a, b) => Number(a.rank.slice(1)) - Number(b.rank.slice(1)));
  return out.map((c, i) => ({ ...c, rank: 'P' + (i + 1) }));
}

export function parseReportBrief(text: string, path = '', extraCharts: string[] = []): ReportBrief {
  const raw = String(text || '').replace(/\r\n?/g, '\n');
  const header = parseHeader(raw);
  const time = header['时间'] || '';
  const mode = header['模式'] || '';
  const question = header['问题'] || '';
  const models = parseModels(header['模型'] || '');
  const warnKeys = Object.keys(header).filter((k) => /⚠️|二次总结|降级|取数通道/.test(k));
  const summaryWarn = warnKeys.find((k) => k.includes('二次总结未生效'));
  const offWarn = warnKeys.find((k) => k.includes('二次总结已按配置关闭'));
  const summaryError = summaryWarn ? stripMd(header[summaryWarn] || '') : '';
  const degradeNotes = warnKeys.filter((k) => k !== summaryWarn && k !== offWarn).map((k) => stripMd(k + '：' + (header[k] || '')));

  const allLines = raw.split('\n');
  const lineIndexOf = (re: RegExp): number => allLines.findIndex((line) => re.test(line));
  const summaryStart = allLines.findIndex((line) => /^##\s+一、一句话结论/.test(line));
  const rawRefIdx = lineIndexOf(/^>\s*\*\*各分析师完整原文\*\*/);
  const techStart = allLines.findIndex((line) => /^##\s+技术面详版/.test(line));
  const chartStart = allLines.findIndex((line, i) => i > (techStart >= 0 ? techStart : rawRefIdx) && /^##\s+图表（正文未内联）/.test(line));

  const hasSummary = summaryStart >= 0 && !summaryWarn;
  let summaryMarkdown = '';
  if (hasSummary) {
    let end = allLines.length;
    if (rawRefIdx > summaryStart) end = rawRefIdx;
    else if (techStart > summaryStart) end = techStart;
    if (rawRefIdx > summaryStart) {
      // 去掉原文引用前的分隔线
      while (end > summaryStart && /^\s*(---)?\s*$/.test(allLines[end - 1])) end -= 1;
    }
    summaryMarkdown = allLines.slice(summaryStart, end).join('\n').trim();
  }
  let technicalMarkdown = '';
  if (techStart >= 0) {
    const end = chartStart > techStart ? chartStart : allLines.length;
    technicalMarkdown = allLines.slice(techStart, end).join('\n').trim();
  }

  const summaryStatus: ReportMeta['summaryStatus'] = summaryWarn ? 'failed-fallback' : (offWarn ? 'off' : (hasSummary ? 'ok' : 'off'));

  const anchorMatch = raw.match(/日线锚定\s*[：:]?\s*(\d{4}[-/.]?\d{2}[-/.]?\d{2}|\d{8})/)
    || raw.match(/日线[·・]TuShare\s*(\d{8})/)
    || raw.match(/日线\s*\[?TuShare\s*(\d{8})\]?/);
  const anchorDate = anchorMatch ? parseYmd(anchorMatch[1]) : '';
  const rtMatch = raw.match(/实时[·・]腾讯\s*(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}\s*)?(\d{1,2}:\d{2})/);
  const realtimeTime = rtMatch ? rtMatch[1] : '';

  const meta: ReportMeta = {
    mode, time, question, models, summaryStatus, summaryError, degradeNotes, anchorDate, realtimeTime,
  };

  const titleMap: Record<string, string> = { 选股: '全市场海选 · 投研简报', 个股: '个股分析 · 投研简报', 组合: '持仓复盘 · 投研简报', 消息: '消息分析 · 投研简报' };
  const title = titleMap[mode] || (question ? stripMd(question).slice(0, 24) + ' · 投研简报' : '投研简报');

  const sections = hasSummary ? splitSections(summaryMarkdown) : [];
  const sec = (re: RegExp): { title: string; body: string } | undefined => sections.find((s) => re.test(s.title));
  const oneSec = sec(/一句话结论|核心结论/);
  const oneText = oneSec ? firstParagraph(oneSec.body) : '';
  const split = splitHeadline(oneText);
  const fullSummaryText = summaryMarkdown;

  const candidates = hasSummary ? parseCandidates(summaryMarkdown) : [];
  const actions = (() => {
    const s = sec(/动作清单|行动清单|操作清单/);
    if (!s) return [];
    const items: string[] = [];
    for (const line of s.body.split('\n')) {
      const m = line.match(/^\s*(?:\d+[.)]|[-*+])\s+(.*)$/);
      if (m && m[1].trim()) items.push(m[1].trim());
    }
    return items;
  })();
  const risksSec = sec(/风险|失效/);
  const subRisks = sections.length ? (() => {
    const sub = summaryMarkdown.split('\n');
    const start = sub.findIndex((l) => /^###\s*4\.3|^###\s*.*风险与失效/.test(l));
    if (start < 0) return risksSec ? risksSec.body : '';
    let end = sub.length;
    for (let i = start + 1; i < sub.length; i++) if (/^##\s+/.test(sub[i])) { end = i; break; }
    return sub.slice(start, end).join('\n').replace(/^###\s+[^\n]*\n?/, '').trim();
  })() : '';
  const diffSec = sec(/与上次结论的差异|上次结论/);
  const pendingSec = sec(/待核实/);
  const diffMarkdown = diffSec ? diffSec.body : '';
  const pendingMarkdown = pendingSec ? pendingSec.body : '';

  // Hero
  const headline = split.headline || (hasSummary ? stripMd(oneText).slice(0, 80) : '二次总结未生效');
  const detail = split.detail || (hasSummary ? '' : '当前展示各阶段原文；数据未丢失，报告头保留完整诊断。');
  const verdict = hasSummary
    ? (/不新开仓|暂缓新开仓|不追高|暂不|观望/.test(oneText) ? '暂缓新开仓' : '结论已生成')
    : '原文回退';
  const posMatch = oneText.match(/新增仓位\s*[:：]?\s*([0-9]+(?:\.[0-9]+)?%)/) || oneText.match(/新增仓位\s*([0-9]+(?:\.[0-9]+)?%)/);
  const bombFromOne = oneText.match(/炸板率[^。\n；;]*?(\d+(?:\.\d+)?%)/);
  const bombAny = fullSummaryText.match(/炸板率[^。\n；;]*?(\d+(?:\.\d+)?%)/);
  const bombLast = bombFromOne ? bombFromOne[1] : (bombAny ? bombAny[1] : '');
  const gatePassed = /闸门(?:解除|通过)|情绪.*回暖/.test(oneText) && !/退潮|未解除|未通过|闸门拒绝/.test(fullSummaryText);
  const watchUntil = (() => {
    const m = fullSummaryText.match(/观察至\s*(\d{4}-\d{2}-\d{2})/);
    if (m) return m[1];
    const m2 = fullSummaryText.match(/观察期[^0-9]{0,8}(\d{4}-\d{2}-\d{2})/);
    return m2 ? m2[1] : '';
  })();
  const watchM = watchUntil.match(/^\d{4}-(\d{2})-(\d{2})$/);
  const metrics: ReportBrief['hero']['metrics'] = hasSummary ? [
    { label: '新增仓位', value: posMatch ? posMatch[1] : '0%', note: '当前不新开仓', tone: 'neutral' },
    { label: '情绪 / 风险闸门', value: gatePassed ? '已通过' : '未解除', note: bombLast ? `炸板率 ${bombLast}` : '', tone: gatePassed ? 'good' : 'warn' },
    { label: '最终候选', value: `${candidates.length || '—'} 只`, note: '按观点速览', tone: 'neutral' },
    { label: '观察窗口', value: watchM ? `至 ${watchM[1]}-${watchM[2]}` : '待确认', note: watchUntil ? '' : '以报告为准', tone: 'neutral' },
  ] : [];
  const firstAction = actions[0] ? stripMd(actions[0]) : '';
  const nextStep = firstAction
    ? (firstAction.length > 110 ? firstAction.slice(0, 108) + '…' : firstAction)
    : (hasSummary ? '维持现状，不操作。' : '先核对下方各阶段原文与诊断，再决定是否重试总结。');

  const charts = (() => {
    const set = new Set<string>();
    for (const m of raw.matchAll(/(?:[A-Za-z]:[\\/]|\/)[^\s"'<>|)\]]+?\.svg\b/gi)) set.add(m[0].replace(/\\/g, '/'));
    for (const c of extraCharts) if (c) set.add(String(c).replace(/\\/g, '/'));
    return Array.from(set);
  })();

  return {
    meta, title, headerTitle: path ? path.split(/[\\/]/).pop() || path : '', summaryMarkdown, fullMarkdown: raw, technicalMarkdown,
    hasSummary, hero: { verdict, headline, detail, metrics, nextStep }, candidates, actions,
    risksMarkdown: subRisks || (risksSec ? risksSec.body : ''), diffMarkdown, pendingMarkdown,
    stages: [], charts,
  };
}

export function applyConclusions(brief: ReportBrief, records: Array<Record<string, unknown>>): ReportBrief {
  if (!records.length || !brief.candidates.length) return brief;
  const stamp = (() => {
    const s = brief.headerTitle.match(/\d{8}_\d{6}/);
    return s ? s[0] : '';
  })();
  const candidates = brief.candidates.map((c) => {
    const sameCode = records.filter((r) => String(r.code || '') === c.code);
    if (!sameCode.length) return c;
    const sameReport = stamp ? sameCode.filter((r) => String(r.report || '').replace(/\\/g, '/').includes(stamp)) : [];
    const pool = sameReport.length ? sameReport : sameCode;
    const rec = pool.slice().sort((a, b) => String(b.ts || '').localeCompare(String(a.ts || '')))[0];
    if (!rec) return c;
    const n = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : numOf(v as string));
    const buyLow = n(rec.buy_low) ?? n((rec.trigger as Record<string, unknown> | undefined)?.low);
    const buyHigh = n(rec.buy_high) ?? n((rec.trigger as Record<string, unknown> | undefined)?.high);
    const stanceRaw = String(rec.stance || c.stance);
    return {
      ...c,
      stance: stanceRaw,
      displayStance: displayStance(stanceRaw),
      target: n(rec.target) ?? c.target,
      stop: n(rec.stop) ?? c.stop,
      buyLow: buyLow ?? c.buyLow,
      buyHigh: buyHigh ?? c.buyHigh,
      thesis: (typeof rec.thesis === 'string' && rec.thesis.trim()) ? rec.thesis.trim() : c.thesis,
      actionNote: (typeof rec.action_note === 'string' && rec.action_note.trim()) ? rec.action_note.trim() : c.actionNote,
      invalidation: (typeof rec.invalidate_if === 'string' && rec.invalidate_if.trim()) ? rec.invalidate_if.trim() : c.invalidation,
      watchUntil: (typeof rec.watch_until === 'string' && rec.watch_until.trim()) ? rec.watch_until : c.watchUntil,
      basis: { target: String(rec.target_basis || ''), stop: String(rec.stop_basis || '') },
      triggerText: c.triggerText || (typeof rec.action_note === 'string' ? rec.action_note : ''),
    };
  });
  return { ...brief, candidates };
}

function stageInfo(title: string): { name: string; key: ReportStage['key']; label: string } | null {
  for (const def of STAGE_DEFS) if (title.includes(def.name)) return def;
  // 只认「xxx分析师 / xx师（路由…）」这一层的阶段标题，不能把阶段内部的
  // `## 深度分析：金海通(...)`、`## 0. 开仓强制Checklist` 误切成新的阶段。
  const clean = title.replace(/[（(].*$/, '').trim();
  if (/^选股分析师$/.test(clean)) return STAGE_DEFS[0];
  if (/^市场重点消息获取师$/.test(clean)) return STAGE_DEFS[1];
  if (/^股票深度分析师$/.test(clean)) return STAGE_DEFS[2];
  if (/^总判断师$/.test(clean)) return STAGE_DEFS[3];
  return null;
}

export function parseStages(markdown: string): ReportStage[] {
  const lines = String(markdown || '').replace(/\r\n?/g, '\n').split('\n');
  const out: ReportStage[] = [];
  let inFence = false;
  let current: { info: { name: string; key: ReportStage['key']; label: string }; title: string; lines: string[] } | null = null;
  const flush = () => {
    if (!current) return;
    const paren = current.title.match(/（([^）]*)）\s*$/);
    const detail = paren ? paren[1] : '';
    const elapsedM = detail.match(/耗时\s*([\d.]+)\s*s/i);
    const route = detail.replace(/耗时[^｜|]*/g, '').replace(/[｜|]\s*$/, '').trim();
    const body = current.lines.join('\n')
      .replace(/\n*-{3,}\s*\n+\s*仅供参考[^\n]*\s*$/, '')
      .trim();
    out.push({
      key: current.info.key, label: current.info.label, name: current.info.name,
      route: route || '继承宿主', elapsedSec: elapsedM ? Number(elapsedM[1]) : null,
      ok: !/^错误[：:]/.test(body) && !/^Error[：:]/i.test(body), markdown: body,
    });
    current = null;
  };
  for (const line of lines) {
    if (/^\s*```/.test(line)) inFence = !inFence;
    if (!inFence) {
      if (/^##\s+图表\s*$/.test(line)) { flush(); break; }
      const h = line.match(/^##\s+(.+?)\s*$/);
      if (h) {
        const info = stageInfo(h[1]);
        if (info) {
          flush();
          current = { info, title: h[1], lines: [] };
          continue;
        }
      }
    }
    if (current) current.lines.push(line);
  }
  flush();
  return out;
}

/** 从阶段原文中挑出当前候选的个股节选；总判断用 stock 标记块，深度用「深度分析：名称」标题。 */
export function candidateExcerpt(stage: ReportStage, candidate: CandidateBrief): string {
  const text = String(stage.markdown || '');
  if (!text) return '';
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (stage.key === 'final') {
    const re = new RegExp('<!--stock:' + esc(candidate.code) + '\\|[^>]*-->[\\s\\S]*?(?:<!--/stock-->|$)');
    const m = text.match(re);
    if (m) return m[0].replace(/<!--\/?stock:[^>]*-->/g, '').trim();
  }
  const lines = text.split('\n');
  const start = lines.findIndex((line) => /^#{2,4}\s+/.test(line) && (line.includes(candidate.name) || line.includes(candidate.code)) && !/Checklist/i.test(line));
  if (start >= 0) {
    const startLevel = (lines[start].match(/^#+/) || ['##'])[0].length;
    const out = [lines[start]];
    for (let i = start + 1; i < lines.length; i++) {
      const h = lines[i].match(/^(#{2,4})\s+/);
      if (h && h[1].length <= startLevel) break;
      out.push(lines[i]);
    }
    return out.join('\n').trim();
  }
  return '';
}

export function countCandidatesFromSelectStage(stage: ReportStage | undefined): number | undefined {
  if (!stage) return undefined;
  const sections = splitSections(stage.markdown);
  const list = sections.find((s) => /候选股票列表|候选列表|股票池/.test(s.title));
  if (!list) return undefined;
  const rows = tableRows(list.body);
  if (rows.length < 2) return undefined;
  // 同一节里可能还有「实时对照」等附表，按代码去重计数，避免把两张表相加
  const codes = new Set<string>();
  for (const row of rows.slice(1)) {
    for (const cell of row) {
      const m = String(cell).match(/\b\d{6}\.(?:SH|SZ|BJ)\b/i);
      if (m) codes.add(m[0].toUpperCase());
    }
  }
  return codes.size || undefined;
}

/** 成功版主报告（二次总结）通常不含数据锚定/实时口径，加载阶段原文归档后从阶段正文补全。 */
export function stageAnchors(stages: ReportStage[]): { anchorDate: string; realtimeTime: string } {
  const text = stages.map((s) => s.markdown).join('\n');
  const anchor = text.match(/日线锚定\s*[：:]?\s*(\d{4}[-/.]?\d{2}[-/.]?\d{2}|\d{8})/)
    || text.match(/(?:数据锚定|日线)[^\n]{0,18}?(?:TuShare)?\s*(\d{4}-\d{2}-\d{2}|\d{8})/)
    || text.match(/TuShare\s*(\d{8})/);
  const rt = text.match(/(?:实时[·・]腾讯|实时参考)[^\n]{0,28}?(\d{1,2}:\d{2})/);
  return { anchorDate: anchor ? parseYmd(anchor[1]) : '', realtimeTime: rt ? rt[1] : '' };
}

export function formatReportTime(raw: string): string {
  const m = String(raw || '').match(/(\d{4})-(\d{2})-(\d{2})[（(]?[^）)]*[）)]?\s*(\d{1,2}):(\d{2})/);
  if (!m) return raw || '';
  return `${m[1]}年${Number(m[2])}月${Number(m[3])}日 ${m[4].padStart(2, '0')}:${m[5]}`;
}

export function anchorText(ymd: string): string {
  return toDateText(ymd);
}

export function watchText(ymd: string): string {
  return toMdText(ymd);
}
