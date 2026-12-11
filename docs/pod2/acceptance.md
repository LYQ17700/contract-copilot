# Pod2 验收证据包 & 答辩脚本

- 版本：v1.1（2026-12-02，并入 `contract-copilot-main` 后更新：Pod2 服务端口 5182，新增后端链路证据）
- 负责人：胡楠（Pod2 DRI）
- 范围：9 天计划中胡楠的 5 项任务（计划与任务板 / 接口契约 / 服务骨架 / 三条链路联调 / AI 抽检与答辩）
- 结论：**胡楠负责项全部通过**；Pod 级 10 项验收中 6 项通过、2 项部分、2 项待对应 Owner 补（详见第 2 节）

---

## 1. 胡楠 5 项任务：DoD 对照

| # | 任务（计划口径） | DoD | 交付物 | 证据 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 1 | 9 天计划与任务板 | 26 项任务有 owner/工时/日期/状态；完成项贴证据 | `Pod2/Pod2-飞书项目管理表-9天版-v3.1.xlsx`（在 v3.0 基础上回填；4 个 Sheet） | 任务表第 2–6 行「已完成 + 完成日期 12.02 + 证据列」；v3.0 原件保留 | ✅ |
| 2 | 对接 Pod1：`/api/analyze` 契约 | 字段/错误码/20s 超时/幂等 5 部分齐全；含完整 fixture | `docs/pod2/contract.md`、`src/pod2/contract.mjs`、`tests/fixtures/pod2/*.json` | 契约测试 **13/13**、HTTP 测试 **10/10**；fixture 由真实引擎冻结 | ✅ |
| 3 | Pod2 服务骨架（mock→real） | `server.mjs` 可起；`/health`、`/api/analyze`、`/api/report`、`/api/audit` 可访问；mock 返回 200 | `src/pod2/server.mjs`（5182）、`src/pod2/service.mjs`、`tools/serve_ui.mjs`（5190）、`start-pod2.ps1` | 4 个端点实测；真实/ mock 双模式；9 类错误码 | ✅ |
| 4 | 三条链路联调 | 5178 原型、5180→5190、前端风险卡/报告/审计全通；P0 差异 0 | `tools/e2e_three_links.mjs`、`tools/e2e_backend_chain.mjs` | **23/23 + 10/10 全过，P0 差异 0**：5178↔5182 逐字一致；5180 端到端透传 28 条 / D | ✅ |
| 5 | AI 输出抽检 + 验收答辩 | 抽 10 条复核，验收 10/10；10 分钟演示与答辩 | `docs/pod2/spotcheck-10.md`、本文件、`Pod2/Pod2-验收答辩-4页.pptx` | 抽检 **10/10**；演示脚本 + Q&A 见第 3、4 节 | ✅ |

关键数字（本轮实测，2026-12-02 18:07）：

| 指标 | 数值 | 来源 |
| --- | --- | --- |
| 含坑合同命中 | 28 条（基线区间 26–30） | e2e / 抽检 / 后端链路 |
| 双引用校验通过 | 28 / 28 | e2e / 后端链路 |
| 评级 | D（不建议直接签署） | e2e |
| 规范合同 | 0 命中 / A | e2e |
| 非租赁短文本 | 0 命中 / `?`（未识别为租赁合同） | e2e |
| 端到端耗时 | 50–70ms（P95 79ms / 30 轮） | e2e / bench |
| 抽检通过 | 10 / 10 | spotcheck-10.json |
| 契约/HTTP 测试 | 13 + 10 = 23 项全绿 | 测试输出 |

---

## 2. Pod 级验收清单（10 项）

| # | 验收项 | 口径 | 现状 | 证据 | Owner |
| --- | --- | --- | --- | --- | --- |
| 1 | API 契约 | `POST /api/analyze` 对 txt/粘贴返回 200；schema 校验通过 | ✅ 通过 | `contract.md`、23 项测试 | 胡楠 |
| 2 | 基线命中 | 含坑 26–30；规范 0；非合同 0 | ✅ 通过（28 / 0 / 0） | `evidence/e2e-three-links.md` | 黄嘉镇（规则库） |
| 3 | 双引用 | 100% findings ≥1 法条；原文逐字匹配 100% 或降级有理由 | ✅ 通过（28/28 verified） | `spotcheck-10.json` | 汤丰睿 / 肖启阳 |
| 4 | 法条复核 | 6 条 `pending` 全部有结论或明确披露 | ✅ 已披露（组内初核完成，8 条 pending 待专家终审） | `docs/pod2/kb-review.md` | 汤丰睿 / 肖启阳 |
| 5 | 5 合同基线 | 5 份入库、双人标注、误报 ≤1/份 | ⏳ 待补 | 需 `baseline.json` + 标注表 | 汤丰睿 |
| 6 | 隐私 | 报告 / result.json / audit / 日志 PII 扫描 0 命中 | ◐ 部分：报告与正文脱敏已单测验证，审计不含正文；4 处全量扫描待补 | `contract.test.mjs` PII 用例 | 汤丰睿 |
| 7 | 报告与 UI | 报告在 UI 渲染；审计页有记录；待复核可筛选 | ◐ 部分：5190 页面、`/api` 代理、报告下载、审计记录全通；**截图待补**（本机无 Chrome/Playwright） | 两条 e2e 证据 | 唐佳烨 / 胡楠 |
| 8 | 降级 | LLM 关闭/超时仍可用；错误码符合契约 | ✅ 通过（LLM 未启用仍 28 命中；6 类错误码实测） | `e2e` + `http.test.mjs` | 唐佳烨 |
| 9 | 性能 | 离线 P95 ≤ 2s | ✅ 通过（**P95 79ms**） | `evidence/bench.md` | 胡楠 |
| 10 | 交接 | 契约 / README / 测试报告 / 10 分钟演示齐全 | ✅ 通过 | `contract.md`、`handover.md`、本文件 | 胡楠 |

> 说明：4/5/6 三项的产物在别的 owner 手里，我只提供门禁与验收入口，不代签；截图受本机环境限制（见 `handover.md` 已知问题）。

### 2.1 证据索引

| 证据 | 证明什么 |
| --- | --- |
| `docs/pod2/contract.md` | 契约 v1.0 全文（字段/错误码/超时/幂等/mock/后端接入） |
| `tests/fixtures/pod2/analyze.response.json` | 冻结的完整响应（28 条命中，结构即契约） |
| `tests/pod2/contract.test.mjs` | 契约、fixture、幂等、冲突、超时、PII 共 13 项 |
| `tests/pod2/http.test.mjs` | 4 个端点 + 6 类错误码，随机端口真 HTTP，10 项 |
| `docs/pod2/evidence/e2e-three-links.json/.md` | 5178/5182/5190 每项状态码/耗时/runId/审计记录，P0=0 |
| `docs/pod2/evidence/backend-chain.json/.md` | 5180 端到端：文档入库 → 解析 → Pod2 审查 → 报告，10 项 |
| `docs/pod2/evidence/bench.json/.md` | 30 轮压测 P50/P95/最大值 |
| `docs/pod2/evidence/spotcheck-10.json` | 10 条抽检的自动校验明细（原文/偏移/法条/状态） |
| `docs/pod2/spotcheck-10.md` | 10 条人工复核判断 + 4 条改进项去向 |
| `docs/pod2/decision-log.md` | 拍板记录（含端口调整、P1 差异、依赖降级） |

---

## 3. 10 分钟演示脚本（答辩用）

> 演示前 1 分钟：`./start-pod2.ps1 -WithBackend`；浏览器开 `http://127.0.0.1:5190/`；备一份 `5178` 作对照。
> 断网可演示：默认离线规则引擎，不需要 API Key。

| 时间 | 讲什么 | 操作 / 指向 |
| --- | --- | --- |
| 0:00–1:00 | 痛点：租房合同看不完、看不懂；我们要做的是**能指回原文、能查到法条**的审查，不是「AI 说啥信啥」 | 打开 5190 首屏 |
| 1:00–3:00 | 架构：5178 原型（基线）、5180 后端（解析 + 文档流）、5182 Pod2（契约 + 真实引擎）、5190 前端（同源代理）；解析归 Pod1，Pod2 只收文本 | 讲 `contract.md` 第 1 节拓扑 |
| 3:00–5:30 | 主演示：载入「含坑合同」→ 28 条命中 / D 级；点高亮跳卡片、点卡片跳原文；每条都有原文 + 大白话 + 为什么 + 怎么改 + 法条 | 点样例 → 点一条「押三付十二」 |
| 5:30–7:00 | 对照实验：规范合同 0 命中 / A 级；非租赁短文本 0 命中并提示「未识别」——证明它不是「凡合同都吓你」 | 切「规范合同」样例 |
| 7:00–8:30 | 可信：28/28 双引用通过；抽检 10 条 10/10；后端链路 runId 与 Pod2 审计对得上；同一 requestId 重放不重复落库 | 打开 `/api/audit`、`backend-chain.md` |
| 8:30–9:30 | 工程化：契约测试 23 项 + 后端链路 10 项全绿；P95 79ms；mock 让前端不等引擎；20s 超时 + 9 类错误码 | 终端跑 `node tools/e2e_three_links.mjs` |
| 9:30–10:00 | 边界与下一步：PDF/DOCX 依赖缺失时显式降级；6 条 pending 法条待专家复核；误报治理与 5 合同基线在队友手里 | 收尾：**结论可复核，才敢叫可信** |

---

## 4. 答辩 Q&A 预案

**Q1：为什么默认不用大模型？**
A：离线规则 + BM25 已能跑出 28 条命中且 100% 双引用；大模型是增强项，开关在 `CONTRACT_COPILOT_LLM_KEY`。LLM 关闭/超时/429 时仍返回规则结果，这是契约里的降级要求（验收第 8 项）。

**Q2：怎么防止 AI 编法条？**
A：法条只能来自 `kb_laws.json`；`trust.verify` 校验条目存在性 + 条号 + 原文逐字比对，不通过就降级 `needs_review`，UI 和报告都会标「待人工复核」。抽检 10 条的 citations 全部能在 `/api/kb` 解析。

**Q3：20s 超时怎么保证？**
A：服务端对整次分析计时（`timing.budgetMs`），超时直接 504 `ANALYSIS_TIMEOUT`，不返回半成品；压测 P95 79ms，预算是兜底不是常态。

**Q4：幂等怎么做，为什么不是「重试就再来一次」？**
A：`requestId` + 输入 sha1，TTL 10 分钟；同键同输入返回首次 `runId` 且 `cached:true`，不重复落审计；同键换输入返回 409，避免前端悄悄拿到别人的结果。

**Q5：5178 / 5180 / 5182 / 5190 四个端口什么关系？**
A：5178 是冻结的原型基线（对照链路）；5180 是 Pod1 后端，负责上传/解析/端到端，`ANALYZE_MODE=remote` 时调 5182；5182 是按契约实现的 Pod2 服务；5190 是前端，`/api` 转 5182、`/api/v1` 转 5180。5178 与 5182 对同一份合同产出逐字一致的报告（只差「解析引擎」标注），P0 差异 0。

**Q6：误报怎么办？**
A：三道闸：规则负样本（队友的 70 例）、量化校验（押金月数/预付月数/租期/日费率都是算出来的，不是关键词）、双引用降级。规范合同 0 命中、非租赁文本 0 命中是基线门禁。

**Q7：5.5 人日怎么算的？**
A：计划 0.5 + 契约 1 + 骨架 1.5 + 联调 1 + 抽检答辩 1.5；实际投入里契约与联调是大头（契约改一次，四个模块都要跟）。

**Q8：现在还有什么没做完？**
A：6 条 pending 法条复核、5 合同基线、4 处产物 PII 全扫、UI 截图（本机缺 Chrome），以及后端 config 的 `.env` 覆盖顺序问题——都在交接文档里标了 owner，不是「假装完成」。

---

## 5. 附：本次交付文件清单

```
src/pod2/contract.mjs          契约校验（请求/响应/错误码/超时/幂等常量）
src/pod2/service.mjs           编排：mock→real、幂等、超时、审计
src/pod2/server.mjs            5182 API：/health、/api/analyze、/api/report、/api/audit、只读数据
tools/serve_ui.mjs             5190 前端：静态页 + /api→5182、/api/v1→5180
tools/make_fixture.mjs         用真实引擎冻结 mock fixture
tools/e2e_three_links.mjs      5178/5182/5190 联调 + P0 差异对比
tools/e2e_backend_chain.mjs    5180 → 5182 后端链路联调
tools/bench_pod2.mjs           性能压测（P95）
tools/spotcheck_pod2.mjs       AI 输出抽检 10 条
tests/pod2/contract.test.mjs   13 项
tests/pod2/http.test.mjs       10 项
tests/fixtures/pod2/*.json     请求/响应 fixture
docs/pod2/contract.md          契约 v1.0
docs/pod2/handover.md          交接文档
docs/pod2/spotcheck-10.md      人工抽检记录
docs/pod2/decision-log.md      决策记录
docs/pod2/evidence/*           联调 / 后端链路 / 压测 / 抽检证据
start-pod2.ps1                 一键起 5182 + 5190（-WithBackend 连 5180）
```
