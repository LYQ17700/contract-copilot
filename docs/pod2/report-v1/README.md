# 承租者合同避坑报告：第一版设计说明

## 1. 本次交付与适用范围

审核身份固定为**承租者**，合同范围限定为房屋租赁合同。本版本提供固定报告模板、可用于前后端联调的模拟输入，以及由这份输入填充的示例报告。

**目前其他模块尚未提供输入，本目录内的合同、关键条款、风险结果及复核信息均为自行设计的演示数据。没有调用真实 Agent、RAG、OCR 或可信校验服务，没有完成真实合同审核。** 风险解释和建议为预设示例，风险等级仅用于演示关注优先级。

文件清单：

| 文件 | 用途 |
| --- | --- |
| `fixtures/tenant-contract.mock.json` | 完整的模拟输入，含原文、关键事实、风险、定位和复核状态 |
| `templates/tenant-report.template.md` | 固定的五段式 Markdown 报告模板 |
| `examples/tenant-report.example.md` | 使用模拟输入填充后的示例报告，可直接检查阅读体验 |
| `README.md` | 输入字段、模板规则、后续接入和修改说明 |

当前交付是**模板与数据设计**，本设计包尚未实现模板生成程序或接入网页、脱敏、下载和打印链路。模板采用 `{{字段名}}` 标记待填充内容，当前并未绑定模板引擎。目标仓库已有运行中的 `src/pod2/report.mjs`、页面及报告接口；本设计包作为独立的 v1 设计方案提交，不替换现有运行实现。

仓库中的位置为 `docs/pod2/report-v1/`，四份文件保持相对目录一致，方便整体浏览。现有服务契约见[Pod2 接口契约](../contract.md)，运行报告实现见[report.mjs](../../../src/pod2/report.mjs)。这两个链接按仓库位置编写。

## 2. 模拟输入的内容

样例是一份虚构的住宅租赁合同，月租金 2,500 元，押金 5,000 元，租期为 2027-01-01 至 2027-12-31。示例文本不包含真实姓名、地址、证件号、手机号或银行卡号。

预设四项风险提示：

| 编号 | 风险提示 | 演示等级 | 预设依据 |
| --- | --- | --- | --- |
| R001 | 押金退还条件和时间不明确 | 中 | 押金由出租方“视情况退还”，具体时间另行协商 |
| R002 | 维修费用全部由承租者承担 | 中 | 未区分损坏原因、责任主体和设施交付状态 |
| R003 | 提前解约的约定明显偏向出租方 | 高 | 承租者承担两个月租金的违约金，出租方可提前三日通知解约且无需补偿 |
| R004 | 电费标准与调价规则不明确 | 中 | 由出租方通知收费标准并自行调整 |

这些提示用于演示合同理解与协商需求，**不预设条款违法、无效，也不把演示等级当作法律判断**。没有接入知识库，因此所有 `legal_references` 均为空，`legal_status` 为 `not_provided`，四项均标记 `pending`。示例报告展示这些缺口，不编造法条。

## 3. 输入结构与字段约定

以下是第一版自定义契约，并非其他组已经确认的真实接口。后续以团队冻结的接口为准，通过适配层转换到报告所需格式。

| 字段路径 | 类型／示例 | 报告用途与缺失处理 |
| --- | --- | --- |
| `schema_version` | 字符串，`tenant-report-input.v1` | 标识输入结构版本 |
| `run_id` | 字符串 | 报告追踪标识；真实接入后使用后端提供的值 |
| `mode` | `mock` / `real` | `mock` 时报告必须显著标注模拟演示 |
| `perspective` | 固定 `tenant` | 固定为承租者；上游分析也应使用此视角 |
| `contract.id/name/type` | 字符串 | 关联合同与展示名称；类型为住宅租赁 |
| `contract.source_id` | 字符串 | 关联原始文件；当前为模拟文本编号 |
| `contract.text_version` | 字符串 | 确保风险位置对应同一版文本 |
| `contract.text` | 字符串 | 唯一的定位基准文本，不直接作为已脱敏展示文本 |
| `contract.offset_unit` | 固定 `utf16_code_unit` | 与 JavaScript 字符串切片一致 |
| `analysis.status` | `completed` / `partial` / `failed` | 区分输入结果是否完整；必须与 `mode` 一起解释 |
| `analysis.scope` | 字符串 | 说明分析对象和实际执行范围 |
| `analysis.warnings` | 字符串数组 | 展示缺页、提取失败、仅完成部分分析等问题 |
| `key_facts[]` | 事实数组 | 生成关键条款表，不由报告模块重新推断事实 |
| `findings[]` | 风险数组 | 生成风险卡、汇总与复核清单 |
| `privacy.status/notes` | 状态与说明 | 当前仅说明使用虚构信息，不能宣称通过真实脱敏服务 |

关键事实 `key_facts[]`：

| 字段 | 说明 |
| --- | --- |
| `id` / `label` | 稳定标识与展示名称 |
| `value` / `unit` | 原始值与单位；金额保持数字类型 |
| `display_value` | 面向用户的展示文案，接入时与原始值保持一致 |
| `status` | `extracted` / `not_extracted` / `unreadable` / `not_applicable`；示例只包含 extracted |
| `evidence` | 原文定位对象；非 extracted 状态可以为空，不应补造原文 |

风险条目 `findings[]`：

| 字段 | 说明 |
| --- | --- |
| `id` / `category` / `title` | 稳定编号、风险类别、标题 |
| `severity` | `high` / `medium` / `low`，只表示关注优先级 |
| `evidence` | 原文、条款编号、偏移量与文本版本 |
| `plain_explanation` | 面向承租者的大白话解释 |
| `possible_impact` | 可能给承租者带来的具体影响，避免确定化表述 |
| `suggestion` | 可以向出租方确认或协商的事项 |
| `legal_references[]` | 法条引用；当前为空。未来需包含来源、条号、内容和校验状态 |
| `validation.quote_match` | `matched` / `mismatched` / `not_checked`；样例仅做字符串切片比对 |
| `validation.legal_status` | `not_provided` / `pending` / `passed` / `failed`，不能与风险等级混用 |
| `validation.review_status` | `pending` / `completed`，表示整体人工复核状态；不能根据引用匹配自动设为 completed |
| `validation.review_reason` | 待复核或校验失败的具体原因 |
| `validation.checked_by` | 校验来源；当前为 `fixture_string_check_only`，不是可信组验证结论 |

`evidence` 统一包含 `quote`、`clause_id`、`page`、`start`、`end` 和 `text_version`。页码按 1 开始；本次没有 PDF，`page` 为 `null`，展示“页码暂不可用”，不能猜页码。

### 定位规则

- 采用从 0 开始的 `[start, end)` 区间，单位为 UTF-16 code unit。
- 在 JavaScript 中验证：`contract.text.slice(start, end) === evidence.quote`。
- Python 的普通字符下标与 UTF-16 偏移量可能不同。跨语言传输应显式转换，尤其注意表情等超出基本多文种平面的字符。
- 文本换行、空格、OCR 清洗和版本变化都可能影响位置；引用必须对应 `contract.text_version`。
- 当前 `start/end` 只能支持文本阅读区定位。PDF 页面画框还需要 Pod1 提供页码及坐标。
- 不匹配时标记“原文位置待确认”，停用该条精确跳转；不得模糊匹配后静默宣称定位成功。

## 4. 固定报告模板的填充规则

报告固定五段：摘要、关键条款、逐条风险说明、签约前确认清单、待复核清单与报告说明。

| 模板变量／区域 | 数据来源与规则 |
| --- | --- |
| `report_notice` | 由 `mode` 决定；模拟模式必须写明未执行真实审核 |
| `report_id` / `contract_name` | `run_id` / `contract.name`；文本版本保留在内部报告数据中用于定位校验 |
| `analysis_scope` / `analysis_status_label` | `analysis.scope/status`；mock 模式展示“模拟数据组装完成” |
| `summary_text` | 模板化说明风险条数和实际完成情况，不生成“可放心签约”结论 |
| `high_count` / `medium_count` / `low_count` | 从最终展示的 findings 按 severity 计数 |
| `pending_count` | 按唯一 finding.id 统计整体待复核的条目，不按原因条数统计 |
| `coverage_notice` | 展示 `analysis.warnings` 和分析局限；部分失败不得显示完整审核成功 |
| `priority_items` | 按高、中、低排序，同等级按原文顺序展示，保留稳定编号 |
| `key_fact_rows` | 遍历 key_facts，带原文位置与提取状态 |
| `finding_cards` | 按下方卡片固定结构展开 |
| `action_checklist` | 从每项风险的 suggestion 生成可核对事项，保留关联编号 |
| `review_rows` | 展示 pending 条目的原因和下一步；无待复核时写“本次没有待复核条目” |
| `report_limitations` | 数据模式、法律依据缺失、分析覆盖范围、定位与隐私限制 |

每项风险卡片固定结构：

```markdown
### {{id}}｜{{title}}（{{severity_label}}）

- 原文位置：{{location_label}}
- 原文定位：{{quote_match_label}}
- 法律依据：{{legal_status_label}}
- 人工复核：{{review_status_label}}

> {{quote}}

**大白话解释：** {{plain_explanation}}

**可能影响：** {{possible_impact}}

**建议确认或协商：** {{suggestion}}

**依据与复核说明：** {{reference_and_review_note}}
```

附加规则：

- 报告模块不调用大模型重新改写风险判断，不自行补法条、金额、日期或缺失条款。
- 空数组与缺失数组要区分：分析完成且 findings 为空时，写“本次未发现风险提示”；缺失 findings 或分析失败时，写“风险结果未提供／分析未完成”。两者都不能写“合同绝对安全”。
- 待复核数量是风险条目的子集，可与高／中／低风险数重叠。本例总数 4、高 1、中 3、低 0、待复核 4。
- 引用校验通过仅代表能在对应文本中找到原文，不证明法律判断正确。
- 后续若可信模块给出 rejected 或其他状态，需要增加显式状态映射：不把被否定结论当作已确认风险，也不静默丢弃相关复核问题。展示口径由团队确认。
- 页面、Markdown、打印 PDF 应消费同一份 ReportData；本次示例不代表这三条输出链路已经实现。

## 5. 接入其他模块后必须修改的内容

**正式接入时，必须替换本次自行设计的输入，并依据真实接口修改适配逻辑和报告展示，不能只把 mode 改成 real 就视为完成。**

| 对接对象 | 需要其提供的数据 | 需要替换或修改的位置 |
| --- | --- | --- |
| Pod1 文档解析 | 文件／文档 ID、规范化全文、文本版本、条款／页码映射，必要时 PDF 坐标 | 替换 contract；统一 offset_unit；修改 evidence 映射与定位展示 |
| Agent 风险识别 | 承租者视角的 keyFacts/findings、风险等级、解释、影响、建议、引用位置 | 替换预设的 key_facts/findings；真实字段先经适配层转换 |
| RAG／知识库 | 实际检索到的法律依据、来源、条号和相关片段 | 填充 legal_references；不能将检索到等同于已校验 |
| 可信校验组 | 原文校验、法条校验、复核状态、失败原因、脱敏函数或脱敏结果 | 替换 fixture_string_check_only 及预设状态，接入实际状态映射与 maskPii |
| 后端／组长 | POST /api/analyze 的真实响应、GET /api/report?id=<runId> 的报告响应、追踪 ID、错误状态 | 按现有契约 v1.0 实现适配层，替换 fixture 读取入口；不改变已冻结的字段和路由 |
| 前端 | 原文阅读组件、跳转定位方式、报告页面与下载／打印入口 | 接入统一 ReportData；增加可访问的风险等级和待复核文字标签 |

仓库现有 `src/pod2/report.mjs` 已提供 `buildReport({ document, findings, stats, facts, grade, notices })`，返回 `{ markdown }`。本设计包尚未接入这个函数。后续可在不破坏服务契约的前提下增加内部 ReportData，再由页面和导出共同消费。若真实输入使用 Pod1 的 `items` 字段，先与组长及可信校验组确认是否采用，再在适配层转换，模板不直接绑定未冻结字段。

### 与仓库现有契约 v1.0 的字段映射

本包 JSON 是报告设计用的独立 fixture，**不能直接替换** `tests/fixtures/pod2/analyze.response.json`，也不能直接作为 `POST /api/analyze` 的请求。现有 API 请求接收合同 `text` 等字段，而本包 JSON 已预设分析结果。正式接入应保留现有 API 契约，并实现内部适配。

| 本设计包字段 | 现有服务字段／处理方式 |
| --- | --- |
| `run_id` | `runId` |
| `contract.name/text` | `document.filename/text`；契约中 document.text 已脱敏，必须以实际返回文本再次验证位置 |
| `contract.text_version/offset_unit` | 现有契约未列出这两个字段；可在内部保存版本和单位，若新增接口字段按契约变更流程处理 |
| `key_facts[]` | 由 `facts` 对象转为展示行，参考现有 `src/pod2/fact-spec.mjs`；保留 `facts._source` 来源，未提供的原文证据保持为空 |
| `findings[].title` | `findings[].name` |
| `severity: medium` | 现有服务使用 `mid`；high、low 相同，必须显式映射 |
| `evidence.quote/clause_id/start/end` | `evidence` 字符串及 `clauseId/start/end`；条款名称取 `clauseHeading` |
| `plain_explanation/possible_impact/suggestion` | `plain/why/fix`；why 的语义是“为什么是坑”，不一定是具体后果，不能未经检查直接改标为“可能影响” |
| `legal_references` | `citations[]`，保留 `via`、`entry` 和 `ok`，法条专家状态来自 `entry.review` |
| `validation.quote_match` | 参考 `checks.quoteOk` 和 `checks.kind`；absence 类型是缺失约定提示，不能按逐字引用强行定位 |
| `validation.legal_status/review_status` | 综合 `status`、`checks`、`citations[].ok` 与 `entry.review` 显示；`verified` 只表示自动双引用校验通过，不代表完成人工法律复核 |
| `analysis.status/warnings` | 结合 HTTP 成功／错误及 `notices` 处理；现有服务超时返回 504，不应自行伪造部分成功响应 |

现有契约要求每条 finding 至少一条 citation，而本包为了展示未接入情况刻意使用空引用。这是独立设计 fixture 与服务 fixture 的区别，不应修改服务校验来迁就本样例。`stats`、`grade`、`score` 等服务输出也应按真实结果保留，不用本包的四项演示风险替换。

### 脱敏与原文偏移

正式接入时，应先在受控的规范化原文上建立位置对应，再生成带位置映射的脱敏展示内容。手机号替换等操作可能改变长度，不能对脱敏文本直接沿用原文偏移量。最终报告及导出还应调用可信组提供的脱敏能力。原始合同全文不应随报告默认下载，也不应直接放入公开前端响应或日志。

## 6. 后续验收清单

- [ ] 使用真实接口 fixture 替换模拟输入，并明确接口版本。
- [ ] 页面与导出显示固定的承租者视角。
- [ ] 每条风险对应正确原文；同一句重复出现也能定位正确条款。
- [ ] 原文版本不符／定位失败时明确提示，不错误高亮。
- [ ] 部分分析、完全失败和真实零风险输出得到区分。
- [ ] 待复核与校验失败明确展示，没有编造法律依据。
- [ ] 页面、Markdown、PDF 内容和风险数量一致。
- [ ] 对真实个人信息完成脱敏；确认脱敏后定位仍正确。
- [ ] 抽查 10 条解释及建议，记录可读性问题。
- [ ] 5 份经授权使用的合同完成回归，记录内容、定位和排版问题。

以上是待执行清单，不是已完成测试结果。本次仅验证模拟数据内部一致性、引用位置和模板填充情况。

## 7. 交接时如何说明

按组内约定整理“范围／接口／测试结果／待办”。交接时应明确：目前完成的是第一版模板、模拟输入和示例报告；真实数据接入、可信组状态映射、脱敏及网页导出仍待实施。

本设计包未附旧报告，也尚未完成新旧比对。仓库现有 `src/pod2/report.mjs` 可作为后续对照基线；适配同一份输入后，再比较内容、风险数量、待复核展示、定位和导出排版。
