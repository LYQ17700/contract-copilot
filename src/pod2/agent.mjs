import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cnNumber } from '../pod1/preprocess.mjs';
import { kbEntry, retrieve } from './kb.mjs';

const DATA = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../data');

export const SEVERITY_SCORE = { high: 3.5, mid: 2, low: 1 };

// 判断「这是不是一份住房租赁合同」。
// 早期版本只要命中「租金」就算——结果中介收费说明、物业通知都被当成合同去审。
// 现在：出现强特征（出租方/承租方/租赁合同…）直接判定；否则至少命中 2 个弱特征才算。
const LEASE_STRONG = /(租赁合同|房屋租赁|出租方|承租方|承租人|房东)/;
const LEASE_MARKERS = [/租赁/, /出租/, /承租/, /押金/, /房屋/, /租金/];

export function looksLikeLease(text) {
  const value = String(text || '');
  if (LEASE_STRONG.test(value)) return true;
  let hits = 0;
  for (const re of LEASE_MARKERS) {
    if (re.test(value)) hits += 1;
    if (hits >= 2) return true;
  }
  return false;
}

export function loadRules() {
  return JSON.parse(fs.readFileSync(path.join(DATA, 'risk_rules.json'), 'utf8'));
}

function pick(flow, patterns, cast = (s) => cnNumber(s)) {
  for (const re of patterns) {
    const match = flow.match(re);
    if (!match) continue;
    const value = cast(match[1]);
    if (value === null || value === undefined || Number.isNaN(value)) continue;
    return { value, raw: match[0].trim(), index: match.index, length: match[0].length };
  }
  return null;
}

const money = (s) => Number(String(s).replace(/[,.]/g, (c) => (c === ',' && String(s).length > 6 ? '' : c)));

export function extractFacts(flow) {
  const monthlyRent = pick(flow, [/月租金[^0-9]{0,10}([0-9][0-9,.]*)\s*元/, /租金每月[^0-9]{0,8}([0-9][0-9,.]*)\s*元/, /每月[仅]?([0-9]{3,6})\s*元/], money);
  const depositAmount = pick(flow, [/押金(?:(?!月租金|租金)[^0-9]){0,12}([0-9][0-9,.]*)\s*元/, /保证金[^0-9]{0,12}([0-9][0-9,.]*)\s*元/], money);
  const prepay = pick(flow, [/押\s*([0-9一二三四五六七八九十两]+)\s*付\s*([0-9一二三四五六七八九十两半]+)/]);
  let depositMonths = prepay ? cnNumber(prepay.raw.match(/押\s*([0-9一二三四五六七八九十两]+)/)[1]) : null;
  let prepaidMonths = prepay ? (/[半]$/.test(prepay.raw) ? 6 : cnNumber(prepay.raw.match(/付\s*([0-9一二三四五六七八九十两半]+)/)[1])) : null;
  // 「押金为两个月租金」这类表述：不走「押X付Y」，要单独认
  const depositMonthWord = pick(flow, [/押金[^。]{0,20}?(?:为|是|金额为|相当于)?\s*([0-9一二三四五六七八九十两]+)\s*个月(?:的)?租金/], cnNumber);
  if (depositMonths === null && depositMonthWord) depositMonths = depositMonthWord.value;
  // 一次性支付全年/半年租金：这里的「全年」不能用 cnNumber 解析，之前是死分支
  const longPayCast = (s) => {
    if (s === '全年' || s === '一年' || s === '十二个月') return 12;
    if (s === '半年' || s === '六个月') return 6;
    return cnNumber(s);
  };
  const prepaidLong = pick(flow, [/一次性支付\s*(全年|一年|半年|十二个月|六个月|[0-9一二三四五六七八九十]+)\s*(?:个)?月?(?:的)?租金/], longPayCast);
  if (prepaidMonths === null && prepaidLong) prepaidMonths = prepaidLong.value;
  const prepaidSource = prepay || prepaidLong || null;
  const prepaidFact = prepaidMonths !== null && prepaidSource ? { value: prepaidMonths, raw: prepaidSource.raw, index: prepaidSource.index, length: prepaidSource.length } : null;
  // 押金月数可能来自「押X付Y」「押金为N个月租金」「押金金额」三种写法，取到哪个用哪个做定位
  const depositMonthsSource = prepay || depositMonthWord || depositAmount || null;
  const depositMonthsFact = depositMonths !== null && depositMonthsSource ? { value: depositMonths, raw: depositMonthsSource.raw, index: depositMonthsSource.index, length: depositMonthsSource.length } : null;
  const leaseYears = pick(flow, [/租赁期(?:限)?[共计]*\s*([0-9]+|[一二三四五六七八九十两]+)\s*年/, /租期[共计]*\s*([0-9]+|[一二三四五六七八九十两]+)\s*年/]);
  const penaltyDaily = (() => {
    const pct = pick(flow, [/每逾期一日[^0-9%]{0,20}百分之\s*([0-9.]+)/, /每逾期一日[^0-9%]{0,24}?([0-9.]+)\s*%/], (v) => Number(v) / 100);
    if (pct) return pct;
    return pick(flow, [/每逾期一日[^0-9%]{0,24}万分之\s*([0-9一二三四五六七八九十]+)/], (v) => (cnNumber(v) || 0) / 10000);
  })();
  const landlordDaily = pick(flow, [/甲方[^。；]{0,16}(?:每日|按日|每逾期一日)[^0-9]{0,12}([0-9.]+)\s*元/], money);
  const elecPrice = pick(flow, [/电费[^0-9]{0,14}([0-9.]+)\s*元\s*[./]\s*(?:度|千瓦时|kWh)/, /电[^0-9]{0,8}([0-9.]+)\s*元\s*[./]\s*度/], money);
  const depositValue = depositMonths !== null && monthlyRent ? monthlyRent.value * depositMonths : depositAmount ? depositAmount.value : null;

  // —— 以下为「规则 27→35」新增的 6 类量化事实 ——
  // 1) 租金年涨幅：约定每年按固定比例上调
  const rentIncrease = pick(flow, [
    /(?:年|每年)[^0-9%]{0,10}(?:涨幅|递增|上涨|上调|增长)[^0-9%]{0,10}([0-9.]+)\s*%/,
    /每年[^。0-9%]{0,14}([0-9.]+)\s*%/
  ], Number);
  // 2) 押金退还期限："押金……30日内退还"
  const depositRefund = pick(flow, [
    /押金[^。]{0,40}?([0-9]+)\s*(?:个工作日|工作日|日|天)内[^。]{0,16}(?:退还|返还)/,
    /(?:退还|返还)[^。]{0,10}押金[^。]{0,24}?([0-9]+)\s*(?:个工作日|日|天)内/
  ], Number);
  // 3) 提前解约的通知期：两种常见语序都要认
  const noticeA = pick(flow, [/(?:应)?提前\s*([0-9]+)\s*(?:日|天)[^。]{0,16}通知[^。]{0,16}(?:解除|退租)/], Number);
  const noticeB = pick(flow, [/(?:解除|退租)[^。]{0,24}?提前\s*([0-9]+)\s*(?:日|天)/], Number);
  const noticeDays = Math.max(noticeA ? noticeA.value : 0, noticeB ? noticeB.value : 0);
  // 4) 解约违约金按月租金倍数
  const penaltyMonths = pick(flow, [
    /(?:支付|赔偿|承担)[^。]{0,16}?([0-9一二三四五六七八九十两]+)\s*个月(?:的)?租金[^。]{0,12}违约金/,
    /违约金[^。]{0,16}?([0-9一二三四五六七八九十两]+)\s*个月租金/
  ], cnNumber);
  // 5) 要求提前支付下期租金的天数
  const payAhead = pick(flow, [
    /(?:应)?提前\s*([0-9]+)\s*(?:日|天)[^。]{0,16}(?:支付|交纳|预付)[^。]{0,10}(?:下期|下一期|下月|下个季度)?租金/
  ], Number);
  // 6) 出租人维修响应期限
  const repairDays = pick(flow, [
    /(?:接到|收到)[^。]{0,12}(?:通知|报修)[^。]{0,10}?([0-9]+)\s*(?:个工作日|工作日|日|天)内[^。]{0,12}(?:维修|修复|修缮)/,
    /([0-9]+)\s*(?:个工作日|工作日|日|天)内[^。]{0,12}(?:维修|修复|修缮)/
  ], Number);

  // —— 8 类事实里原先缺失的两类：维修责任归属、转租权限 ——
  // 维修责任：先判「全部转嫁租客」，再判「房东负责」，最后「各自承担」
  const repairLiability = (() => {
    if (/(维修|修缮|维护|更新)[^。；]{0,60}(均由|全部由|一律由|都由)[^。；]{0,10}(乙方|承租人)/.test(flow)) return 'tenant';
    if (/(主体结构|屋面|防水|上下水|管道|电路|燃气)[^。；]{0,60}(乙方|承租人)(承担|负责|自费维修)/.test(flow)) return 'tenant';
    if (/甲方[^。；]{0,12}(不承担|不负|免除)[^。；]{0,12}(维修|修缮)/.test(flow)) return 'tenant';
    if (/(各自|双方)[^。；]{0,6}(承担|负责)[^。；]{0,10}(维修|修缮)/.test(flow)) return 'shared';
    if (/甲方[^。；]{0,12}(负责|承担|履行)[^。；]{0,16}(维修|修缮|维护)/.test(flow)) return 'landlord';
    if (/(维修|修缮|维护)[^。；]{0,16}(由)?甲方[^。；]{0,6}(负责|承担)/.test(flow)) return 'landlord';
    return null;
  })();

  // 转租权限：禁止 > 需同意 > 允许
  const subleasePolicy = (() => {
    if (/(不得|禁止|严禁)[^。；]{0,12}(转租|转借|分租)/.test(flow)) return 'forbidden';
    if (/(转租|转借|分租)[^。；]{0,24}(须|需|应)[^。；]{0,12}(甲方)?[^。；]{0,6}(同意|书面同意)/.test(flow)) return 'consent';
    if (/(经|取得)[^。；]{0,10}甲方[^。；]{0,6}(书面)?同意[^。；]{0,10}(可以|方可|得)[^。；]{0,6}(转租|转借)/.test(flow)) return 'consent';
    if (/(可以|允许|同意)[^。；]{0,10}(转租|转借)/.test(flow)) return 'allowed';
    return null;
  })();

  return {
    monthlyRent: monthlyRent ? monthlyRent.value : null,
    deposit: depositValue,
    depositMonths,
    prepaidMonths,
    leaseYears: leaseYears ? leaseYears.value : null,
    penaltyDailyRate: penaltyDaily ? penaltyDaily.value : null,
    penaltyDailyAmount: penaltyDaily && monthlyRent ? Number((penaltyDaily.value * monthlyRent.value).toFixed(2)) : null,
    landlordDailyAmount: landlordDaily ? landlordDaily.value : null,
    elecPrice: elecPrice ? elecPrice.value : null,
    elecMarkupRatio: elecPrice ? Number((elecPrice.value / 0.65).toFixed(2)) : null,
    rentIncreasePct: rentIncrease ? rentIncrease.value : null,
    depositRefundDays: depositRefund ? depositRefund.value : null,
    recessionNoticeDays: noticeDays || null,
    penaltyMonths: penaltyMonths ? penaltyMonths.value : null,
    payAheadDays: payAhead ? payAhead.value : null,
    repairResponseDays: repairDays ? repairDays.value : null,
    repairLiability,
    subleasePolicy,
    _raw: { monthlyRent, depositAmount, prepay, prepaidFact, depositMonthsFact, leaseYears, penaltyDaily, landlordDaily, elecPrice, rentIncrease, depositRefund, noticeA, noticeB, penaltyMonths, payAhead, repairDays }
  };
}

function clauseAt(clauses, textOffset) {
  return clauses.find((c) => textOffset >= c.start && textOffset < c.end) || clauses[0];
}

function span(flow, map, clauses, fact) {
  if (!fact || fact.index === undefined) return null;
  const start = map[fact.index];
  const end = map[Math.min(fact.index + fact.length, map.length - 1)];
  return { clause: clauseAt(clauses, start), start, end, evidence: clip(fact.raw) };
}

function clip(text) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  return clean.length > 200 ? clean.slice(0, 200) + '…' : clean;
}

export function evidenceFor(clause, snippet) {
  return clip(snippet || clause?.body);
}

export function locate(text, flow, map, clause, snippet) {
  const needle = clip(snippet);
  const at = needle ? flow.indexOf(needle) : -1;
  if (at >= 0) return { start: map[at], end: map[Math.min(at + needle.length, map.length - 1)] };
  const direct = needle ? text.indexOf(needle) : -1;
  if (direct >= 0) return { start: direct, end: direct + needle.length };
  return { start: clause?.start ?? 0, end: clause?.end ?? 0 };
}

function evaluateCheck(kind, params, facts) {
  switch (kind) {
    case 'deposit_months':
      return facts.depositMonths !== null && facts.depositMonths > params.maxMonths ? { fact: facts._raw.depositMonthsFact, display: { deposit_months: facts.depositMonths, deposit_amount: facts.deposit } } : null;
    case 'prepaid_rent_months':
      return facts.prepaidMonths !== null && facts.prepaidMonths > params.maxMonths ? { fact: facts._raw.prepaidFact, display: { prepaid_months: facts.prepaidMonths, prepaid_amount: facts.monthlyRent ? facts.monthlyRent * facts.prepaidMonths : null } } : null;
    case 'lease_years':
      return facts.leaseYears !== null && facts.leaseYears > params.maxYears ? { fact: facts._raw.leaseYears, display: { lease_years: facts.leaseYears } } : null;
    case 'penalty_daily_rate':
      return facts.penaltyDailyRate !== null && facts.penaltyDailyRate > params.maxRate ? { fact: facts._raw.penaltyDaily, display: { penalty_daily_pct: (facts.penaltyDailyRate * 100).toFixed(1), penalty_annual_pct: Math.round(facts.penaltyDailyRate * 365 * 100) + '%' } } : null;
    case 'electricity_markup':
      return facts.elecPrice !== null && facts.elecMarkupRatio > params.maxRatio ? { fact: facts._raw.elecPrice, display: { elec_price: facts.elecPrice, elec_markup_pct: Math.round((facts.elecMarkupRatio - 1) * 100) + '%' } } : null;
    case 'penalty_asymmetry': {
      if (!facts.landlordDailyAmount || !facts.penaltyDailyAmount) return null;
      const ratio = facts.penaltyDailyAmount / facts.landlordDailyAmount;
      return ratio >= 4 ? { fact: facts._raw.landlordDaily, display: { ratio: Math.round(ratio) } } : null;
    }
    // —— 规则 27→35 新增的 6 类量化校验 ——
    case 'rent_increase_pct':
      return facts.rentIncreasePct !== null && facts.rentIncreasePct > params.maxPct
        ? { fact: facts._raw.rentIncrease, display: { rent_increase_pct: facts.rentIncreasePct, max_pct: params.maxPct } }
        : null;
    case 'deposit_refund_days':
      return facts.depositRefundDays !== null && facts.depositRefundDays > params.maxDays
        ? { fact: facts._raw.depositRefund, display: { refund_days: facts.depositRefundDays, max_days: params.maxDays } }
        : null;
    case 'recession_notice_days': {
      if (facts.recessionNoticeDays === null || facts.recessionNoticeDays <= params.maxDays) return null;
      const a = facts._raw.noticeA;
      const b = facts._raw.noticeB;
      const fact = a && b ? (a.value >= b.value ? a : b) : a || b;
      return { fact, display: { notice_days: facts.recessionNoticeDays, max_days: params.maxDays } };
    }
    case 'penalty_months':
      return facts.penaltyMonths !== null && facts.penaltyMonths > params.maxMonths
        ? { fact: facts._raw.penaltyMonths, display: { penalty_months: facts.penaltyMonths, max_months: params.maxMonths } }
        : null;
    case 'pay_ahead_days':
      return facts.payAheadDays !== null && facts.payAheadDays > params.maxDays
        ? { fact: facts._raw.payAhead, display: { pay_ahead_days: facts.payAheadDays, max_days: params.maxDays } }
        : null;
    case 'repair_response_days':
      return facts.repairResponseDays !== null && facts.repairResponseDays > params.maxDays
        ? { fact: facts._raw.repairDays, display: { repair_days: facts.repairResponseDays, max_days: params.maxDays } }
        : null;
    default:
      return null;
  }
}

function missingClauses(rule, text, clauses) {
  return rule.required
    .filter((item) => !new RegExp(item.hint, 'i').test(text))
    .map((item) => ({ clause: clauses[clauses.length - 1], item }));
}

function fill(template, values) {
  return String(template || '').replace(/\{(\w+)\}/g, (_, key) => (values[key] === undefined || values[key] === null ? '（未识别）' : String(values[key])));
}

const RETRIEVE_MIN_SCORE = 20;

function cite(rule, clause) {
  const declared = (rule.kb || []).map((id) => ({ via: 'rule', entry: kbEntry(id) })).filter((c) => c.entry);
  const declaredIds = new Set(declared.map((d) => d.entry.id));
  const topics = new Set(declared.flatMap((d) => d.entry.tags || []));
  // 检索补充只在「主题标签一致 + 相关度达标」时并入，避免把法条清单变成噪声列表。
  const retrieved = retrieve(String(clause?.body || '').slice(0, 400), 5)
    .filter((hit) => !declaredIds.has(hit.entry.id))
    .filter((hit) => hit.score >= RETRIEVE_MIN_SCORE)
    .filter((hit) => declared.length === 0 || (hit.entry.tags || []).some((tag) => topics.has(tag)))
    .slice(0, 2)
    .map((hit) => ({ via: 'bm25', score: hit.score, entry: hit.entry }));
  return [...declared, ...retrieved];
}

export function analyze({ text, flow, map, clauses }) {
  const doc = loadRules();
  const facts = extractFacts(flow);
  const findings = [];

  const structured = /第\s*[0-9一二三四五六七八九十百两]{1,6}\s*条/.test(text) || clauses.length >= 4;
  const shortDoc = text.replace(/\s/g, '').length < 400;
  for (const rule of doc.rules) {
    if (rule.check?.type === 'missing_required_clause') {
      if (!structured || shortDoc) continue;
      for (const miss of missingClauses(rule, text, clauses)) {
        findings.push(make(rule, miss.clause, { start: miss.clause.start, end: miss.clause.end, evidence: '（全文未见与「' + miss.item.label + '」对应的约定）' }, text, flow, map, { note: '缺失项：' + miss.item.label }));
      }
      continue;
    }
    if (rule.check) {
      const result = evaluateCheck(rule.check.type, rule.check, facts);
      if (result) {
        const located = span(flow, map, clauses, result.fact);
        if (located) findings.push(make(rule, located.clause, located, text, flow, map, result.display));
      }
      continue;
    }
    const perClause = new Map();
    for (const source of rule.patterns || []) {
      const re = new RegExp(source, 'gi');
      let match;
      let guard = 0;
      while ((match = re.exec(flow)) && guard++ < 60) {
        const start = map[match.index];
        const end = map[Math.min(match.index + match[0].length, map.length - 1)];
        const clause = clauseAt(clauses, start);
        const key = clause.id;
        const prev = perClause.get(key);
        if (!prev || match[0].length > prev.raw.length) perClause.set(key, { clause, start, end, raw: match[0] });
      }
    }
    for (const item of perClause.values()) {
      findings.push(make(rule, item.clause, { start: item.start, end: item.end, evidence: clip(item.raw) }, text, flow, map));
    }
  }

  findings.sort((a, b) => a.start - b.start || b.severity.localeCompare(a.severity));
  const score = Number(findings.reduce((sum, f) => sum + (SEVERITY_SCORE[f.severity] || 1), 0).toFixed(1));
  return { findings, facts, score, grade: grade(score, findings) };
}

function make(rule, clause, located, text, flow, map, display = {}) {
  return {
    id: rule.id + '@' + located.start,
    ruleId: rule.id,
    name: rule.name,
    category: rule.category,
    severity: rule.severity,
    clauseId: clause.id,
    clauseHeading: clause.heading,
    start: located.start,
    end: located.end,
    evidence: located.evidence,
    plain: fill(rule.plain, display),
    why: rule.why,
    fix: rule.fix,
    citations: cite(rule, clause),
    source: 'rules'
  };
}

function grade(score, findings) {
  const high = findings.filter((f) => f.severity === 'high').length;
  if (high >= 4 || score >= 20) return { level: 'D', label: '高风险：不建议直接签署', color: '#c0392b' };
  if (high >= 2 || score >= 12) return { level: 'C', label: '中高风险：需重点改条款后再签', color: '#e67e22' };
  // 只有一条高危也不能算「低风险」——这是最低限度的一致性
  if (high >= 1 || score >= 5) return { level: 'B', label: '中风险：有若干需要澄清的条款', color: '#b8860b' };
  return { level: 'A', label: '低风险：整体较为规范', color: '#27ae60' };
}

export function buildFlow(text) {
  const map = [];
  let flow = '';
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '\n') {
      const prev = text[i - 1] || '';
      const next = text[i + 1] || '';
      const hardBreak = prev === '\n' || next === '\n';
      const sentenceEnd = /[。；！？：;!?]$/.test(flow);
      if (hardBreak || sentenceEnd || flow.length === 0) {
        if (!flow.endsWith(' ')) {
          flow += ' ';
          map.push(i);
        }
        continue;
      }
      continue;
    }
    flow += ch;
    map.push(i);
  }
  map.push(text.length);
  return { flow, map };
}
