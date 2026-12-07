// LLM 客户端自测：覆盖分批、并发限流、JSON Schema 校验、依据不足拒答、超时、重试、降级、双协议。
// 全部走本地 mock 服务，不出网、不需要真实 Key。
// 用法：node tools/selftest_llm.mjs
import http from 'node:http';

// 必须在 import llm.mjs 之前设置，避免 .env 里的真实配置混进来
process.env.CONTRACT_COPILOT_LLM_KEY = 'test-key';
process.env.CONTRACT_COPILOT_LLM_BASE_URL = 'http://127.0.0.1:0';
process.env.CONTRACT_COPILOT_LLM_MODEL = 'test-model';
process.env.CONTRACT_COPILOT_LLM_PROTOCOL = 'auto';
process.env.CONTRACT_COPILOT_LLM_RETRIES = '2';
process.env.CONTRACT_COPILOT_LLM_BATCH_SIZE = '3';
process.env.CONTRACT_COPILOT_LLM_CONCURRENCY = '3';

const { enrich, llmConfig, parseFindingsJson, parseJsonObject, mergeFacts, validateItems } = await import('../src/pod2/llm.mjs');

// 每条条款的「正确引文」都不同，便于验证 quote → 条款的归属推断
const CLAUSES = Array.from({ length: 9 }, (_, i) => {
  const n = i + 1;
  const words = ['一', '二', '三', '四', '五', '六', '七', '八', '九'][i];
  return { id: 'C' + n, heading: '第' + words + '条 押金', body: '第' + words + '条 押金为' + n + '个月租金，按月支付。' };
});
const quoteOf = (clause) => '押金为' + clause.id.slice(1) + '个月租金';

let scenario = 'ok';
let hits = 0;
let inFlight = 0;
let maxInFlight = 0;

function sendJson(res, status, body, headers = {}) {
  const payload = Buffer.from(JSON.stringify(body), 'utf8');
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': payload.length, ...headers });
  res.end(payload);
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

const findingFor = (clause) => ({
  rule_hint: '押金超限',
  quote: quoteOf(clause),
  clause_id: clause.id,
  severity: 'high',
  plain: '押金偏高',
  why: '超过一个月',
  fix: '改为一个月',
  kb_ids: ['MFZ-496']
});

const server = http.createServer(async (req, res) => {
  hits += 1;
  inFlight += 1;
  maxInFlight = Math.max(maxInFlight, inFlight);
  const done = (fn) => { inFlight -= 1; fn(); };

  const raw = await readBody(req);
  let payload = {};
  try { payload = JSON.parse(raw); } catch {}
  // 只取 user 消息：system 里含 few-shot 示例，会污染「本批条款」的解析
  const lastMessage = (payload.messages || payload.input || []).slice(-1);
  const userText = lastMessage.map((m) => m.content || '').join('\n');
  const ids = Array.from(new Set([...userText.matchAll(/<(C\d+) /g)].map((m) => m[1])));
  const batch = CLAUSES.filter((c) => ids.includes(c.id));
  const content = (items) => JSON.stringify(items);
  const isChat = req.url.includes('/chat/completions');
  const reply = (items) => (isChat
    ? sendJson(res, 200, { choices: [{ message: { content: content(items) } }] })
    : sendJson(res, 200, { output_text: content(items) }));

  if (scenario === 'chat404' && isChat) return done(() => sendJson(res, 404, { error: 'no route' }));

  if (scenario === 'retry429') {
    if (hits === 1) return done(() => sendJson(res, 429, { error: 'rate limited' }, { 'retry-after': '0' }));
    return done(() => reply(batch.slice(0, 1).map(findingFor)));
  }

  if (scenario === 'always500') return done(() => sendJson(res, 500, { error: 'boom' }));
  if (scenario === 'unauthorized') return done(() => sendJson(res, 401, { error: { message: 'invalid api key' } }));

  if (scenario === 'slow') {
    return setTimeout(() => done(() => sendJson(res, 200, { choices: [{ message: { content: '[]' } }] })), 1500);
  }

  if (scenario === 'broken') {
    return done(() => sendJson(res, 200, { choices: [{ message: { content: '[{"quote":"押金为1个月租金"},{"quote":' } }] }));
  }

  if (scenario === 'unquoted') {
    // 模型编了一条原文里没有的话
    return done(() => reply([{ ...findingFor(batch[0]), quote: '押金将被全部没收且永不退还' }]));
  }

  if (scenario === 'badshape') {
    return done(() => reply([{ clause_id: batch[0].id, severity: 'high' }, { ...findingFor(batch[0]), quote: '' }]));
  }

  if (scenario === 'wrongclause') {
    // 引文属于 C2，但模型硬说是 C1
    const owner = batch.find((c) => c.id === 'C2') || batch[0];
    return done(() => reply([{ ...findingFor(owner), clause_id: batch[0].id }]));
  }

  if (scenario === 'dup') {
    const one = findingFor(batch[0]);
    return done(() => reply([one, { ...one }]));
  }

  if (scenario === 'slowish') {
    return setTimeout(() => done(() => reply(batch.map(findingFor))), 120);
  }

  // ok：本批每条条款各给一条合规结论
  return done(() => reply(batch.map(findingFor)));
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
process.env.CONTRACT_COPILOT_LLM_BASE_URL = 'http://127.0.0.1:' + server.address().port + '/v1';

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  → ' + detail : ''));
}

async function run(setup = {}) {
  scenario = setup.scenario || 'ok';
  hits = 0;
  inFlight = 0;
  maxInFlight = 0;
  const env = { CONTRACT_COPILOT_LLM_BATCH_SIZE: 3, CONTRACT_COPILOT_LLM_CONCURRENCY: 3, CONTRACT_COPILOT_LLM_RETRIES: 2, ...(setup.env || {}) };
  for (const [k, v] of Object.entries(env)) process.env[k] = String(v);
  const clauses = setup.clauses || CLAUSES;
  return enrich({ clauses, facts: { depositMonths: 3 }, kbIds: [] });
}

// 1) 分批：9 条条款 / 每批 3 → 3 批 3 次调用
let out = await run();
check('分批：9 条款 → 3 批', out.metrics.batches === 3, '实际 ' + out.metrics.batches);
check('分批：调用 3 次', hits === 3, '实际 ' + hits);
check('分批：全部并入 9 条', out.added.length === 9, '实际 ' + out.added.length);
check('分批：notice 写明批数', /3 批/.test(out.notice), out.notice);

// 2) 并发限流：并发设 1 时不允许同时有 2 个在飞
out = await run({ scenario: 'slowish', env: { CONTRACT_COPILOT_LLM_CONCURRENCY: 1 } });
check('并发限流=1：最大在飞 ≤ 1', maxInFlight === 1, '实际 ' + maxInFlight);

out = await run({ scenario: 'slowish', env: { CONTRACT_COPILOT_LLM_CONCURRENCY: 3 } });
check('并发限流=3：确实并发', maxInFlight >= 2, '实际 ' + maxInFlight);

// 3) 依据不足拒答
out = await run({ scenario: 'unquoted' });
check('拒答：编造的原文被拒', out.added.length === 0, '实际 ' + out.added.length);
check('拒答：计入 unquoted', out.metrics.rejected.unquoted === 3, '实际 ' + out.metrics.rejected.unquoted);
check('拒答：notice 写明依据不足', /依据不足/.test(out.notice), out.notice);

// 4) Schema 校验
out = await run({ scenario: 'badshape' });
check('Schema：缺 quote 的条目被丢弃', out.metrics.rejected.badShape === 6, '实际 ' + out.metrics.rejected.badShape);
check('Schema：不抛错', out.added.length === 0, '');

// 5) clause_id 写错时按引文纠正（单批内：模型说 C1，引文其实在 C2）
out = await run({ scenario: 'wrongclause', clauses: CLAUSES.slice(0, 3) });
check('归属纠正：clause_id 按原文回填', out.added.length === 1 && out.added[0].clauseId === 'C2', out.added.map((f) => f.clauseId).join(','));
check('归属纠正：计数 repaired.clauseFixed', out.metrics.repaired.clauseFixed >= 1, String(out.metrics.repaired.clauseFixed));

// 6) 跨批去重
out = await run({ scenario: 'dup' });
check('去重：同条款同引文只留一条', out.added.length === 3, '实际 ' + out.added.length + ' / ' + JSON.stringify({ batches: out.metrics.batches, failed: out.metrics.failedBatches, proposed: out.metrics.proposed, ids: out.added.map((f) => f.clauseId) }));

// 7) 429 重试（单批）
out = await run({ scenario: 'retry429', clauses: CLAUSES.slice(0, 1) });
check('429 重试后成功', out.added.length === 1 && hits === 2, 'hits=' + hits);

// 8) 5xx 重试耗尽 → 降级
out = await run({ scenario: 'always500', clauses: CLAUSES.slice(0, 1) });
check('5xx 全部失败则降级', out.added.length === 0 && /回退/.test(out.notice), out.notice);

// 9) 401 不重试
out = await run({ scenario: 'unauthorized', clauses: CLAUSES.slice(0, 1) });
check('401 不重试', hits === 1, 'hits=' + hits);

// 10) 超时
out = await run({ scenario: 'slow', clauses: CLAUSES.slice(0, 1), env: { CONTRACT_COPILOT_LLM_TIMEOUT_MS: 300, CONTRACT_COPILOT_LLM_BUDGET_MS: 1200, CONTRACT_COPILOT_LLM_RETRIES: 0 } });
check('超时后降级', out.added.length === 0 && /回退/.test(out.notice), out.notice);

// 11) 破损 JSON
out = await run({ scenario: 'broken', clauses: CLAUSES.slice(0, 1) });
check('破损 JSON 不炸', out.added.length === 0, '实际 ' + out.added.length);

// 12) 协议回退
process.env.CONTRACT_COPILOT_LLM_PROTOCOL = 'auto';
out = await run({ scenario: 'chat404', clauses: CLAUSES.slice(0, 1) });
check('chat 404 回退 responses', out.metrics.protocol === 'responses', String(out.metrics.protocol));

// 13) 解析器单测
check('parseFindingsJson: 裸数组', parseFindingsJson('[{"a":1}]').length === 1);
check('parseFindingsJson: 尾逗号', parseFindingsJson('[{"a":1},]').length === 1);
check('parseFindingsJson: 前后废话', parseFindingsJson('结果： [{"a":1}] 完').length === 1);
check('parseFindingsJson: 空输出', parseFindingsJson('[]').length === 0);
check('parseFindingsJson: 非数组', parseFindingsJson('无法判断').length === 0);

// 14) 校验器单测
const v = validateItems([{ quote: '押金为3个月租金', clause_id: 'C9', severity: '超严重', kb_ids: ['不存在'] }], CLAUSES);
check('validateItems: 非法 severity 收敛为 mid', v.accepted[0].severity === 'mid', v.accepted[0].severity);
check('validateItems: 不存在的法条被过滤', v.accepted[0].citations.length === 0, '');
check('validateItems: clause_id 以原文为准', v.accepted[0].clauseId === 'C3', v.accepted[0].clauseId);

// 15) 无 Key
process.env.CONTRACT_COPILOT_LLM_KEY = '';
check('无 Key 时 enabled=false', llmConfig().enabled === false, '');

// 16) 8 类事实：模型补抽的合并规则
const merged = mergeFacts(
  { deposit: 6000, depositMonths: null, leaseYears: null, repairLiability: null },
  { deposit: 9999, depositMonths: 3, leaseYears: 999, repairLiability: 'tenant', subleasePolicy: 'bogus', monthlyRent: '2000元' }
);
check('mergeFacts: 不覆盖规则已有的值', merged.facts.deposit === 6000, String(merged.facts.deposit));
check('mergeFacts: 补上规则空缺', merged.facts.depositMonths === 3 && merged.facts._source.depositMonths === 'ai', '');
check('mergeFacts: 规则值的来源标记为 rule', merged.facts._source.deposit === 'rule', String(merged.facts._source.deposit));
check('mergeFacts: 超物理范围的值被拒', merged.facts.leaseYears === null && merged.rejected.includes('leaseYears'), JSON.stringify(merged.rejected));
check('mergeFacts: 非法枚举被拒', merged.facts.subleasePolicy === undefined || merged.facts.subleasePolicy === null, String(merged.facts.subleasePolicy));
check('mergeFacts: 字符串数字被拒', merged.facts.monthlyRent === null || merged.facts.monthlyRent === undefined, String(merged.facts.monthlyRent));

// 17) 事实抽取的 JSON 解析
check('parseJsonObject: 裸对象', (parseJsonObject('{"a":1}') || {}).a === 1);
check('parseJsonObject: 带围栏', (parseJsonObject('```json\n{"a":2}\n```') || {}).a === 2);
check('parseJsonObject: 前后废话', (parseJsonObject('结果是：{"a":3} 以上') || {}).a === 3);
check('parseJsonObject: 数组不当作对象', parseJsonObject('[{"a":1}]') === null);
check('parseJsonObject: 空输入', parseJsonObject('') === null);

server.close();
const failed = results.filter((r) => !r.ok);
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' 通过');
process.exit(failed.length ? 1 : 0);
