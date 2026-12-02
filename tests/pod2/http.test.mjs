// HTTP 契约测试：起一个真实的 Pod2 服务（随机端口），验证 4 个端点 + 错误码。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from '../../src/pod2/server.mjs';
import { CONTRACT_VERSION, validateResponse } from '../../src/pod2/contract.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SAMPLE = fs.readFileSync(path.join(ROOT, 'data/samples/租房合同-含坑.txt'), 'utf8');
const SERVER = createServer();
let base = '';

test.before(async () => {
  await new Promise((resolve) => SERVER.listen(0, '127.0.0.1', resolve));
  base = 'http://127.0.0.1:' + SERVER.address().port;
});

test.after(() => SERVER.close());

async function post(body, url = '/api/analyze') {
  const res = await fetch(base + url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });
  return { status: res.status, json: await res.json(), headers: res.headers };
}

test('GET /health：服务信息 + 依赖 + 知识库', async () => {
  const res = await fetch(base + '/health');
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.contract, CONTRACT_VERSION);
  assert.equal(body.kb.size, 46);
  assert.equal(body.rules, 27);
  assert.equal(typeof body.deps.pdfjs, 'boolean');
  assert.ok(body.timeoutMs >= 1000);
});

test('POST /api/analyze：真实模式返回契约字段', async () => {
  const { status, json, headers } = await post({ text: SAMPLE, filename: '租房合同-含坑.txt', requestId: 'http-0001-real' });
  assert.equal(status, 200);
  assert.equal(headers.get('x-pod2-contract'), CONTRACT_VERSION);
  assert.deepEqual(validateResponse(json), []);
  assert.equal(json.findings.length, 28);
  assert.equal(json.grade.level, 'D');
});

test('POST /api/analyze?mode=mock：走 fixture，毫秒级返回', async () => {
  const { status, json } = await post({ text: SAMPLE, filename: 'm.txt', requestId: 'http-0002-mock' }, '/api/analyze?mode=mock');
  assert.equal(status, 200);
  assert.equal(json.mode, 'mock');
  assert.ok(json.timing.totalMs < 100);
  assert.deepEqual(validateResponse(json), []);
});

test('POST /api/analyze：空正文 → 400 EMPTY_TEXT', async () => {
  const { status, json } = await post({ text: '   ' });
  assert.equal(status, 400);
  assert.equal(json.error.code, 'EMPTY_TEXT');
});

test('POST /api/analyze：JSON 坏掉 → 400 INVALID_JSON', async () => {
  const res = await fetch(base + '/api/analyze', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{oops' });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error.code, 'INVALID_JSON');
});

test('POST /api/analyze：GET 方法 → 405', async () => {
  const res = await fetch(base + '/api/analyze');
  assert.equal(res.status, 405);
});

test('GET /api/report：按 runId 取 Markdown；不存在 → 404', async () => {
  const { json } = await post({ text: SAMPLE, requestId: 'http-0003-report' });
  const ok = await fetch(base + '/api/report?id=' + json.runId);
  assert.equal(ok.status, 200);
  assert.match(await ok.text(), /^# 合同避坑报告/);
  const missing = await fetch(base + '/api/report?id=does-not-exist');
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error.code, 'REPORT_NOT_FOUND');
});

test('GET /api/audit：含 requestId / inputSha1 / 契约版本', async () => {
  await post({ text: SAMPLE, requestId: 'http-0004-audit' });
  const res = await fetch(base + '/api/audit?limit=5');
  const body = await res.json();
  assert.ok(Array.isArray(body.records));
  assert.ok(body.records.length > 0);
  const record = body.records.find((r) => r.requestId === 'http-0004-audit');
  assert.ok(record, '审计记录里应能找到本次 requestId');
  assert.equal(record.contract, CONTRACT_VERSION);
  assert.match(record.inputSha1, /^[0-9a-f]{40}$/);
});

test('只读数据接口：/api/kb、/api/rules、/api/samples、/api/prompt', async () => {
  const kb = await (await fetch(base + '/api/kb')).json();
  assert.equal(kb.entries.length, 46);
  const rules = await (await fetch(base + '/api/rules')).json();
  assert.equal(rules.rules.length, 27);
  const samples = await (await fetch(base + '/api/samples')).json();
  assert.ok(samples.samples.length >= 4);
  const prompt = await (await fetch(base + '/api/prompt')).json();
  assert.ok(prompt.system.length > 50);
});

test('OPTIONS 预检 204，未知路径 404', async () => {
  assert.equal((await fetch(base + '/api/analyze', { method: 'OPTIONS' })).status, 204);
  assert.equal((await fetch(base + '/api/nope')).status, 404);
});
