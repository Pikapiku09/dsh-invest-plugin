// 核对 docs/author-methods/methods.v1.json 中每条引文是否逐字出现在原文，且 corpus/n/date/title 对得上。
// 用法：node tools/verify-methods.mjs [语料目录，默认 F:/文章] [方法清单路径]
import fs from 'node:fs';
import path from 'node:path';

const corpusDir = process.argv[2] || 'F:/文章';
const methodsFile = process.argv[3] || 'docs/author-methods/methods.v1.json';
const provFile = path.join(path.dirname(methodsFile), 'provenance.v1.json');
const FILES = { xu: '投资明见.txt', qm: '全民操盘手.txt', qn: '全民操盘手_午间点评.txt' };
const squash = (s) => String(s).replace(/\s+/g, '');

function parse(file) {
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  const idx = [];
  lines.forEach((l, i) => { if (/^第 \d+ 篇 ｜ /.test(l)) idx.push(i); });
  const out = new Map();
  idx.forEach((i, k) => {
    const end = k + 1 < idx.length ? idx[k + 1] - 1 : lines.length;
    const m = lines[i].match(/^第 (\d+) 篇 ｜ (\S+)/);
    out.set(Number(m[1]), {
      date: m[2],
      title: lines[i + 1].replace('标题：', '').trim(),
      body: lines.slice(i + 4, end).join('\n'),
    });
  });
  return out;
}

const cache = {};
const load = (key) => (cache[key] ||= parse(path.join(corpusDir, FILES[key])));

const doc = JSON.parse(fs.readFileSync(methodsFile, 'utf8'));
const items = [];
const provIds = new Set();
for (const m of doc.methods || []) {
  for (const r of m.representatives || []) items.push({ where: `${m.id} 代表`, r });
  for (const r of m.counterexamples || []) items.push({ where: `${m.id} 反例`, r });
  for (const p of m.provenance || []) provIds.add(p);
}
for (const d of doc.divergences || []) {
  for (const s of d.sides || []) items.push({ where: d.id, r: s });
}

let bad = 0;
for (const { where, r } of items) {
  const art = load(r.corpus).get(r.n);
  let err = '';
  if (!art) err = '文章不存在';
  else if (art.date !== r.date) err = `日期不符(原文 ${art.date})`;
  else if (!squash(art.body).includes(squash(r.quote))) err = '引文不在正文中';
  else if (!art.title.includes(r.title.replace(/…$/, ''))) err = `标题不符(原文 ${art.title})`;
  if (err) {
    bad++;
    console.log(`FAIL ${where} ${r.corpus}#${r.n} ${r.date}: ${err} | ${String(r.quote).slice(0, 30)}`);
  }
}

if (fs.existsSync(provFile)) {
  const txt = fs.readFileSync(provFile, 'utf8');
  const prov = JSON.parse(txt);
  let pn = 0;
  for (const e of [...(prov.entries || []), ...(prov.excluded || [])]) {
    for (const r of e.items || []) {
      pn++;
      const art = load(r.corpus).get(r.n);
      let err = '';
      if (!art) err = '文章不存在';
      else if (art.date !== r.date) err = `日期不符(原文 ${art.date})`;
      else if (!squash(art.body).includes(squash(r.quote))) err = '引文不在正文中';
      if (err) { bad++; console.log(`FAIL ${e.id} ${r.corpus}#${r.n}: ${err}`); }
    }
  }
  console.log(`出处引文 ${pn} 条`);
  for (const id of provIds) {
    if (!txt.includes(id)) { bad++; console.log(`FAIL 出处记录缺少 ${id}`); }
  }
} else {
  console.log(`WARN 缺少 ${provFile}，方法清单引用的出处 ID：${[...provIds].sort().join(', ')}`);
}

console.log(`引文 ${items.length} 条，未通过 ${bad} 项`);
process.exit(bad ? 1 : 0);
