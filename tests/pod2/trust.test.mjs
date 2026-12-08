// 可信校验 & 隐私保护单元测试（主责：肖启阳）
// 覆盖：双引用校验 v2 + 偏移回定位 + 条号/来源一致性 + 三态状态机 +
//       5 类等长 PII 脱敏 + 防误伤 + 审计日志 v2 轮转 + 隐私与免责声明扫描。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  TRUST_VERSION,
  AUDIT_VERSION,
  maskPii,
  maskPiiDeep,
  detectPii,
  sanitizeLog,
  locateQuote,
  verify,
  audit,
  rotateAudit,
  readAudit,
  saveArtifact,
  checkDisclaimer,
  scanPrivacy
} from '../../src/pod2/trust.mjs';
import { kbEntry } from '../../src/pod2/kb.mjs';
import { analyzeContract, resetIdempotencyCache } from '../../src/pod2/service.mjs';
import { review } from '../../src/pipeline.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FIXTURE_REQ = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/pod2/analyze.request.json'), 'utf8'));
const FIXTURE_RES = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/fixtures/pod2/analyze.response.json'), 'utf8'));

function makeSampleFinding(overrides = {}) {
  const law = kbEntry('MFZ-705');
  return {
    id: 'R-TEST@0',
    ruleId: 'R-TEST',
    name: '测试风险',
    category: '期限',
    severity: 'mid',
    clauseId: 'C2',
    clauseHeading: '第二条 租赁期限',
    start: 0,
    end: 0,
    evidence: '租赁期共25年',
    plain: '租期超过 20 年的部分不受法律保护。',
    why: '民法典对租赁期限有法定上限。',
    fix: '将租期修改为不超过 20 年。',
    citations: [{ via: 'rule', entry: { ...law } }],
    source: 'rules',
    ...overrides
  };
}

// ============================================================================
// 1. 双引用校验 v2 + 偏移回定位 + 状态机
// ============================================================================

test('T1-1 冻结 fixture 28 条结论全部通过双引用 v2 校验', () => {
  assert.equal(TRUST_VERSION, '2.0');
  const { findings, stats } = verify({
    findings: FIXTURE_RES.findings,
    text: FIXTURE_REQ.text,
    clauses: FIXTURE_RES.document.clauses
  });
  assert.equal(findings.length, 28);
  assert.equal(stats.total, 28);
  assert.equal(stats.verified, 28);
  assert.equal(stats.needsReview, 0);
  assert.equal(stats.rejected, 0);
  assert.ok(stats.pendingExpertReview.includes('ZLFW-2'));
  for (const f of findings) {
    assert.equal(f.status, 'verified');
    assert.equal(f.checks.quoteOk, true);
    assert.equal(f.checks.offsetOk, true);
    assert.equal(f.checks.allCitationsConsistent, true);
    assert.deepEqual(f.checks.reasons, []);
  }
});

test('T1-2 原文偏移缺失或错位时自动回定位，并优先在所属条款内定位', () => {
  const text = '第一条 租金\n押金一律不予退还。\n第二条 违约\n若中途退租，押金一律不予退还。';
  const clauses = [
    { id: 'C1', heading: '第一条 租金', start: 0, end: 17 },
    { id: 'C2', heading: '第二条 违约', start: 17, end: text.length }
  ];
  const law = kbEntry('MFZ-497');
  const finding = makeSampleFinding({
    clauseId: 'C2',
    start: 999,
    end: 1005,
    evidence: '押金一律不予退还',
    citations: [{ via: 'rule', entry: { ...law } }]
  });
  const { findings, stats } = verify({ findings: [finding], text, clauses });
  const res = findings[0];
  assert.equal(res.status, 'verified');
  assert.equal(res.checks.relocated, true);
  assert.equal(stats.relocated, 1);
  assert.ok(res.start >= clauses[1].start && res.end <= clauses[1].end, '应优先定位到 C2 条款内');
  assert.equal(text.slice(res.start, res.end), '押金一律不予退还');
});

test('T1-3 locateQuote 忽略换行与空白差异精确定位', () => {
  const text = '第一条\n押金  6000元\n并一次性支付全年租金。';
  const hit = locateQuote(text, '押金6000元并一次性支付');
  assert.ok(hit);
  assert.equal(text.slice(hit.start, hit.end).replace(/\s+/g, ''), '押金6000元并一次性支付');
});

test('T1-4 法条存在性、来源与条号一致性校验：编造 ID / 篡改条号 / 篡改来源均被拦截为 rejected', () => {
  const text = '第二条 租赁期限\n租赁期共25年。';
  const realLaw = kbEntry('MFZ-705');
  const cases = [
    makeSampleFinding({
      citations: [{ via: 'llm', entry: { id: 'FAKE-999', source: '《编造法》', article: '第一条', text: '假法条' } }]
    }),
    makeSampleFinding({
      citations: [{ via: 'llm', entry: { ...realLaw, article: '第九百九十九条' } }]
    }),
    makeSampleFinding({
      citations: [{ via: 'llm', entry: { ...realLaw, source: '《中华人民共和国编造法典》' } }]
    })
  ];
  const { findings, stats } = verify({ findings: cases, text });
  assert.equal(stats.rejected, 3);
  assert.equal(findings[0].status, 'rejected');
  assert.equal(findings[0].citations[0].issue, 'unknown_kb_id');
  assert.equal(findings[1].status, 'rejected');
  assert.equal(findings[1].citations[0].issue, 'article_mismatch');
  assert.equal(findings[2].status, 'rejected');
  assert.equal(findings[2].citations[0].issue, 'source_mismatch');
});

test('T1-5 状态机：区分 verified / needs_review / rejected 及原因记录', () => {
  const text = '第二条 租赁期限\n租赁期共25年，押金6000元。';
  const realLaw = kbEntry('MFZ-705');

  const cases = [
    // 1) 原文存在 + 0 法条 → needs_review
    makeSampleFinding({ id: 'c1', citations: [] }),
    // 2) 原文存在 + 1 条有效法条 + 1 条无效法条 → needs_review
    makeSampleFinding({
      id: 'c2',
      citations: [
        { via: 'rule', entry: { ...realLaw } },
        { via: 'llm', entry: { id: 'NOPE-1', source: '假法', article: '第1条' } }
      ]
    }),
    // 3) 原文编造 + 有效法条 → needs_review
    makeSampleFinding({ id: 'c3', evidence: '合同中根本不存在的一句话' }),
    // 4) 原文编造 + 0 法条 → rejected
    makeSampleFinding({ id: 'c4', evidence: '合同中根本不存在的一句话', citations: [] }),
    // 5) 空 evidence → rejected
    makeSampleFinding({ id: 'c5', evidence: '   ' }),
    // 6) LLM 伪造缺失条款 → needs_review
    makeSampleFinding({ id: 'c6', source: 'llm', evidence: '（全文未见与「押金退还」对应的约定）' }),
    // 7) 缺失建议改法 fix → needs_review
    makeSampleFinding({ id: 'c7', fix: '' })
  ];

  const { findings, stats } = verify({ findings: cases, text });
  assert.equal(findings[0].status, 'needs_review');
  assert.ok(findings[0].checks.reasons.includes('no_citations'));

  assert.equal(findings[1].status, 'needs_review');
  assert.equal(findings[1].checks.validCitationCount, 1);

  assert.equal(findings[2].status, 'needs_review');
  assert.ok(findings[2].checks.reasons.includes('quote_not_found'));

  assert.equal(findings[3].status, 'rejected');
  assert.equal(findings[4].status, 'rejected');
  assert.ok(findings[4].checks.reasons.includes('empty_evidence'));

  assert.equal(findings[5].status, 'needs_review');
  assert.ok(findings[5].checks.reasons.includes('llm_absence_disallowed'));

  assert.equal(findings[6].status, 'needs_review');
  assert.ok(findings[6].checks.reasons.includes('incomplete_explanation'));

  assert.equal(stats.verified, 0);
  assert.equal(stats.needsReview, 5);
  assert.equal(stats.rejected, 2);
});

test('T1-6 pending 法条防绕过：入参篡改 review=reviewed 仍按实时知识库披露', () => {
  const text = '第一条 房屋情况\n无不动产权证书。';
  const pendingLaw = kbEntry('ZLFW-2');
  assert.equal(pendingLaw.review, 'pending');
  const finding = makeSampleFinding({
    evidence: '无不动产权证书',
    citations: [{ via: 'rule', entry: { ...pendingLaw, review: 'reviewed' } }]
  });
  const { findings, stats } = verify({ findings: [finding], text });
  assert.equal(findings[0].status, 'verified');
  assert.ok(findings[0].checks.pendingExpertReview.includes('ZLFW-2'));
  assert.ok(stats.pendingExpertReview.includes('ZLFW-2'));
});

// ============================================================================
// 2. PII 脱敏 v2（5 类 + 等长 + 防误伤 + 深度脱敏 + 日志脱敏）
// ============================================================================

test('T2-1 5 类 PII 全部脱敏且严格保持字符串等长', () => {
  const samples = [
    ['idCard', '身份证号11010119900101123X请核对', '11010119900101123X', /110101\*{8}123X/],
    ['phone-plain', '手机号13800138000联系', '13800138000', /138\*{4}8000/],
    ['phone-dash', '电话 139-1234-5678 联系', '139-1234-5678', /139-\*{4}-5678/],
    ['bank-plain', '银行卡 6222021234567890123 转账', '6222021234567890123', /6222\*{11}0123/],
    ['bank-space', '收款卡 6228 4800 1234 5678 户名', '6228 4800 1234 5678', /6228 \*{4} \*{4} 5678/],
    ['email', '邮箱 zhangsan@example.com 查收', 'zhangsan@example.com', /zh\*{6}@example\.com/],
    ['address-1', '坐落于北京市朝阳区建国路88号院3号楼2单元1502室出租', '88号院3号楼2单元1502室', /建国路\*\*号院\*号楼\*单元\*{4}室/],
    ['address-2', '某市某区某路123号502室出租', '123号502室', /某路\*{3}号\*{3}室/]
  ];
  for (const [label, input, rawSecret, pattern] of samples) {
    const out = maskPii(input);
    assert.equal(out.length, input.length, `${label} 必须严格等长`);
    assert.ok(!out.includes(rawSecret), `${label} 不得残留明文`);
    assert.match(out, pattern, `${label} 掩码格式应符合预期`);
    assert.equal(detectPii(out).count, 0, `${label} 脱敏后 detectPii 应为 0 命中`);
  }
});

test('T2-2 防误伤负样本：金额、日期、文号、产权证号、公司名与 SHA1 不被误脱敏', () => {
  const safeTexts = [
    '月租金人民币2000元，押金6000元，全年24000元，建筑面积56平方米。',
    '租赁期自2026年10月1日起至2027年9月30日止，区间20261001-20270930。',
    '依据法释〔2009〕11号第二条、建房规〔2019〕2号第三条执行。',
    '出租方（甲方）：某某公寓管理有限公司，不动产权证书号 某(2020)某区不动产权第0088123号。',
    '服务版本：pod2-contract-service@1.0.0，摘要：a94a8fe5ccb19ba61c4c0873d391e987982fbbd3。'
  ];
  for (const text of safeTexts) {
    assert.equal(maskPii(text), text, '安全文本不应被改写：' + text);
    assert.equal(detectPii(text).count, 0, '安全文本 detectPii 应为 0：' + text);
  }
});

test('T2-3 maskPiiDeep 与 sanitizeLog 正常工作并保护哈希键', () => {
  const input = {
    inputSha1: 'a94a8fe5ccb19ba61c4c0873d391e987982fbbd3',
    filename: '张三_13800138000_合同.txt',
    nested: { email: 'abc@test.com', list: ['建国路88号502室'] }
  };
  const masked = maskPiiDeep(input);
  assert.equal(masked.inputSha1, input.inputSha1);
  assert.ok(!masked.filename.includes('13800138000'));
  assert.equal(masked.nested.email, 'ab*@test.com');
  assert.equal(masked.nested.list[0], '建国路**号***室');

  const logLine = sanitizeLog('GET /api/sample?phone=13800138000\nINJECTED email=a@b.cn');
  assert.ok(!logLine.includes('\n'));
  assert.ok(!logLine.includes('13800138000'));
  assert.ok(!logLine.includes('a@b.cn'));
  assert.equal(maskPii('a@b.cn'), '*@b.cn');
  assert.equal(maskPii('ab@b.cn'), 'a*@b.cn');
  assert.equal(maskPii(''), '');
  assert.equal(maskPii(null), '');
  // Luhn 校验与账户上下文银行卡识别
  assert.match(maskPii('收款账号 7992739871312345 户名王某'), /7992\*{8}2345/);
  assert.match(maskPii('开户行银行卡 1000000000000001 请汇款'), /1000\*{8}0001/);
  // detectPii 对 5 类 PII 同时检出
  const det = detectPii(
    '邮箱 a@b.cn，身份证 110101199001011234，银行卡 6222021234567890123，手机 13800138000，地址 建国路88号502室'
  );
  assert.equal(det.count, 5);
  assert.equal(det.byType.email, 1);
  assert.equal(det.byType.idCard, 1);
  assert.equal(det.byType.bankCard, 1);
  assert.equal(det.byType.phone, 1);
  assert.equal(det.byType.address, 1);
  assert.equal(detectPii('').count, 0);
});

test('T1-7 缺失条款类偏移回定位与异常 citation 边界', () => {
  const text = '第一条 房屋情况\n出租房屋位于某处。';
  const clauses = [{ id: 'C1', heading: '第一条 房屋情况', start: 0, end: text.length }];
  const law = kbEntry('MFZ-705');
  const absenceWithClause = makeSampleFinding({
    clauseId: 'C1',
    start: 0,
    end: 0,
    evidence: '（全文未见与「退还押金」对应的约定）',
    citations: [{ via: 'rule', entry: { ...law } }]
  });
  const absenceWithoutClause = makeSampleFinding({
    clauseId: 'MISSING',
    start: -1,
    end: -1,
    evidence: '（全文未见与「维修」对应的约定）',
    citations: [{ via: 'rule', entry: { ...law } }]
  });
  const missingCitationId = makeSampleFinding({
    evidence: '出租房屋位于某处',
    citations: [{ via: 'llm', entry: {} }]
  });
  const { findings } = verify({ findings: [absenceWithClause, absenceWithoutClause, missingCitationId], text, clauses });
  assert.equal(findings[0].status, 'verified');
  assert.equal(findings[0].checks.relocated, true);
  assert.equal(findings[0].end, text.length);
  assert.equal(findings[1].status, 'verified');
  assert.equal(findings[1].checks.relocated, true);
  assert.equal(findings[2].status, 'rejected');
  assert.equal(findings[2].citations[0].issue, 'missing_id');
  assert.equal(locateQuote(text, ''), null);
  assert.equal(locateQuote(text, '完全找不到'), null);
});

// ============================================================================
// 3. 审计日志 v2 + 轮转 + 隐私与免责声明扫描
// ============================================================================

test('T3-1 审计日志 v2：禁存正文、脱敏元数据、按大小轮转与跨归档读取', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pod2-audit-'));
  try {
    for (let i = 1; i <= 5; i += 1) {
      audit(
        {
          runId: `run-00${i}`,
          requestId: `req-0000000${i}`,
          filename: `合同_${i}_13800138000.txt`,
          text: '严禁落盘的合同全文 110101199001011234',
          report: '# 严禁落盘的报告全文',
          findings: i
        },
        { dir: tmpDir, maxBytes: 220, retentionDays: 30 }
      );
    }
    const files = fs.readdirSync(tmpDir);
    assert.ok(files.includes('audit.jsonl'));
    assert.ok(files.some((f) => /^audit-\d{8}/.test(f)), '超过 maxBytes 后应生成轮转归档文件');

    const records = readAudit(10, { dir: tmpDir });
    assert.equal(records.length, 5, 'readAudit 应跨活跃文件与归档读出全部 5 条');
    assert.equal(records[0].runId, 'run-005', '应按最新倒序排列');
    assert.equal(records[4].runId, 'run-001');
    for (const r of records) {
      assert.equal(r.auditVersion, AUDIT_VERSION);
      assert.equal(r.piiMasked, true);
      assert.equal(r.text, undefined, '绝不能落盘 text');
      assert.equal(r.report, undefined, '绝不能落盘 report');
      assert.ok(!String(r.filename).includes('13800138000'), 'filename 应已脱敏');
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('T3-2 审计日志按天轮转与 30 天过期归档自动清理', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pod2-audit-rot-'));
  try {
    const active = path.join(tmpDir, 'audit.jsonl');
    const oldArchive = path.join(tmpDir, 'audit-20260101.jsonl');
    const recentArchive = path.join(tmpDir, 'audit-20261201.jsonl');
    fs.writeFileSync(active, '{"runId":"yesterday"}\n', 'utf8');
    fs.writeFileSync(oldArchive, '{"runId":"expired"}\n', 'utf8');
    fs.writeFileSync(recentArchive, '{"runId":"recent"}\n', 'utf8');

    const now = new Date('2026-12-08T10:00:00Z');
    const yesterday = new Date('2026-12-07T10:00:00Z');
    const fortyDaysAgo = new Date('2026-10-20T10:00:00Z');
    const fiveDaysAgo = new Date('2026-12-03T10:00:00Z');
    fs.utimesSync(active, yesterday, yesterday);
    fs.utimesSync(oldArchive, fortyDaysAgo, fortyDaysAgo);
    fs.utimesSync(recentArchive, fiveDaysAgo, fiveDaysAgo);

    const rot = rotateAudit({ dir: tmpDir, retentionDays: 30, now });
    assert.equal(rot.rotated, true);
    assert.ok(rot.archiveFile && rot.archiveFile.includes('audit-20261207.jsonl'));
    assert.equal(rot.pruned.length, 1);
    assert.equal(fs.existsSync(oldArchive), false, '超 30 天归档应被清理');
    assert.equal(fs.existsSync(recentArchive), true, '30 天内归档应保留');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('T3-3 checkDisclaimer 与 scanPrivacy：检出泄露与缺失，合规产物返回 PASS', () => {
  assert.equal(checkDisclaimer('无免责说明的报告').ok, false);
  assert.equal(
    checkDisclaimer('本报告不构成法律意见。以下法条待复核。', { pendingExpertReview: ['ZLFW-2'] }).ok,
    true
  );
  assert.equal(
    checkDisclaimer('本报告不构成法律意见。', { pendingExpertReview: ['ZLFW-2'] }).ok,
    false
  );

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pod2-scan-'));
  try {
    // 先写合规的 4 类产物
    saveArtifact('ok.report.md', '# 合同避坑报告\n坐落于朝阳区建国路88号502室，联系 13800138000。\n本报告不构成法律意见。', { dir: tmpDir });
    saveArtifact(
      'ok.result.json',
      JSON.stringify({ report: '# 报告\n本报告不构成法律意见。', stats: { pendingExpertReview: [] } }),
      { dir: tmpDir }
    );
    audit({ runId: 'r1', filename: 'ok_13800138000.txt' }, { dir: tmpDir });
    fs.writeFileSync(path.join(tmpDir, 'app.log'), sanitizeLog('user=test@example.com card=6222021234567890123') + '\n', 'utf8');

    const passScan = scanPrivacy({ dir: tmpDir });
    assert.equal(passScan.verdict, 'PASS');
    assert.equal(passScan.summary.filesScanned, 4);
    assert.equal(passScan.summary.piiHits, 0);
    assert.equal(passScan.summary.disclaimerFailures, 0);
    assert.equal(passScan.summary.forbiddenAuditKeys, 0);

    // 注入一条未脱敏日志、一条含违禁正文字段的审计与损坏 JSON，验证全量检出
    const extraLog = path.join(tmpDir, 'extra.txt');
    fs.writeFileSync(extraLog, 'raw phone 13800138000 and email bad@corp.com\n', 'utf8');
    fs.writeFileSync(path.join(tmpDir, 'bad.result.json'), '{broken json', 'utf8');
    fs.appendFileSync(path.join(tmpDir, 'audit.jsonl'), JSON.stringify({ runId: 'bad', text: 'leaked body' }) + '\n', 'utf8');
    saveArtifact('raw.report.md', 'raw 13800138000 no disclaimer', { dir: tmpDir, mask: false });

    const failScan = scanPrivacy({ dir: tmpDir, extraLogFiles: [extraLog] });
    assert.equal(failScan.verdict, 'FAIL');
    assert.ok(failScan.summary.piiHits >= 3);
    assert.equal(failScan.summary.forbiddenAuditKeys, 1);
    assert.ok(failScan.summary.disclaimerFailures >= 2);

    assert.equal(checkDisclaimer('本报告不构成法律意见。', { needsReview: 1 }).ok, false);
    assert.equal(checkDisclaimer('本报告不构成法律意见。1 条待人工复核。', { needsReview: 1 }).ok, true);
    assert.equal(checkDisclaimer('本报告不构成法律意见。', { rejected: 1 }).ok, false);
    assert.equal(checkDisclaimer('本报告不构成法律意见。1 条已拦截。', { rejected: 1 }).ok, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ============================================================================
// 4. 端到端一致性：5182 与 5178 均 0 泄露且偏移零漂移
// ============================================================================

test('T4-1 端到端 5 类 PII 脱敏一致性（5182 service 与 5178 pipeline）', async () => {
  const prevLlm = process.env.POD2_LLM;
  process.env.POD2_LLM = 'off';
  const createdIds = [];
  try {
    resetIdempotencyCache();
    const piiContract = [
      '房屋租赁合同',
      '出租方（甲方）：王某，银行卡 6222021234567890123，邮箱 host@example.com。',
      '承租方（乙方）：张某，身份证号 110101199001011234，手机 13800138000。',
      '',
      '第一条 房屋情况',
      '坐落于北京市海淀区中关村大街18号2栋1单元601室，房屋无不动产权证书。',
      '',
      '第二条 租赁期限与押金',
      '租赁期共25年，月租金2000元，押三付十二，中途退租押金一律不予退还。'
    ].join('\n');

    const res5182 = await analyzeContract(
      { text: piiContract, filename: '张三_13800138000.txt', requestId: 'trust-e2e-' + Date.now() },
      { mode: 'real' }
    );
    createdIds.push(res5182.runId);
    const res5178 = await review({ rawText: piiContract, filename: '张三_13800138000.txt' });
    createdIds.push(res5178.runId);

    for (const [label, res] of [['5182', res5182], ['5178', res5178]]) {
      assert.equal(res.document.text.length, piiContract.length, `${label} 脱敏后正文必须等长`);
      assert.equal(detectPii(res.document.text).count, 0, `${label} document.text 不得含未脱敏 PII`);
      assert.equal(detectPii(res.report).count, 0, `${label} report 不得含未脱敏 PII`);
      assert.equal(detectPii(res.document.filename).count, 0, `${label} filename 不得含未脱敏 PII`);
      assert.equal(detectPii(JSON.stringify(res.findings)).count, 0, `${label} findings 不得含未脱敏 PII`);
      assert.equal(checkDisclaimer(res.report, res.stats).ok, true, `${label} 报告应含免责与复核披露`);
    }
    assert.equal(res5182.findings.length, res5178.findings.length, '5182 与 5178 命中数应一致');
  } finally {
    if (prevLlm === undefined) delete process.env.POD2_LLM;
    else process.env.POD2_LLM = prevLlm;
    // 清理测试落盘文件
    for (const id of createdIds) {
      for (const suffix of ['.report.md', '.result.json']) {
        const f = path.join(ROOT, 'outputs', id + suffix);
        if (fs.existsSync(f)) fs.unlinkSync(f);
      }
    }
  }
});
