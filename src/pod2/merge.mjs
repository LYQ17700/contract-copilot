// 规则 / LLM 结论去重与冲突合并。
// 策略：同一条款 + 同一处引文只留一条，**规则结论优先**；模型结论只在与规则不冲突时独立成条。
// 判重不看「措辞像不像」，只看**引文位置**——实测措辞相似度对真重复只有 0.09~0.35，
// 而「模型引文被规则引文完整包含」的比例是 1.0，是干净得多的信号。
// 可配阈值（演示时可现场调）：
//   CONTRACT_COPILOT_MERGE_OVERLAP=12        引文重叠字符数达到该值即视为重复
//   CONTRACT_COPILOT_MERGE_CONTAINMENT=0.6   重叠占较短引文的比例达到该值即视为重复
//   CONTRACT_COPILOT_MERGE_SIMILARITY=0.6    措辞相似度（二者引文不重叠时的兜底，默认很保守）
//   CONTRACT_COPILOT_MERGE_UNLOCATED=drop    原文定位不到的模型结论：drop | keep

const DEFAULTS = { overlap: 12, containment: 0.6, similarity: 0.6, unlocated: 'drop' };

function settings() {
  const num = (name, fallback) => {
    const n = Number(process.env[name]);
    return Number.isFinite(n) && n >= 0 ? n : fallback;
  };
  const unlocated = String(process.env.CONTRACT_COPILOT_MERGE_UNLOCATED || DEFAULTS.unlocated).toLowerCase();
  return {
    overlap: num('CONTRACT_COPILOT_MERGE_OVERLAP', DEFAULTS.overlap),
    containment: num('CONTRACT_COPILOT_MERGE_CONTAINMENT', DEFAULTS.containment),
    similarity: num('CONTRACT_COPILOT_MERGE_SIMILARITY', DEFAULTS.similarity),
    unlocated: unlocated === 'keep' ? 'keep' : 'drop'
  };
}

/**
 * 在原文里定位一段引文，**忽略空白差异**（模型经常把换行写成空格）。
 * 返回 { start, end } 或 null；start/end 是原文下标，前端高亮直接用它。
 */
export function locateQuote(text, quote) {
  const needle = String(quote || '').replace(/\s+/g, '');
  if (!needle) return null;

  // 建立「去空白后的字符 → 原文下标」映射，一次 O(n)，避免对大文本反复 indexOf
  const map = [];
  let flatText = '';
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (/\s/.test(ch)) continue;
    flatText += ch;
    map.push(i);
  }
  const at = flatText.indexOf(needle);
  if (at < 0) return null;
  const start = map[at];
  const end = map[Math.min(at + needle.length, map.length - 1)] + 1;
  return { start, end: Math.min(end, text.length) };
}

function bigrams(value) {
  const clean = String(value || '').replace(/[\s，。；：、,.!?；：""''（）()【】\[\]]/g, '');
  const set = new Set();
  for (let i = 0; i < clean.length - 1; i += 1) set.add(clean.slice(i, i + 2));
  return set;
}

function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const item of a) if (b.has(item)) inter += 1;
  return inter / (a.size + b.size - inter);
}

function fingerprint(finding) {
  return bigrams([finding.name, finding.evidence, finding.plain].filter(Boolean).join(' '));
}

function overlapChars(a, b) {
  return Math.min(a.end, b.end) - Math.max(a.start, b.start);
}

/** 「缺失条款」这类结论的引文是整条条款甚至整篇，不是具体句段，不能拿来吞并别人的结论。 */
function isSynthetic(rule) {
  if (rule.checks && rule.checks.kind === 'absence') return true;
  return String(rule.evidence || '').startsWith('（');
}

/** 重复判定：引文重叠够了，或重叠占较短引文的比例够了，或措辞几乎一致 */
function isDuplicate(rule, item, cfg) {
  const overlap = item.unlocated ? 0 : overlapChars(rule, item);
  if (overlap >= cfg.overlap) return { by: 'overlap', overlap };
  if (overlap >= 4) {
    const lenR = rule.end - rule.start;
    const lenL = item.end - item.start;
    const ratio = overlap / Math.max(1, Math.min(lenR, lenL));
    if (ratio >= cfg.containment) return { by: 'containment', overlap, ratio: Number(ratio.toFixed(2)) };
  }
  const similarity = jaccard(fingerprint(rule), fingerprint(item));
  if (similarity >= cfg.similarity) return { by: 'similarity', similarity: Number(similarity.toFixed(2)) };
  return null;
}

/**
 * 合并规则结论与模型结论。
 * @param {object[]} ruleFindings 规则命中（已带 start/end）
 * @param {object[]} llmFindings  模型结论（带 evidence，可能没有 start/end）
 * @param {string}   text         合同原文，用于给模型结论定位
 * @returns {{ findings: object[], stats: object }}
 */
export function mergeFindings({ ruleFindings, llmFindings, text, options }) {
  const cfg = { ...settings(), ...(options || {}) };
  const stats = { proposed: 0, kept: 0, mergedIntoRule: 0, duplicateAmongLlm: 0, unlocated: 0, rule: ruleFindings.length };

  // 1) 给模型结论定位；定位不到的按策略处理
  const located = [];
  for (const item of llmFindings || []) {
    stats.proposed += 1;
    const span = item.start !== undefined && item.end !== undefined ? { start: item.start, end: item.end } : locateQuote(text, item.evidence);
    if (!span) {
      stats.unlocated += 1;
      if (cfg.unlocated === 'keep') {
        located.push({ ...item, start: 0, end: 0, unlocated: true });
      }
      continue;
    }
    located.push({ ...item, ...span });
  }

  // 2) 与规则结论比对：同条款 + (引文重叠 或 文本相似) → 并入规则结论
  const findings = ruleFindings.map((f) => ({ ...f }));
  const byClause = new Map();
  for (const f of findings) {
    if (!byClause.has(f.clauseId)) byClause.set(f.clauseId, []);
    byClause.get(f.clauseId).push(f);
  }
  const survivors = [];
  for (const item of located) {
    const sameClause = byClause.get(item.clauseId) || [];
    let hit = null;

    for (const rule of sameClause) {
      if (rule.source !== 'rules') continue;
      if (isSynthetic(rule)) continue;
      const dup = isDuplicate(rule, item, cfg);
      if (dup) {
        hit = { rule, ...dup };
        break;
      }
    }

    if (hit) {
      stats.mergedIntoRule += 1;
      // 规则结论保留原文与法条；把模型结论挂上去，便于追溯（报告不计入命中数）
      hit.rule.mergedFrom = (hit.rule.mergedFrom || []).concat([{ id: item.id, name: item.name, severity: item.severity, by: hit.by, score: hit.overlap !== undefined ? hit.overlap : hit.similarity }]);
      continue;
    }

    // 3) 模型结论之间也去重（同一批里可能出现同义重复）
    const twin = survivors.find((other) => {
      if (other.clauseId !== item.clauseId) return false;
      if (!item.unlocated && overlapChars(other, item) >= cfg.overlap) return true;
      return jaccard(fingerprint(other), fingerprint(item)) >= cfg.similarity;
    });
    if (twin) {
      stats.duplicateAmongLlm += 1;
      if (['high', 'mid', 'low'].indexOf(item.severity) < ['high', 'mid', 'low'].indexOf(twin.severity)) {
        Object.assign(twin, { severity: item.severity });
      }
      continue;
    }

    survivors.push(item);
    stats.kept += 1;
  }

  const merged = [...findings, ...survivors].sort((a, b) => a.start - b.start || String(a.ruleId).localeCompare(String(b.ruleId)));
  stats.total = merged.length;
  return { findings: merged, stats };
}

/** 中文摘要，直接进报告/前端提示 */
export function mergeNotice(stats, model) {
  if (!stats || !stats.proposed) return null;
  const parts = [
    (model ? model + ' ' : '') + '提出 ' + stats.proposed + ' 条',
    stats.kept + ' 条独立成条'
  ];
  if (stats.mergedIntoRule) parts.push(stats.mergedIntoRule + ' 条与规则结论重复已并入（规则优先）');
  if (stats.duplicateAmongLlm) parts.push(stats.duplicateAmongLlm + ' 条模型结论之间重复已合并');
  if (stats.unlocated) parts.push(stats.unlocated + ' 条因原文定位失败被丢弃');
  return '结论合并：' + parts.join('，') + '。';
}
