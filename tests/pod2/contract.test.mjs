// 契约测试：fixture、校验规则、错误码、mock、幂等、超时。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CONTRACT_VERSION,
  ContractError,
  errorBody,
  validateAnalyzeRequest,
  validateResponse
} from '../../src/pod2/contract.mjs';
import { analyzeContract, mockResponse, resetIdempotencyCache, withTimeout } from '../../src/pod2/service.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const REQUEST = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/pod2/analyze.request.json'), 'utf8'));
const RESPONSE = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/pod2/analyze.response.json'), 'utf8'));
const SAMPLE = fs.readFileSync(path.join(ROOT, 'data/samples/租房合同-含坑.txt'), 'utf8');

test('请求 fixture 符合契约', () => {
  const req = validateAnalyzeRequest(REQUEST);
  assert.equal(req.schemaVersion, CONTRACT_VERSION);
  assert.equal(req.filename, '租房合同-含坑.txt');
  assert.ok(req.text.length > 1000);
});

test('响应 fixture 符合契约且基线数字正确', () => {
  const errors = validateResponse(RESPONSE);
  assert.deepEqual(errors, []);
  assert.equal(RESPONSE.findings.length, 28);
  assert.equal(RESPONSE.stats.total, 28);
  assert.equal(RESPONSE.stats.verified, 28);
  assert.equal(RESPONSE.grade.level, 'D');
  assert.equal(RESPONSE.knowledge.size, 46);
});

test('空正文 → EMPTY_TEXT / 400', () => {
  for (const text of ['', '   ', undefined]) {
    assert.throws(
      () => validateAnalyzeRequest({ text }),
      (error) => error instanceof ContractError && error.code === 'EMPTY_TEXT' && error.status === 400
    );
  }
});

test('requestId 格式错误 → INVALID_REQUEST / 400', () => {
  assert.throws(() => validateAnalyzeRequest({ text: 'x', requestId: 'bad id!' }), /requestId/);
});

test('不支持的 schemaVersion → UNSUPPORTED_SCHEMA / 400', () => {
  assert.throws(() => validateAnalyzeRequest({ text: 'x', schemaVersion: '2.0' }), /契约版本/);
});

test('clauses 结构不完整 → INVALID_REQUEST', () => {
  assert.throws(() => validateAnalyzeRequest({ text: 'x', clauses: [{ id: 'C1' }] }), /clauses/);
});

test('错误信封含 code/message/retryable，且与状态码表一致', () => {
  const body = errorBody('ANALYSIS_TIMEOUT', null, 'hint', 'req-12345678');
  assert.equal(body.error.code, 'ANALYSIS_TIMEOUT');
  assert.equal(body.error.retryable, true);
  assert.equal(body.schemaVersion, CONTRACT_VERSION);
  assert.equal(body.requestId, 'req-12345678');
});

test('mock 响应符合契约且可复现', () => {
  const a = mockResponse({ ...REQUEST, requestId: 'fixture-request-0002' });
  const b = mockResponse({ ...REQUEST, requestId: 'fixture-request-0002' });
  assert.deepEqual(validateResponse(a), []);
  assert.equal(a.mode, 'mock');
  assert.equal(a.runId, b.runId);
  assert.equal(a.document.filename, '租房合同-含坑.txt');
});

test('真实引擎：数字与状态与基线一致', async () => {
  resetIdempotencyCache();
  const payload = await analyzeContract({ ...REQUEST, requestId: 'test-real-0001' }, { mode: 'real' });
  assert.deepEqual(validateResponse(payload), []);
  assert.equal(payload.mode, 'real');
  assert.equal(payload.findings.length, 28);
  assert.equal(payload.stats.verified, 28);
  assert.equal(payload.grade.level, 'D');
  assert.ok(payload.timing.totalMs >= 0);
  assert.ok(payload.timing.stages.length >= 6);
  assert.ok(payload.report.includes('合同避坑报告'));
  assert.ok(payload.document.text.length > 500);
});

test('幂等：同 requestId 同输入返回同一 runId 且 cached=true', async () => {
  resetIdempotencyCache();
  const first = await analyzeContract({ ...REQUEST, requestId: 'test-idem-0001' }, { mode: 'real' });
  const second = await analyzeContract({ ...REQUEST, requestId: 'test-idem-0001' }, { mode: 'real' });
  assert.equal(second.runId, first.runId);
  assert.equal(second.cached, true);
  assert.equal(second.timing.totalMs, first.timing.totalMs);
});

test('幂等冲突：同 requestId 换输入 → 409', async () => {
  resetIdempotencyCache();
  await analyzeContract({ text: SAMPLE, filename: 'a.txt', requestId: 'test-idem-0002' }, { mode: 'real' });
  await assert.rejects(
    analyzeContract({ text: SAMPLE + '\n补充一行。', filename: 'b.txt', requestId: 'test-idem-0002' }, { mode: 'real' }),
    (error) => error instanceof ContractError && error.code === 'IDEMPOTENCY_CONFLICT' && error.status === 409
  );
});

test('超时：慢任务按预算返回 ANALYSIS_TIMEOUT / 504', async () => {
  await assert.rejects(withTimeout(new Promise(() => {}), 30, '测试'), (error) => error.code === 'ANALYSIS_TIMEOUT' && error.status === 504);
  const fast = await withTimeout(Promise.resolve('ok'), 1000, '测试');
  assert.equal(fast, 'ok');
});

test('PII：正文与报告中的身份证/手机号已脱敏', async () => {
  resetIdempotencyCache();
  const text = '房屋租赁合同\n第一条 房屋情况\n承租人张三，身份证号 110101199001011234，手机号 13800138000。\n第二条 租赁期限\n租期一年，押一付三。';
  const payload = await analyzeContract({ text, filename: 'pii.txt', requestId: 'test-pii-0001' }, { mode: 'real' });
  for (const leaked of ['110101199001011234', '13800138000']) {
    assert.ok(!payload.document.text.includes(leaked), 'document.text 泄露了 ' + leaked);
    assert.ok(!payload.report.includes(leaked), 'report 泄露了 ' + leaked);
  }
  assert.match(payload.document.text, /110101\*{8}1234/);
  assert.match(payload.document.text, /138\*{4}8000/);
});
