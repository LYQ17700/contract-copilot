// AI 输出抽检：真实跑一次 5182，抽 10 条结论做「可复核」自动检查
// （原文逐字 / 偏移对齐 / 法条存在 / 条号与来源 / 大白话与建议 / 状态）。
// 输出 docs/pod2/evidence/spotcheck-10.json，供人工复核记录 spotcheck-10.md 引用。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.POD2_URL || 'http://127.0.0.1:5182';
const SAMPLE = fs.readFileSync(path.join(ROOT, 'data/samples/租房合同-含坑.txt'), 'utf8');
const compact = (s) => String(s || '').replace(/\s+/g, '');

async function post(body) {
  const res = await fetch(BASE + '/api/analyze', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
}

const run = await post({ schemaVersion: '1.0', requestId: 'spotcheck-' + Date.now(), filename: '租房合同-含坑.txt', text: SAMPLE });
if (run.status !== 200) {
  console.error('取数失败：', run.status, run.body);
  process.exit(1);
}
const result = run.body;
const kb = await (await fetch(BASE + '/api/kb')).json();
const kbById = new Map(kb.entries.map((entry) => [entry.id, entry]));
const text = result.document.text;

const rank = { high: 3, mid: 2, low: 1 };
const ordered = result.findings.slice().sort((a, b) => (rank[b.severity] - rank[a.severity]) || (a.start - b.start));
// 抽样要覆盖三档等级：高 5 / 中 3 / 低 2，且尽量不同规则
const quota = { high: 5, mid: 3, low: 2 };
const picked = [];
const usedRules = new Set();
for (const severity of ['high', 'mid', 'low']) {
  let taken = 0;
  for (const finding of ordered) {
    if (taken >= quota[severity] || picked.length >= 10) break;
    if (finding.severity !== severity || usedRules.has(finding.ruleId)) continue;
    usedRules.add(finding.ruleId);
    picked.push(finding);
    taken += 1;
  }
}
for (const finding of ordered) {
  if (picked.length >= 10) break;
  if (!picked.includes(finding)) picked.push(finding);
}
picked.sort((a, b) => a.start - b.start);

const rows = picked.map((finding, index) => {
  const absence = finding.evidence.startsWith('（全文未见');
  const quote = compact(finding.evidence).replace(/…$/, '');
  const quoteInText = absence ? false : compact(text).includes(quote);
  const offsetInRange = finding.start >= 0 && finding.end <= text.length && finding.end > finding.start;
  const slice = text.slice(finding.start, finding.end);
  const offsetMatchesQuote = absence ? offsetInRange : compact(slice).includes(quote) || compact(finding.evidence).includes(compact(slice).slice(0, 20));
  const citations = finding.citations.map((c) => {
    const live = kbById.get(c.entry.id);
    return { id: c.entry.id, ok: !!live && c.ok !== false, source: c.entry.source, article: c.entry.article, review: c.entry.review, via: c.via };
  });
  const citationOk = citations.length > 0 && citations.every((c) => c.ok && c.source && c.article);
  const plainOk = finding.plain.length >= 10 && !finding.plain.includes('（未识别）');
  const fixOk = finding.fix.length >= 6;
  const statusOk = finding.status === 'verified';
  const severityOk = ['high', 'mid', 'low'].includes(finding.severity) && !!finding.category;
  const pass = (absence || quoteInText) && offsetMatchesQuote && citationOk && plainOk && fixOk && statusOk && severityOk;
  return {
    index: index + 1,
    findingId: finding.id,
    ruleId: finding.ruleId,
    name: finding.name,
    category: finding.category,
    severity: finding.severity,
    clauseHeading: finding.clauseHeading,
    evidence: finding.evidence,
    plain: finding.plain,
    fix: finding.fix,
    citations: citations.map((c) => `${c.source} ${c.article}｜${c.id}｜${c.via}｜review=${c.review}`),
    checks: {
      quoteInText: absence ? 'absence' : quoteInText,
      offsetMatchesQuote,
      citationOk,
      plainOk,
      fixOk,
      statusOk,
      severityOk
    },
    pass
  };
});

const summary = {
  generatedAt: new Date().toISOString(),
  runId: result.runId,
  requestId: result.requestId,
  totalFindings: result.findings.length,
  sampled: rows.length,
  passed: rows.filter((r) => r.pass).length,
  verdict: rows.every((r) => r.pass) && rows.length === 10 ? 'PASS' : 'FAIL'
};

const payload = { summary, rows };
const dir = path.join(ROOT, 'docs', 'pod2', 'evidence');
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, 'spotcheck-10.json'), JSON.stringify(payload, null, 2), 'utf8');

console.log(`抽检 ${rows.length} 条，通过 ${summary.passed} 条 → ${summary.verdict}`);
for (const row of rows) {
  console.log(`${row.index}. [${row.severity}] ${row.name}｜${row.checks.quoteInText === true ? '原文✓' : row.checks.quoteInText}｜${row.checks.citationOk ? '法条✓' : '法条✗'}｜${row.pass ? 'PASS' : 'FAIL'}`);
  console.log('   原文：' + row.evidence);
  console.log('   解读：' + row.plain);
  console.log('   依据：' + row.citations.join(' / '));
}
process.exitCode = summary.verdict === 'PASS' ? 0 : 1;
