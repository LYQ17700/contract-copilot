# Pod2 交接文档（handover）

- 交接人：胡楠
- 第二轮更新：提示词 & 风险识别 Agent（黄嘉镇），2026-12-07
- 版本：2026-12-07（在 12-02 契约 v1.0 冻结版基础上，补齐 6 项 Agent 任务，变更清单见第 8 节）
- 适用：接手的同学 / 答辩前彩排 / 下一轮迭代

---

## 1. 一分钟上手

```powershell
cd contract-copilot-main\contract-copilot-main
./start-pod2.ps1                 # 起 5182（Pod2 API）+ 5190（前端）
./start-pod2.ps1 -WithBackend    # 再起 5180（Pod1 后端，ANALYZE_MODE=remote → 5182）
# 浏览器打开 http://127.0.0.1:5190/
```

| 端口 | 是什么 | 单独启动 |
| --- | --- | --- |
| 5182 | Pod2 服务（本契约实现） | `node src/pod2/server.mjs` |
| 5190 | 前端（静态页 + `/api`→5182、`/api/v1`→5180） | `node tools/serve_ui.mjs` |
| 5180 | Pod1 后端（文档上传/解析/端到端） | `cd backend && node server.mjs` |
| 5178 | 原型（对照链路，冻结） | `node server.mjs` |

要求：Node.js 18+。**注意本机当前是 16.16**，服务本身能跑，但 `fetch` 与 `node --test` 类脚本不可用（见 5.2 第 3 条）。Pod2 与原型**不需要 `npm install`**：离线规则引擎 + BM25 自带；PDF/DOCX 解析才需要 `pdfjs-dist`/`jszip`（后端目录）。

**大模型（可选）**：仓库**不含** `.env`（公开仓库不存放密钥）。把 `.env.example` 复制成 `.env`，`CONTRACT_COPILOT_LLM_KEY` 找项目负责人要，填完服务启动时自动加载：

```
CONTRACT_COPILOT_LLM_KEY=sk-...
CONTRACT_COPILOT_LLM_BASE_URL=https://api.deepseek.com/v1
CONTRACT_COPILOT_LLM_MODEL=deepseek-chat
CONTRACT_COPILOT_LLM_PROTOCOL=chat
```

不配 Key 也能全流程跑（纯规则引擎），`/health.llm.enabled` 会如实返回 `false`。要临时关掉模型：`POD2_LLM=off`。

---

## 2. 常用命令

```powershell
# 健康检查（契约版本、依赖、知识库、规则数、审计条数）
Invoke-RestMethod http://127.0.0.1:5182/health

# 审查一份文本（真实模式）
$body = @{ schemaVersion='1.0'; requestId='demo-0001'; filename='合同.txt'; text=(Get-Content -Raw data/samples/租房合同-含坑.txt) } | ConvertTo-Json
$r = Invoke-RestMethod -Uri http://127.0.0.1:5182/api/analyze -Method Post -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($body))
$r.findings.Count; $r.grade.level; $r.runId

# 取报告 / 审计
Invoke-WebRequest "http://127.0.0.1:5182/api/report?id=$($r.runId)" -OutFile report.md
Invoke-RestMethod "http://127.0.0.1:5182/api/audit?limit=5"

# mock（联调用，不落审计）
Invoke-RestMethod -Uri 'http://127.0.0.1:5182/api/analyze?mode=mock' -Method Post -ContentType 'application/json' -Body '{"text":"x"}'

# 后端链路（需 5180 以 remote 启动）：
#   POST /api/v1/documents {text} → POST /api/v1/documents/:id/analyze → analysis 即 Pod2 响应
```

## 3. 验证与取证

```powershell
node tests/pod2/contract.test.mjs    # 13 项：契约/fixture/幂等/冲突/超时/PII
node tests/pod2/http.test.mjs        # 10 项：4 端点 + 6 类错误码（随机端口）
node tools/e2e_three_links.mjs       # 23 项：5178/5182/5190 联调，P0 差异清零
node tools/e2e_backend_chain.mjs     # 10 项：5180 → 5182，后端透传 Pod2 结果
node tools/bench_pod2.mjs            # 30 轮压测，P95
node tools/spotcheck_pod2.mjs        # 抽检 10 条 AI 输出
node tools/make_fixture.mjs          # 重新冻结 mock fixture（改了规则/法条后必跑）

# 本轮新增的三条回归（都不出网、不需要 Key）
node tools/selftest_llm.mjs          # 40 项：分批/并发限流/拒答/Schema/超时/重试/降级/双协议
node tools/selftest_merge.mjs        # 16 项：结论合并（定位/去重/规则优先/阈值可配）
node tools/corpus_check.mjs          # 70 例语料门禁：0 误报 / 0 误判 / 35 例全命中
```

**改规则之前先跑 `corpus_check.mjs` 存个底**：它会把「本来不该报的现在报了」直接标红。历史上它已经抓出 6 个真 bug（见 `docs/pod2/corpus.md` 第 6 节）。

证据落在 `docs/pod2/evidence/`（每次运行覆盖，JSON 里带时间戳与 runId）。

---

## 4. 代码地图（Pod2 部分）

| 文件 | 职责 | 改动注意 |
| --- | --- | --- |
| `src/pod2/contract.mjs` | 契约唯一实现：校验、错误码、超时/幂等参数 | 改它会同时影响服务、fixture、测试；改完必须同步 `docs/pod2/contract.md` |
| `src/pod2/service.mjs` | 编排 `analyze→merge→verify→report→audit`；mock/real、幂等缓存、超时 | 别在这里跳 `trust.verify`，否则双引用形同虚设 |
| `src/pod2/server.mjs` | HTTP 层：路由、multipart、错误码映射、只读接口；默认 5182 | 新增端点记得加进 `GET /` 的端点清单 |
| `tools/serve_ui.mjs` | 前端静态页 + 反代（`/api/*`→5182，`/api/v1/*`→5180） | 前端只认同源 `/api`，不要写死端口 |
| `src/pod2/agent.mjs` | 规则命中 + 12 类量化校验 + 8 类事实抽取 + 租赁合同判定（黄嘉镇） | 规则库改动后重跑 `corpus_check` 与 `make_fixture` |
| `src/pod2/prompts.mjs` | 提示词 v2：3 个 few-shot、JSON Schema、依据不足拒答（黄嘉镇） | 改 few-shot 会改变模型结论；改完必须跑 `corpus_check --llm` 看趋势 |
| `src/pod2/llm.mjs` | LLM 客户端 v2（双协议/批次/并发/Schema 校验/原文拒答）+ 事实补抽（黄嘉镇） | 整轮预算 `BUDGET_MS` 必须 < 契约的 20s，否则 504 |
| `src/pod2/merge.mjs` | 规则与模型结论去重合并，规则优先（黄嘉镇） | 5178 与 5182 共用；改它会同时影响两条链路 |
| `src/pod2/fact-spec.mjs` | 8 类事实的唯一定义：范围、枚举、展示格式 | `web/app.js` 里有一份手工同步的展示列表，改这里要一起改 |
| `tools/corpus_check.mjs` + `data/corpus/` | 70 例正负样本门禁（黄嘉镇） | 新增规则时同步加正样本，否则等于没测 |
| `src/pod2/trust.mjs` | 双引用、PII、审计（肖启阳/汤丰睿） | 审计只存元数据，不要加正文 |
| `src/pod2/report.mjs` | 报告模板（唐佳烨） | 改模板后比对 5178/5182 报告正文（P0 项） |
| `backend/src/analyze/pod2.client.mjs` | 后端调 Pod2 的唯一边界（A 提供、Pod2 实现） | 要动契约字段，先改 `contract.md` 再改这里 |

---

## 5. 已知问题（诚实清单）

> 2026-12-07 复核：原 10 条里 **1 条已修复（#7 LLM 接入）、1 条部分缓解（#2 截图）**；另有 3 个本轮新发现的问题已修复。仍存在的 12 条见 5.2。

### 5.1 本轮已修复

| 问题 | 怎么修的 |
| --- | --- |
| **5190 前端从来没成功渲染过分析结果**（点样例必报 `Cannot read properties of undefined (reading 'forEach')`） | `web/app.js` 是照 5178 写的，阶段耗时读顶层 `stages`；5182 契约把它放在 `timing.stages`。已兼容两种结构，错误对象也改为取 `error.message` |
| 原 #7：LLM 未接入 | 接 DeepSeek `deepseek-chat`（`.env` 配置）。注意 `deepseek-flash` / `deepseek-v4-pro` 是推理模型，实测单份合同 54s+（7511 思考 token），会吃穿 20s 预算，不能用 |
| 5178 与 5182 同一次分析结论数不一致（32 vs 31） | 两条链路各写了一套去重。已统一到 `src/pod2/merge.mjs`，现在都是 28 条（纯规则）/ 29 条（含模型） |
| 评级 bug：只有一条 high 的合同被评为 A 级 | `grade()` 增加「high ≥ 1 最低给 B」 |
| 原 #2：UI 截图缺失 | 本机有 Chrome，`tmp/ui_check.cjs` 可驱动真实 Chrome 点击并截图到 `outputs/`（见第 5.2 条 2 的说明） |
| 原 #1：PDF/DOCX 解析依赖缺失 | 根目录加了 `package.json`（`pdfjs-dist@2.16.105` + `jszip`），`npm install` 后 PDF/DOCX 均可用；`pdf.mjs` 同时兼容 pdfjs 2.x（Node 16）与 4.x（Node 18+）。实测 PDF 2 页 1272 字、DOCX 1143 字 |
| PDF 报告页数恒为 1 | 契约请求新增可选字段 `pageCount`，服务端把解析出的真实页数透传到报告抬头（2 页 PDF 现在显示 2 页） |

### 5.2 仍存在的问题

| # | 问题 | 影响 | 临时办法 | 下一步 |
| --- | --- | --- | --- | --- |
| 1 | PDF/DOCX 依赖需要 `npm install`（换机器或清空 `node_modules` 后要重装） | 没装时 PDF/DOCX 返回 424，界面显示 PDF ✗ | 已装好；重装：`npm install` | `/health.deps` 会显示 `pdfjs/jszip` 是否就绪 |
| 2 | `tools/screenshot_ui.mjs` 依赖打包的 playwright（codex-runtimes 目录不存在） | 仓库内截图脚本仍不可用 | 用 `tmp/ui_check.cjs`（临时装的 playwright-core + 本机 Chrome） | 把 playwright-core 加进后端依赖，或改用 CDP |
| 3 | 本机 Node 是 16.16：没有全局 `fetch`，也没有 `node:test` | `node --test` 与 `fetch` 类脚本跑不了 | 自测脚本改用 `node:http` + 手写断言（本轮 `selftest_*` 已这样处理） | 升到 Node 18+ |
| 4 | 5178 与 5182 报告「解析引擎」标注不同（`direct` vs `pod2-text`） | P2 差异，不影响结论 | e2e 比对时归一化引擎名 | 统一口径或下线原型 |
| 5 | 后端 config 里 `.env` 被 `.env.example` 覆盖 | 本地 `.env` 改 `ANALYZE_MODE` / `POD2_BASE_URL` 不生效 | 用环境变量启动（`start-pod2.ps1 -WithBackend` 已内置） | 后端 A 调换 `loadConfig` 里两个 spread 的顺序 |
| 6 | 后端调 Pod2 时 `filename` 传的是 `documentId` | Pod2 报告标题显示 `doc_xxx` 而非原文件名 | 无功能影响 | 后端 A 在 `pod2.client.mjs` 里带上原文件名（契约已允许） |
| 7 | 审计无轮转 | `outputs/audit.jsonl` 会持续变大 | 手工截断 | 按 30 天轮转脚本补齐 |
| 8 | 超时后后台运行不被取消 | 504 返回后该次分析仍可能落一条审计 | 同一 requestId 10 分钟内重放拿缓存 | LLM 侧已有整轮预算（`LLM_BUDGET_MS`），但没有把 AbortSignal 传到 provider |
| 9 | 幂等缓存是进程内 Map | 重启后失效；多实例不共享 | 单实例演示足够 | 换 Redis/文件锁再谈多实例 |
| 10 | 模型补抽的 8 类事实没有原文锚点 | UI 上不能点击跳转到原文；规则抽的可以 | 报告里标注来源「模型补抽」 | 让模型同时返回 quote（token 成本会上去） |
| 11 | 6 个量化阈值是经验值，标了 `review: "pending"` | 不是法条原文写死的，答辩可能被追问 | 报告里如实标注待复核 | 找法学同学给依据（与 6 条 pending 法条一起） |
| 12 | **Key 不在仓库里**（公开仓库，`.env` 被忽略） | 新克隆下来直接跑，`/health.llm.enabled=false` 是正常的 | 找项目负责人要 Key，填到本地 `.env` | 成员变动或 Key 外流时去 DeepSeek 后台重置 |

---

## 6. 回滚方案

**本轮改动清单**（手工回滚按这个来；本目录尚未初始化为 git 仓库，`git checkout` 暂时用不了）：

- 新增：`src/env.mjs`、`src/pod2/merge.mjs`、`src/pod2/fact-spec.mjs`、`tools/selftest_llm.mjs`、`tools/selftest_merge.mjs`、`tools/corpus_check.mjs`、`data/corpus/`、`.env`、`.env.example`、`docs/pod2/corpus.md`
- 修改：`server.mjs`、`src/pipeline.mjs`、`src/pod2/{llm,prompts,agent,service,server,report}.mjs`、`web/app.js`、`data/risk_rules.json`、`README.md`
- **没动**：`src/pod2/contract.mjs`、`src/pod2/trust.mjs`、`src/pod2/kb.mjs`、`data/kb_laws.json`、`tests/fixtures/pod2/analyze.response.json`（冻结响应保持 12-02 的 28 条，改规则时一直对齐着）

- 运行期：`outputs/` 里的 `*.report.md` / `*.result.json` / `audit.jsonl` 可整体删除，无数据库、无外部状态；`backend/var/` 是上传暂存，可删。
- **关掉大模型回到纯规则**：`POD2_LLM=off` 再启动即可（结论回到 28 条 / D）。
- **完全回到 12-02 的旧链路**：还原 `src/pipeline.mjs` 与 `web/app.js`（5178 已不是「未改动」的基线了，注意别拿它当回滚兜底）。
- `tmp/` 整个目录是本次调试用的脚手架（启动脚本、截图脚本、playwright-core），可整目录删除，不影响项目。

---

## 7. 交接清单（接收人逐项打勾）

- [ ] 跑通 `start-pod2.ps1`，打开 5190 能看到页面与健康状态
- [ ] `GET /health`（5182）看到 `contract: 1.0`、`kb.size: 46`、`rules: 35`、`llm.enabled` 与预期一致
- [ ] 跑通 10 个测试/取证命令，知道证据在哪
- [ ] 主演示「含坑合同」：纯规则 **28 条 / D**；开启模型 **29 条 / D**（模型有随机性，28–30 属正常，别拿它当断言）
- [ ] 「规范合同」0 条 / A；非租赁文本 0 条 / 评级 `?`
- [ ] 跑 `corpus_check.mjs`，知道 70 例的构成与「误报 / 误判 / 召回」三个口径
- [ ] 知道 mock 与 real 的区别，以及 mock 不能当验收证据
- [ ] 跑通 `e2e_backend_chain.mjs`，知道 5180 怎么调 5182
- [ ] 知道 PDF/DOCX 为什么降级、怎么装依赖
- [ ] 知道 8 类关键条款事实、报表里的「来源」列（规则 / 模型补抽）是什么意思
- [ ] 知道合并策略是「规则优先」，以及 `stats.merged` 里那几个计数
- [ ] 知道 6 条 pending 法条 + 6 个 pending 阈值要找谁复核
- [ ] **知道仓库不含 Key**：要用大模型找负责人要，填到本地 `.env`（`.env.example` 是模板）
- [ ] 读完 `contract.md` 第 5、6 节（错误码、超时幂等）

> 交接不是「文档给你了」，是上面这些你能自己复现一遍。

---

## 8. 本轮变更（2026-12-07）

### 8.1 六项 Agent 任务落在哪

| 任务 | 代码位置 | 怎么验 |
| --- | --- | --- |
| 1. 8 类关键条款事实 | `agent.mjs` 事实抽取 + `fact-spec.mjs`（唯一定义）+ `llm.mjs::extractFactsWithAI` | 报告「8 类覆盖 N/8」+ 表格「来源」列 |
| 2. 规则 27→35 + 6 类量化校验 | `data/risk_rules.json`（+8 条）、`agent.mjs`（+6 个 check） | `corpus_check.mjs`：32 条期望规则全命中 |
| 3. Prompt v2 | `prompts.mjs`（3 few-shot / 分批 / Schema / 拒答） | `selftest_llm.mjs` 40 项 |
| 4. LLM 客户端 v2 | `llm.mjs`（双协议 / 批次 / 并发 / 校验 / 降级） | `selftest_llm.mjs` 40 项 |
| 5. 去重与冲突合并 | `merge.mjs` + `service.mjs`/`pipeline.mjs` 共用 | `selftest_merge.mjs` 16 项；命中数 37 → 29 |
| 6. 70 例样本 + 误报治理 | `data/corpus/` + `tools/corpus_check.mjs` | 0 误报 / 0 误判 / 35 例全命中 |

### 8.2 三个「为什么这么定」的设计决定

1. **模型抽的事实不参与规则判定**，只做展示。否则模型幻觉出一个「押金 5 个月」，就会直接产出一条带法条引用的风险结论，双引用校验也拦不住（它只校验法条 id 存在）。报告里用「来源」列把这个边界显式标出来。
2. **去重看引文位置，不看措辞相似度**。实测真实重复的文本相似度只有 0.09–0.35，而「模型引文被规则引文完整包含」的比例是 1.0。用相似度当阈值会把不同问题误并。
3. **不用推理模型**。`deepseek-flash` / `deepseek-v4-pro` 单份合同 54s+（7511 个思考 token），直接吃穿契约的 20s 预算；`deepseek-chat` 不开思考，同一份约 5–6s。

### 8.3 基线数字（答辩直接引用这套）

| 指标 | 值 |
| --- | --- |
| 规则 / 量化校验 / 知识库 | 35 条 / 12 类 / 46 条 |
| 含坑合同 | 28 条（纯规则）、29 条（含模型），D 级，~6s |
| 规范合同 / 非租赁文本 | 0 条 / 0 条（评级 `?`） |
| 双引用校验 | 29 / 29 通过，0 待复核 |
| 语料门禁 | 70 例：0 误报、0 误判、35 例全命中、32/32 规则覆盖 |
| 自测 | `selftest_llm` 40 项 + `selftest_merge` 16 项 + 语料 70 例 |

### 8.4 下一轮最该做的三件事

1. 6 条 `pending` 法条 + 6 个 `pending` 量化阈值找法学同学复核（答辩最容易被追问）。
2. Node 升到 18+：`node --test` 与 `fetch` 类脚本才能跑，现在只能用手写断言的自测脚本绕。
3. 用真实合同（不是自造语料）扩样本，重点补「同一规则在长合同里的隐蔽写法」。
