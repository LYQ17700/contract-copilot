// LLM 客户端 v2.1：不依赖 fetch / 第三方 SDK，Node 16 也能跑。
// 能力：
//   1. 双协议：/chat/completions（OpenAI 兼容）与 /responses，auto 模式自动回退；
//   2. 按条款分批 + 并发限流：长合同不再一次性塞满上下文，单批失败不影响其他批；
//   3. JSON Schema 校验：字段缺失/类型不合规/引用不存在的条款，一律在这里拦掉；
//   4. 依据不足拒答：quote 必须能在本批条款原文里逐字找到，找不到就丢弃并计数（防编造）；
//   5. 超时 + 整轮预算：多次重试也不会吃穿 Pod2 的 20s 分析预算；
//   6. 重试：429 / 408 / 5xx / 网络错误按指数退避重试，401/403 直接失败不浪费额度；
//   7. 失败降级：任何异常都只返回空数组 + 说明，绝不把 500 抛给上层。
import http from 'node:http';
import https from 'node:https';
import { URL } from 'node:url';
import { SYSTEM_PROMPT, userPrompt, FACTS_SYSTEM_PROMPT, factsUserPrompt } from './prompts.mjs';
import { kbEntry } from './kb.mjs';
import { FACT_SPEC, isFactValid, missingCategories } from './fact-spec.mjs';

// 注意：.env 由入口（server.mjs / src/pod2/server.mjs）负责加载，本模块只读 process.env。
// 这样测试直接 import 本模块时不会意外拿到真实 Key 去联网。

const DEFAULTS = {
  baseUrl: 'https://api.openai.com/v1',
  model: 'gpt-4o-mini',
  protocol: 'auto',
  timeoutMs: 10000,
  budgetMs: 16000,
  retries: 2,
  batchSize: 4,
  concurrency: 3,
  factsBudgetMs: 8000
};

function positive(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function flag(name) {
  return String(process.env[name] || '').trim().toLowerCase();
}

export function llmConfig() {
  const mode = flag('POD2_LLM') || flag('CONTRACT_COPILOT_LLM');
  const apiKey =
    process.env.CONTRACT_COPILOT_LLM_KEY ||
    (mode === '1' ? process.env.OPENAI_API_KEY : undefined) ||
    undefined;

  if (mode === 'off' || mode === '0') {
    return { enabled: false, reason: 'POD2_LLM=off（或 CONTRACT_COPILOT_LLM=off），本次仅使用离线规则引擎。' };
  }
  if (!apiKey) {
    return { enabled: false, reason: '未设置 CONTRACT_COPILOT_LLM_KEY（或 CONTRACT_COPILOT_LLM=1 + OPENAI_API_KEY），本次仅使用离线规则引擎。' };
  }

  const protocol = flag('CONTRACT_COPILOT_LLM_PROTOCOL') || DEFAULTS.protocol;
  return {
    enabled: true,
    apiKey,
    baseUrl: String(process.env.CONTRACT_COPILOT_LLM_BASE_URL || DEFAULTS.baseUrl).replace(/\/+$/, ''),
    model: String(process.env.CONTRACT_COPILOT_LLM_MODEL || DEFAULTS.model),
    protocol: ['chat', 'responses', 'auto'].includes(protocol) ? protocol : DEFAULTS.protocol,
    timeoutMs: positive(process.env.CONTRACT_COPILOT_LLM_TIMEOUT_MS, DEFAULTS.timeoutMs),
    budgetMs: positive(process.env.CONTRACT_COPILOT_LLM_BUDGET_MS, DEFAULTS.budgetMs),
    retries: Math.min(5, Math.max(0, Number(process.env.CONTRACT_COPILOT_LLM_RETRIES ?? DEFAULTS.retries) || 0)),
    batchSize: Math.min(8, Math.max(1, Number(process.env.CONTRACT_COPILOT_LLM_BATCH_SIZE || DEFAULTS.batchSize) || DEFAULTS.batchSize)),
    concurrency: Math.min(4, Math.max(1, Number(process.env.CONTRACT_COPILOT_LLM_CONCURRENCY || DEFAULTS.concurrency) || DEFAULTS.concurrency)),
    factsBudgetMs: positive(process.env.CONTRACT_COPILOT_LLM_FACTS_BUDGET_MS, DEFAULTS.factsBudgetMs)
  };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 单次 POST，返回 { status, headers, text, json }；网络错误/超时以 exception 抛出。 */
function postJson(url, body, { apiKey, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const mod = target.protocol === 'http:' ? http : https;
    const payload = Buffer.from(JSON.stringify(body), 'utf8');
    const request = mod.request(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || undefined,
        path: target.pathname + target.search,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'content-length': payload.length,
          authorization: 'Bearer ' + apiKey
        }
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            /* 保留原始 text，交给解析层兜底 */
          }
          resolve({ status: res.statusCode || 0, headers: res.headers || {}, text, json });
        });
      }
    );

    request.setTimeout(timeoutMs, () => {
      const error = new Error('LLM 请求超时（' + timeoutMs + 'ms）');
      error.code = 'LLM_TIMEOUT';
      request.destroy(error);
    });
    request.on('error', reject);
    request.end(payload);
  });
}

const RETRYABLE_STATUS = new Set([408, 409, 425, 429, 500, 502, 503, 504, 529]);

function backoffMs(attempt, headers) {
  const retryAfter = Number(headers && (headers['retry-after'] || headers['Retry-After']));
  if (Number.isFinite(retryAfter) && retryAfter > 0) return Math.min(retryAfter * 1000, 4000);
  return Math.min(300 * 2 ** attempt, 2000);
}

/** 带重试的调用。deadline 是整轮的绝对截止时间，多次重试也不会吃穿上层预算。 */
async function callWithRetry(url, body, config, deadline) {
  let lastError = null;
  for (let attempt = 0; attempt <= config.retries; attempt += 1) {
    const remaining = deadline - Date.now();
    if (remaining < 500) {
      lastError = lastError || new Error('LLM 预算已用完');
      break;
    }
    try {
      const res = await postJson(url, body, { apiKey: config.apiKey, timeoutMs: Math.min(config.timeoutMs, remaining) });
      const ok = res.status >= 200 && res.status < 300;
      if (ok) return { res, attempts: attempt + 1 };
      if (!RETRYABLE_STATUS.has(res.status) || attempt === config.retries) {
        return { res, attempts: attempt + 1, failed: true };
      }
      lastError = new Error('HTTP ' + res.status);
      await sleep(backoffMs(attempt, res.headers));
    } catch (error) {
      lastError = error;
      if (attempt === config.retries) break;
      await sleep(backoffMs(attempt));
    }
  }
  return { res: null, attempts: config.retries + 1, failed: true, error: lastError };
}

/** `/chat/completions` 与 `/responses` 的返回结构不同，这里统一取出正文。 */
function extractText(protocol, json) {
  if (!json || typeof json !== 'object') return '';
  if (protocol === 'chat') {
    const choice = (json.choices || [])[0];
    const content = choice && choice.message && choice.message.content;
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) return content.map((part) => part && (part.text || '')).join('');
    return '';
  }
  if (typeof json.output_text === 'string') return json.output_text;
  const out = [];
  for (const item of json.output || []) {
    for (const part of item.content || []) {
      if (typeof part.text === 'string') out.push(part.text);
      else if (part.text && typeof part.text.value === 'string') out.push(part.text.value);
    }
  }
  return out.join('');
}

/** 从模型输出里抠出 JSON 数组：容忍 markdown 围栏、前后废话、尾逗号。 */
export function parseFindingsJson(raw) {
  if (!raw) return [];
  let text = String(raw).trim();
  text = text.replace(/^```(?:json|JSON)?\s*/, '').replace(/```\s*$/, '');
  const start = text.indexOf('[');
  if (start < 0) return [];

  let depth = 0;
  let inString = false;
  let escaped = false;
  let end = -1;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '[') depth += 1;
    else if (ch === ']') {
      depth -= 1;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  const slice = end > start ? text.slice(start, end + 1) : text.slice(start);
  try {
    const parsed = JSON.parse(slice);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    try {
      const repaired = JSON.parse(slice.replace(/,\s*([\]}])/g, '$1'));
      return Array.isArray(repaired) ? repaired : [];
    } catch {
      return [];
    }
  }
}

const flat = (s) => String(s || '').replace(/\s+/g, '');
const clip = (s, n) => String(s || '').trim().slice(0, n);

function clauseBody(clause) {
  return String((clause.heading || '') + '\n' + (clause.body || ''));
}

/**
 * 校验并归一化单批结果：这是「JSON Schema + 依据不足拒答」的执行点。
 * - quote 必须能在本批某个条款的原文里逐字（去空白后）找到，否则拒收；
 * - clause_id 以「quote 实际所在的条款」为准，模型写错了也能纠正；
 * - severity / kb_ids / 文本长度按 schema 收敛。
 */
export function validateItems(items, clauses) {
  const haystacks = clauses.map((c) => ({ clause: c, text: flat(clauseBody(c)) }));
  const accepted = [];
  const rejected = { unquoted: 0, badShape: 0, unknownCite: 0 };
  const repaired = { clauseFixed: 0 };

  for (const item of items) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      rejected.badShape += 1;
      continue;
    }
    const quote = typeof item.quote === 'string' ? item.quote.trim() : '';
    if (!quote) {
      rejected.badShape += 1;
      continue;
    }
    const needle = flat(quote);
    if (needle.length < 4) {
      rejected.badShape += 1;
      continue;
    }

    const owner = haystacks.find((h) => h.text.includes(needle));
    if (!owner) {
      rejected.unquoted += 1;
      continue;
    }

    if (item.clause_id && item.clause_id !== owner.clause.id) repaired.clauseFixed += 1;

    const citations = (Array.isArray(item.kb_ids) ? item.kb_ids : [])
      .map((id) => String(id))
      .filter((id, i, arr) => arr.indexOf(id) === i)
      .slice(0, 3)
      .map((id) => ({ via: 'llm', entry: kbEntry(id) }));
    const valid = citations.filter((c) => c.entry);
    if (citations.length && !valid.length) rejected.unknownCite += 1;

    accepted.push({
      id: 'LLM-' + owner.clause.id + '-' + Math.random().toString(36).slice(2, 7),
      ruleId: clip(item.rule_hint, 40) || 'LLM-ADHOC',
      name: clip(item.rule_hint, 40) || '模型补充提示',
      category: '模型补充',
      severity: ['high', 'mid', 'low'].includes(item.severity) ? item.severity : 'mid',
      clauseId: owner.clause.id,
      clauseHeading: owner.clause.heading || '（未定位）',
      evidence: quote,
      plain: clip(item.plain, 200),
      why: clip(item.why, 200),
      fix: clip(item.fix, 200),
      citations: valid,
      source: 'llm'
    });
  }

  return { accepted, rejected, repaired };
}

function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

async function mapLimit(items, limit, worker) {
  const out = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      out[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return out;
}

function buildDigest(kbIds) {
  return Array.from(new Set([...(kbIds || []), 'MFZ-496', 'MFZ-497', 'MFZ-585', 'MFZ-712', 'MFZ-713', 'MFZ-725', 'MFZ-731', 'BHQ-6']))
    .map((id) => kbEntry(id))
    .filter(Boolean)
    .map((e) => e.id + ' | ' + e.source + ' ' + e.article + ' | ' + e.text)
    .join('\n');
}

function protocolOrder(config) {
  if (config.protocol === 'chat') return ['chat', 'responses'];
  if (config.protocol === 'responses') return ['responses', 'chat'];
  return ['chat', 'responses'];
}

function endpoint(baseUrl, protocol) {
  return baseUrl + (protocol === 'chat' ? '/chat/completions' : '/responses');
}

function bodyFor(protocol, config, system, user) {
  if (protocol === 'chat') {
    return { model: config.model, messages: [{ role: 'system', content: system }, { role: 'user', content: user }], temperature: 0.1 };
  }
  return { model: config.model, input: [{ role: 'system', content: system }, { role: 'user', content: user }] };
}

async function runBatch(batch, context) {
  const { config, system, facts, digest, deadline, index, total } = context;
  const user = userPrompt({ clauses: batch, kbDigest: digest, facts, index, total });
  const tried = [];

  for (const protocol of protocolOrder(config)) {
    const { res, attempts, failed, error } = await callWithRetry(endpoint(config.baseUrl, protocol), bodyFor(protocol, config, system, user), config, deadline);

    if (!res) {
      tried.push(protocol + ': ' + (error ? error.message : '无响应'));
      continue;
    }
    if (res.status === 404 || res.status === 405) {
      tried.push(protocol + ': HTTP ' + res.status);
      continue;
    }
    if (failed || res.status < 200 || res.status >= 300) {
      const hint = res.status === 401 || res.status === 403 ? '（Key 无效或无权访问该模型）' : res.status === 429 ? '（触发限流）' : '';
      return { ok: false, error: 'HTTP ' + res.status + hint, attempts, protocol, items: [] };
    }

    const text = extractText(protocol, res.json);
    return { ok: true, items: parseFindingsJson(text), protocol, attempts };
  }

  return { ok: false, error: tried.join('；'), attempts: 0, items: [] };
}

/**
 * 分批审查 + 合并。
 * 返回 added（已通过原文校验的结论）与 metrics（模型提出/采纳/拒收条数）。
 */
export async function enrich({ clauses, facts, kbIds }) {
  const config = llmConfig();
  if (!config.enabled) return { added: [], notice: config.reason, model: null, metrics: null };
  if (!clauses || !clauses.length) return { added: [], notice: '没有可审查的条款。', model: config.model, metrics: null };

  const started = Date.now();
  const deadline = started + config.budgetMs;
  const batches = chunk(clauses, config.batchSize);
  const digest = buildDigest(kbIds);

  const outcomes = await mapLimit(batches, config.concurrency, (batch, index) =>
    runBatch(batch, { config, system: SYSTEM_PROMPT, facts, digest, deadline, index, total: batches.length })
  );

  const added = [];
  const rejected = { unquoted: 0, badShape: 0, unknownCite: 0 };
  const repaired = { clauseFixed: 0 };
  let proposed = 0;
  let failedBatches = 0;
  let protocol = null;
  let attempts = 0;
  const seen = new Set();

  for (let i = 0; i < outcomes.length; i += 1) {
    const outcome = outcomes[i];
    if (!outcome.ok) {
      failedBatches += 1;
      continue;
    }
    protocol = protocol || outcome.protocol;
    attempts += outcome.attempts || 0;
    proposed += outcome.items.length;

    const checked = validateItems(outcome.items, batches[i]);
    rejected.unquoted += checked.rejected.unquoted;
    rejected.badShape += checked.rejected.badShape;
    rejected.unknownCite += checked.rejected.unknownCite;
    repaired.clauseFixed += checked.repaired.clauseFixed;

    for (const finding of checked.accepted) {
      const key = finding.clauseId + '|' + flat(finding.evidence).slice(0, 40);
      if (seen.has(key)) continue;
      seen.add(key);
      added.push(finding);
    }
  }

  const metrics = {
    batches: batches.length,
    concurrency: config.concurrency,
    failedBatches,
    proposed,
    accepted: added.length,
    rejected,
    repaired,
    ms: Date.now() - started,
    protocol,
    attempts
  };

  if (failedBatches === outcomes.length) {
    return { added: [], notice: '大模型不可用（' + batches.length + ' 批调用全部失败），已回退到离线规则引擎。', model: config.model, metrics };
  }

  const parts = [
    '已接入 ' + config.model + '（' + (protocol || '?') + '，' + batches.length + ' 批并发 ' + config.concurrency + '）',
    '模型提出 ' + proposed + ' 条',
    added.length + ' 条通过原文逐字校验并入'
  ];
  if (rejected.unquoted) parts.push(rejected.unquoted + ' 条因无法在原文定位被拒（依据不足）');
  if (rejected.badShape) parts.push(rejected.badShape + ' 条格式不合规被丢弃');
  if (failedBatches) parts.push(failedBatches + ' 批调用失败已跳过');

  return { added, notice: parts.join('，') + '。', model: config.model, metrics };
}

// ———————— 关键条款抽取（8 类事实）的模型侧 ————————

/** 从模型输出里抠出 JSON 对象（容忍围栏、前后废话）。 */
export function parseJsonObject(raw) {
  if (!raw) return null;
  let text = String(raw).trim();
  text = text.replace(/^```(?:json|JSON)?\s*/, '').replace(/```\s*$/, '');
  const start = text.indexOf('{');
  const arrayStart = text.indexOf('[');
  // 期望是对象；如果模型先吐了一个数组，视为格式不符，不要从里面抠半个对象出来
  if (start < 0 || (arrayStart >= 0 && arrayStart < start)) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        try {
          const parsed = JSON.parse(text.slice(start, i + 1));
          return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

/**
 * 把模型抽出的事实合并进规则事实：**只补空，不覆盖**。
 * 规则抽到的值优先（确定性更高、有原文偏移），模型值只在规则没有时补上，并标记来源。
 * 模型值超出物理范围（如押金 99 个月）直接丢弃——这是防幻觉的最后一道。
 */
export function mergeFacts(ruleFacts, aiFacts) {
  const merged = { ...ruleFacts };
  const source = { ...(ruleFacts && ruleFacts._source) };
  const filled = [];
  const rejected = [];

  for (const spec of FACT_SPEC) {
    const key = spec.key;
    const current = merged[key];
    if (current !== null && current !== undefined) {
      if (source[key] === undefined) source[key] = 'rule';
      continue;
    }
    const candidate = aiFacts ? aiFacts[key] : null;
    if (candidate === null || candidate === undefined || candidate === '') continue;
    if (!isFactValid(spec, candidate)) {
      rejected.push(key);
      continue;
    }
    merged[key] = candidate;
    source[key] = 'ai';
    filled.push(key);
  }

  merged._source = source;
  return { facts: merged, filled, rejected };
}

/**
 * 用模型补抽规则没覆盖到的事实。只在「8 类里还有类别完全没抽到」时才调用，省时省钱。
 * 失败一律静默返回原事实——事实抽取不能把整次分析拖垮。
 */
export async function extractFactsWithAI({ clauses, facts }) {
  const config = llmConfig();
  if (!config.enabled) return { facts, filled: [], notice: null, ms: 0, skipped: 'disabled' };
  if (!clauses || !clauses.length) return { facts, filled: [], notice: null, ms: 0, skipped: 'no-clauses' };

  const missing = missingCategories(facts);
  if (!missing.length) return { facts, filled: [], notice: null, ms: 0, skipped: 'complete' };

  const started = Date.now();
  const deadline = started + Math.min(config.factsBudgetMs, config.budgetMs);
  const user = factsUserPrompt({ clauses });
  let lastError = '';

  for (const protocol of protocolOrder(config)) {
    const body = bodyFor(protocol, config, FACTS_SYSTEM_PROMPT, user);
    const { res, failed, error } = await callWithRetry(endpoint(config.baseUrl, protocol), body, config, deadline);

    if (!res) { lastError = error ? error.message : '无响应'; continue; }
    if (res.status === 404 || res.status === 405) { lastError = 'HTTP ' + res.status; continue; }
    if (failed || res.status < 200 || res.status >= 300) { lastError = 'HTTP ' + res.status; break; }

    const parsed = parseJsonObject(extractText(protocol, res.json));
    if (!parsed) { lastError = '响应不是 JSON 对象'; break; }

    const merged = mergeFacts(facts, parsed);
    const ms = Date.now() - started;
    return {
      facts: merged.facts,
      filled: merged.filled,
      rejected: merged.rejected,
      notice: merged.filled.length
        ? '关键条款抽取：规则未覆盖的 ' + missing.join('、') + ' 类中，模型补抽 ' + merged.filled.length + ' 项（仅用于展示，不参与规则判定）。'
        : null,
      ms,
      protocol
    };
  }

  return { facts, filled: [], notice: null, ms: Date.now() - started, error: lastError };
}
