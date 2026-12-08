# 三条链路联调证据

- 时间：2026-12-08T03:12:50.019Z
- 链路：A 原型 5178 ｜ B Pod2 服务 5182 ｜ C 前端 5190
- 结论：**PASS**（23/23 项通过，P0 差异 0 条）

| 检查项 | 结果 | 细节 |
| --- | --- | --- |
| A /api/health 可用 | ✅ | 71ms |
| A /api/analyze 返回 200 | ✅ | 28 条 / D / 130ms |
| A 报告可下载 | ✅ | 13321 字 |
| B /health 可用且契约版本 1.0 | ✅ | 22ms |
| B 依赖状态可见（PDF/DOCX 缺失时明确降级） | ✅ | true/true |
| B /api/analyze 通过契约校验 | ✅ |  |
| B 响应带 requestId/runId/timing | ✅ | total 96ms / 8 stages |
| B requestId 幂等：同输入返回同一 runId | ✅ | 5ms |
| B mock 模式毫秒级返回且结构一致 | ✅ | 7ms |
| B 报告可下载 | ✅ | 13324 字 |
| B 审计落库（含 requestId / inputSha1） | ✅ | 20261208031250-lhwwf |
| B 空正文错误码符合契约（400 EMPTY_TEXT） | ✅ | 400 EMPTY_TEXT |
| B 契约版本错误码符合契约（400 UNSUPPORTED_SCHEMA） | ✅ | 400 UNSUPPORTED_SCHEMA |
| B 基线：规范合同 0 命中、评级 A | ✅ | 0 条 / A |
| B 基线：非租赁短文本 0 命中、评级 ? | ✅ | 0 条 / ? |
| C 页面可打开（同源 /api） | ✅ | 3523 字 |
| C /api/health 经 5190 代理到 5182 | ✅ | 200 pod2-contract-service |
| C /api/analyze 经代理返回契约结构 | ✅ | 28 条 / 56ms |
| C 报告经代理可下载 | ✅ | 13324 字 |
| P0 命中条目一致（ruleId+偏移+等级+校验态） | ✅ | A 独有 0 / B 独有 0 |
| P0 评级一致 | ✅ | D vs D |
| P0 双校验通过数一致 | ✅ | 28 vs 28 |
| P0 报告正文一致（去掉生成时间行） | ✅ | 逐字一致 |

## 关键数字

| 指标 | A 原型 5178 | B 服务 5182 |
| --- | --- | --- |
| 命中条数 | 28 | 28 |
| 评级 | D | D |
| 双校验通过 | 28 | 28 |
| 报告字数 | 13321 | 13324 |
| 端到端耗时 | 130ms | 118ms |

## 已登记的差异（P1，不影响 P0 结论）

- A 原型 /api/health；B 服务 /health 与 /api/health 双路径，字段多 contract/timeoutMs/uptimeSec
- B 增加 schemaVersion/requestId/timing/cached 字段，A 无（P1，已在契约文档登记）
- A 同源提供静态页；B 静态页拆到 5190，5182 只做 API

> 证据 JSON：`docs/pod2/evidence/e2e-three-links.json`（含每一项的状态码、耗时、runId 与审计记录）