// 生成契约 fixture：用真实引擎跑一遍「含坑合同」，把结果冻结成 mock 响应。
// 用法：node tools/make_fixture.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeContract } from '../src/pod2/service.mjs';
import { CONTRACT_VERSION, validateResponse } from '../src/pod2/contract.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIX = path.join(ROOT, 'tests', 'fixtures', 'pod2');
fs.mkdirSync(FIX, { recursive: true });

const sample = path.join(ROOT, 'data', 'samples', '租房合同-含坑.txt');
const text = fs.readFileSync(sample, 'utf8');
const request = {
  schemaVersion: CONTRACT_VERSION,
  requestId: 'fixture-request-0001',
  filename: '租房合同-含坑.txt',
  text
};

const payload = await analyzeContract(request, { mode: 'real' });

// 冻结：把运行期随机量换成固定值，保证 fixture 可复现
payload.runId = 'fixture-run-0001';
payload.requestId = request.requestId;
payload.cached = false;
payload.mode = 'real';
payload.timing.totalMs = 0;
payload.timing.stages = payload.timing.stages.map((stage) => ({ ...stage, ms: 0 }));

const errors = validateResponse(payload);
if (errors.length) {
  console.error('fixture 未通过契约校验：', errors);
  process.exit(1);
}

fs.writeFileSync(path.join(FIX, 'analyze.request.json'), JSON.stringify(request, null, 2), 'utf8');
fs.writeFileSync(path.join(FIX, 'analyze.response.json'), JSON.stringify(payload, null, 2), 'utf8');
console.log('fixture 已生成：');
console.log('  tests/fixtures/pod2/analyze.request.json  ', Buffer.byteLength(JSON.stringify(request)), 'bytes');
console.log('  tests/fixtures/pod2/analyze.response.json ', Buffer.byteLength(JSON.stringify(payload)), 'bytes');
console.log('  命中', payload.findings.length, '条｜评级', payload.grade.level, '｜校验通过', payload.stats.verified, '｜法规', payload.knowledge.size, '条');
