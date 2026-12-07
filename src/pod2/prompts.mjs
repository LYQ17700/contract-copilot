// 提示词 v2：JSON Schema 契约 + 3 个 few-shot + 按条款分批 + 依据不足拒答。
// 设计原则：提示词只负责「说清楚要什么」，真正的约束由 llm.mjs 的校验器兜底
// （原文必须逐字命中、clause_id 必须真实存在、字段类型必须合规）。

// 输出契约：既写进提示词，也作为 llm.mjs 校验器的依据，两边不能各写一份。
export const FINDINGS_SCHEMA = {
  type: 'array',
  description: '风险结论数组；没有可靠结论时必须返回 []',
  items: {
    type: 'object',
    required: ['rule_hint', 'quote', 'clause_id', 'severity', 'plain', 'why', 'fix', 'kb_ids'],
    properties: {
      rule_hint: { type: 'string', description: '风险类型短标签，≤20 字' },
      quote: { type: 'string', description: '合同原文逐字片段，必须能在本批条款里原样找到' },
      clause_id: { type: 'string', description: '必须取自本批输入的条款 id，如 C3' },
      severity: { enum: ['high', 'mid', 'low'] },
      plain: { type: 'string', description: '大白话解读，≤60 字' },
      why: { type: 'string', description: '为什么是坑，≤60 字' },
      fix: { type: 'string', description: '建议改法，≤60 字' },
      kb_ids: { type: 'array', items: { type: 'string' }, description: '只能取自法条清单的 id，最多 3 个' }
    }
  }
};

const SCHEMA_HINT = `输出必须严格符合以下 JSON Schema（数组，元素字段固定，不要增删字段）：
${JSON.stringify(FINDINGS_SCHEMA.items.properties)}

字段要求：
- quote：逐字复制条款原文中连续的一段，不得改写、不得补标点、不得跨条款拼接。
- clause_id：只能用本批给出的 id。
- kb_ids：只能从「可用法条清单」里挑，挑不到就填空数组。
- severity：high（可能无效或造成较大损失）/ mid（明显不利但可谈）/ low（程序性或体验瑕疵）。`;

const EXAMPLES = `【示例一】条款 <CL-A 第三条 租金与押金>：租金支付方式为押三付十二，即签约时支付押金9000元并一次性支付全年租金36000元。
输出：[{"rule_hint":"押金超限与超长预付","quote":"押三付十二","clause_id":"CL-A","severity":"high","plain":"押金是三个月租金，还要一次付清一年，钱一下子全压给房东。","why":"押金超过一个月、预付超过三个月，都属于加重承租人责任。","fix":"改为押一付三，租金按月或按季支付。","kb_ids":["MFZ-496"]}]

【示例二】条款 <CL-B 第九条 争议解决>：因本合同发生争议，双方协商解决；协商不成的，向房屋所在地人民法院起诉。
输出：[]

【示例三】条款 <CL-C 第八条 其他>：甲方有权对房屋进行必要的管理。
输出：[]
（说明：这类表述笼统，找不到可逐字引用的具体风险，宁可不报——不要为了凑数而推测。示例里的条款 id 只是占位，输出时只能使用本批输入给出的 id。）`;

export const SYSTEM_PROMPT = [
  '你是住房租赁合同的风险审查助手，服务对象是缺乏法律背景的个人租客（通常是刚毕业的学生、异地打工者）。',
  '任务：从给定条款中找出对租客不利、可能无效或需要修改的条款，并用大白话解释后果。',
  '',
  '硬性要求：',
  '1. 每条结论必须逐字引用合同原文（quote 字段），不得改写、不得概括、不得编造；引用不到原文的结论一律不要输出。',
  '2. 法条依据只能来自「可用法条清单」，输出条目 id；清单里没有的，宁可留空数组也不要自己编条文号。',
  '3. 不做最终法律结论，只提示风险与修改建议；不使用「本律师认为」等表述。',
  '4. 一条结论只对应一个条款；同一条款同一类风险只输出一次。',
  '5. 最多输出 5 条，按严重程度从高到低。',
  '',
  SCHEMA_HINT,
  '',
  '最低输出纪律：只输出 JSON 数组本身——不要 markdown 代码块、不要前后解释文字。没有发现问题时，输出 []。',
  '',
  '参考示例（输入 → 输出）：',
  EXAMPLES
].join('\n');

/**
 * 单批提示词。clauses 只放本批条款，避免长合同一次性塞满上下文导致漏检。
 */
export function userPrompt({ clauses, kbDigest, facts, index, total }) {
  return [
    total > 1 ? '【本批范围】第 ' + (index + 1) + ' / ' + total + ' 批，共 ' + clauses.length + ' 个条款。' : '',
    '【已抽取的关键数值】' + JSON.stringify(facts),
    '',
    '【可用法条清单】',
    kbDigest,
    '',
    '【本批条款】',
    clauses.map((c) => '<' + c.id + ' ' + c.heading + '>\n' + c.body).join('\n\n'),
    '',
    '请针对以上条款输出 JSON 数组；没有风险就输出 []。'
  ].filter((line, i) => line !== '' || i > 0).join('\n');
}

// ———————— 关键条款抽取（8 类事实）的模型侧提示词 ————————
// 抽取只做「读出来」，不做法律判断；合同没写就填 null，禁止推测。
export const FACTS_FIELDS = `可用字段（值没写就填 null，不要猜）：
- deposit: 押金金额，数字，单位元
- depositMonths: 押金相当于几个月租金，数字
- depositRefundDays: 约定几天内退还押金，数字
- penaltyDailyRate: 逾期付款违约金日费率，小数（"每日1%"→0.01，"每日万分之五"→0.0005）
- penaltyMonths: 解约违约金相当于几个月租金，数字
- repairLiability: "landlord" | "tenant" | "shared" | "none"
- repairResponseDays: 报修后约定几天内维修，数字
- leaseYears: 租期年数，数字
- elecPrice: 电费单价，数字，单位元/度
- rentIncreasePct: 租金年涨幅，数字，百分数（"每年涨8%"→8）
- subleasePolicy: "forbidden" | "consent" | "allowed" | "none"
- recessionNoticeDays: 提前解约需提前几天通知，数字
- monthlyRent: 月租金，数字，单位元
- prepaidMonths: 单次预付几个月租金，数字`;

export const FACTS_SYSTEM_PROMPT = [
  '你是住房租赁合同的结构化信息抽取器。只从给定条款里读出信息，不做法律评价、不推断合同没写的内容。',
  '',
  FACTS_FIELDS,
  '',
  '输出要求：',
  '1. 只输出一个 JSON 对象，不要 markdown 代码块，不要解释文字。',
  '2. 数字不加引号、不带单位；枚举只能用上面给出的英文值。',
  '3. 合同没有明确写出的字段一律填 null。拿不准就填 null——填错比不填更糟。',
  '',
  '示例输出：{"deposit":6000,"depositMonths":3,"depositRefundDays":null,"penaltyDailyRate":0.001,"penaltyMonths":null,"repairLiability":"tenant","repairResponseDays":null,"leaseYears":1,"elecPrice":1.5,"rentIncreasePct":null,"subleasePolicy":"forbidden","recessionNoticeDays":null,"monthlyRent":2000,"prepaidMonths":12}'
].join('\n');

export function factsUserPrompt({ clauses }) {
  return [
    '【合同条款】',
    clauses.map((c) => '<' + c.id + ' ' + c.heading + '>\n' + c.body).join('\n\n'),
    '',
    '请输出上述字段的 JSON 对象。'
  ].join('\n');
}

