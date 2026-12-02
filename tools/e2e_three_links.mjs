// 三条链路联调 + P0 差异清零：5178 原型 / 5182 Pod2 服务 / 5190 前端。
// 前置：三个服务都已启动（start-pod2.ps1 或手动）。
// 输出：docs/pod2/evidence/e2e-three-links.json + .md
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateResponse } from '../src/pod2/contract.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SAMPLE = fs.readFileSync(path.join(ROOT, 'data/samples/租房合同-含坑.txt'), 'utf8');
const NAME = '租房合同-含坑.txt';
const BASE = {
  prototype: process.env.PROTO_URL || 'http://127.0.0.1:5178',
  service: process.env.POD2_URL || 'http://127.0.0.1:5182',
  ui: process.env.POD2_UI_URL || 'http://127.0.0.1:5190'
};

const results = { generatedAt: new Date().toISOString(), base: BASE, links: {}, diffs: { p0: [], p1: [], info: [] }, checks: [] };

function check(name, ok, detail) {
  results.checks.push({ name, ok, detail });
  if (!ok) results.diffs.p0.push(name + '：' + detail);
  console.log((ok ? '  ✓ ' : '  ✗ ') + name + (detail ? '  ' + detail : ''));
  return ok;
}

async function timed(fn) {
  const t0 = Date.now();
  const value = await fn();
  return { value, ms: Date.now() - t0 };
}

async function getJson(url) {
  const res = await fetch(url, { headers: { accept: 'application/json' } });
  return { status: res.status, body: await res.json() };
}

async function postJson(url, body, headers = {}) {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
}

function findingKeys(findings) {
  return findings.map((f) => [f.ruleId, f.start, f.end, f.severity, f.status].join('|')).sort();
}

function stripVolatile(markdown) {
  return String(markdown)
    .split('\n')
    .filter((line) => !/^- 生成时间：/.test(line))
    // 入口不同导致引擎名不同（direct / pod2-text），属于 P1，不参与 P0 报告比对
    .map((line) => line.replace(/解析引擎 [^，]+，/, '解析引擎 <engine>，'))
    .join('\n')
    .trim();
}

async function main() {
  console.log('三条链路联调：' + new Date().toLocaleString('zh-CN', { hour12: false }));
  console.log('A 原型 5178 / B Pod2 服务 5182 / C 前端 5190\n');

  // ---------- 链路 A：5178 原型 ----------
  console.log('[A] 原型 5178');
  const aHealth = await timed(() => getJson(BASE.prototype + '/api/health'));
  results.links.prototype = { health: { status: aHealth.value.status, ms: aHealth.ms, deps: aHealth.value.body.deps, kb: aHealth.value.body.kb?.size } };
  check('A /api/health 可用', aHealth.value.status === 200 && aHealth.value.body.ok === true, aHealth.ms + 'ms');

  const aRun = await timed(() => postJson(BASE.prototype + '/api/analyze', { text: SAMPLE, filename: NAME }));
  const a = aRun.value.body;
  results.links.prototype.analyze = { status: aRun.value.status, ms: aRun.ms, runId: a.runId, findings: a.findings?.length, grade: a.grade?.level, verified: a.stats?.verified };
  check('A /api/analyze 返回 200', aRun.value.status === 200 && Array.isArray(a.findings), a.findings?.length + ' 条 / ' + a.grade?.level + ' / ' + aRun.ms + 'ms');

  const aReport = await timed(() => fetch(BASE.prototype + '/api/report?id=' + a.runId).then((r) => r.text()));
  results.links.prototype.report = { ms: aReport.ms, chars: aReport.value.length };
  check('A 报告可下载', aReport.value.startsWith('# 合同避坑报告'), aReport.value.length + ' 字');

  // ---------- 链路 B：5182 Pod2 服务 ----------
  console.log('\n[B] Pod2 服务 5182');
  const bHealth = await timed(() => getJson(BASE.service + '/health'));
  const bh = bHealth.value.body;
  results.links.service = { health: { status: bHealth.value.status, ms: bHealth.ms, contract: bh.contract, deps: bh.deps, kb: bh.kb?.size, rules: bh.rules } };
  check('B /health 可用且契约版本 1.0', bHealth.value.status === 200 && bh.contract === '1.0', bHealth.ms + 'ms');
  check('B 依赖状态可见（PDF/DOCX 缺失时明确降级）', typeof bh.deps?.pdfjs === 'boolean', JSON.stringify(bh.deps?.pdfjs) + '/' + JSON.stringify(bh.deps?.jszip));

  const requestId = 'e2e-' + Date.now();
  const bRun = await timed(() => postJson(BASE.service + '/api/analyze', { schemaVersion: '1.0', requestId, filename: NAME, text: SAMPLE }));
  const b = bRun.value.body;
  const bErrors = validateResponse(b);
  results.links.service.analyze = { status: bRun.value.status, ms: bRun.ms, runId: b.runId, findings: b.findings?.length, grade: b.grade?.level, verified: b.stats?.verified, contractErrors: bErrors, timing: b.timing };
  check('B /api/analyze 通过契约校验', bRun.value.status === 200 && bErrors.length === 0, bErrors.slice(0, 2).join('；'));
  check('B 响应带 requestId/runId/timing', b.requestId === requestId && !!b.runId && b.timing?.totalMs >= 0, 'total ' + b.timing?.totalMs + 'ms / ' + b.timing?.stages?.length + ' stages');

  const bReplay = await timed(() => postJson(BASE.service + '/api/analyze', { schemaVersion: '1.0', requestId, filename: NAME, text: SAMPLE }));
  results.links.service.replay = { status: bReplay.value.status, ms: bReplay.ms, cached: bReplay.value.body.cached, sameRunId: bReplay.value.body.runId === b.runId };
  check('B requestId 幂等：同输入返回同一 runId', bReplay.value.body.runId === b.runId && bReplay.value.body.cached === true, bReplay.ms + 'ms');

  const bMock = await timed(() => postJson(BASE.service + '/api/analyze?mode=mock', { text: SAMPLE, filename: NAME, requestId: 'e2e-mock-' + Date.now() }));
  results.links.service.mock = { status: bMock.value.status, ms: bMock.ms, mode: bMock.value.body.mode, findings: bMock.value.body.findings?.length };
  check('B mock 模式毫秒级返回且结构一致', bMock.value.body.mode === 'mock' && bMock.value.body.findings?.length === 28, bMock.ms + 'ms');

  const bReport = await timed(() => fetch(BASE.service + '/api/report?id=' + b.runId).then((r) => r.text()));
  results.links.service.report = { ms: bReport.ms, chars: bReport.value.length };
  check('B 报告可下载', bReport.value.startsWith('# 合同避坑报告'), bReport.value.length + ' 字');

  const audit = await getJson(BASE.service + '/api/audit?limit=20');
  const auditHit = (audit.body.records || []).find((r) => r.requestId === requestId);
  results.links.service.audit = { status: audit.status, hit: !!auditHit, record: auditHit ? { runId: auditHit.runId, inputSha1: auditHit.inputSha1, findings: auditHit.findings, ms: auditHit.ms } : null };
  check('B 审计落库（含 requestId / inputSha1）', !!auditHit && /^[0-9a-f]{40}$/.test(auditHit.inputSha1 || ''), auditHit ? auditHit.runId : '未找到');

  const empty = await postJson(BASE.service + '/api/analyze', { text: '  ' });
  check('B 空正文错误码符合契约（400 EMPTY_TEXT）', empty.status === 400 && empty.body.error?.code === 'EMPTY_TEXT', empty.status + ' ' + empty.body.error?.code);

  const wrongSchema = await postJson(BASE.service + '/api/analyze', { schemaVersion: '2.0', text: SAMPLE });
  check('B 契约版本错误码符合契约（400 UNSUPPORTED_SCHEMA）', wrongSchema.status === 400 && wrongSchema.body.error?.code === 'UNSUPPORTED_SCHEMA', wrongSchema.status + ' ' + wrongSchema.body.error?.code);

  const CLEAN = fs.readFileSync(path.join(ROOT, 'data/samples/租房合同-规范对照.txt'), 'utf8');
  const clean = await postJson(BASE.service + '/api/analyze', { requestId: 'e2e-clean-' + Date.now(), filename: '租房合同-规范对照.txt', text: CLEAN });
  results.links.service.baseline = { clean: { findings: clean.body.findings?.length, grade: clean.body.grade?.level } };
  check('B 基线：规范合同 0 命中、评级 A', clean.body.findings?.length === 0 && clean.body.grade?.level === 'A', clean.body.findings?.length + ' 条 / ' + clean.body.grade?.level);

  const NON_CONTRACT = '会议纪要：今天讨论了排班和下周的值日安排，参会 5 人，结论是下周一提交表格。';
  const nonContract = await postJson(BASE.service + '/api/analyze', { requestId: 'e2e-noncontract-' + Date.now(), filename: 'meeting.txt', text: NON_CONTRACT });
  results.links.service.baseline.nonContract = { findings: nonContract.body.findings?.length, grade: nonContract.body.grade?.level };
  check('B 基线：非租赁短文本 0 命中、评级 ?', nonContract.body.findings?.length === 0 && nonContract.body.grade?.level === '?', nonContract.body.findings?.length + ' 条 / ' + nonContract.body.grade?.level);

  // ---------- 链路 C：5190 前端 ----------
  console.log('\n[C] 前端 5190');
  const cIndex = await timed(() => fetch(BASE.ui + '/').then((r) => r.text()));
  results.links.ui = { index: { ms: cIndex.ms, hasTitle: /<title>[^<]*合同避坑助手/.test(cIndex.value), chars: cIndex.value.length } };
  check('C 页面可打开（同源 /api）', /<title>[^<]*合同避坑助手/.test(cIndex.value), cIndex.value.length + ' 字');

  const cHealth = await getJson(BASE.ui + '/api/health');
  check('C /api/health 经 5190 代理到 5182', cHealth.status === 200 && cHealth.body.contract === '1.0', cHealth.status + ' ' + cHealth.body.service);
  results.links.ui.health = { status: cHealth.status, upstream: cHealth.body.service };

  const cRun = await timed(() => postJson(BASE.ui + '/api/analyze', { schemaVersion: '1.0', requestId: 'e2e-ui-' + Date.now(), filename: NAME, text: SAMPLE }));
  const c = cRun.value.body;
  check('C /api/analyze 经代理返回契约结构', cRun.value.status === 200 && validateResponse(c).length === 0, c.findings?.length + ' 条 / ' + cRun.ms + 'ms');
  const cReport = await fetch(BASE.ui + '/api/report?id=' + c.runId).then((r) => r.text());
  check('C 报告经代理可下载', cReport.startsWith('# 合同避坑报告'), cReport.length + ' 字');

  // ---------- 差异对比 ----------
  console.log('\n[Diff] A 原型 vs B 服务');
  const aKeys = findingKeys(a.findings || []);
  const bKeys = findingKeys(b.findings || []);
  const onlyA = aKeys.filter((k) => !bKeys.includes(k));
  const onlyB = bKeys.filter((k) => !aKeys.includes(k));
  results.diffs.comparison = { findingsA: aKeys.length, findingsB: bKeys.length, onlyA, onlyB, gradeA: a.grade?.level, gradeB: b.grade?.level, verifiedA: a.stats?.verified, verifiedB: b.stats?.verified, charsA: a.document?.chars, charsB: b.document?.chars };
  check('P0 命中条目一致（ruleId+偏移+等级+校验态）', onlyA.length === 0 && onlyB.length === 0, 'A 独有 ' + onlyA.length + ' / B 独有 ' + onlyB.length);
  check('P0 评级一致', a.grade?.level === b.grade?.level, a.grade?.level + ' vs ' + b.grade?.level);
  check('P0 双校验通过数一致', a.stats?.verified === b.stats?.verified, a.stats?.verified + ' vs ' + b.stats?.verified);
  const sameReport = stripVolatile(aReport.value) === stripVolatile(bReport.value);
  check('P0 报告正文一致（去掉生成时间行）', sameReport, sameReport ? '逐字一致' : '存在差异');
  results.diffs.info.push('A 原型 /api/health；B 服务 /health 与 /api/health 双路径，字段多 contract/timeoutMs/uptimeSec');
  results.diffs.info.push('B 增加 schemaVersion/requestId/timing/cached 字段，A 无（P1，已在契约文档登记）');
  results.diffs.info.push('A 同源提供静态页；B 静态页拆到 5190，5182 只做 API');

  const failed = results.checks.filter((item) => !item.ok);
  results.verdict = failed.length === 0 ? 'PASS' : 'FAIL';
  results.summary = { checks: results.checks.length, passed: results.checks.length - failed.length, failed: failed.length, p0: results.diffs.p0.length };

  const dir = path.join(ROOT, 'docs', 'pod2', 'evidence');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'e2e-three-links.json'), JSON.stringify(results, null, 2), 'utf8');

  const md = [
    '# 三条链路联调证据',
    '',
    '- 时间：' + results.generatedAt,
    '- 链路：A 原型 5178 ｜ B Pod2 服务 5182 ｜ C 前端 5190',
    '- 结论：**' + results.verdict + '**（' + results.summary.passed + '/' + results.summary.checks + ' 项通过，P0 差异 ' + results.summary.p0 + ' 条）',
    '',
    '| 检查项 | 结果 | 细节 |',
    '| --- | --- | --- |',
    ...results.checks.map((item) => '| ' + item.name + ' | ' + (item.ok ? '✅' : '❌') + ' | ' + String(item.detail || '').replace(/\|/g, '/') + ' |'),
    '',
    '## 关键数字',
    '',
    '| 指标 | A 原型 5178 | B 服务 5182 |',
    '| --- | --- | --- |',
    '| 命中条数 | ' + aKeys.length + ' | ' + bKeys.length + ' |',
    '| 评级 | ' + a.grade?.level + ' | ' + b.grade?.level + ' |',
    '| 双校验通过 | ' + a.stats?.verified + ' | ' + b.stats?.verified + ' |',
    '| 报告字数 | ' + aReport.value.length + ' | ' + bReport.value.length + ' |',
    '| 端到端耗时 | ' + aRun.ms + 'ms | ' + bRun.ms + 'ms |',
    '',
    '## 已登记的差异（P1，不影响 P0 结论）',
    '',
    ...results.diffs.info.map((line) => '- ' + line),
    '',
    '> 证据 JSON：`docs/pod2/evidence/e2e-three-links.json`（含每一项的状态码、耗时、runId 与审计记录）'
  ].join('\n');
  fs.writeFileSync(path.join(dir, 'e2e-three-links.md'), md, 'utf8');

  console.log('\n结论：' + results.verdict + '（' + results.summary.passed + '/' + results.summary.checks + ' 项通过，P0 差异 ' + results.summary.p0 + ' 条）');
  console.log('证据：docs/pod2/evidence/e2e-three-links.json / .md');
  process.exitCode = results.verdict === 'PASS' ? 0 : 1;
}

main().catch((error) => {
  console.error('联调脚本失败：', error);
  process.exitCode = 1;
});
