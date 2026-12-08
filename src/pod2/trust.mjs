// Pod2 可信校验 & 隐私保护模块 v2.0（主责：肖启阳）
// 核心能力：
//   1. 双引用校验 v2 + 三态状态机（verified / needs_review / rejected）：
//      原文逐字比对、start/end 偏移回定位、法条存在性与 source/article 条号一致性校验；
//   2. PII 脱敏 v2：身份证 / 手机号 / 银行卡 / 邮箱 / 详细地址 5 类等长掩码（不破坏原文偏移），
//      提供 maskPii / maskPiiDeep / sanitizeLog / detectPii；
//   3. 审计日志 v2 + 轮转：禁存合同正文白名单、元数据脱敏、按天/按大小轮转与 30 天过期清理、跨归档读取；
//   4. 隐私与免责声明扫描：覆盖报告 / result.json / 审计日志 / 运行日志 4 类载体。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { kbEntry } from './kb.mjs';

export const TRUST_VERSION = '2.0';
export const AUDIT_VERSION = '2.0';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = path.join(ROOT, 'outputs');

const flatten = (value) => String(value || '').replace(/\s+/g, '');

const normLaw = (value) =>
  String(value || '')
    .replace(/\s+/g, '')
    .replace(/[（(]/g, '（')
    .replace(/[）)]/g, '）')
    .trim();

// ============================================================================
// 一、PII 脱敏 v2（5 类，严格等长掩码，确保 document.text 字符偏移零漂移）
// ============================================================================

// 1. 邮箱（要求顶级域名为至少 2 位字母，避免误伤 service@1.0.0 等版本号格式）
const EMAIL_RE = /(?<![A-Za-z0-9._%+-])([A-Za-z0-9._%+-]+)@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})(?![A-Za-z0-9.-])/g;

// 2. 18 位中国居民身份证号（含合理出生年月范围，避免误伤普通 18 位数字编号）
const ID_CARD_RE = /(?<![0-9A-Za-z*])([1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx])(?![0-9A-Za-z*])/g;

// 3. 银行卡号候选：16-19 位纯数字，或 4 位分组空格/短横线格式
const BANK_CARD_RE = /(?<![0-9A-Za-z*])(\d{16,19}|\d{4}(?:[ -]\d{4}){3}(?:[ -]\d{1,3})?)(?![0-9A-Za-z*])/g;
const BANK_PREFIX_RE = /^(?:62|60|4\d|5[1-5]|3[47]|35|9\d)/;
const BANK_CONTEXT_RE = /(银行卡|借记卡|信用卡|卡号|账号|账户|收款|汇款|转账|开户行)/;

// 4. 中国大陆 11 位手机号（支持纯 11 位及 3-4-4 空格/连字符分隔）
const PHONE_RE = /(?<![0-9A-Za-z*])(1[3-9]\d)([ -]?)(\d{4})([ -]?)(\d{4})(?![0-9A-Za-z*])/g;

// 5. 详细地址（强路/街/小区/大厦锚点 + 具体门牌/楼栋/单元/楼层/室号段）
//    仅脱敏门牌/楼栋/单元/室号数字与编号，保留市/区/路名及「号/栋/单元/室」单位字，严格等长。
const ADDRESS_ANCHOR = '(?:路|街|街道|大道|巷|弄|胡同|小区|花园|公寓|家园|苑|新村|社区|广场|大厦|中心|园区|村)';
const ADDRESS_SEG = '(?:[甲乙丙丁东西南北A-Za-z0-9一二三四五六七八九十百千]{1,6}(?:号院|号楼|号|栋|幢|座|单元|楼|层|室|房|户))';
const ADDRESS_RE = new RegExp(`(${ADDRESS_ANCHOR})(${ADDRESS_SEG}+)`, 'g');
const ADDRESS_UNIT_RE = /([甲乙丙丁东西南北A-Za-z0-9一二三四五六七八九十百千]{1,6})(号院|号楼|号|栋|幢|座|单元|楼|层|室|房|户)/g;

function luhnCheck(digits) {
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let n = digits.charCodeAt(i) - 48;
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

function isBankCardCandidate(match, offset, fullText) {
  const digits = match.replace(/\D/g, '');
  if (digits.length < 16 || digits.length > 19) return false;
  // 排除 18 位身份证号（会由 ID_CARD_RE 处理或已处理）
  if (digits.length === 18 && /^[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{4}$/.test(digits)) {
    return false;
  }
  // 排除 8位-8位 日期区间
  if (/^\d{8}-\d{8}$/.test(match)) return false;
  if (BANK_PREFIX_RE.test(digits)) return true;
  if (luhnCheck(digits)) return true;
  const before = fullText.slice(Math.max(0, offset - 16), offset);
  return BANK_CONTEXT_RE.test(before);
}

function maskBankCardPreserveLength(match) {
  const digitsCount = match.replace(/\D/g, '').length;
  let seen = 0;
  let out = '';
  for (const ch of match) {
    if (/\d/.test(ch)) {
      seen += 1;
      out += seen <= 4 || seen > digitsCount - 4 ? ch : '*';
    } else {
      out += ch;
    }
  }
  return out;
}

function isAddressDetail(detail) {
  // 必须含数字或明确的楼栋/单元/房间单位，避免误伤普通地名词组
  return /\d/.test(detail) || /(号院|号楼|栋|幢|座|单元|室|房|户)/.test(detail);
}

function maskAddressDetailPreserveLength(detail) {
  return detail.replace(ADDRESS_UNIT_RE, (_, num, unit) => '*'.repeat(num.length) + unit);
}

function maskEmailParts(local, domain) {
  const keep = local.length >= 3 ? 2 : local.length === 2 ? 1 : 0;
  return local.slice(0, keep) + '*'.repeat(local.length - keep) + '@' + domain;
}

/**
 * 5 类 PII 脱敏（等长掩码，不改变字符串总长度）：
 * 1) 邮箱  2) 身份证号  3) 银行卡号  4) 手机号  5) 详细门牌/楼栋/室号地址
 */
export function maskPii(text) {
  if (text === null || text === undefined) return '';
  let value = String(text);
  if (!value) return value;

  // 1) 邮箱
  value = value.replace(EMAIL_RE, (_, local, domain) => maskEmailParts(local, domain));

  // 2) 18 位身份证号（先于银行卡与手机号）
  value = value.replace(ID_CARD_RE, (m) => m.slice(0, 6) + '*'.repeat(m.length - 10) + m.slice(-4));

  // 3) 银行卡号（16-19 位，先于 11 位手机号防误截）
  value = value.replace(BANK_CARD_RE, (m, _g1, offset, full) =>
    isBankCardCandidate(m, offset, full) ? maskBankCardPreserveLength(m) : m
  );

  // 4) 11 位手机号（支持纯数字与统一分隔符）
  value = value.replace(PHONE_RE, (m, p1, s1, _p2, s2, p3) => (s1 === s2 ? p1 + s1 + '****' + s2 + p3 : m));

  // 5) 详细地址门牌/楼栋/单元/室号
  value = value.replace(ADDRESS_RE, (m, anchor, detail) =>
    isAddressDetail(detail) ? anchor + maskAddressDetailPreserveLength(detail) : m
  );

  return value;
}

const DEFAULT_SKIP_KEYS = new Set([
  'inputSha1',
  'runId',
  'requestId',
  'ruleId',
  'clauseId',
  'id',
  'schemaVersion',
  'contract',
  'service',
  'auditVersion',
  'color',
  'ts',
  'generatedAt',
  'time',
  'mode',
  'status',
  'severity',
  'via',
  'review',
  'engine',
  'charset'
]);

/** 递归脱敏对象/数组中的所有字符串值（跳过哈希/技术枚举键）。 */
export function maskPiiDeep(value, skipKeys = DEFAULT_SKIP_KEYS) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return maskPii(value);
  if (Array.isArray(value)) return value.map((item) => maskPiiDeep(item, skipKeys));
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (skipKeys && skipKeys.has(k)) {
        out[k] = v;
      } else {
        out[k] = maskPiiDeep(v, skipKeys);
      }
    }
    return out;
  }
  return value;
}

/** 运行日志脱敏：脱敏 5 类 PII，默认压缩换行避免日志注入。 */
export function sanitizeLog(message, { singleLine = true } = {}) {
  const masked = maskPii(String(message || ''));
  return singleLine ? masked.replace(/[\r\n]+/g, ' ') : masked;
}

/**
 * 扫描文本中尚未脱敏的 5 类 PII。
 * 返回的 hits 中只保留已脱敏样例（maskedSample），避免扫描报告本身二次泄露。
 */
export function detectPii(text) {
  const value = String(text || '');
  const hits = [];
  const byType = { email: 0, idCard: 0, bankCard: 0, phone: 0, address: 0 };
  if (!value) return { count: 0, byType, hits };

  const occupied = [];
  const overlaps = (start, end) => occupied.some((r) => start < r.end && end > r.start);
  const record = (type, match, index, maskedSample) => {
    const end = index + match.length;
    if (overlaps(index, end)) return;
    occupied.push({ start: index, end });
    byType[type] += 1;
    hits.push({ type, index, length: match.length, maskedSample });
  };

  for (const m of value.matchAll(EMAIL_RE)) {
    record('email', m[0], m.index, maskEmailParts(m[1], m[2]));
  }
  for (const m of value.matchAll(ID_CARD_RE)) {
    record('idCard', m[0], m.index, m[0].slice(0, 6) + '*'.repeat(m[0].length - 10) + m[0].slice(-4));
  }
  for (const m of value.matchAll(BANK_CARD_RE)) {
    if (isBankCardCandidate(m[0], m.index, value)) {
      record('bankCard', m[0], m.index, maskBankCardPreserveLength(m[0]));
    }
  }
  for (const m of value.matchAll(PHONE_RE)) {
    if (m[2] === m[4]) {
      record('phone', m[0], m.index, m[1] + m[2] + '****' + m[4] + m[5]);
    }
  }
  for (const m of value.matchAll(ADDRESS_RE)) {
    if (isAddressDetail(m[2])) {
      record('address', m[0], m.index, m[1] + maskAddressDetailPreserveLength(m[2]));
    }
  }

  return { count: hits.length, byType, hits };
}

// ============================================================================
// 二、双引用校验 v2 + 三态状态机（verified / needs_review / rejected）
// ============================================================================

function buildFlatIndex(text) {
  const src = String(text || '');
  const map = [];
  let flat = '';
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (/\s/.test(ch)) continue;
    flat += ch;
    map.push(i);
  }
  return { src, flat, map };
}

function locateInFlatIndex(index, needle, clause = null) {
  if (!needle || !index.flat) return null;
  const search = (fromFlat, toFlat) => {
    const sub = index.flat.slice(fromFlat, toFlat);
    const rel = sub.indexOf(needle);
    if (rel < 0) return null;
    const flatStart = fromFlat + rel;
    const flatEnd = flatStart + needle.length - 1;
    const start = index.map[flatStart];
    const end = Math.min(index.map[Math.min(flatEnd, index.map.length - 1)] + 1, index.src.length);
    return { start, end };
  };

  // 优先在所属条款范围内回定位，减少跨条款重复短句错位
  if (clause && Number.isFinite(clause.start) && Number.isFinite(clause.end) && clause.end > clause.start) {
    let fromFlat = index.map.findIndex((pos) => pos >= clause.start);
    if (fromFlat >= 0) {
      let toFlat = index.map.length;
      for (let i = fromFlat; i < index.map.length; i += 1) {
        if (index.map[i] >= clause.end) {
          toFlat = i;
          break;
        }
      }
      const hitInClause = search(fromFlat, toFlat);
      if (hitInClause) return { ...hitInClause, inClause: true };
    }
  }

  const hitFull = search(0, index.flat.length);
  return hitFull ? { ...hitFull, inClause: false } : null;
}

/** 在合同原文中按去空白逐字定位引文，返回 { start, end, inClause } 或 null。 */
export function locateQuote(text, quote, clause = null) {
  const needle = flatten(quote).replace(/…$/, '');
  if (!needle) return null;
  const index = buildFlatIndex(text);
  return locateInFlatIndex(index, needle, clause);
}

function verifyCitation(citation) {
  const entry = citation && citation.entry && typeof citation.entry === 'object' ? citation.entry : null;
  if (!entry || !entry.id) {
    return { ...citation, ok: false, issue: 'missing_id' };
  }
  const live = kbEntry(entry.id);
  if (!live || live.id !== entry.id) {
    return { ...citation, ok: false, issue: 'unknown_kb_id' };
  }
  const sourceOk = !!entry.source && normLaw(entry.source) === normLaw(live.source);
  if (!sourceOk) {
    return { ...citation, ok: false, issue: 'source_mismatch', expectedSource: live.source };
  }
  const articleOk = !!entry.article && normLaw(entry.article) === normLaw(live.article);
  if (!articleOk) {
    return { ...citation, ok: false, issue: 'article_mismatch', expectedArticle: live.article };
  }
  const textOk = String(live.text || '').trim().length > 0;
  if (!textOk) {
    return { ...citation, ok: false, issue: 'empty_kb_text' };
  }
  return { ...citation, ok: true };
}

/**
 * 双引用校验 v2 + 三态状态机：
 *   - verified     : 原文逐字命中 + 偏移有效/已回定位 + >=1 条法条存在且条号/来源一致 + 解释/建议非空
 *   - needs_review : 部分通过或可由人工补核（如缺法条、部分法条不通过、引文未精确匹配但法条有效、LLM 伪造缺失条款、缺解读字段）
 *   - rejected     : 明确编造/不可信（无原文引文；或原文未命中且无有效法条；或所有引用法条均不存在/条号与来源被篡改）
 */
export function verify({ findings, text, facts, clauses, kbSize }) {
  const srcText = String(text || '');
  const index = buildFlatIndex(srcText);
  const clauseById = new Map((Array.isArray(clauses) ? clauses : []).map((c) => [c.id, c]));

  const checked = (Array.isArray(findings) ? findings : []).map((finding) => {
    const rawEvidence = String(finding?.evidence || '').trim();
    const evidenceFlat = flatten(rawEvidence).replace(/…$/, '');
    const absence = rawEvidence.startsWith('（全文未见');
    const isLlmAbsence = absence && finding?.source === 'llm';
    const clause = clauseById.get(finding?.clauseId) || null;

    let start = Number.isFinite(finding?.start) ? finding.start : -1;
    let end = Number.isFinite(finding?.end) ? finding.end : -1;
    let quoteOk = false;
    let offsetOk = false;
    let relocated = false;

    if (absence) {
      quoteOk = !isLlmAbsence && index.flat.length > 0;
      const validExisting = start >= 0 && end <= srcText.length && end >= start && !(start === 0 && end === 0 && srcText.length > 0);
      if (validExisting) {
        offsetOk = true;
      } else if (clause && clause.start >= 0 && clause.end <= srcText.length && clause.end >= clause.start) {
        start = clause.start;
        end = clause.end;
        offsetOk = true;
        relocated = true;
      } else if (srcText.length > 0) {
        start = 0;
        end = Math.min(srcText.length, 1);
        offsetOk = true;
        relocated = true;
      }
    } else if (evidenceFlat.length > 0 && index.flat.includes(evidenceFlat)) {
      quoteOk = true;
      const validRange = start >= 0 && end <= srcText.length && end > start;
      const sliceFlat = validRange ? flatten(srcText.slice(start, end)) : '';
      const sliceMatches =
        validRange &&
        sliceFlat.length > 0 &&
        (sliceFlat.includes(evidenceFlat) ||
          (evidenceFlat.includes(sliceFlat) && sliceFlat.length >= Math.min(evidenceFlat.length, 6)));
      if (sliceMatches) {
        offsetOk = true;
      } else {
        const hit = locateInFlatIndex(index, evidenceFlat, clause);
        if (hit) {
          start = hit.start;
          end = hit.end;
          offsetOk = true;
          relocated = true;
        }
      }
    } else {
      quoteOk = false;
      offsetOk = false;
      // 保障契约字段 start/end 始终为合法数字
      if (!Number.isFinite(start) || start < 0) start = 0;
      if (!Number.isFinite(end) || end < start) end = start;
    }

    const rawCitations = Array.isArray(finding?.citations) ? finding.citations : [];
    const citations = rawCitations.map(verifyCitation);
    const validCitations = citations.filter((c) => c.ok);
    const invalidCitations = citations.filter((c) => !c.ok);
    const allCitationsResolve = citations.length > 0 && invalidCitations.length === 0;

    // 权威待专家复核集合：既看知识库实时状态 live.review，也看入参标注，防止入参篡改绕过
    const pendingSet = new Set();
    for (const c of citations) {
      const id = c?.entry?.id;
      if (!id) continue;
      const live = kbEntry(id);
      if ((live && live.review === 'pending') || c?.entry?.review === 'pending') {
        pendingSet.add(id);
      }
    }
    const pending = Array.from(pendingSet);

    const contentOk = String(finding?.plain || '').trim().length > 0 && String(finding?.fix || '').trim().length > 0;

    const reasons = [];
    if (!rawEvidence) reasons.push('empty_evidence');
    else if (isLlmAbsence) reasons.push('llm_absence_disallowed');
    else if (!quoteOk) reasons.push('quote_not_found');
    if (quoteOk && !offsetOk) reasons.push('offset_out_of_range');
    if (citations.length === 0) reasons.push('no_citations');
    for (const bad of invalidCitations) {
      const tag = 'citation_' + (bad.issue || 'invalid');
      if (!reasons.includes(tag)) reasons.push(tag);
    }
    if (!contentOk) reasons.push('incomplete_explanation');

    // 三态状态机判定
    const allCitationsFabricated =
      citations.length > 0 &&
      validCitations.length === 0 &&
      invalidCitations.some((c) => ['unknown_kb_id', 'article_mismatch', 'source_mismatch', 'missing_id'].includes(c.issue));

    let status;
    if (!rawEvidence || (!quoteOk && validCitations.length === 0) || allCitationsFabricated) {
      status = 'rejected';
    } else if (quoteOk && offsetOk && citations.length > 0 && allCitationsResolve && contentOk && !isLlmAbsence) {
      status = 'verified';
    } else {
      status = 'needs_review';
    }

    return {
      ...finding,
      start,
      end,
      citations,
      checks: {
        quoteOk,
        offsetOk,
        relocated,
        kind: absence ? 'absence' : 'quote',
        citationCount: citations.length,
        validCitationCount: validCitations.length,
        allCitationsResolve,
        allCitationsConsistent: allCitationsResolve,
        pendingExpertReview: pending,
        contentOk,
        reasons
      },
      status
    };
  });

  const stats = {
    total: checked.length,
    verified: checked.filter((f) => f.status === 'verified').length,
    needsReview: checked.filter((f) => f.status === 'needs_review').length,
    rejected: checked.filter((f) => f.status === 'rejected').length,
    relocated: checked.filter((f) => f.checks.relocated).length,
    pendingExpertReview: Array.from(new Set(checked.flatMap((f) => f.checks.pendingExpertReview)))
  };
  return { findings: checked, stats };
}

// ============================================================================
// 三、审计日志 v2 + 按天/按大小轮转 + 30 天清理 + 跨归档读取
// ============================================================================

const FORBIDDEN_AUDIT_KEYS = new Set([
  'text',
  'rawText',
  'report',
  'markdown',
  'evidence',
  'document',
  'clausesText',
  'body',
  'plain',
  'why',
  'fix'
]);

const AUDIT_ARCHIVE_RE = /^audit-\d{8}(?:-\d{6})?(?:-\d{3})?\.jsonl$/;

function formatDateTag(date) {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}${m}${d}`;
}

function formatStamp(date) {
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mm = String(date.getUTCMinutes()).padStart(2, '0');
  const ss = String(date.getUTCSeconds()).padStart(2, '0');
  return `${formatDateTag(date)}-${hh}${mm}${ss}`;
}

function auditConfig(options = {}) {
  const dir = options.dir || OUT;
  const maxBytesEnv = Number(process.env.AUDIT_MAX_BYTES);
  const retentionEnv = Number(process.env.AUDIT_RETENTION_DAYS);
  const maxBytes =
    Number.isFinite(options.maxBytes) && options.maxBytes > 0
      ? options.maxBytes
      : Number.isFinite(maxBytesEnv) && maxBytesEnv > 0
        ? maxBytesEnv
        : 5 * 1024 * 1024;
  const retentionDays =
    Number.isFinite(options.retentionDays) && options.retentionDays >= 0
      ? options.retentionDays
      : Number.isFinite(retentionEnv) && retentionEnv >= 0
        ? retentionEnv
        : 30;
  const now = options.now instanceof Date ? options.now : new Date();
  return { dir, maxBytes, retentionDays, now };
}

function sanitizeAuditRecord(record, now) {
  const cleaned = {};
  for (const [key, value] of Object.entries(record || {})) {
    if (FORBIDDEN_AUDIT_KEYS.has(key)) continue;
    cleaned[key] = value;
  }
  const masked = maskPiiDeep(cleaned);
  return {
    ts: now.toISOString(),
    auditVersion: AUDIT_VERSION,
    ...masked,
    piiMasked: true
  };
}

/**
 * 审计日志轮转：按大小（maxBytes）或跨天归档 audit.jsonl，并清理超期（retentionDays）归档。
 */
export function rotateAudit(options = {}) {
  const { dir, maxBytes, retentionDays, now } = auditConfig(options);
  fs.mkdirSync(dir, { recursive: true });
  const activeFile = path.join(dir, 'audit.jsonl');
  let rotated = false;
  let archiveFile = null;

  if (fs.existsSync(activeFile)) {
    const stat = fs.statSync(activeFile);
    const sameDay = formatDateTag(stat.mtime) === formatDateTag(now);
    const overSize = stat.size >= maxBytes;
    const crossDay = !sameDay && stat.size > 0;
    if (overSize || crossDay) {
      let candidate;
      if (crossDay) {
        candidate = path.join(dir, `audit-${formatDateTag(stat.mtime)}.jsonl`);
        let seq = 1;
        while (fs.existsSync(candidate)) {
          candidate = path.join(dir, `audit-${formatDateTag(stat.mtime)}-${String(seq).padStart(3, '0')}.jsonl`);
          seq += 1;
        }
      } else {
        const stamp = formatStamp(now);
        let seq = 1;
        do {
          candidate = path.join(dir, `audit-${stamp}-${String(seq).padStart(3, '0')}.jsonl`);
          seq += 1;
        } while (fs.existsSync(candidate));
      }
      fs.renameSync(activeFile, candidate);
      rotated = true;
      archiveFile = candidate;
    }
  }

  const pruned = [];
  if (retentionDays > 0) {
    const cutoffMs = now.getTime() - retentionDays * 24 * 60 * 60 * 1000;
    for (const name of fs.readdirSync(dir)) {
      if (!AUDIT_ARCHIVE_RE.test(name)) continue;
      const full = path.join(dir, name);
      const stat = fs.statSync(full);
      if (stat.mtimeMs < cutoffMs) {
        fs.unlinkSync(full);
        pruned.push(full);
      }
    }
  }

  return { rotated, archiveFile, pruned };
}

export function audit(record, options = {}) {
  const cfg = auditConfig(options);
  fs.mkdirSync(cfg.dir, { recursive: true });
  rotateAudit(cfg);
  const file = path.join(cfg.dir, 'audit.jsonl');
  const entry = sanitizeAuditRecord(record, cfg.now);
  fs.appendFileSync(file, JSON.stringify(entry) + '\n', 'utf8');
  return file;
}

function parseJsonlLines(file) {
  if (!fs.existsSync(file)) return [];
  const raw = fs.readFileSync(file, 'utf8').trim();
  if (!raw) return [];
  return raw.split('\n').map((line) => {
    try {
      return JSON.parse(line);
    } catch {
      return { raw: line };
    }
  });
}

/** 读取最近 limit 条审计记录（倒序；活跃文件不足时自动跨归档补齐）。 */
export function readAudit(limit = 20, options = {}) {
  const dir = options.dir || OUT;
  if (!fs.existsSync(dir)) return [];
  const cap = Math.max(1, Number(limit) || 20);
  const files = [];
  const active = path.join(dir, 'audit.jsonl');
  if (fs.existsSync(active)) files.push(active);

  const archives = fs
    .readdirSync(dir)
    .filter((name) => AUDIT_ARCHIVE_RE.test(name))
    .map((name) => {
      const full = path.join(dir, name);
      return { full, name, mtimeMs: fs.statSync(full).mtimeMs };
    })
    .sort((a, b) => b.name.localeCompare(a.name) || b.mtimeMs - a.mtimeMs)
    .map((x) => x.full);
  files.push(...archives);

  const out = [];
  for (const file of files) {
    if (out.length >= cap) break;
    const rows = parseJsonlLines(file).reverse();
    for (const row of rows) {
      out.push(row);
      if (out.length >= cap) break;
    }
  }
  return out;
}

export function saveArtifact(name, content, options = {}) {
  const dir = options.dir || OUT;
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  const finalContent = options.mask === false ? String(content || '') : maskPii(content);
  fs.writeFileSync(file, finalContent, 'utf8');
  return file;
}

// ============================================================================
// 四、隐私与免责声明扫描（覆盖报告 / result.json / 审计日志 / 运行日志）
// ============================================================================

const DISCLAIMER_RE = /(不构成法律意见|不构成法律结论|咨询执业律师|仅供参考)/;

export function checkDisclaimer(reportText, meta = {}) {
  const text = String(reportText || '');
  const issues = [];
  const hasDisclaimer = DISCLAIMER_RE.test(text);
  if (!hasDisclaimer) issues.push('missing_disclaimer');

  let pendingDisclosed = true;
  if (Array.isArray(meta.pendingExpertReview) && meta.pendingExpertReview.length > 0) {
    pendingDisclosed = /(法学专家复核|待复核|pending)/.test(text);
    if (!pendingDisclosed) issues.push('missing_pending_disclosure');
  }

  let reviewDisclosed = true;
  if (Number(meta.needsReview || 0) > 0) {
    reviewDisclosed = /(待人工复核|未通过自动校验)/.test(text);
    if (!reviewDisclosed) issues.push('missing_needs_review_disclosure');
  }

  let rejectedDisclosed = true;
  if (Number(meta.rejected || 0) > 0) {
    rejectedDisclosed = /(已拦截|可信校验未通过|不可信|不作为结论)/.test(text);
    if (!rejectedDisclosed) issues.push('missing_rejected_disclosure');
  }

  return {
    ok: issues.length === 0,
    hasDisclaimer,
    pendingDisclosed,
    reviewDisclosed,
    rejectedDisclosed,
    issues
  };
}

/**
 * 扫描输出目录（及可选日志文件）中的 4 类载体：
 *   reports   : *.report.md / 示例报告*.md
 *   artifacts : *.result.json
 *   audits    : audit.jsonl / audit-*.jsonl
 *   logs      : *.log 及 extraLogFiles
 */
export function scanPrivacy({ dir = OUT, extraLogFiles = [] } = {}) {
  const details = [];
  const byCategory = {
    reports: { files: 0, piiHits: 0, disclaimerFailures: 0 },
    artifacts: { files: 0, piiHits: 0, disclaimerFailures: 0 },
    audits: { files: 0, piiHits: 0, forbiddenKeys: 0 },
    logs: { files: 0, piiHits: 0 }
  };

  const entries = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  const scanFile = (category, filePath) => {
    const content = fs.readFileSync(filePath, 'utf8');
    const pii = detectPii(content);
    const item = {
      category,
      file: path.basename(filePath),
      path: filePath,
      bytes: Buffer.byteLength(content, 'utf8'),
      piiCount: pii.count,
      piiByType: pii.byType,
      piiHits: pii.hits.slice(0, 10)
    };
    byCategory[category].files += 1;
    byCategory[category].piiHits += pii.count;

    if (category === 'reports') {
      const disc = checkDisclaimer(content);
      item.disclaimer = disc;
      if (!disc.ok) byCategory.reports.disclaimerFailures += 1;
    } else if (category === 'artifacts') {
      try {
        const parsed = JSON.parse(content);
        const disc = checkDisclaimer(parsed.report || '', parsed.stats || {});
        item.disclaimer = disc;
        if (!disc.ok) byCategory.artifacts.disclaimerFailures += 1;
      } catch {
        item.disclaimer = { ok: false, issues: ['invalid_json'] };
        byCategory.artifacts.disclaimerFailures += 1;
      }
    } else if (category === 'audits') {
      const forbiddenHits = [];
      const lines = content.trim() ? content.trim().split('\n') : [];
      lines.forEach((line, idx) => {
        try {
          const obj = JSON.parse(line);
          for (const key of Object.keys(obj)) {
            if (FORBIDDEN_AUDIT_KEYS.has(key)) forbiddenHits.push({ line: idx + 1, key });
          }
        } catch {
          /* ignore malformed line */
        }
      });
      item.forbiddenKeys = forbiddenHits;
      byCategory.audits.forbiddenKeys += forbiddenHits.length;
    }

    details.push(item);
  };

  for (const name of entries.sort()) {
    const full = path.join(dir, name);
    if (!fs.statSync(full).isFile()) continue;
    if (name.endsWith('.report.md') || name.startsWith('示例报告')) {
      scanFile('reports', full);
    } else if (name.endsWith('.result.json')) {
      scanFile('artifacts', full);
    } else if (name === 'audit.jsonl' || AUDIT_ARCHIVE_RE.test(name)) {
      scanFile('audits', full);
    } else if (name.endsWith('.log')) {
      scanFile('logs', full);
    }
  }

  for (const logPath of extraLogFiles) {
    if (logPath && fs.existsSync(logPath) && fs.statSync(logPath).isFile()) {
      scanFile('logs', logPath);
    }
  }

  const totalPiiHits =
    byCategory.reports.piiHits +
    byCategory.artifacts.piiHits +
    byCategory.audits.piiHits +
    byCategory.logs.piiHits;
  const totalDisclaimerFailures =
    byCategory.reports.disclaimerFailures + byCategory.artifacts.disclaimerFailures;
  const totalForbiddenKeys = byCategory.audits.forbiddenKeys;

  const verdict = totalPiiHits === 0 && totalDisclaimerFailures === 0 && totalForbiddenKeys === 0 ? 'PASS' : 'FAIL';

  return {
    generatedAt: new Date().toISOString(),
    trustVersion: TRUST_VERSION,
    verdict,
    summary: {
      filesScanned: details.length,
      piiHits: totalPiiHits,
      disclaimerFailures: totalDisclaimerFailures,
      forbiddenAuditKeys: totalForbiddenKeys,
      byCategory
    },
    details
  };
}
