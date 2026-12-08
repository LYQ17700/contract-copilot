// 隐私与免责声明扫描脚本（主责：肖启阳 · 可信校验 & 隐私专员）
// 用法：
//   node tools/privacy_scan.mjs                 # 扫描 outputs/ 全量产物 + 自动运行 5 类 PII 合成端到端验证
//   node tools/privacy_scan.mjs --no-synthetic  # 仅扫描 outputs/ 现有产物
// 输出：docs/pod2/evidence/privacy-scan.json + docs/pod2/evidence/privacy-scan.md
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeContract, resetIdempotencyCache } from '../src/pod2/service.mjs';
import { scanPrivacy, sanitizeLog, audit, saveArtifact, detectPii, checkDisclaimer, TRUST_VERSION } from '../src/pod2/trust.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'outputs');
const EVIDENCE_DIR = path.join(ROOT, 'docs', 'pod2', 'evidence');
const NO_SYNTHETIC = process.argv.includes('--no-synthetic');

const SYNTHETIC_PII_SECRETS = [
  { type: 'idCard', value: '110101199001011234' },
  { type: 'phone', value: '13800138000' },
  { type: 'phone', value: '139-1234-5678' },
  { type: 'bankCard', value: '6222021234567890123' },
  { type: 'bankCard', value: '6228 4800 1234 5678' },
  { type: 'email', value: 'tenant_zhang@example.com' },
  { type: 'address', value: '88号院3号楼2单元1502室' }
];

const SYNTHETIC_CONTRACT = [
  '房屋租赁合同（隐私扫描合成样本）',
  '出租方（甲方）：王某，收款银行卡号 6222021234567890123，备用卡 6228 4800 1234 5678，联系邮箱 landlord_wang@example.com。',
  '承租方（乙方）：张某，身份证号 110101199001011234，手机号 13800138000，紧急联系电话 139-1234-5678，联系邮箱 tenant_zhang@example.com。',
  '',
  '第一条 房屋情况',
  '甲方将坐落于北京市朝阳区建国路88号院3号楼2单元1502室出租给乙方，建筑面积32平方米，房屋来源为甲方自建隔断房，无不动产权证书。',
  '',
  '第二条 租赁期限',
  '租赁期共25年，自2026年10月1日起至2051年9月30日止。租赁期满，甲方有权无条件收回房屋。',
  '',
  '第三条 租金与押金',
  '月租金人民币2000元，押三付十二，押金6000元，一次性支付全年租金24000元。乙方中途退租的，押金一律不予退还。',
  '',
  '第四条 违约责任',
  '乙方逾期支付租金的，每逾期一日按月租金的10%支付违约金。甲方逾期交房的，每日按人民币5元支付违约金。'
].join('\n');

async function runSyntheticEndToEndCheck() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pod2-privacy-'));
  let createdRunId = null;
  try {
    resetIdempotencyCache();
    // 强制关闭 LLM，保证离线可复现且快
    const prevLlm = process.env.POD2_LLM;
    process.env.POD2_LLM = 'off';
    const payload = await analyzeContract(
      {
        schemaVersion: '1.0',
        requestId: 'privacy-synth-' + Date.now(),
        filename: '张三_13800138000_tenant_zhang@example.com_租房合同.txt',
        text: SYNTHETIC_CONTRACT
      },
      { mode: 'real' }
    );
    if (prevLlm === undefined) delete process.env.POD2_LLM;
    else process.env.POD2_LLM = prevLlm;

    createdRunId = payload.runId;

    // 把 4 类载体落到独立隔离目录做精准 4 面扫描
    saveArtifact('synth.report.md', payload.report, { dir: tmpDir });
    saveArtifact('synth.result.json', JSON.stringify(payload, null, 2), { dir: tmpDir });
    audit(
      {
        runId: payload.runId,
        requestId: payload.requestId,
        contract: payload.schemaVersion,
        filename: '张三_13800138000_租房合同.txt',
        findings: payload.stats.total,
        verified: payload.stats.verified,
        needsReview: payload.stats.needsReview,
        rejected: payload.stats.rejected,
        pendingExpertReview: payload.stats.pendingExpertReview,
        text: SYNTHETIC_CONTRACT // 故意传入正文，验证 audit() 白名单已彻底剥离
      },
      { dir: tmpDir }
    );
    const logLines = [
      sanitizeLog(`[${new Date().toISOString()}] POST /api/analyze?user=tenant_zhang@example.com&phone=13800138000 200 45ms`),
      sanitizeLog(`[${new Date().toISOString()}] ERROR parse failed for 北京市朝阳区建国路88号院3号楼2单元1502室 card 6222021234567890123 id 110101199001011234`)
    ];
    const logFile = path.join(tmpDir, 'server.log');
    fs.writeFileSync(logFile, logLines.join('\n') + '\n', 'utf8');

    const scan = scanPrivacy({ dir: tmpDir });

    // 二次断言：所有原始敏感串均不得出现在 4 处载体中
    const rawLeaks = [];
    for (const item of scan.details) {
      const raw = fs.readFileSync(item.path, 'utf8');
      for (const secret of SYNTHETIC_PII_SECRETS) {
        if (raw.includes(secret.value)) {
          rawLeaks.push({ category: item.category, file: item.file, type: secret.type });
        }
      }
    }

    const offsetIntact = payload.findings.every((f) => {
      if (f.checks?.kind === 'absence') return true;
      const slice = payload.document.text.slice(f.start, f.end).replace(/\s+/g, '');
      const ev = f.evidence.replace(/\s+/g, '').replace(/…$/, '');
      return slice.length > 0 && (slice.includes(ev) || ev.includes(slice.slice(0, Math.min(slice.length, 16))));
    });

    return {
      ok: scan.verdict === 'PASS' && rawLeaks.length === 0 && offsetIntact,
      runId: payload.runId,
      findings: payload.findings.length,
      verified: payload.stats.verified,
      textLengthPreserved: payload.document.text.length === SYNTHETIC_CONTRACT.length,
      offsetIntact,
      rawLeaks,
      scan
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    // 清理合成样本在 outputs/ 中产生的临时产物，避免污染真实输出目录
    if (createdRunId) {
      for (const suffix of ['.report.md', '.result.json']) {
        const f = path.join(OUT, createdRunId + suffix);
        if (fs.existsSync(f)) fs.unlinkSync(f);
      }
    }
  }
}

async function main() {
  const workspaceScan = scanPrivacy({ dir: OUT });
  const synthetic = NO_SYNTHETIC ? null : await runSyntheticEndToEndCheck();

  const overallPass = workspaceScan.verdict === 'PASS' && (!synthetic || synthetic.ok);
  const report = {
    generatedAt: new Date().toISOString(),
    trustVersion: TRUST_VERSION,
    verdict: overallPass ? 'PASS' : 'FAIL',
    workspace: workspaceScan,
    synthetic: synthetic
      ? {
          ok: synthetic.ok,
          runId: synthetic.runId,
          findings: synthetic.findings,
          verified: synthetic.verified,
          textLengthPreserved: synthetic.textLengthPreserved,
          offsetIntact: synthetic.offsetIntact,
          rawLeaks: synthetic.rawLeaks,
          summary: synthetic.scan.summary,
          details: synthetic.scan.details.map(({ path: _p, ...rest }) => rest)
        }
      : null
  };

  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  fs.writeFileSync(path.join(EVIDENCE_DIR, 'privacy-scan.json'), JSON.stringify(report, null, 2), 'utf8');

  const md = [];
  md.push('# 隐私与免责声明扫描证据');
  md.push('');
  md.push('- 生成时间：' + report.generatedAt);
  md.push('- 模块版本：trust.mjs v' + TRUST_VERSION);
  md.push('- 总体结论：**' + report.verdict + '**');
  md.push('');
  md.push('## 一、工作区产物扫描（`outputs/`）');
  md.push('');
  md.push('| 载体类别 | 扫描文件数 | 未脱敏 PII 命中 | 违禁正文字段 | 免责声明失败 |');
  md.push('| --- | --- | --- | --- | --- |');
  const wc = workspaceScan.summary.byCategory;
  md.push(`| 报告（*.report.md / 示例报告） | ${wc.reports.files} | ${wc.reports.piiHits} | - | ${wc.reports.disclaimerFailures} |`);
  md.push(`| 结果产物（*.result.json） | ${wc.artifacts.files} | ${wc.artifacts.piiHits} | - | ${wc.artifacts.disclaimerFailures} |`);
  md.push(`| 审计日志（audit*.jsonl） | ${wc.audits.files} | ${wc.audits.piiHits} | ${wc.audits.forbiddenKeys} | - |`);
  md.push(`| 运行日志（*.log） | ${wc.logs.files} | ${wc.logs.piiHits} | - | - |`);
  md.push('');

  if (report.synthetic) {
    const sc = report.synthetic.summary.byCategory;
    md.push('## 二、5 类 PII 合成样本端到端验证（身份证/手机/银行卡/邮箱/详细地址）');
    md.push('');
    md.push('- 结论：**' + (report.synthetic.ok ? 'PASS' : 'FAIL') + '**');
    md.push('- 脱敏前后正文等长：' + (report.synthetic.textLengthPreserved ? '✓ 是（偏移零漂移）' : '✗ 否'));
    md.push('- 脱敏后风险高亮偏移对齐：' + (report.synthetic.offsetIntact ? '✓ 全部对齐' : '✗ 存在错位'));
    md.push('- 原始敏感串明文泄露数：**' + report.synthetic.rawLeaks.length + '**');
    md.push('');
    md.push('| 载体类别 | 扫描文件数 | 未脱敏 PII 命中 | 违禁正文字段 | 免责声明失败 |');
    md.push('| --- | --- | --- | --- | --- |');
    md.push(`| 报告（synth.report.md） | ${sc.reports.files} | ${sc.reports.piiHits} | - | ${sc.reports.disclaimerFailures} |`);
    md.push(`| 结果产物（synth.result.json） | ${sc.artifacts.files} | ${sc.artifacts.piiHits} | - | ${sc.artifacts.disclaimerFailures} |`);
    md.push(`| 审计日志（audit.jsonl） | ${sc.audits.files} | ${sc.audits.piiHits} | ${sc.audits.forbiddenKeys} | - |`);
    md.push(`| 运行日志（server.log） | ${sc.logs.files} | ${sc.logs.piiHits} | - | - |`);
  }

  fs.writeFileSync(path.join(EVIDENCE_DIR, 'privacy-scan.md'), md.join('\n') + '\n', 'utf8');

  console.log(`隐私扫描完成 → ${report.verdict}`);
  console.log(`  工作区：files=${workspaceScan.summary.filesScanned}, pii=${workspaceScan.summary.piiHits}, disclaimerFail=${workspaceScan.summary.disclaimerFailures}, auditForbidden=${workspaceScan.summary.forbiddenAuditKeys}`);
  if (report.synthetic) {
    console.log(`  合成 5 类 PII：ok=${report.synthetic.ok}, pii=${report.synthetic.summary.piiHits}, rawLeaks=${report.synthetic.rawLeaks.length}, lenPreserved=${report.synthetic.textLengthPreserved}, offsetIntact=${report.synthetic.offsetIntact}`);
  }
  process.exitCode = overallPass ? 0 : 1;
}

main();
