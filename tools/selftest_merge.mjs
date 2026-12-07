// 合并策略自测：定位、去重、规则优先、阈值可配、模型间去重、缺失条款不吞并。
// 纯逻辑，不出网、不需要 Key。用法：node tools/selftest_merge.mjs
import { locateQuote, mergeFindings, mergeNotice } from '../src/pod2/merge.mjs';

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  → ' + detail : ''));
}

const TEXT = '第一条 租金：押三付十二，签约时支付押金。\n第二条 维修：甲方有权随时收回房屋，乙方不享有优先承租权。\n第三条 其他：格式条款解释权归甲方。';

const rule = (id, ruleId, name, clauseId, quote, severity = 'high', extra = {}) => {
  const span = locateQuote(TEXT, quote);
  return {
    id, ruleId, name, category: '测试', severity, clauseId,
    start: span.start, end: span.end, evidence: quote,
    plain: name + '的大白话', why: '为什么', fix: '怎么改',
    citations: [{ via: 'rule', entry: { id: 'MFZ-496' } }], source: 'rules', ...extra
  };
};
const llm = (id, name, clauseId, quote, severity = 'high') => ({
  id, ruleId: name, name, category: '模型补充', severity, clauseId,
  evidence: quote, plain: name + '的模型解读', why: '为什么', fix: '怎么改',
  citations: [], source: 'llm'
});

// 1) 定位：忽略空白差异
check('locateQuote：忽略空白', JSON.stringify(locateQuote(TEXT, '押三付 十二')) === JSON.stringify(locateQuote(TEXT, '押三付十二')), '');
check('locateQuote：找不到返回 null', locateQuote(TEXT, '这句话不在原文里') === null, '');

// 2) 引文完全重叠 → 并入规则
let out = mergeFindings({
  ruleFindings: [rule('R1', 'R-DEP-EXCESS', '押金超限', 'C1', '押三付十二')],
  llmFindings: [llm('L1', '押金超限与超长预付', 'C1', '押三付十二')],
  text: TEXT
});
check('完全重叠：只剩规则那条', out.findings.length === 1 && out.findings[0].source === 'rules', String(out.findings.length));
check('完全重叠：记 mergedIntoRule', out.stats.mergedIntoRule === 1, JSON.stringify(out.stats));
check('完全重叠：规则结论挂上 mergedFrom', out.findings[0].mergedFrom && out.findings[0].mergedFrom.length === 1, '');

// 3) 规则引文包含模型引文（短引文） → 并入
out = mergeFindings({
  ruleFindings: [rule('R2', 'R-ANYTIME', '房东可随时收房', 'C2', '甲方有权随时收回房屋')],
  llmFindings: [llm('L2', '排除优先承租权', 'C2', '随时收回房屋')],
  text: TEXT
});
check('包含关系：短引文被并入', out.findings.length === 1 && out.stats.mergedIntoRule === 1, JSON.stringify(out.stats));

// 4) 同条款但引文不重叠、措辞也不同 → 保留两条
out = mergeFindings({
  ruleFindings: [rule('R3', 'R-X', '押金超限', 'C1', '押三付十二')],
  llmFindings: [llm('L3', '押金退还期限不明', 'C1', '签约时支付押金')],
  text: TEXT
});
check('不同问题：同条款也保留', out.findings.length === 2 && out.stats.kept === 1, String(out.findings.length));

// 5) 换条款 → 绝不合并
out = mergeFindings({
  ruleFindings: [rule('R4', 'R-Y', '押金超限', 'C1', '押三付十二')],
  llmFindings: [llm('L4', '押金超限', 'C2', '押三付十二')],
  text: TEXT
});
check('跨条款：不合并', out.findings.length === 2, String(out.findings.length));

// 6) 缺失条款类（合成引文）不能吞并
const missing = rule('R5', 'R-MISSING-CLAUSE', '缺少必备条款', 'C3', '格式条款解释权归甲方', 'mid', {
  evidence: '（全文未见与「房屋维修责任」对应的约定）', checks: { kind: 'absence' }
});
out = mergeFindings({
  ruleFindings: [missing],
  llmFindings: [llm('L5', '解释权归甲方', 'C3', '格式条款解释权归甲方')],
  text: TEXT
});
check('缺失条款：不吞并具体结论', out.findings.length === 2, String(out.findings.length));

// 7) 定位不到 → 默认丢弃并计数
out = mergeFindings({
  ruleFindings: [],
  llmFindings: [llm('L6', '编造的结论', 'C1', '这句话根本不在合同里')],
  text: TEXT
});
check('定位失败：默认丢弃', out.findings.length === 0 && out.stats.unlocated === 1, JSON.stringify(out.stats));

// 8) 定位不到 + keep 策略 → 保留但标记
out = mergeFindings({
  ruleFindings: [],
  llmFindings: [llm('L7', '编造的结论', 'C1', '这句话根本不在合同里')],
  text: TEXT,
  options: { unlocated: 'keep' }
});
check('定位失败：keep 策略保留', out.findings.length === 1 && out.findings[0].unlocated === true, '');

// 9) 阈值可配：把 overlap 调到很大、containment 调到 1.1，则不再合并
out = mergeFindings({
  ruleFindings: [rule('R6', 'R-DEP-EXCESS', '押金超限', 'C1', '押三付十二')],
  llmFindings: [llm('L8', '押金超限与超长预付', 'C1', '押三付十二')],
  text: TEXT,
  options: { overlap: 999, containment: 1.1, similarity: 1.1 }
});
check('阈值可配：全关掉则保留两条', out.findings.length === 2, String(out.findings.length));

// 10) 模型结论之间去重，取更高危的等级
out = mergeFindings({
  ruleFindings: [],
  llmFindings: [
    llm('L9', '押金超限', 'C1', '押三付十二', 'mid'),
    llm('L10', '押金超限（重复）', 'C1', '押三付十二', 'high')
  ],
  text: TEXT
});
check('模型间去重：只留一条', out.findings.length === 1, String(out.findings.length));

// 11) 结果按位置排序
out = mergeFindings({
  ruleFindings: [rule('R7', 'R-B', '第二条的问题', 'C2', '甲方有权随时收回房屋')],
  llmFindings: [llm('L11', '第一条的问题', 'C1', '押三付十二')],
  text: TEXT
});
check('排序：按 start 升序', out.findings[0].start <= out.findings[1].start, '');

// 12) 摘要文案
check('摘要：包含规则优先', /规则优先/.test(mergeNotice({ proposed: 3, kept: 1, mergedIntoRule: 2, duplicateAmongLlm: 0, unlocated: 0 }, 'deepseek-chat')), mergeNotice({ proposed: 3, kept: 1, mergedIntoRule: 2, duplicateAmongLlm: 0, unlocated: 0 }, 'm'));
check('摘要：没有模型结论时返回 null', mergeNotice({ proposed: 0 }) === null, '');

const failed = results.filter((r) => !r.ok);
console.log('\n' + (results.length - failed.length) + '/' + results.length + ' 通过');
process.exit(failed.length ? 1 : 0);
