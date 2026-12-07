// 语料回归门禁（任务 6 骨架）：跑 20 例正负样本，卡「规范合同 0 误报 / 非租赁 0 误判 / 含坑必须命中」。
// 用法：
//   node tools/corpus_check.mjs            # 纯规则引擎（确定性，默认）
//   node tools/corpus_check.mjs --llm      # 额外合并大模型结论（不确定，仅看趋势）
//   node tools/corpus_check.mjs --out docs/pod2/evidence
// 退出码：硬门禁有失败 → 1。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalize, splitClauses } from '../src/pod1/preprocess.mjs';
import { analyze, buildFlow, looksLikeLease } from '../src/pod2/agent.mjs';
import { verify } from '../src/pod2/trust.mjs';
import { enrich } from '../src/pod2/llm.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MANIFEST = path.join(ROOT, 'data', 'corpus', 'manifest.json');
const USE_LLM = process.argv.includes('--llm');
const outIndex = process.argv.indexOf('--out');
const OUT_DIR = outIndex > 0 ? path.resolve(ROOT, process.argv[outIndex + 1]) : path.join(ROOT, 'docs', 'pod2', 'evidence');

function runCase(entry) {
  const file = path.join(ROOT, entry.file);
  if (!fs.existsSync(file)) return { error: '找不到文件：' + entry.file };
  const text = normalize(fs.readFileSync(file, 'utf8'));
  const clauses = splitClauses(text);
  const { flow, map } = buildFlow(text);

  const started = Date.now();
  const rule = analyze({ text, flow, map, clauses });
  const trust = verify({ findings: rule.findings, text, facts: rule.facts });
  const ms = Date.now() - started;

  const isLease = looksLikeLease(text);
  const grade = isLease ? rule.grade : { level: '?', label: '未识别为住房租赁合同' };
  const ruleIds = Array.from(new Set(trust.findings.map((f) => f.ruleId))).sort();

  return {
    text, clauses, findings: trust.findings, stats: trust.stats, ruleIds,
    isLease, grade, ms, verifyRatio: trust.findings.length ? trust.stats.verified / trust.findings.length : 1
  };
}

const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
const rows = [];

for (const entry of manifest.cases) {
  const r = runCase(entry);
  const failures = [];
  const notes = [];

  if (r.error) {
    failures.push(r.error);
    rows.push({ id: entry.id, kind: entry.kind, focus: entry.focus, findings: 0, grade: '-', isLease: null, ruleIds: [], failures, notes, coverage: { hit: [], miss: [] }, ms: 0, verifyRatio: 0 });
    continue;
  }

  const total = r.findings.length;
  const expect = entry.expect || {};

  if (expect.isLease === true && !r.isLease) failures.push('应识别为租赁合同，实际未识别');
  if (expect.isLease === false && r.isLease) failures.push('不应识别为租赁合同，实际识别了');

  if (entry.kind === 'lease-clean' && total !== 0) {
    failures.push('规范合同出现 ' + total + ' 条误报：' + r.ruleIds.join(', '));
  }
  if (entry.kind === 'non-lease' && total !== 0) {
    failures.push('非租赁文本出现 ' + total + ' 条误判：' + r.ruleIds.join(', '));
  }
  if (entry.kind === 'non-lease' && r.grade.level !== '?') {
    failures.push('非租赁文本评级应为 ?，实际 ' + r.grade.level);
  }
  if (entry.kind === 'lease-pitfall') {
    const min = expect.minFindings || 1;
    if (total < min) failures.push('含坑合同只命中 ' + total + ' 条，低于期望 ' + min);
  }

  const noCite = r.findings.filter((f) => !f.citations || !f.citations.length);
  if (noCite.length) failures.push(noCite.length + ' 条结论没有法条引用');

  if (r.verifyRatio < 1) notes.push('双校验通过率 ' + Math.round(r.verifyRatio * 100) + '%');

  const wanted = expect.expectRules || [];
  const hit = wanted.filter((id) => r.ruleIds.includes(id));
  const miss = wanted.filter((id) => !r.ruleIds.includes(id));

  rows.push({
    id: entry.id, kind: entry.kind, focus: entry.focus,
    findings: total, grade: r.grade.level, isLease: r.isLease,
    ruleIds: r.ruleIds, failures, notes,
    coverage: { hit, miss }, verifyRatio: r.verifyRatio, ms: r.ms
  });
}

// ---------- 汇总 ----------
const byKind = (kind) => rows.filter((r) => r.kind === kind);
const clean = byKind('lease-clean');
const nonLease = byKind('non-lease');
const pitfalls = byKind('lease-pitfall');

const falsePositives = clean.reduce((n, r) => n + r.findings, 0) + nonLease.reduce((n, r) => n + r.findings, 0);
const expectedRules = Array.from(new Set(manifest.cases.flatMap((c) => (c.expect && c.expect.expectRules) || [])));
const hitRules = new Set(rows.flatMap((r) => r.coverage.hit));
const missedRules = expectedRules.filter((id) => !hitRules.has(id));

const failed = rows.filter((r) => r.failures.length);

// ---------- 输出 ----------
const pad = (s, n) => {
  const w = [...String(s)].reduce((acc, ch) => acc + (ch.charCodeAt(0) > 255 ? 2 : 1), 0);
  return String(s) + ' '.repeat(Math.max(0, n - w));
};
console.log('\n语料回归：' + rows.length + ' 例' + (USE_LLM ? '（含大模型，结果不确定）' : '（纯规则引擎）'));
console.log(pad('用例', 8) + pad('类型', 14) + pad('命中', 6) + pad('评级', 6) + pad('期望规则', 20) + '判定');
console.log('-'.repeat(84));
for (const r of rows) {
  const cov = r.coverage.hit.length + '/' + (r.coverage.hit.length + r.coverage.miss.length);
  console.log(
    pad(r.id, 8) +
    pad(r.kind, 14) +
    pad(r.findings, 6) +
    pad(r.grade, 6) +
    pad(r.coverage.miss.length ? cov + '（缺 ' + r.coverage.miss.length + '）' : cov, 20) +
    (r.failures.length ? '✗ ' + r.failures.join('；') : '✓')
  );
}

console.log('\n硬门禁：');
console.log('  规范合同误报：' + clean.reduce((n, r) => n + r.findings, 0) + ' / ' + clean.length + ' 例（要求 0）');
console.log('  非租赁误判：' + nonLease.reduce((n, r) => n + r.findings, 0) + ' / ' + nonLease.length + ' 例（要求 0）');
console.log('  含坑命中：' + pitfalls.filter((r) => r.findings > 0).length + ' / ' + pitfalls.length + ' 例（要求全部命中）');
console.log('  期望规则覆盖：' + hitRules.size + ' / ' + expectedRules.length);
if (missedRules.length) console.log('  尚未实现的规则：' + missedRules.join(', '));
console.log('\n结果：' + (failed.length ? '失败 ' + failed.length + ' 例' : '全部通过'));

const payload = {
  generatedAt: new Date().toISOString(),
  mode: USE_LLM ? 'rules+llm' : 'rules-only',
  summary: {
    cases: rows.length,
    falsePositives,
    cleanCases: clean.length,
    nonLeaseCases: nonLease.length,
    pitfalls: pitfalls.length,
    pitfallsHit: pitfalls.filter((r) => r.findings > 0).length,
    expectedRules: expectedRules.length,
    coveredRules: hitRules.size,
    missedRules,
    failed: failed.length
  },
  rows
};

try {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUT_DIR, 'corpus.json'), JSON.stringify(payload, null, 2) + '\n', 'utf8');

  const md = [
    '# 语料回归结果（' + payload.mode + '）',
    '',
    '- 生成时间：' + payload.generatedAt,
    '- 用例：' + rows.length + '（含坑 ' + pitfalls.length + ' / 规范 ' + clean.length + ' / 非租赁 ' + nonLease.length + '）',
    '- 规范合同误报：**' + clean.reduce((n, r) => n + r.findings, 0) + '**（要求 0）',
    '- 非租赁误判：**' + nonLease.reduce((n, r) => n + r.findings, 0) + '**（要求 0）',
    '- 含坑命中：**' + pitfalls.filter((r) => r.findings > 0).length + ' / ' + pitfalls.length + '**',
    '- 期望规则覆盖：**' + hitRules.size + ' / ' + expectedRules.length + '**',
    missedRules.length ? '- 尚未实现：`' + missedRules.join('`, `') + '`' : '- 期望规则全部覆盖',
    '',
    '| 用例 | 类型 | 命中 | 评级 | 期望规则 | 判定 |',
    '| --- | --- | --- | --- | --- | --- |',
    ...rows.map((r) => {
      const cov = r.coverage.hit.length + '/' + (r.coverage.hit.length + r.coverage.miss.length);
      return '| ' + r.id + ' | ' + r.kind + ' | ' + r.findings + ' | ' + r.grade + ' | ' + cov + ' | ' + (r.failures.length ? '✗ ' + r.failures.join('；') : '✓') + ' |';
    }),
    ''
  ].join('\n');
  fs.writeFileSync(path.join(OUT_DIR, 'corpus.md'), md, 'utf8');
  console.log('证据已写入：' + path.relative(ROOT, OUT_DIR) + '（corpus.json / corpus.md）');
} catch (error) {
  console.log('证据写入失败（' + error.message + '），仅输出到终端。');
}

process.exit(failed.length ? 1 : 0);
