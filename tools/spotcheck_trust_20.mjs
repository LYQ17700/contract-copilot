// 可信抽检 20 条自动化取证脚本（主责：肖启阳 · 可信校验 & 隐私专员）
// 抽样策略：
//   - 12 条取自 data/samples/租房合同-含坑.txt（覆盖高/中/低等级与核心风险类别，含 spotcheck-10 遗留第 9 条）
//   - 8 条取自 data/corpus/pos-*.txt（重点覆盖 27→35 新增规则与 6 类新增量化校验）
// 输出：docs/pod2/evidence/spotcheck-20.json
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeContract, resetIdempotencyCache } from '../src/pod2/service.mjs';
import { kbEntry } from '../src/pod2/kb.mjs';
import { detectPii, TRUST_VERSION } from '../src/pod2/trust.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'outputs');
const EVIDENCE_DIR = path.join(ROOT, 'docs', 'pod2', 'evidence');
const compact = (s) => String(s || '').replace(/\s+/g, '');

const PRIORITY_SAMPLE_RULES = [
  'R-NO-PROPLICENSE',
  'R-LEASE-OVERTERM',
  'R-ANYTIME-EVICTION',
  'R-DEP-EXCESS',
  'R-RENT-PREPAID',
  'R-DEP-NORETURN',
  'R-PENALTY-DAILY',
  'R-REPAIR-ALL',
  'R-FEE-MARKUP',
  'R-SELFHELP-UTIL',
  'R-NO-ENTRY-NOTICE',
  'R-RENT-LOAN'
];

const CORPUS_CASES_FOR_NEW_RULES = [
  'pos-09.txt',
  'pos-10.txt',
  'pos-11.txt',
  'pos-12.txt',
  'pos-13.txt',
  'pos-14.txt',
  'pos-15.txt',
  'pos-16.txt'
];

function evaluateFinding(sourceFile, payload, finding, index) {
  const text = payload.document.text;
  const absence = finding.evidence.startsWith('（全文未见');
  const quote = compact(finding.evidence).replace(/…$/, '');
  const quoteInText = absence ? true : compact(text).includes(quote);
  const offsetInRange = finding.start >= 0 && finding.end <= text.length && finding.end > finding.start;
  const slice = text.slice(finding.start, finding.end);
  const offsetMatchesQuote = absence
    ? offsetInRange
    : offsetInRange && (compact(slice).includes(quote) || compact(finding.evidence).includes(compact(slice).slice(0, 20)));

  const citations = finding.citations.map((c) => {
    const live = kbEntry(c.entry.id);
    const sourceConsistent = !!live && compact(live.source) === compact(c.entry.source);
    const articleConsistent = !!live && compact(live.article) === compact(c.entry.article);
    return {
      id: c.entry.id,
      ok: !!live && c.ok === true && sourceConsistent && articleConsistent,
      source: c.entry.source,
      article: c.entry.article,
      topic: c.entry.topic,
      review: live ? live.review : c.entry.review,
      via: c.via
    };
  });

  const citationOk = citations.length > 0 && citations.every((c) => c.ok && c.source && c.article);
  const plainOk = finding.plain.length >= 10 && !finding.plain.includes('（未识别）');
  const fixOk = finding.fix.length >= 8;
  const statusOk = finding.status === 'verified';
  const piiClean = detectPii([finding.evidence, finding.plain, finding.why, finding.fix].join('\n')).count === 0;
  const pass = quoteInText && offsetMatchesQuote && citationOk && plainOk && fixOk && statusOk && piiClean;

  return {
    index,
    sourceFile,
    runId: payload.runId,
    findingId: finding.id,
    ruleId: finding.ruleId,
    name: finding.name,
    category: finding.category,
    severity: finding.severity,
    clauseHeading: finding.clauseHeading,
    start: finding.start,
    end: finding.end,
    evidence: finding.evidence,
    plain: finding.plain,
    why: finding.why,
    fix: finding.fix,
    citations,
    checks: {
      quoteInText: absence ? 'absence' : quoteInText,
      offsetMatchesQuote,
      citationOk,
      plainOk,
      fixOk,
      statusOk,
      piiClean,
      pendingExpertReview: finding.checks?.pendingExpertReview || []
    },
    pass
  };
}

async function main() {
  const prevLlm = process.env.POD2_LLM;
  process.env.POD2_LLM = 'off';
  const createdRunIds = [];
  const rows = [];
  const usedRules = new Set();

  try {
    resetIdempotencyCache();
    // 1) 从含坑样例抽 12 条（优先覆盖核心风险 + 遗留第 9 条 R-NO-ENTRY-NOTICE）
    const sampleText = fs.readFileSync(path.join(ROOT, 'data/samples/租房合同-含坑.txt'), 'utf8');
    const sampleRes = await analyzeContract(
      { schemaVersion: '1.0', requestId: 'spot20-main-' + Date.now(), filename: '租房合同-含坑.txt', text: sampleText },
      { mode: 'real' }
    );
    createdRunIds.push(sampleRes.runId);

    const byRule = new Map(sampleRes.findings.map((f) => [f.ruleId, f]));
    for (const ruleId of PRIORITY_SAMPLE_RULES) {
      if (rows.length >= 12) break;
      const f = byRule.get(ruleId);
      if (f && !usedRules.has(f.ruleId)) {
        usedRules.add(f.ruleId);
        rows.push(evaluateFinding('data/samples/租房合同-含坑.txt', sampleRes, f, rows.length + 1));
      }
    }
    for (const f of sampleRes.findings) {
      if (rows.length >= 12) break;
      if (!usedRules.has(f.ruleId)) {
        usedRules.add(f.ruleId);
        rows.push(evaluateFinding('data/samples/租房合同-含坑.txt', sampleRes, f, rows.length + 1));
      }
    }

    // 2) 从语料库 pos-17..34 抽 8 条不同规则（重点覆盖新增 8 条规则与量化校验）
    for (const name of CORPUS_CASES_FOR_NEW_RULES) {
      if (rows.length >= 20) break;
      const filePath = path.join(ROOT, 'data/corpus', name);
      if (!fs.existsSync(filePath)) continue;
      const text = fs.readFileSync(filePath, 'utf8');
      const res = await analyzeContract(
        { schemaVersion: '1.0', requestId: 'spot20-' + name.replace('.txt', '') + '-' + Date.now(), filename: name, text },
        { mode: 'real' }
      );
      createdRunIds.push(res.runId);
      for (const f of res.findings) {
        if (rows.length >= 20) break;
        if (!usedRules.has(f.ruleId)) {
          usedRules.add(f.ruleId);
          rows.push(evaluateFinding('data/corpus/' + name, res, f, rows.length + 1));
          break;
        }
      }
    }

    // 若不足 20 条，从含坑样例剩余未抽规则补足
    for (const f of sampleRes.findings) {
      if (rows.length >= 20) break;
      if (!usedRules.has(f.ruleId)) {
        usedRules.add(f.ruleId);
        rows.push(evaluateFinding('data/samples/租房合同-含坑.txt', sampleRes, f, rows.length + 1));
      }
    }

    const summary = {
      generatedAt: new Date().toISOString(),
      trustVersion: TRUST_VERSION,
      sampled: rows.length,
      uniqueRules: usedRules.size,
      passedAutoChecks: rows.filter((r) => r.pass).length,
      bySeverity: {
        high: rows.filter((r) => r.severity === 'high').length,
        mid: rows.filter((r) => r.severity === 'mid').length,
        low: rows.filter((r) => r.severity === 'low').length
      },
      pendingLawsEncountered: Array.from(new Set(rows.flatMap((r) => r.checks.pendingExpertReview))),
      verdict: rows.length === 20 && rows.every((r) => r.pass) ? 'PASS' : 'FAIL'
    };

    fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
    fs.writeFileSync(path.join(EVIDENCE_DIR, 'spotcheck-20.json'), JSON.stringify({ summary, rows }, null, 2), 'utf8');

    console.log(`可信抽检 ${summary.sampled} 条（覆盖 ${summary.uniqueRules} 条不重复规则），自动校验通过 ${summary.passedAutoChecks}/${summary.sampled} → ${summary.verdict}`);
    for (const r of rows) {
      console.log(
        `${String(r.index).padStart(2, '0')}. [${r.severity}] ${r.ruleId} · ${r.name} (${r.sourceFile}) → ${r.pass ? 'PASS' : 'FAIL'}`
      );
      console.log(`    原文: ${r.evidence}`);
      console.log(`    法条: ${r.citations.map((c) => `${c.id}(${c.source}${c.article}|${c.review})`).join(' ; ')}`);
    }
    process.exitCode = summary.verdict === 'PASS' ? 0 : 1;
  } finally {
    if (prevLlm === undefined) delete process.env.POD2_LLM;
    else process.env.POD2_LLM = prevLlm;
    // 清理抽检过程产生的临时产物文件（保留 audit.jsonl 的审计留痕）
    for (const id of createdRunIds) {
      for (const suffix of ['.report.md', '.result.json']) {
        const f = path.join(OUT, id + suffix);
        if (fs.existsSync(f)) fs.unlinkSync(f);
      }
    }
  }
}

main();
