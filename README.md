# 合同避坑助手 · Demo

垂直领域（住房租赁）的「合同/协议审查助理」可运行原型：上传一份合同 → 提取文字 → 抽取关键条款 → 命中风险 → 生成带**原文引用 + 法条引用**的避坑报告。

离线可跑：默认不依赖任何外部 API，规则引擎 + BM25 检索即可产出完整结果；配置 API Key 后自动叠加大模型审查。

---

## 30 秒跑起来

\`\`\`powershell
cd contract-copilot
npm install            # 只有 PDF/DOCX 需要，纯 TXT 可跳过
./start.ps1            # 或直接 node server.mjs
\`\`\`

浏览器打开 <http://127.0.0.1:5178/>，点右上角任意「演示样例」按钮即可看到结果。

要求：Node.js 16+。**TXT / 粘贴文本零依赖**；**PDF/DOCX 需要先 `npm install`**（根目录已声明并装好 `pdfjs-dist@2.16` 与 `jszip`，这是与 Node 16 兼容的版本；Node 18+ 可换 pdfjs 4.x）。若依赖装在别处，用 `CONTRACT_COPILOT_NODE_MODULES` 指定目录。

## 工程结构

- `server.mjs` + `src/`：可运行的原型（前后端一体，零依赖，评审机上一键演示）
- `backend/`：**Pod1 后端工程骨架**（HTTP 层、上传/解析、OCR Provider、任务表、测试与待填槽位），两名后端在此并行开发，见 `backend/README.md`
- `src/pod2/server.mjs` + `src/pod2/contract.mjs` + `src/pod2/service.mjs`：**Pod2 服务（5182）**，接口按契约 v1.0 冻结，见 `docs/pod2/contract.md`
- `tools/serve_ui.mjs`：**前端（5190）**，`/api/*`→5182、`/api/v1/*`→5180

## Pod2 服务版（5182 + 5190，契约 v1.0）

```powershell
./start-pod2.ps1                 # 5182 Pod2 + 5190 前端
./start-pod2.ps1 -WithBackend    # 再起 5180 后端（ANALYZE_MODE=remote → 5182）
# Pod2  http://127.0.0.1:5182/health
# 前端  http://127.0.0.1:5190/
```

| 能力 | 说明 |
| --- | --- |
| `POST /api/analyze` | 唯一写接口：收文本（可选 clauses），出 findings/facts/grade/report |
| `?mode=mock` | 返回冻结 fixture（28 条 / D），前端联调不等引擎；**mock 不能当验收证据** |
| 20s 超时 | 超预算返回 504 `ANALYSIS_TIMEOUT`，不返回半成品 |
| requestId 幂等 | 同键同输入 10 分钟内返回同一 `runId`；同键换输入 409 |
| 错误码 | 9 类，见 `docs/pod2/contract.md` 第 5 节 |
| 后端接入 | 后端 `ANALYZE_MODE=remote` + `POD2_BASE_URL=http://127.0.0.1:5182`，`analysis` 原样透传 |

文档与证据：`docs/pod2/contract.md`（契约）、`docs/pod2/handover.md`（交接）、`docs/pod2/acceptance.md`（验收 + 10 分钟答辩脚本）、`docs/pod2/spotcheck-10.md`（10 条人工抽检）、`docs/pod2/evidence/`（联调/后端链路/压测/抽检证据）。

## 演示脚本（5 分钟讲法）

1. **痛点**：刚毕业的学生看不懂租房合同，人工逐字审成本高。
2. 点「含坑合同 · PDF」→ 左侧流水线展示 Pod1 解析（PDF 提取 1272 字、切出 13 条）与 Pod2 各步骤耗时。
3. 中间原文区：风险条款直接高亮，点高亮跳右侧卡片，点卡片跳回原文（可解释性）。
4. 右侧风险清单：每条都有「合同原文 / 大白话解读 / 为什么是坑 / 建议改法 / 法条依据」，并标注法条是**规则绑定**还是**BM25 检索命中**。
5. 关键条款页：押金折合月数 3、单次预付 12 个月、租期 25 年、逾期日费率 10%、电费 1.5 元/度——量化校验不是关键词匹配。
6. 知识库页：46 条法条，其中若干条标记「⚠ 条号待法学专家复核」→ 共享资源池（法学专业同学/老师）的真实工作界面。
7. 审计日志页：每次审查落一条记录（引擎、命中数、通过校验数、是否脱敏）。
8. 对照实验：点「规范合同 · TXT」→ 0 命中、评级 A。说明它不是「凡合同都吓你一跳」。
9. 导出避坑报告（.md）/ 打印存 PDF。

## 目录与 Pod 分工映射

\`\`\`
contract-copilot/
├── server.mjs                 HTTP 入口：上传接口 + 静态页 + 只读数据接口
├── src/pipeline.mjs           编排层（Pod1 → Pod2，含各阶段耗时打点）
├── src/pod1/                  文档解析组
│   ├── parse.mjs              类型分发、UTF-8/GBK 解码
│   ├── pdf.mjs                pdfjs-dist 提取（含 CJK CMap）
│   ├── docx.mjs               jszip + OOXML 提取
│   ├── ocr.mjs                tesseract.js 适配（缺语言包时明确降级）
│   └── preprocess.mjs         归一化、按「第×条」切分、偏移量映射
├── src/pod2/                  风险识别组
│   ├── contract.mjs           契约 v1.0：请求/响应校验、错误码、超时/幂等
│   ├── service.mjs            服务编排：mock→real、幂等、超时、审计
│   ├── server.mjs             5182 API：/health、/api/analyze、/api/report、/api/audit
│   ├── kb.mjs                 RAG 检索层：中文分词 + BM25
│   ├── agent.mjs              关键条款抽取 + 量化校验 + 规则命中
│   ├── prompts.mjs / llm.mjs  提示词与可选大模型增强（Responses API）
│   ├── report.mjs             避坑报告结构化生成
│   └── trust.mjs              可信校验、PII 脱敏、审计日志
├── backend/                   Pod1 后端骨架（5180）：上传/解析/OCR/任务表
├── tests/pod2/                契约测试 13 项 + HTTP 测试 10 项；fixtures 为冻结响应
├── docs/pod2/                 契约、交接、验收证据包、抽检记录、决策记录
├── data/kb_laws.json           法条知识库（可编辑，含 review 标记）
├── data/risk_rules.json        风险规则库（可编辑，35 条）
├── data/samples/               含坑合同（txt/pdf）、规范对照合同（txt/docx）
├── tools/                     自测、样例生成、联调/压测/抽检脚本（含 serve_ui.mjs 前端 5190）
└── outputs/                   运行期产物：报告 .json/.md、audit.jsonl
\`\`\`

## 可信设计（Pod2「可信校验&隐私专员」）

- **强制双引用**：每条结论必须带合同原文引用 + 至少一条法条引用，否则状态降级为「待人工复核」，UI 与报告都会显式标注。
- **防编造**：法条只能来自 \`kb_laws.json\`，引用不存在的条目会被判为未通过；原文引用做去空白逐字比对，比对不上不放行。
- **专家复核标记**：\`review: "pending"\` 的条目在结论卡片、报告「待复核与局限」、审计日志三处同时出现，形成给法学专家的待办清单。
- **隐私**：落盘产物对身份证号、手机号做掩码（\`maskPii\`），审计记录只保留元数据。
- **模型只补抽，不做判定**：8 类关键条款事实（押金 / 违约金 / 维修 / 租期 / 电费 / 涨租 / 转租 / 解约）由规则优先抽取，规则抽不到的才由模型补，且**只用于展示、不参与规则命中**——避免模型幻觉直接产出带法条结论的风险项。报告与 UI 会标注每项事实的来源（规则 / 模型补抽），报告首行给出「8 类覆盖 N/8」。
- **规则优先的结论去重**：模型结论若与规则结论落在同一条款、同一段引文上，只保留规则那条（规则有原文偏移与法条绑定），模型结论记入 mergedFrom 备查。判重看**引文位置**（重叠字符数 + 重叠占短引文的比例），不看措辞相似度——实测措辞相似度对真重复只有 0.09~0.35，用它会把不同问题误并。三个阈值都可用环境变量调（MERGE_OVERLAP / MERGE_CONTAINMENT / MERGE_SIMILARITY），每次分析的合并明细写进 stats.merged。

## 接入真实模型 / OCR（可选）

\`\`\`powershell
# 大模型：复制 .env.example 为 .env 后填写（.env 在 .gitignore 中，不会提交）
#   仓库是公开的，因此不存放 Key —— CONTRACT_COPILOT_LLM_KEY 找项目负责人要
#   CONTRACT_COPILOT_LLM_KEY=sk-...
#   CONTRACT_COPILOT_LLM_BASE_URL=https://api.deepseek.com/v1
#   CONTRACT_COPILOT_LLM_MODEL=deepseek-chat
#   CONTRACT_COPILOT_LLM_PROTOCOL=chat        # chat | responses | auto
# 环境变量优先于 .env。model 选型很关键：
#   deepseek-flash / deepseek-v4-pro 是推理模型，实测单份合同 54s+（7511 个思考 token），
#   会直接吃穿 Pod2 的 20s 分析预算；deepseek-chat 不开思考，同一份合同约 9s / 1900 token。
# 关掉大模型回到纯规则引擎：POD2_LLM=off node server.mjs
node server.mjs

# 图片 OCR：提供本地中文语言包即可（否则前端会明确提示降级，不会假装成功）
$env:TESSDATA_PREFIX = "C:/path/to/tessdata"   # 需包含 chi_sim.traineddata
\`\`\`

依赖目录若不在默认位置：\`$env:CONTRACT_COPILOT_NODE_MODULES = "…/node_modules"\`。

## 自测

\`\`\`powershell
node tools/selftest_pod1.mjs        # 解析链路：txt / pdf / docx
node tools/selftest_llm.mjs         # LLM 客户端：分批/并发限流/拒答/Schema/超时/重试/降级/双协议，29 项（不出网、不需要 Key）
node tools/corpus_check.mjs         # 语料回归：70 例正负样本，卡「规范合同 0 误报 / 非租赁 0 误判」
node tools/selftest_merge.mjs       # 结论合并：定位/去重/规则优先/阈值可配，16 项（纯逻辑，不出网）
node tools/selftest_pipeline.mjs    # 端到端：评级、命中数、校验结果
node tools/selftest_http.mjs        # 接口层：上传、粘贴、样例、页面
node tools/screenshot_ui.mjs        # 用本机 Chrome 跑真实 UI 并截图到 outputs/
node tools/make_sample_report.mjs     # 需服务在跑：生成 outputs/示例报告-含坑合同.md

# Pod2 服务版（5182/5190 在跑时；后端链路需 5180 以 remote 起）
node tests/pod2/contract.test.mjs   # 契约/fixture/幂等/超时/PII，13 项
node tests/pod2/http.test.mjs       # 4 端点 + 6 类错误码，10 项（随机端口，不依赖 5182）
node tools/e2e_three_links.mjs      # 5178/5182/5190 联调 + P0 差异清零，23 项
node tools/e2e_backend_chain.mjs    # 5180 → 5182 后端链路，10 项
node tools/bench_pod2.mjs           # 30 轮压测，P95
node tools/spotcheck_pod2.mjs       # 抽检 10 条 AI 输出
\`\`\`

当前基线：含坑合同（PDF 与 TXT 结果一致）28 处命中、28 处通过双校验、评级 D；规范对照合同 0 命中、评级 A；非合同短文本 0 命中并提示「未识别为住房租赁合同」。

> 以上是**纯规则引擎**基线（`POD2_LLM=off`）。开启大模型后会额外并入 2–4 条模型结论（模型返回 8 条，其余与规则结论重叠被去重），命中数随模型输出略有浮动，验收口径请以关闭 LLM 时为准。

## 边界与免责声明

- 演示用产品原型，**不构成法律意见**；正式场景需执业律师复核规则库与法条库。
- 规则命中表示「值得核对」，不代表条款必然无效。
- 法条库以住房租赁、格式条款、个人信息保护为主，\`pending\` 条目的条号/表述需专家复核后再对外使用。
- 扫描件/图片型 PDF 需要 OCR 或视觉模型；当前 PDF 链路针对文字型 PDF。
