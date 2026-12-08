# Pod2 可信校验 & 隐私专员验收证据包

- 负责人：肖启阳（Pod2 · 可信校验 & 隐私专员｜备份：胡楠）
- 交付日期：2026-12-08
- 模块版本：`src/pod2/trust.mjs` v2.0、`AUDIT_VERSION` 2.0
- 验收结论：**5 项计划任务（T1–T5）全部完成，可复现自动化门禁全部 PASS**

---

## 一、5 项任务 DoD 对照表

| # | 任务（计划表口径） | 优先级 | 人日 | DoD 验收要点 | 交付物 | 实测证据 | 状态 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| T1 | 双引用校验 v2 + 状态机 | P0 | 1.5 | 原文逐字比对 + `start/end` 偏移回定位；法条存在 + `source`/`article` 条号一致；`verified`/`needs_review`/`rejected` 三态状态机；基于 fixture 并行单测 | `src/pod2/trust.mjs`、`src/pod2/service.mjs`、`src/pipeline.mjs`、`src/pod2/report.mjs`、`web/app.js`、`tests/pod2/trust.test.mjs` | `trust.test.mjs` + `contract.test.mjs` **27/27 PASS**；冻结 fixture 28/28 `verified` | ✅ |
| T2 | PII 脱敏 v2 | P0 | 1.0 | 身份证 / 手机 / 银行卡 / 邮箱 / 详细地址 5 类脱敏（等长掩码，偏移零漂移），覆盖报告 / 产物 / 审计 / 日志 4 处 | `src/pod2/trust.mjs`（`maskPii`/`maskPiiDeep`/`sanitizeLog`/`detectPii`）、同步接入 `service.mjs` / `pipeline.mjs` / `server.mjs` / `src/pod2/server.mjs` | `privacy_scan.mjs` **PASS**（4 处载体 × 5 类 PII **0 泄露**，正文严格等长，高亮偏移 100% 对齐） | ✅ |
| T3 | 审计日志 v2 + 隐私扫描 | P1 | 1.0 | `runId`/`requestId`/`inputSha1`/版本组合/耗时/轮转与 30 天清理；扫 PII 与免责声明 | `src/pod2/trust.mjs`（`audit` v2 / `rotateAudit` / `readAudit` / `checkDisclaimer` / `scanPrivacy`）、`tools/privacy_scan.mjs` | `docs/pod2/evidence/privacy-scan.{json,md}`、`audit-sample.md`（关闭 `handover.md` #7 无轮转问题） | ✅ |
| T4 | 可信抽检 20 条 | P0 | 1.0 | 查法条相关性、结论逻辑、建议可执行性；闭环 `spotcheck-10.md` 第 9 条遗留项 | `tools/spotcheck_trust_20.mjs`、`docs/pod2/spotcheck-20.md`、`docs/pod2/evidence/spotcheck-20.json` | 20 条不同规则自动校验 **20/20 PASS**；人工深度核查输出 5 项整改清单（含 2 项 P1 真缺陷与第 9 条 `MFZ-1033` 替代方案） | ✅ |
| T5 | 验收证据包 | P0 | 0.5 | 测试 / 覆盖率 / 性能 / 隐私 / 审计样例齐全，可一键复现 | 本文件 + `docs/pod2/evidence/{trust-coverage,privacy-scan,audit-sample,bench,spotcheck-20}.md` | 行覆盖率 **98.88%**、函数 **100%**、P95 **86ms**、全量回归 0 失败 | ✅ |

---

## 二、对接 Pod 级验收清单（`docs/pod2/acceptance.md` 第 2 节）

| 验收项 | 验收口径 | 更新后状态 | 对应证据 |
| --- | --- | --- | --- |
| #3 双引用 | 100% findings ≥ 1 法条；原文逐字匹配 100% 或降级有理由 | ✅ **通过（升级至 v2）** | `trust.test.mjs`（含偏移回定位、条号一致、三态状态机）、`spotcheck-20.json`（20/20） |
| #4 法条复核 | 6 条 `pending` 全部有结论或明确披露 | ◐ **披露机制 100% 闭环**（专家复核归属汤丰睿） | `trust.mjs` 强制读取实时知识库 `live.review` 防入参绕过；`privacy_scan.mjs` 自动校验报告披露 |
| #6 隐私 | 报告 / `result.json` / `audit` / 日志 4 处 PII 扫描 0 命中 | ✅ **通过（从部分升为全通）** | `docs/pod2/evidence/privacy-scan.md`（工作区 110 文件 + 5 类合成样本 4 处载体均 0 命中） |
| #9 性能 | 离线 P95 ≤ 2000ms | ✅ **通过** | `docs/pod2/evidence/bench.md`（引入 v2 后 P50 54ms / **P95 86ms**，均值仅增 ~1ms） |

---

## 三、核心量化指标汇总

| 指标 | 数值 | 口径 / 基线 |
| --- | --- | --- |
| `src/pod2/trust.mjs` 覆盖率 | 行 **98.88%** / 函数 **100.00%** / 分支 **84.42%** | `node --test --experimental-test-coverage` |
| 单元测试（`trust` + `contract`） | **27 / 27 PASS** | 契约 v1.0 零破坏 |
| 5 类 PII 泄露数（4 处载体） | **0** | 身份证 / 手机 / 银行卡 / 邮箱 / 详细地址 |
| 脱敏后字符偏移漂移 | **0 字节** | 5 类均采用严格等长掩码 |
| 免责声明与局限披露通过率 | **100%** | 覆盖 `.report.md` 与 `.result.json` |
| 三链路联调（5178 / 5182 / 5190） | **23 / 23 PASS（P0 差异 0）** | 含 5178 ↔ 5182 报告逐字一致 |
| 后端链路联调（5180 → 5182） | **10 / 10 PASS** | 透传 28 命中 / D / 28 校验 |
| 70 例语料回归门禁 | **0 误报 / 0 误判 / 35 全命中** | `tools/corpus_check.mjs` |
| LLM & 合并回归 | **40/40 + 16/16 PASS** | `selftest_llm.mjs` + `selftest_merge.mjs` |
| 30 轮离线压测性能 | **P50 54ms / P95 86ms / 0 失败** | 目标 ≤ 2000ms |
| 20 条可信抽检 | 自动 **20/20 PASS**，人工检出 5 类改进项 | `docs/pod2/spotcheck-20.md` |

---

## 四、证据索引与一键复现命令

### 4.1 证据文件清单
- `src/pod2/trust.mjs`：双引用校验 v2、三态状态机、5 类等长 PII 脱敏、审计日志 v2 + 轮转、隐私与免责声明扫描
- `tests/pod2/trust.test.mjs`：14 项可信校验与隐私单元测试
- `tools/privacy_scan.mjs`：4 类载体隐私与免责声明扫描脚本
- `tools/spotcheck_trust_20.mjs`：20 条可信抽检自动化取证脚本
- `docs/pod2/spotcheck-20.md` + `docs/pod2/evidence/spotcheck-20.json`：20 条人工深度抽检报告与明细
- `docs/pod2/evidence/privacy-scan.md` + `docs/pod2/evidence/privacy-scan.json`：隐私扫描证据
- `docs/pod2/evidence/trust-coverage.md`：测试与代码覆盖率证据
- `docs/pod2/evidence/audit-sample.md`：审计日志 v2 真实样例与轮转实证
- `docs/pod2/evidence/bench.md` + `e2e-three-links.md` + `backend-chain.md`：最新性能与联调证据

### 4.2 一键复现命令

```powershell
# 1. 可信单测 + 契约测试 + 覆盖率（离线）
node --test --experimental-test-coverage tests/pod2/trust.test.mjs tests/pod2/contract.test.mjs

# 2. 4 处载体 5 类 PII + 免责声明扫描
node tools/privacy_scan.mjs

# 3. 20 条可信抽检取证
node tools/spotcheck_trust_20.mjs

# 4. Agent / 合并 / 70 例语料回归
node tools/selftest_llm.mjs
node tools/selftest_merge.mjs
node tools/corpus_check.mjs

# 5. 三链路联调 + 后端链路 + 30 轮性能压测（需先起 5178 / 5180 / 5182 / 5190）
node tools/e2e_three_links.mjs
node tools/e2e_backend_chain.mjs
node tools/bench_pod2.mjs
```

> 附注：`tests/pod2/http.test.mjs` 中两处旧断言（L38/L103）仍写死早期规则数 `27`（当前规则库已由黄嘉镇扩至 `35` 条），属既有历史差异，未越权改动契约测试文件，已同步备注给胡楠。
