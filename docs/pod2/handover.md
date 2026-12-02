# Pod2 交接文档（handover）

- 交接人：胡楠
- 版本：2026-12-02（契约 v1.0 冻结版；同日上午并入 `contract-copilot-main`，Pod2 服务端口 **5182**）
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

要求：Node.js 18+（本机 v24 已验证）。Pod2 与原型**不需要 `npm install`**：离线规则引擎 + BM25 自带；PDF/DOCX 解析才需要 `pdfjs-dist`/`jszip`（后端目录）。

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
```

证据落在 `docs/pod2/evidence/`（每次运行覆盖，JSON 里带时间戳与 runId）。

---

## 4. 代码地图（Pod2 部分）

| 文件 | 职责 | 改动注意 |
| --- | --- | --- |
| `src/pod2/contract.mjs` | 契约唯一实现：校验、错误码、超时/幂等参数 | 改它会同时影响服务、fixture、测试；改完必须同步 `docs/pod2/contract.md` |
| `src/pod2/service.mjs` | 编排 `analyze→verify→report→audit`；mock/real、幂等缓存、超时 | 别在这里跳 `trust.verify`，否则双引用形同虚设 |
| `src/pod2/server.mjs` | HTTP 层：路由、multipart、错误码映射、只读接口；默认 5182 | 新增端点记得加进 `GET /` 的端点清单 |
| `tools/serve_ui.mjs` | 前端静态页 + 反代（`/api/*`→5182，`/api/v1/*`→5180） | 前端只认同源 `/api`，不要写死端口 |
| `src/pod2/agent.mjs` | 规则命中 + 量化校验（黄嘉镇） | 规则库改动后重跑 `make_fixture` 与回归 |
| `src/pod2/trust.mjs` | 双引用、PII、审计（肖启阳/汤丰睿） | 审计只存元数据，不要加正文 |
| `src/pod2/report.mjs` | 报告模板（唐佳烨） | 改模板后比对 5178/5182 报告正文（P0 项） |
| `backend/src/analyze/pod2.client.mjs` | 后端调 Pod2 的唯一边界（A 提供、Pod2 实现） | 要动契约字段，先改 `contract.md` 再改这里 |

---

## 5. 已知问题（诚实清单）

| # | 问题 | 影响 | 临时办法 | 下一步 |
| --- | --- | --- | --- | --- |
| 1 | 本机没有 `pdfjs-dist` / `jszip` | 后端/原型的 PDF/DOCX 返回 424；界面显示 PDF ✗ | 用 TXT 或粘贴文本；`/health.deps` 会显式暴露 | 装依赖或设 `CONTRACT_COPILOT_NODE_MODULES` |
| 2 | 本机没有 Chrome / Playwright | `tools/screenshot_ui.mjs` 不可用，UI 截图证据缺失 | 用两条 e2e 的 HTTP 层证据替代 | 唐佳烨在装好 Chrome 的机器补截图 |
| 3 | 受限沙箱里 `node --test tests/pod2/` 报 `spawn EPERM` | 目录式跑测试失败 | 直接 `node tests/pod2/xxx.test.mjs`，断言一致 | 正常机器用 `node --test` 即可 |
| 4 | 5178 与 5182 报告「解析引擎」标注不同（`direct` vs `pod2-text`） | P1 差异，不影响结论 | e2e 比对时归一化引擎名 | 若统一口径，给 5178 打补丁或下线原型 |
| 5 | 后端 config 里 `.env` 被 `.env.example` 覆盖 | 本地 `.env` 改 `ANALYZE_MODE` / `POD2_BASE_URL` 不生效 | 用环境变量启动（`start-pod2.ps1 -WithBackend` 已内置） | 后端 A 调换 `loadConfig` 里两个 spread 的顺序 |
| 6 | 后端调 Pod2 时 `filename` 传的是 `documentId` | Pod2 报告标题显示 `doc_xxx` 而非原文件名 | 无功能影响 | 后端 A 在 `pod2.client.mjs` 里带上原文件名（契约已允许） |
| 7 | LLM 未接入（无 Key） | 只有规则引擎结果；`/health.llm.enabled=false` | 设 `CONTRACT_COPILOT_LLM_KEY` 后自动叠加 | 唐佳烨做 5 合同 offline vs LLM 对比 |
| 8 | 审计无轮转 | `outputs/audit.jsonl` 会持续变大 | 手工截断 | 汤丰睿按 30 天轮转脚本补齐 |
| 9 | 超时后后台运行不被取消 | 504 返回后该次分析仍可能落一条审计 | 同一 requestId 10 分钟内重放拿缓存 | 需要时给 LLM 调用加 AbortSignal |
| 10 | 幂等缓存是进程内 Map | 重启后失效；多实例不共享 | 单实例演示足够 | 换 Redis/文件锁再谈多实例 |

---

## 6. 回滚方案

- 代码：`git checkout -- src/pod2 docs/pod2 tests/pod2 tools`（新增文件直接删）；`backend/` 只改过 `.env.example` 的两行，可单独还原。
- 运行期：`outputs/` 里的 `*.report.md` / `*.result.json` / `audit.jsonl` 可整体删除，无数据库、无外部状态；`backend/var/` 是上传暂存，可删。
- 演示兜底：5178 原型未改动，`node server.mjs` 即可回到旧链路；把后端 `ANALYZE_MODE` 切回 `mock` 就退出 Pod2。

---

## 7. 交接清单（接收人逐项打勾）

- [ ] 跑通 `start-pod2.ps1`，打开 5190 能看到页面与健康状态
- [ ] `GET /health`（5182）看到 `contract: 1.0`、`kb.size: 46`、`rules: 27`
- [ ] 跑通 6 个测试/取证命令，知道证据在哪
- [ ] 主演示「含坑合同」出 28 条 / D；「规范合同」0 条 / A
- [ ] 知道 mock 与 real 的区别，以及 mock 不能当验收证据
- [ ] 跑通 `e2e_backend_chain.mjs`，知道 5180 怎么调 5182
- [ ] 知道 PDF/DOCX 为什么降级、怎么装依赖
- [ ] 知道 6 条 pending 法条要找谁复核
- [ ] 读完 `contract.md` 第 5、6 节（错误码、超时幂等）

> 交接不是「文档给你了」，是上面 9 项你能自己复现一遍。
