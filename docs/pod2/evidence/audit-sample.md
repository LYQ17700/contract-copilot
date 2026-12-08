# 审计日志 v2 样例与轮转验证证据

- 模块：`src/pod2/trust.mjs`（`AUDIT_VERSION = "2.0"`）
- 活跃文件：`outputs/audit.jsonl`
- 归档命名：按大小轮转 `outputs/audit-YYYYMMDD-HHmmss-NNN.jsonl`；跨天轮转 `outputs/audit-YYYYMMDD.jsonl`
- 默认参数：`AUDIT_MAX_BYTES = 5242880`（5MB）、`AUDIT_RETENTION_DAYS = 30`（30 天自动清理）

## 一、真实运行审计记录样例（取自 `outputs/audit.jsonl`）

### 样例 1：含 5 类 PII 文件名与正文的真实审查记录（自动脱敏 + 禁存正文 + `pending` 披露）

```json
{
  "ts": "2026-12-08T03:03:49.348Z",
  "auditVersion": "2.0",
  "runId": "20261208030349-fcdg4",
  "requestId": "privacy-synth-1796699029283",
  "contract": "1.0",
  "service": "pod2-contract-service@1.0.0",
  "versions": {
    "contract": "1.0",
    "service": "1.0.0",
    "trust": "2.0",
    "kb": "租房合同风险知识库 v0.1",
    "kbSize": 46,
    "rules": 35
  },
  "inputSha1": "98d2183737d2c8b467334fb27b182eb9679e75cc",
  "filename": "张三_1***********************@example.com_租房合同.txt",
  "engine": "pod2-text",
  "chars": 485,
  "clauses": 5,
  "findings": 12,
  "verified": 12,
  "needsReview": 0,
  "rejected": 0,
  "pendingExpertReview": ["ZLFW-2", "HTZBZJS-65"],
  "model": "offline-rules",
  "piiMasked": true,
  "ms": 61,
  "stageMs": [
    { "name": "接收文本 / 契约校验", "ms": 1 },
    { "name": "条款切分", "ms": 0 },
    { "name": "文本预处理", "ms": 1 },
    { "name": "关键条款抽取 + 风险识别", "ms": 42 },
    { "name": "大模型补充审查（可选）", "ms": 0 },
    { "name": "可信校验（原文 + 法条双引用）", "ms": 1 },
    { "name": "关键条款抽取（模型补抽）", "ms": 0 },
    { "name": "生成避坑报告", "ms": 13 }
  ]
}
```

### 样例 2：语料回归常规运行记录

```json
{
  "ts": "2026-12-08T03:02:53.165Z",
  "auditVersion": "2.0",
  "runId": "20261208030253-39alw",
  "requestId": "spot20-pos-16-1796698973161",
  "contract": "1.0",
  "service": "pod2-contract-service@1.0.0",
  "versions": {
    "contract": "1.0",
    "service": "1.0.0",
    "trust": "2.0",
    "kb": "租房合同风险知识库 v0.1",
    "kbSize": 46,
    "rules": 35
  },
  "inputSha1": "f169355c88205195dcdf34759e55305f26409619",
  "filename": "pos-16.txt",
  "engine": "pod2-text",
  "chars": 244,
  "clauses": 6,
  "findings": 1,
  "verified": 1,
  "needsReview": 0,
  "rejected": 0,
  "pendingExpertReview": [],
  "model": "offline-rules",
  "piiMasked": true,
  "ms": 3
}
```

## 二、安全与运维特性实证

| 检查项 | 实现机制 | 验证用例 | 结果 |
| --- | --- | --- | --- |
| 禁存合同正文 | `FORBIDDEN_AUDIT_KEYS` 强制剥离 `text`/`rawText`/`report`/`markdown`/`evidence`/`document`/`plain`/`why`/`fix` | `tests/pod2/trust.test.mjs::T3-1`、`tools/privacy_scan.mjs` | ✅ PASS（0 违禁键） |
| 元数据 PII 脱敏 | 落盘前 `maskPiiDeep` 脱敏 `filename` 等字段，同时保留 `inputSha1`/`service` 等技术字段 | `tests/pod2/trust.test.mjs::T3-1`、`T2-3` | ✅ PASS（0 PII 泄露） |
| 按大小轮转 + 跨归档读 | 超过 `maxBytes` 自动原子重命名为 `audit-YYYYMMDD-HHmmss-NNN.jsonl`，`readAudit(limit)` 倒序跨归档补齐 | `tests/pod2/trust.test.mjs::T3-1` | ✅ PASS（5 条跨归档完整倒序） |
| 按天轮转 + 30 天清理 | 跨天自动归档为 `audit-YYYYMMDD.jsonl`，清理超过 `retentionDays`（默认 30 天）的历史归档 | `tests/pod2/trust.test.mjs::T3-2` | ✅ PASS（关闭 `handover.md` #7） |
| 幂等重放不重复落库 | 命中 `requestId` 缓存直接返回 `cached: true`，不重复写 `audit.jsonl` | `tests/pod2/contract.test.mjs`、`tools/e2e_three_links.mjs` | ✅ PASS |
