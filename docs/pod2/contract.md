# Pod2 服务接口契约 v1.0（已冻结）

| 项目 | 内容 |
| --- | --- |
| 版本 | v1.0（2026-12-02 冻结） |
| Owner | 胡楠（Pod2 负责人） |
| 评审 | 黄嘉镇、肖启阳、唐佳烨、汤丰睿；Pod1 后端 A、前端接口人 |
| 实现 | `src/pod2/contract.mjs`（校验唯一实现）、`src/pod2/service.mjs`（编排）、`src/pod2/server.mjs`（HTTP） |
| 机器可读 | `tests/fixtures/pod2/analyze.request.json`、`analyze.response.json` |
| 测试 | `tests/pod2/contract.test.mjs`（13 项）、`tests/pod2/http.test.mjs`（10 项）、`tools/e2e_three_links.mjs`（23 项） |

> 一句话：**Pod2 收文本、出结构化风险结论。**
> `POST /api/analyze` 是唯一写接口；`report` / `audit` / 知识库是只读接口；PDF/DOCX 解析归 Pod1，不在本契约内。

---

## 1. 端口与三条链路

| 端口 | 角色 | 启动命令 | 说明 |
| --- | --- | --- | --- |
| 5178 | 原型（基线） | `node server.mjs` | 静态页 + API 同源，保留作对照，不再加功能 |
| 5180 | Pod1 后端（后端 A/B） | `cd backend && node server.mjs` | 文档上传/解析/端到端；`ANALYZE_MODE=remote` 时调 Pod2 |
| 5182 | **Pod2 服务** | `node src/pod2/server.mjs` | 本契约的实现，只做 API |
| 5190 | 前端 | `node tools/serve_ui.mjs` | 静态页 + 反代：`/api/*`→5182，`/api/v1/*`→5180 |

前端只认「同源 `/api`」，因此 5190 不需要改任何前端代码；5178 与 5190 的页面完全同源同构。
一键启动：`./start-pod2.ps1`（只起 5182 + 5190）或 `./start-pod2.ps1 -WithBackend`（连 5180 一起起）。

---

## 2. 端点总览

| 方法 | 路径 | 用途 | 成功码 |
| --- | --- | --- | --- |
| GET | `/health` | 服务、契约版本、依赖、知识库、规则数、审计条数 | 200 |
| GET | `/api/health` | 同上（兼容前端 `app.js` 的旧路径） | 200 |
| POST | `/api/analyze` | 合同审查（唯一写接口） | 200 |
| GET | `/api/report?id=<runId>` | 下载 Markdown 报告 | 200 |
| GET | `/api/audit?limit=20` | 审计记录（倒序、最多 200 条） | 200 |
| GET | `/api/kb` | 法条库全量（含 `review` 标记） | 200 |
| GET | `/api/rules` | 风险规则库全量 | 200 |
| GET | `/api/prompt` | 当前系统提示词 | 200 |
| GET | `/api/samples` | 样例清单 | 200 |
| GET | `/api/sample?name=` | 下载样例原件 | 200 |
| GET | `/api/mock` | 直接取 mock 响应（联调用） | 200 |
| GET | `/` | 服务卡片：端点清单 + 文档路径 | 200 |

响应头统一带 `x-pod2-contract: 1.0`、`access-control-allow-origin: *`。

---

## 3. 请求：`POST /api/analyze`

支持两种 `Content-Type`：`application/json` 或 `multipart/form-data`（文件上传）。

### 3.1 JSON 字段

| 字段 | 类型 | 必填 | 约束 | 说明 |
| --- | --- | --- | --- | --- |
| `schemaVersion` | string | 否 | 若给则必须为 `"1.0"` | 缺省按 1.0 处理；给错 → 400 `UNSUPPORTED_SCHEMA` |
| `requestId` | string | 否 | 8–64 位 `[A-Za-z0-9._:-]` | 幂等键。给了才做幂等；建议 `req-<日期>-<序号>` |
| `filename` | string | 否 | ≤200 字 | 只用于报告展示；缺省 `pasted-text.txt` |
| `text` | string | 是 | 1–200000 字 | 合同正文。空白串 → 400 `EMPTY_TEXT` |
| `clauses` | array | 否 | 每项含 `id`/`start`/`end` | Pod1 已切好的条款；缺省由 Pod2 用同一套切分逻辑自切 |
| `pageCount` | number | 否 | 1–10000 | 文件入口解析出的真实页数，用于报告抬头；缺省按 1 页（纯文本入参时正常缺省）。2026-12-07 增补，向后兼容 |

```json
{
  "schemaVersion": "1.0",
  "requestId": "req-20261202-0001",
  "filename": "租房合同-含坑.txt",
  "text": "房屋租赁合同\n第一条 房屋情况……"
}
```

### 3.2 multipart 字段

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `file` | 二选一 | 交给 Pod1 解析器（txt/md 可用；pdf/docx 依赖 `pdfjs-dist`/`jszip`，缺依赖 → 424） |
| `text` | 二选一 | 粘贴文本 |
| `requestId` | 否 | 同 JSON |

文件上限 12MB（超出 → 413）。解析成功但没提取到文字（扫描件）→ 422 `EMPTY_EXTRACTION`。

---

## 4. 响应：200 成功

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `schemaVersion` | string | 固定 `"1.0"` |
| `requestId` | string | 回显；未传则服务端补一个 `srv-<ts>` |
| `runId` | string | 本次运行 ID，用于取报告与审计对账 |
| `cached` | bool | 是否命中 requestId 幂等缓存 |
| `mode` | `"real"` \| `"mock"` | 数据来源，验收只认 `real` |
| `timing` | object | `{ totalMs, budgetMs, stages: [{ name, owner, ms }] }`，预算默认 20000ms |
| `document` | object | `filename/engine/charset/pageCount/chars`、`clauses[{id,heading,title,start,end}]`、`text`（**已脱敏**） |
| `findings` | array | 风险结论，按原文偏移升序 |
| `facts` | object | 关键条款量化事实（月租金、押金月数、预付月数、租期等） |
| `grade` | object | `{ level: A/B/C/D/?, label, color }`；非租赁文本为 `?` |
| `score` | number | 风险分（`high=3.5 / mid=2 / low=1` 加权求和） |
| `stats` | object | `{ total, verified, needsReview, rejected, pendingExpertReview[], score }` |
| `notices` | string[] | 降级与免责提示 |
| `knowledge` | object | `{ meta, size }`，法条库版本 |
| `report` | string | Markdown 报告全文（**已脱敏**） |

### 4.1 `findings[i]` 字段

| 字段 | 说明 |
| --- | --- |
| `id` | `<ruleId>@<起始偏移>`，稳定可对账 |
| `ruleId` / `name` / `category` / `severity` | `severity ∈ high/mid/low` |
| `clauseId` / `clauseHeading` | 命中条款 |
| `start` / `end` | 在 `document.text` 中的字符偏移（前端高亮用） |
| `evidence` | 合同原文引用（逐字，≤200 字，可带 `…`）；缺失类为「（全文未见与「X」对应的约定）」 |
| `plain` / `why` / `fix` | 大白话解读 / 为什么是坑 / 建议改法 |
| `citations` | `[{ via: rule\|bm25, entry: {id,source,article,topic,text,tags,review,...}, ok }]`，至少 1 条 |
| `checks` | `{ quoteOk, kind: quote\|absence, citationCount, allCitationsResolve, pendingExpertReview[] }` |
| `status` | `verified`（双引用通过）/ `needs_review`（未通过，不得作为结论）/ `rejected`（保留位） |

### 4.2 不变式（契约测试会检查）

1. `stats.total === findings.length`；
2. 每条 `findings[i].citations.length ≥ 1`，且 `entry.id` 必须能在 `/api/kb` 中找到；
3. `document.text` 与 `report` 中身份证/手机号已脱敏；
4. 同一输入 + 同一规则库/法条库 → `findings` 的 `(ruleId,start,end,severity,status)` 集合完全一致（报告仅「生成时间」与「解析引擎」两行可变）。

---

## 5. 错误码

错误体统一为：

```json
{ "schemaVersion": "1.0", "requestId": "req-...", "error": { "code": "EMPTY_TEXT", "message": "没有可分析的合同文本", "hint": "", "retryable": false } }
```

| HTTP | code | retryable | 触发条件 | 调用方处理 |
| --- | --- | --- | --- | --- |
| 400 | `INVALID_JSON` | 否 | 请求体不是合法 JSON | 修请求，不要重试 |
| 400 | `INVALID_REQUEST` | 否 | 字段类型/长度/`mode`/`requestId` 格式不合法 | 修请求 |
| 400 | `EMPTY_TEXT` | 否 | `text` 为空或全空白 | 提示用户重新上传 |
| 400 | `UNSUPPORTED_SCHEMA` | 否 | `schemaVersion ≠ "1.0"` | 升级调用方 |
| 405 | `INVALID_REQUEST` | 否 | 对 `/api/analyze` 用了非 POST | 改方法 |
| 409 | `IDEMPOTENCY_CONFLICT` | 否 | 同一 `requestId` 换了输入 | 换 requestId |
| 413 | `PAYLOAD_TOO_LARGE` | 否 | 请求体 > 12MB | 压缩/裁剪后重传 |
| 422 | `UNSUPPORTED_FILE_TYPE` | 否 | 扩展名不在支持集 | 转 txt |
| 422 | `EMPTY_EXTRACTION` | 否 | 文件解析出空文本（扫描件） | 走 OCR 或手工粘贴 |
| 424 | `POD1_PARSE_FAILED` | 否 | Pod1 解析抛错（含缺 `pdfjs`/`jszip`） | 用文本入参兜底 |
| 404 | `REPORT_NOT_FOUND` | 否 | `runId` 不存在 / 路径不存在 | 核对 runId |
| 504 | `ANALYSIS_TIMEOUT` | 是 | 超过 `POD2_TIMEOUT_MS`（默认 20000） | 稍后重试或关闭 LLM |
| 500 | `INTERNAL_ERROR` | 是 | 未捕获异常 | 带 `runId` 报给胡楠 |
| 502 | `UPSTREAM_UNAVAILABLE` | 是 | 5190 代理连不上 5182 / 5180（仅前端层） | 先起 Pod2（5182）或后端（5180） |

`retryable=true` 的才允许自动重试，且最多 1 次（20s 预算内）。

---

## 6. 超时与幂等

- **超时**：服务端对整次分析计时，超过 `timing.budgetMs`（默认 20000ms，`POD2_TIMEOUT_MS` 可调）返回 504 `ANALYSIS_TIMEOUT`，不返回半成品。
- **幂等**：`requestId` 为幂等键，TTL 10 分钟。
  - 同 `requestId` + 同输入 → 返回首次结果，`cached: true`，`runId` 相同（不重复落审计）。
  - 同 `requestId` + 不同输入 → 409 `IDEMPOTENCY_CONFLICT`。
  - 不传 `requestId` → 不做幂等（每次都是新运行）。
- **审计**：每次真实运行落一条 `outputs/audit.jsonl`，含 `runId/requestId/inputSha1/contract/service/findings/ms/piiMasked`，**不含正文**。

---

## 7. mock 契约

联调期前端不等真实引擎：

```powershell
# 方式一：查询参数
POST /api/analyze?mode=mock
# 方式二：请求头
x-pod2-mode: mock
# 方式三：服务启动时全局默认
$env:POD2_MODE="mock"; node src/pod2/server.mjs
```

- mock 返回 `tests/fixtures/pod2/analyze.response.json`（由真实引擎跑「含坑合同」后冻结，28 条命中 / 评级 D）。
- 响应结构与真实模式**完全一致**，仅 `mode:"mock"`、`timing.totalMs` 固定为 2ms、`runId` 为 `mock-<hash>`。
- mock 不落审计、不写 `outputs/`，避免污染验收证据。
- **规则：mock 数据只能用于联调，不能作为验收证据**；验收一律看 `mode:"real"`。

---

## 8. 与 Pod1 的边界

| 事项 | 归属 | 约定 |
| --- | --- | --- |
| PDF/DOCX/OCR 解析 | Pod1 | Pod2 只收 `text`（可选 `clauses`） |
| 条款切分 | Pod1 优先 | Pod1 传 `clauses` 则直接用；没传则由 Pod2 用 `splitClauses` 兜底 |
| 解析失败 | Pod1 | Pod2 原样返回 424，附 `hint`，不吞异常 |
| 20s 预算 | Pod2 | Pod1 解析耗时也计入总预算（文件路径下先解析再分析） |
| 字符偏移 | Pod1 → Pod2 | `clauses[].start/end` 必须是**原文**偏移，否则高亮会错位 |

本机未装 `pdfjs-dist` / `jszip` 时，`/health.deps` 会显示 `pdfjs:false, jszip:false` 并给出 `degraded` 提示，PDF/DOCX 入口返回 424；TXT 与粘贴不受影响。

### 8.1 后端调用 Pod2（5180 → 5182）

后端 `backend/src/analyze/pod2.client.mjs` 在 `ANALYZE_MODE=remote` 时请求 `POD2_BASE_URL + /api/analyze`，body 为 `{ text, filename }`（当前 `filename` 传的是 `documentId`）。Pod2 返回本契约的完整响应，后端把 `analysis` 原样透传给前端；`5190` 已把 `/api/v1/*` 反代到 5180，所以前端只需换路径前缀。

联调验证：`node tools/e2e_backend_chain.mjs` → 10/10；证据 `docs/pod2/evidence/backend-chain.md`：28 命中 / D / 28 双校验，报告 13014 字，Pod2 侧审计能按 `runId` 对上后端本次调用。

> 已知问题（报后端 A）：`backend/src/config/index.mjs` 先读 `.env` 再读 `.env.example`，后者会覆盖前者，本地 `.env` 改 `ANALYZE_MODE` 不生效。联调时用环境变量最稳：`$env:ANALYZE_MODE='remote'; $env:POD2_BASE_URL='http://127.0.0.1:5182'`（`start-pod2.ps1 -WithBackend` 已内置）。

---

## 9. 变更规则

1. 冻结后**只增不改不删**：新增字段可选、有默认值；改名/改语义/删字段一律视为破坏性变更。
2. 破坏性变更 → `schemaVersion` 升到 `2.0`，并保留 1.0 至少一个迭代。
3. 任何变更走变更单（`docs/pod2/decision-log.md`），24 小时内必须给出「同意/不同意/有条件同意」，沉默不算通过。
4. 字段争议由胡楠拍板；跨 Pod 争议由 Pod1 后端 A / 前端接口人书面确认。

### 变更记录

| 日期 | 版本 | 变更 | 提出/拍板 |
| --- | --- | --- | --- |
| 2026-12-02 | 1.0 | 首版冻结：4 个端点、请求/响应/错误码/超时/幂等、mock 契约 | 胡楠 |

---

## 10. 验证方式

```powershell
node tools/make_fixture.mjs          # 重新冻结 mock fixture（真实引擎跑一遍）
node tests/pod2/contract.test.mjs    # 契约 + 幂等 + 超时 + PII（13 项）
node tests/pod2/http.test.mjs        # 四个端点 + 错误码（10 项，随机端口）
node tools/e2e_three_links.mjs       # 5178 / 5182 / 5190 联调（23 项，P0 清零）
node tools/e2e_backend_chain.mjs     # 5180 → 5182 后端链路（10 项）
```

> 受限沙箱里 `node --test tests/pod2/` 会因 `spawn EPERM` 失败（测试运行器要给子进程开管道），
> 直接 `node <file>.test.mjs` 即可，二者断言完全相同；本机正常环境两种都行。

证据：`docs/pod2/evidence/e2e-three-links.json`（每项状态码/耗时/runId/审计记录）。
