// 后端链路联调：5180 Pod1 后端 → 5182 Pod2 服务（ANALYZE_MODE=remote），
// 并验证 5190 前端把 /api/v1/* 代理到后端。
// 前置：node src/pod2/server.mjs（5182）+ backend/node server.mjs（5180，ANALYZE_MODE=remote）+ tools/serve_ui.mjs（5190）
// 输出：docs/pod2/evidence/backend-chain.json / .md
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SAMPLE = fs.readFileSync(path.join(ROOT, 'data/samples/租房合同-含坑.txt'), 'utf8');
const BASE = {
  backend: process.env.BACKEND_URL || 'http://127.0.0.1:5180',
  pod2: process.env.POD2_URL || 'http://127.0.0.1:5182',
  ui: process.env.POD2_UI_URL || 'http://127.0.0.1:5190'
};

const results = { generatedAt: new Date().toISOString(), base: BASE, checks: [], steps: {} };
function check(name, ok, detail) {
  results.checks.push({ name, ok, detail });
  console.log((ok ? '  ✓ ' : '  ✗ ') + name + (detail ? '  ' + detail : ''));
  return ok;
}
async function postJson(url, body) {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
}
async function getJson(url) {
  const res = await fetch(url);
  return { status: res.status, body: await res.json() };
}

async function main() {
  console.log('后端链路联调：5180 → 5182（' + new Date().toLocaleString('zh-CN', { hour12: false }) + '）\n');

  const health = await getJson(BASE.backend + '/health');
  results.steps.health = { status: health.status, pod2: health.body.pod2 };
  check('后端 /health 可访问', health.status === 200 && health.body.ok === true, health.status);
  check('后端已切到 remote 且指向 5182', health.body.pod2?.mode === 'remote' && String(health.body.pod2?.baseUrl).includes('5182'), JSON.stringify(health.body.pod2));

  const created = await postJson(BASE.backend + '/api/v1/documents', { text: SAMPLE, filename: '租房合同-含坑.txt' });
  results.steps.create = { status: created.status, id: created.body.document?.id, deduped: created.body.deduped };
  check('POST /api/v1/documents 收文本 → 201', created.status === 201 && !!created.body.document?.id, created.body.document?.id);

  const docId = created.body.document?.id;
  const analyzed = await postJson(BASE.backend + '/api/v1/documents/' + docId + '/analyze', {});
  const analysis = analyzed.body.analysis || {};
  results.steps.analyze = {
    status: analyzed.status,
    runId: analysis.runId,
    requestId: analysis.requestId,
    grade: analysis.grade?.level,
    findings: analysis.findings?.length,
    verified: analysis.stats?.verified,
    chars: analysis.document?.chars,
    clauses: analyzed.body.preprocessed?.clauses?.length,
    steps: (analyzed.body.steps || []).map((s) => s.name + (s.owner ? '/' + s.owner : ''))
  };
  check('POST /:id/analyze 端到端 → 200', analyzed.status === 200 && !!analysis.runId, analyzed.status + ' ' + analysis.runId);
  check('Pod2 真实结果透传：28 命中 / D / 28 校验', analysis.findings?.length === 28 && analysis.grade?.level === 'D' && analysis.stats?.verified === 28,
    `${analysis.findings?.length} 条 / ${analysis.grade?.level} / ${analysis.stats?.verified}`);
  check('报告正文随链路返回', String(analysis.report || '').startsWith('# 合同避坑报告'), String(analysis.report || '').length + ' 字');
  check('后端步骤里出现 Pod2 风险识别', (analyzed.body.steps || []).some((s) => s.owner === 'Pod2'), (analyzed.body.steps || []).map((s) => s.name).join(' → '));

  const audit = await getJson(BASE.pod2 + '/api/audit?limit=20');
  const hit = (audit.body.records || []).find((r) => r.runId === analysis.runId);
  results.steps.audit = hit ? { runId: hit.runId, requestId: hit.requestId, findings: hit.findings, ms: hit.ms } : null;
  check('Pod2 侧审计能对上本次 runId', !!hit, hit ? hit.requestId : '未找到');

  // 经 5190 前端代理再走一遍，验证 /api/v1/* 路由
  const proxied = await postJson(BASE.ui + '/api/v1/documents', { text: SAMPLE, filename: 'proxy.txt' });
  check('5190 把 /api/v1/documents 代理到后端', proxied.status === 201 && !!proxied.body.document?.id, proxied.body.document?.id);
  const proxiedAnalyze = await postJson(BASE.ui + '/api/v1/documents/' + proxied.body.document?.id + '/analyze', {});
  const p2 = proxiedAnalyze.body.analysis || {};
  results.steps.proxy = { status: proxiedAnalyze.status, runId: p2.runId, findings: p2.findings?.length, grade: p2.grade?.level };
  check('5190 代理链路也拿到 Pod2 结果', proxiedAnalyze.status === 200 && p2.findings?.length === 28 && p2.grade?.level === 'D', `${p2.findings?.length} 条 / ${p2.grade?.level}`);

  const failed = results.checks.filter((item) => !item.ok);
  results.verdict = failed.length ? 'FAIL' : 'PASS';
  results.summary = { checks: results.checks.length, passed: results.checks.length - failed.length, failed: failed.length };

  const dir = path.join(ROOT, 'docs', 'pod2', 'evidence');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'backend-chain.json'), JSON.stringify(results, null, 2), 'utf8');
  fs.writeFileSync(
    path.join(dir, 'backend-chain.md'),
    [
      '# 后端 → Pod2 链路证据',
      '',
      '- 时间：' + results.generatedAt,
      '- 链路：前端 5190 ──/api/v1/*──▶ 后端 5180 ──/api/analyze──▶ Pod2 5182',
      '- 结论：**' + results.verdict + '**（' + results.summary.passed + '/' + results.summary.checks + ' 项通过）',
      '',
      '| 检查项 | 结果 | 细节 |',
      '| --- | --- | --- |',
      ...results.checks.map((item) => '| ' + item.name + ' | ' + (item.ok ? '✅' : '❌') + ' | ' + String(item.detail || '').replace(/\|/g, '/') + ' |'),
      '',
      '## 透传数字',
      '',
      '| 项 | 值 |',
      '| --- | --- |',
      '| runId | ' + analysis.runId + ' |',
      '| 命中 / 评级 | ' + analysis.findings?.length + ' / ' + analysis.grade?.level + ' |',
      '| 双校验通过 | ' + analysis.stats?.verified + ' |',
      '| 条款数 | ' + analyzed.body.preprocessed?.clauses?.length + ' |',
      '| 步骤 | ' + (analyzed.body.steps || []).map((s) => s.name).join(' → ') + ' |'
    ].join('\n'),
    'utf8'
  );

  console.log('\n结论：' + results.verdict + '（' + results.summary.passed + '/' + results.summary.checks + ' 项）');
  console.log('证据：docs/pod2/evidence/backend-chain.json / .md');
  process.exitCode = results.verdict === 'PASS' ? 0 : 1;
}

main().catch((error) => {
  console.error('后端链路联调失败：', error);
  process.exitCode = 1;
});
