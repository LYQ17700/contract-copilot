# 可信校验模块测试与覆盖率证据

- 生成时间：2026-12-08
- 执行环境：Node.js `v24.21.0`（离线模式，零第三方测试依赖）
- 复现命令：`node --test --experimental-test-coverage tests/pod2/trust.test.mjs tests/pod2/contract.test.mjs`

## 一、核心模块覆盖率（`src/pod2/trust.mjs`）

| 文件 | 行覆盖率（line %） | 分支覆盖率（branch %） | 函数覆盖率（funcs %） | 门禁口径 | 结论 |
| --- | --- | --- | --- | --- | --- |
| `src/pod2/trust.mjs` | **98.88%** | **84.42%** | **100.00%** | 行 ≥ 90% / 函数 ≥ 90% | ✅ PASS |
| `src/pipeline.mjs` | **100.00%** | 75.00% | **100.00%** | 5178 链路脱敏与审计对齐 | ✅ PASS |
| `src/pod2/service.mjs` | **90.76%** | 70.69% | **93.75%** | 5182 契约编排链路 | ✅ PASS |
| `src/pod2/contract.mjs` | **95.90%** | 62.71% | **100.00%** | 契约 v1.0 校验 | ✅ PASS |
| `src/pod2/report.mjs` | **94.44%** | 61.76% | **100.00%** | 报告与降级/拦截提示 | ✅ PASS |

> 未覆盖行（仅 8 行防御性兜底代码）：`trust.mjs` L275-277（空文本分支）、L315-316（知识库法条正文为空异常）、L610-611（损坏 JSONL 单行容错）、L752-753（损坏审计 JSON 容错）。

## 二、测试套件全量回归结果

| 套件 / 脚本 | 用例数 | 通过 | 失败 | 说明 |
| --- | --- | --- | --- | --- |
| `tests/pod2/trust.test.mjs` | 14 | **14** | 0 | 双引用 v2 / 偏移回定位 / 条号一致 / 三态状态机 / 5 类等长 PII / 审计轮转 / 隐私扫描 / 双链路一致 |
| `tests/pod2/contract.test.mjs` | 13 | **13** | 0 | 契约 v1.0 / fixture / 幂等 / 409 冲突 / 504 超时 / PII |
| `tools/privacy_scan.mjs` | 4 类载体 + 5 类合成 | **PASS** | 0 | 工作区 110 文件 0 PII / 0 免责缺失 / 0 违禁审计键；合成 5 类 PII 0 泄露 + 偏移零漂移 |
| `tools/selftest_llm.mjs` | 40 | **40** | 0 | 分批 / 并发 / 拒答 / Schema / 重试 / 降级 / 双协议 |
| `tools/selftest_merge.mjs` | 16 | **16** | 0 | 规则优先去重与冲突合并 |
| `tools/corpus_check.mjs` | 70 | **70** | 0 | 规范合同 0 误报、非租赁 0 误判、35 含坑全命中、32/32 规则覆盖 |
| `tools/e2e_three_links.mjs` | 23 | **23** | 0 | 5178 / 5182 / 5190 三链路全通，P0 差异 0 条（含报告逐字一致） |
| `tools/e2e_backend_chain.mjs` | 10 | **10** | 0 | 5180 → 5182 后端透传链路全通 |
| `tools/spotcheck_pod2.mjs` | 10 | **10** | 0 | 原 10 条抽检基线 100% 保持通过 |
| `tools/spotcheck_trust_20.mjs` | 20 | **20** | 0 | 新增 20 条可信抽检（覆盖 12 核心 + 8 新增规则）自动校验 20/20 |
| `tools/bench_pod2.mjs` | 30 轮 | **PASS** | 0 | P50 54ms / **P95 86ms** / avg 57.2ms（远优于 ≤ 2000ms 验收线） |
