// Pod2 服务编排层：契约校验 → 条款切分 → Agent 识别 → 可信校验 → 报告 → 审计。
// 设计要点（与 docs/pod2/contract.md 对应）：
//   1. 不依赖 Pod1 的文件解析：入参是文本（Pod1 已把 PDF/DOCX 转成 text + clauses 后传进来）；
//   2. mock 模式返回固定 fixture，前端/联调不等真实引擎；
//   3. requestId 幂等（10 分钟）、20s 超时、错误码统一走 contract.mjs。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalize, splitClauses } from '../pod1/preprocess.mjs';
import { buildFlow, analyze, loadRules, SEVERITY_SCORE, looksLikeLease } from './agent.mjs';
import { verify, maskPii, maskPiiDeep, audit, saveArtifact, TRUST_VERSION } from './trust.mjs';
import { buildReport } from './report.mjs';
import { enrich, llmConfig, extractFactsWithAI } from './llm.mjs';
import { mergeFindings, mergeNotice } from './merge.mjs';
import { kbMeta } from './kb.mjs';
import {
  CONTRACT_VERSION,
  SERVICE_NAME,
  SERVICE_VERSION,
  timeoutMs,
  IDEMPOTENCY_TTL_MS,
  ContractError,
  assertResponse,
  sha1,
  validateAnalyzeRequest
} from './contract.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FIXTURE = path.join(ROOT, 'tests', 'fixtures', 'pod2', 'analyze.response.json');
const cache = new Map();

export function createRunId() {
  return new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14) + '-' + Math.random().toString(36).slice(2, 7);
}

export function resetIdempotencyCache() {
  cache.clear();
}

function cacheGet(requestId, inputSha1) {
  if (!requestId) return null;
  const hit = cache.get(requestId);
  if (!hit) return null;
  if (hit.inputSha1 !== inputSha1) {
    throw new ContractError('IDEMPOTENCY_CONFLICT', 'requestId ' + requestId + ' 已用于另一份输入，请换一个 requestId');
  }
  if (Date.now() - hit.at > IDEMPOTENCY_TTL_MS) {
    cache.delete(requestId);
    return null;
  }
  return { ...hit.payload, cached: true };
}

function cacheSet(requestId, inputSha1, payload) {
  if (!requestId) return;
  cache.set(requestId, { at: Date.now(), inputSha1, payload });
  if (cache.size > 200) {
    const oldest = [...cache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
    if (oldest) cache.delete(oldest[0]);
  }
}

export function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new ContractError('ANALYSIS_TIMEOUT', `${label}超过 ${ms}ms 未返回`, '可调小输入或关闭 LLM（POD2_LLM=off）后重试')), ms);
    })
  ]);
}

function mockPayload(req) {
  if (!fs.existsSync(FIXTURE)) {
    throw new ContractError('INTERNAL_ERROR', '缺少 mock fixture：tests/fixtures/pod2/analyze.response.json');
  }
  const fixture = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  return {
    ...fixture,
    schemaVersion: CONTRACT_VERSION,
    requestId: req.requestId || fixture.requestId,
    runId: 'mock-' + sha1(req.requestId || req.text).slice(0, 10),
    mode: 'mock',
    cached: false,
    timing: { ...fixture.timing, budgetMs: timeoutMs(), totalMs: 2, stages: fixture.timing.stages.map((stage) => ({ ...stage, ms: 0 })) },
    document: { ...fixture.document, filename: req.filename || fixture.document.filename }
  };
}

async function runReal(req) {
  const started = Date.now();
  const stages = [];
  const mark = async (name, owner, fn) => {
    const t0 = Date.now();
    const value = await fn();
    stages.push({ name, owner, ms: Date.now() - t0 });
    return value;
  };

  const text = await mark('接收文本 / 契约校验', 'Pod2 · Pod负责人', async () => normalize(req.text));
  if (!text.trim()) throw new ContractError('EMPTY_TEXT');
  const clauses = await mark('条款切分', 'Pod2 · 服务骨架', async () => req.clauses || splitClauses(text));
  const { flow, map } = await mark('文本预处理', 'Pod2 · Agent', async () => buildFlow(text));
  const ruleResult = await mark('关键条款抽取 + 风险识别', 'Pod2 · 提示词&Agent开发', async () => analyze({ text, flow, map, clauses }));

  let findings = ruleResult.findings;
  const llm = await mark('大模型补充审查（可选）', 'Pod2 · 提示词&Agent开发', () => enrich({ clauses, facts: ruleResult.facts, kbIds: findings.flatMap((f) => f.citations.map((c) => c.entry.id)).slice(0, 12) }));
  // 规则 / 模型结论去重合并：同条款同风险只留一条，规则优先（阈值可配，见 merge.mjs）
  const merged = mergeFindings({ ruleFindings: ruleResult.findings, llmFindings: llm.added, text });
  findings = merged.findings;

  const trust = await mark('可信校验（原文 + 法条双引用）', 'Pod2 · 可信校验&隐私专员', async () => verify({ findings, text, facts: ruleResult.facts, clauses }));
  // 8 类事实：规则已抽到的优先，模型只补空缺（仅展示，不参与规则判定）
  const factsAI = await mark('关键条款抽取（模型补抽）', 'Pod2 · 提示词&Agent开发', () => extractFactsWithAI({ clauses, facts: ruleResult.facts }));
  const facts = maskPiiDeep(factsAI.facts);
  const score = Number(
    trust.findings
      .filter((f) => f.status !== 'rejected')
      .reduce((sum, f) => sum + (SEVERITY_SCORE[f.severity] || 1), 0)
      .toFixed(1)
  );
  const isLease = looksLikeLease(text);
  const grade = isLease ? ruleResult.grade : { level: '?', label: '未识别为住房租赁合同（缺少租赁/租金/押金等要素）', color: '#6b7789' };
  const structured = /第\s*[0-9一二三四五六七八九十百两]{1,6}\s*条/.test(text) || clauses.length >= 4;
  const notices = [llm.notice, mergeNotice(merged.stats, llm.model), factsAI.notice].filter(Boolean);
  if (!structured || text.replace(/\s/g, '').length < 400) {
    notices.push('未识别到租赁合同的条款结构（缺少「第×条」等编号或正文过短），已跳过「必备条款完整性」检查，避免对非合同文本产生误报。');
  }
  notices.push('结果基于规则库 + 法条检索，规则命中仅代表「值得核对」，不构成法律结论。');

  const safeFilename = maskPii(req.filename);
  const safeNotices = notices.map((n) => maskPii(n));
  const safeClauses = clauses.map(({ id, heading, title, start, end }) => ({
    id,
    heading: maskPii(heading),
    title: maskPii(title || ''),
    start,
    end
  }));
  const kb = kbMeta();
  const rulesCount = loadRules().rules.length;
  const stats = { ...trust.stats, score: isLease ? score : 0, merged: merged.stats };
  const assembled = await mark('生成避坑报告', 'Pod2 · 报告生成工程师', async () =>
    buildReport({ document: { ...req, text, clauses: safeClauses, filename: safeFilename, engine: 'pod2-text', charset: 'utf-8', pageCount: req.pageCount || 1 }, findings: trust.findings, stats: { ...stats, ruleCount: rulesCount, model: llm.model }, facts, grade, notices: safeNotices })
  );

  const payload = {
    schemaVersion: CONTRACT_VERSION,
    requestId: req.requestId || 'srv-' + Date.now(),
    runId: createRunId(),
    cached: false,
    mode: 'real',
    timing: { totalMs: 0, budgetMs: timeoutMs(), stages },
    document: {
      filename: safeFilename,
      engine: 'pod2-text',
      charset: 'utf-8',
      pageCount: req.pageCount || 1,
      chars: text.length,
      clauses: safeClauses,
      text: maskPii(text)
    },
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
    score: isLease ? score : 0,
    stats,
    notices: safeNotices,
    knowledge: kb,
    report: maskPii(assembled.markdown)
  };
  payload.timing.totalMs = Date.now() - started;
  assertResponse(payload);

  saveArtifact(payload.runId + '.report.md', payload.report);
  saveArtifact(payload.runId + '.result.json', JSON.stringify(payload, null, 2));
  audit({
    runId: payload.runId,
    requestId: payload.requestId,
    contract: CONTRACT_VERSION,
    service: SERVICE_NAME + '@' + SERVICE_VERSION,
    versions: {
      contract: CONTRACT_VERSION,
      service: SERVICE_VERSION,
      trust: TRUST_VERSION,
      kb: kb.meta?.name || 'unknown',
      kbSize: kb.size,
      rules: rulesCount
    },
    inputSha1: sha1(text),
    filename: safeFilename,
    engine: 'pod2-text',
    chars: text.length,
    clauses: clauses.length,
    findings: payload.stats.total,
    verified: payload.stats.verified,
    needsReview: payload.stats.needsReview,
    rejected: payload.stats.rejected,
    pendingExpertReview: payload.stats.pendingExpertReview,
    model: llm.model || 'offline-rules',
    piiMasked: true,
    ms: payload.timing.totalMs,
    stageMs: stages.map((s) => ({ name: s.name, ms: s.ms }))
  });
  return payload;
}

// 统一入口：契约校验 + 幂等 + 超时 + mock/real 分流
export async function analyzeContract(input, { mode = 'real' } = {}) {
  const req = validateAnalyzeRequest(input);
  const inputSha1 = sha1(req.text);
  const hit = cacheGet(req.requestId, inputSha1);
  if (hit) return hit;

  const work = String(mode).toLowerCase() === 'mock' ? Promise.resolve(mockPayload(req)) : runReal(req);
  const payload = await withTimeout(work, timeoutMs(), '本次分析');
  payload.cached = false;
  cacheSet(req.requestId, inputSha1, payload);
  return payload;
}

export function mockResponse(input) {
  const req = validateAnalyzeRequest(input);
  return mockPayload(req);
}

export function serviceInfo() {
  return {
    ok: true,
    service: SERVICE_NAME,
    version: SERVICE_VERSION,
    contract: CONTRACT_VERSION,
    mode: process.env.POD2_MODE === 'mock' ? 'mock' : 'real',
    uptimeSec: Math.round(process.uptime()),
    timeoutMs: timeoutMs(),
    llm: { enabled: llmConfig().enabled, model: llmConfig().model || null },
    kb: kbMeta(),
    rules: loadRules().rules.length,
    idempotencyCached: cache.size,
    time: new Date().toISOString()
  };
}
