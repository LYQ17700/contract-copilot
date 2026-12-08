import { parseDocument } from './pod1/parse.mjs';
import { buildFlow, analyze, loadRules, SEVERITY_SCORE, looksLikeLease } from './pod2/agent.mjs';
import { verify, maskPii, maskPiiDeep, audit, saveArtifact, TRUST_VERSION } from './pod2/trust.mjs';
import { CONTRACT_VERSION, SERVICE_NAME, SERVICE_VERSION, sha1 } from './pod2/contract.mjs';
import { buildReport } from './pod2/report.mjs';
import { enrich, llmConfig, extractFactsWithAI } from './pod2/llm.mjs';
import { mergeFindings, mergeNotice } from './pod2/merge.mjs';
import { kbMeta } from './pod2/kb.mjs';

function newRunId() {
  return new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14) + '-' + Math.random().toString(36).slice(2, 7);
}

export async function review({ buffer, filename, rawText }) {
  const stages = [];
  const runId = newRunId();
  const mark = async (name, owner, fn) => {
    const t0 = Date.now();
    const value = await fn();
    stages.push({ name, owner, ms: Date.now() - t0 });
    return value;
  };

  const doc = await mark('接收文件 / 提取文字', 'Pod1 · 后端工程师A+B', () => parseDocument({ buffer, filename, rawText }));
  const { flow, map } = await mark('文本预处理 / 条款切分', 'Pod1 · 后端工程师B', async () => buildFlow(doc.text));
  const ruleResult = await mark('关键条款抽取 + 风险识别', 'Pod2 · 提示词&Agent开发', async () => analyze({ text: doc.text, flow, map, clauses: doc.clauses }));

  let findings = ruleResult.findings;
  const llm = await mark('大模型补充审查（可选）', 'Pod2 · 提示词&Agent开发', () => enrich({ clauses: doc.clauses, facts: ruleResult.facts, kbIds: findings.flatMap((f) => f.citations.map((c) => c.entry.id)) }));
  // 与 5182 共用同一套合并策略，避免两条链路结论不一致
  const merged = mergeFindings({ ruleFindings: ruleResult.findings, llmFindings: llm.added, text: doc.text });
  findings = merged.findings;

  const trust = await mark('可信校验（原文+法条双引用）', 'Pod2 · 可信校验&隐私专员', async () => verify({ findings, text: doc.text, facts: ruleResult.facts, clauses: doc.clauses }));
  const factsAI = await mark('关键条款抽取（模型补抽）', 'Pod2 · 提示词&Agent开发', () => extractFactsWithAI({ clauses: doc.clauses, facts: ruleResult.facts }));
  const facts = maskPiiDeep(factsAI.facts);
  const score = Number(
    trust.findings
      .filter((f) => f.status !== 'rejected')
      .reduce((sum, f) => sum + (SEVERITY_SCORE[f.severity] || 1), 0)
      .toFixed(1)
  );
  const looksLike = looksLikeLease(doc.text);
  const grade = looksLike
    ? ruleResult.grade
    : { level: '?', label: '未识别为住房租赁合同（缺少租赁/租金/押金等要素）', color: '#6b7789' };
  const structured = /第\s*[0-9一二三四五六七八九十百两]{1,6}\s*条/.test(doc.text) || doc.clauses.length >= 4;
  const notices = [...doc.notices, llm.notice, mergeNotice(merged.stats, llm.model), factsAI.notice].filter(Boolean);
  if (!structured || doc.text.replace(/\s/g, '').length < 400) {
    notices.push('未识别到租赁合同的条款结构（缺少「第×条」等编号或正文过短），已跳过「必备条款完整性」检查，避免对非合同文本产生误报。');
  }
  notices.push('结果基于规则库 + 法条检索，规则命中仅代表「值得核对」，不构成法律结论。');
  const safeFilename = maskPii(doc.filename);
  const safeNotices = notices.map((n) => maskPii(n));
  const safeClauses = doc.clauses.map((c) => ({ ...c, heading: maskPii(c.heading), title: maskPii(c.title || '') }));
  const kb = kbMeta();
  const rulesCount = loadRules().rules.length;
  const assembled = await mark('生成避坑报告', 'Pod2 · 报告生成工程师', async () =>
    buildReport({
      document: { ...doc, filename: safeFilename, clauses: safeClauses },
      findings: trust.findings,
      stats: { ...trust.stats, score: looksLike ? score : 0, ruleCount: rulesCount, model: llm.model },
      facts,
      grade,
      notices: safeNotices
    })
  );

  const safeReport = maskPii(assembled.markdown);
  const payload = {
    runId,
    document: { filename: safeFilename, engine: doc.engine, charset: doc.charset, pageCount: doc.pageCount, chars: doc.text.length, clauses: safeClauses, text: maskPii(doc.text) },
    findings: trust.findings.map((f) => ({
      ...f,
      clauseHeading: maskPii(f.clauseHeading),
      evidence: maskPii(f.evidence),
      plain: maskPii(f.plain),
      why: maskPii(f.why),
      fix: maskPii(f.fix)
    })),
    facts,
    grade,
    score: looksLike ? score : 0,
    stats: { ...trust.stats, score: looksLike ? score : 0 },
    notices: safeNotices,
    stages,
    knowledge: kb,
    report: safeReport
  };
  saveArtifact(runId + '.report.md', safeReport);
  saveArtifact(runId + '.result.json', JSON.stringify(payload, null, 2));
  const totalMs = stages.reduce((a, s) => a + s.ms, 0);
  audit({
    runId,
    requestId: 'proto-' + runId,
    contract: CONTRACT_VERSION,
    service: SERVICE_NAME + '@' + SERVICE_VERSION + '-proto',
    versions: {
      contract: CONTRACT_VERSION,
      service: SERVICE_VERSION,
      trust: TRUST_VERSION,
      kb: kb.meta?.name || 'unknown',
      kbSize: kb.size,
      rules: rulesCount
    },
    inputSha1: sha1(doc.text),
    filename: safeFilename,
    engine: doc.engine,
    chars: doc.text.length,
    clauses: doc.clauses.length,
    findings: payload.stats.total,
    verified: payload.stats.verified,
    needsReview: payload.stats.needsReview,
    rejected: payload.stats.rejected,
    pendingExpertReview: payload.stats.pendingExpertReview,
    model: llm.model || 'offline-rules',
    piiMasked: true,
    ms: totalMs,
    stageMs: stages.map((s) => ({ name: s.name, ms: s.ms }))
  });
  return payload;
}