// 性能压测：对运行中的 5182 发 N 次真实审查，统计 P50/P95/最大值。
// 目标：离线 P95 ≤ 2000ms（契约文档 6.2）。输出 docs/pod2/evidence/bench.json
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SAMPLE = fs.readFileSync(path.join(ROOT, 'data/samples/租房合同-含坑.txt'), 'utf8');
const URL_ANALYZE = (process.env.POD2_URL || 'http://127.0.0.1:5182') + '/api/analyze';
const ROUNDS = Number(process.env.BENCH_ROUNDS || 30);
const TARGET_P95 = 2000;

function percentile(values, p) {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}

const latencies = [];
const failures = [];
for (let i = 0; i < ROUNDS; i += 1) {
  const t0 = Date.now();
  try {
    const res = await fetch(URL_ANALYZE, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ schemaVersion: '1.0', requestId: 'bench-' + Date.now() + '-' + i, filename: 'bench.txt', text: SAMPLE })
    });
    const body = await res.json();
    if (res.status !== 200 || !Array.isArray(body.findings)) failures.push({ i, status: res.status, error: body.error });
    latencies.push(Date.now() - t0);
  } catch (error) {
    failures.push({ i, error: error.message });
  }
  process.stdout.write('\r' + (i + 1) + '/' + ROUNDS + ' 已完成，最新 ' + latencies[latencies.length - 1] + 'ms   ');
}
process.stdout.write('\n');

const report = {
  generatedAt: new Date().toISOString(),
  target: { p95Ms: TARGET_P95 },
  rounds: ROUNDS,
  ok: failures.length === 0,
  failures,
  latencyMs: {
    min: Math.min(...latencies),
    p50: percentile(latencies, 50),
    p95: percentile(latencies, 95),
    max: Math.max(...latencies),
    avg: Number((latencies.reduce((a, b) => a + b, 0) / latencies.length).toFixed(1))
  }
};
report.verdict = report.ok && report.latencyMs.p95 <= TARGET_P95 ? 'PASS' : 'FAIL';

const dir = path.join(ROOT, 'docs', 'pod2', 'evidence');
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, 'bench.json'), JSON.stringify(report, null, 2), 'utf8');
fs.writeFileSync(
  path.join(dir, 'bench.md'),
  [
    '# 性能压测',
    '',
    '- 时间：' + report.generatedAt,
    '- 目标：离线 P95 ≤ ' + TARGET_P95 + 'ms；轮次：' + ROUNDS + '；入参：含坑合同 TXT（约 3.6KB / 13 条款 / 28 命中）',
    '- 结论：**' + report.verdict + '**',
    '',
    '| 指标 | 数值 |',
    '| --- | --- |',
    '| P50 | ' + report.latencyMs.p50 + ' ms |',
    '| P95 | ' + report.latencyMs.p95 + ' ms |',
    '| 平均 | ' + report.latencyMs.avg + ' ms |',
    '| 最大 | ' + report.latencyMs.max + ' ms |',
    '| 失败 | ' + failures.length + ' |'
  ].join('\n'),
  'utf8'
);
console.log(JSON.stringify(report.latencyMs), report.verdict);
