// Pod2 服务契约 v1.0：请求/响应校验、错误码、超时与幂等参数。
// 这个模块是「契约」的唯一实现，服务端、fixture 生成、契约测试都复用它，
// 避免文档写一套、代码跑另一套。
import { createHash } from 'node:crypto';

export const CONTRACT_VERSION = '1.0';
export const SERVICE_NAME = 'pod2-contract-service';
export const SERVICE_VERSION = '1.0.0';
export const TIMEOUT_MS = Number(process.env.POD2_TIMEOUT_MS || 20000);

// 运行期可调，便于演示 504 与压测
export function timeoutMs() {
  return Number(process.env.POD2_TIMEOUT_MS || 20000);
}
export const MAX_TEXT_CHARS = 200000;
export const IDEMPOTENCY_TTL_MS = 10 * 60 * 1000;
export const REQUEST_ID_RE = /^[A-Za-z0-9._:-]{8,64}$/;

export const ERROR_CODES = {
  INVALID_JSON: { status: 400, retryable: false, message: '请求体不是合法 JSON' },
  INVALID_REQUEST: { status: 400, retryable: false, message: '请求参数不合法' },
  EMPTY_TEXT: { status: 400, retryable: false, message: '没有可分析的合同文本' },
  UNSUPPORTED_SCHEMA: { status: 400, retryable: false, message: '不支持的契约版本' },
  PAYLOAD_TOO_LARGE: { status: 413, retryable: false, message: '上传内容超过 12MB' },
  UNSUPPORTED_FILE_TYPE: { status: 422, retryable: false, message: '不支持的文件类型' },
  EMPTY_EXTRACTION: { status: 422, retryable: false, message: '未能从文件中提取到文字' },
  POD1_PARSE_FAILED: { status: 424, retryable: false, message: 'Pod1 解析失败（本机缺 pdfjs/jszip 等运行时依赖）' },
  IDEMPOTENCY_CONFLICT: { status: 409, retryable: false, message: '同一 requestId 复用了不同输入' },
  REPORT_NOT_FOUND: { status: 404, retryable: false, message: '报告不存在' },
  ANALYSIS_TIMEOUT: { status: 504, retryable: true, message: '分析超时（默认 20s）' },
  INTERNAL_ERROR: { status: 500, retryable: true, message: '服务内部错误' }
};

export class ContractError extends Error {
  constructor(code, message, hint = '') {
    super(message || ERROR_CODES[code]?.message || code);
    this.name = 'ContractError';
    this.code = code;
    this.status = ERROR_CODES[code]?.status || 500;
    this.retryable = ERROR_CODES[code]?.retryable ?? false;
    this.hint = hint;
  }
}

export function errorBody(code, message, hint, requestId = null) {
  const spec = ERROR_CODES[code] || ERROR_CODES.INTERNAL_ERROR;
  return {
    schemaVersion: CONTRACT_VERSION,
    requestId,
    error: {
      code,
      message: message || spec.message,
      hint: hint || '',
      retryable: spec.retryable
    }
  };
}

export function sha1(text) {
  return createHash('sha1').update(String(text || ''), 'utf8').digest('hex');
}

const isString = (v) => typeof v === 'string';
const isNumber = (v) => typeof v === 'number' && Number.isFinite(v);
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

export function validateAnalyzeRequest(input = {}) {
  const { text, filename, clauses, requestId, schemaVersion, pageCount } = input;
  if (schemaVersion !== undefined && schemaVersion !== CONTRACT_VERSION) {
    throw new ContractError('UNSUPPORTED_SCHEMA', `契约版本 ${schemaVersion} 不受支持，当前为 ${CONTRACT_VERSION}`);
  }
  if (requestId !== undefined && requestId !== null && !REQUEST_ID_RE.test(String(requestId))) {
    throw new ContractError('INVALID_REQUEST', 'requestId 需为 8–64 位 [A-Za-z0-9._:-]');
  }
  if (filename !== undefined && filename !== null && (!isString(filename) || filename.length > 200)) {
    throw new ContractError('INVALID_REQUEST', 'filename 需为不超过 200 字的字符串');
  }
  // 可选：文件入口解析出的真实页数（纯文本入参时为空，按 1 页处理）
  if (pageCount !== undefined && pageCount !== null && (!isNumber(pageCount) || pageCount < 1 || pageCount > 10000)) {
    throw new ContractError('INVALID_REQUEST', 'pageCount 需为 1–10000 的数字');
  }
  if (!isString(text) || !text.trim()) {
    throw new ContractError('EMPTY_TEXT');
  }
  if (text.length > MAX_TEXT_CHARS) {
    throw new ContractError('INVALID_REQUEST', `正文超过 ${MAX_TEXT_CHARS} 字上限`);
  }
  if (clauses !== undefined && clauses !== null) {
    if (!Array.isArray(clauses)) throw new ContractError('INVALID_REQUEST', 'clauses 需为数组');
    for (const clause of clauses) {
      if (!isObject(clause) || !isString(clause.id) || !isNumber(clause.start) || !isNumber(clause.end)) {
        throw new ContractError('INVALID_REQUEST', 'clauses[i] 需包含 id/start/end');
      }
    }
  }
  return {
    text,
    filename: filename || 'pasted-text.txt',
    clauses: clauses || null,
    requestId: requestId || null,
    pageCount: isNumber(pageCount) ? Math.round(pageCount) : null,
    schemaVersion: CONTRACT_VERSION
  };
}

const FINDING_STATUS = new Set(['verified', 'needs_review', 'rejected']);
const SEVERITY = new Set(['high', 'mid', 'low']);

// 结构校验：只判断「字段在不在、类型对不对、枚举合不合法」，
// 不判断内容质量（质量由 trust 的双引用校验负责）。
export function validateResponse(payload) {
  const errors = [];
  const need = (ok, msg) => { if (!ok) errors.push(msg); };
  need(isObject(payload), 'response 必须是对象');
  if (!isObject(payload)) return errors;

  need(payload.schemaVersion === CONTRACT_VERSION, `schemaVersion 必须为 ${CONTRACT_VERSION}`);
  need(isString(payload.requestId), 'requestId 必须是字符串');
  need(isString(payload.runId) && payload.runId.length > 0, 'runId 必须是非空字符串');
  need(['mock', 'real'].includes(payload.mode), 'mode 必须是 mock 或 real');
  need(typeof payload.cached === 'boolean', 'cached 必须是布尔值');

  const timing = payload.timing;
  need(isObject(timing), 'timing 缺失');
  if (isObject(timing)) {
    need(isNumber(timing.totalMs), 'timing.totalMs 必须是数字');
    need(isNumber(timing.budgetMs), 'timing.budgetMs 必须是数字');
    need(Array.isArray(timing.stages), 'timing.stages 必须是数组');
    (timing.stages || []).forEach((stage, i) => {
      need(isObject(stage) && isString(stage.name) && isString(stage.owner) && isNumber(stage.ms), `timing.stages[${i}] 需含 name/owner/ms`);
    });
  }

  const doc = payload.document;
  need(isObject(doc), 'document 缺失');
  if (isObject(doc)) {
    need(isString(doc.filename), 'document.filename 必须是字符串');
    need(isString(doc.engine), 'document.engine 必须是字符串');
    need(isNumber(doc.chars) && doc.chars > 0, 'document.chars 必须是正数');
    need(isString(doc.text), 'document.text 必须是字符串');
    need(Array.isArray(doc.clauses), 'document.clauses 必须是数组');
  }

  need(Array.isArray(payload.findings), 'findings 必须是数组');
  (payload.findings || []).forEach((finding, i) => {
    const at = `findings[${i}]`;
    need(isObject(finding), `${at} 必须是对象`);
    if (!isObject(finding)) return;
    need(isString(finding.id) && finding.id.length > 0, `${at}.id 缺失`);
    need(isString(finding.ruleId), `${at}.ruleId 缺失`);
    need(isString(finding.name), `${at}.name 缺失`);
    need(isString(finding.category), `${at}.category 缺失`);
    need(SEVERITY.has(finding.severity), `${at}.severity 不合法`);
    need(isString(finding.clauseId), `${at}.clauseId 缺失`);
    need(isNumber(finding.start) && isNumber(finding.end), `${at}.start/end 必须是数字`);
    need(isString(finding.evidence) && finding.evidence.length > 0, `${at}.evidence 缺失`);
    need(isString(finding.plain) && finding.plain.length > 0, `${at}.plain 缺失`);
    need(isString(finding.why), `${at}.why 缺失`);
    need(isString(finding.fix), `${at}.fix 缺失`);
    need(Array.isArray(finding.citations), `${at}.citations 必须是数组`);
    need(isObject(finding.checks), `${at}.checks 缺失`);
    need(FINDING_STATUS.has(finding.status), `${at}.status 不合法`);
    (finding.citations || []).forEach((citation, j) => {
      need(isObject(citation?.entry) && isString(citation.entry.id), `${at}.citations[${j}].entry.id 缺失`);
      need(typeof citation?.ok === 'boolean', `${at}.citations[${j}].ok 必须是布尔值`);
    });
  });

  need(isObject(payload.facts), 'facts 必须是对象');
  need(isObject(payload.grade) && isString(payload.grade.level) && isString(payload.grade.label), 'grade.level/label 缺失');
  need(isNumber(payload.score), 'score 必须是数字');

  const stats = payload.stats;
  need(isObject(stats), 'stats 缺失');
  if (isObject(stats)) {
    need(isNumber(stats.total), 'stats.total 必须是数字');
    need(isNumber(stats.verified), 'stats.verified 必须是数字');
    need(isNumber(stats.needsReview), 'stats.needsReview 必须是数字');
    need(Array.isArray(stats.pendingExpertReview), 'stats.pendingExpertReview 必须是数组');
    need(stats.total === (payload.findings || []).length, 'stats.total 与 findings 长度不一致');
  }

  need(Array.isArray(payload.notices) && payload.notices.every(isString), 'notices 必须是字符串数组');
  need(isObject(payload.knowledge), 'knowledge 缺失');
  need(isString(payload.report) && payload.report.length > 0, 'report 必须是非空字符串');
  return errors;
}

export function assertResponse(payload) {
  const errors = validateResponse(payload);
  if (errors.length) {
    throw new ContractError('INTERNAL_ERROR', '响应未通过契约校验：' + errors.slice(0, 3).join('；'), errors.join(' | '));
  }
  return payload;
}
