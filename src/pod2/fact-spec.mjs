// 8 类关键条款事实的唯一定义：报告展示、UI 展示、AI 抽取校验、合并规则都从这里取。
// 注意：web/app.js 是浏览器脚本（无打包），它的展示列表需要与这里手动保持一致。
export const FACT_SPEC = [
  { key: 'deposit', category: '押金', label: '押金（元）', type: 'number', min: 0, max: 1000000 },
  { key: 'depositMonths', category: '押金', label: '押金折合月数', type: 'number', min: 0, max: 24 },
  { key: 'depositRefundDays', category: '押金', label: '押金退还期限（日）', type: 'number', min: 0, max: 365 },

  { key: 'penaltyDailyRate', category: '违约金', label: '逾期违约金日费率', type: 'number', min: 0, max: 0.5, format: 'percent' },
  { key: 'penaltyMonths', category: '违约金', label: '解约违约金（月租金）', type: 'number', min: 0, max: 24 },

  { key: 'repairLiability', category: '维修', label: '维修责任归属', type: 'enum', values: ['landlord', 'tenant', 'shared', 'none'],
    labels: { landlord: '甲方（房东）', tenant: '乙方（租客）', shared: '双方分担', none: '未约定' } },
  { key: 'repairResponseDays', category: '维修', label: '报修后维修时限（日）', type: 'number', min: 0, max: 365 },

  { key: 'leaseYears', category: '租期', label: '约定租期（年）', type: 'number', min: 0, max: 100 },

  { key: 'elecPrice', category: '电费', label: '电费单价（元/度）', type: 'number', min: 0, max: 20 },
  { key: 'elecMarkupRatio', category: '电费', label: '电费相对目录价倍数', type: 'number', min: 0, max: 20 },

  { key: 'rentIncreasePct', category: '涨租', label: '租金年涨幅（%）', type: 'number', min: 0, max: 100 },

  { key: 'subleasePolicy', category: '转租', label: '转租约定', type: 'enum', values: ['forbidden', 'consent', 'allowed', 'none'],
    labels: { forbidden: '禁止转租', consent: '须甲方书面同意', allowed: '允许转租', none: '未约定' } },

  { key: 'recessionNoticeDays', category: '解约', label: '提前解约通知期（日）', type: 'number', min: 0, max: 365 },

  { key: 'monthlyRent', category: '租金', label: '月租金（元）', type: 'number', min: 0, max: 1000000 },
  { key: 'prepaidMonths', category: '租金', label: '单次预付租金（月）', type: 'number', min: 0, max: 60 }
];

export const FACT_BY_KEY = new Map(FACT_SPEC.map((f) => [f.key, f]));

/** 任务口径里的 8 类（用于「8 类覆盖度」统计，租金为附加项） */
export const REQUIRED_CATEGORIES = ['押金', '违约金', '维修', '租期', '电费', '涨租', '转租', '解约'];

export function isFactValid(spec, value) {
  if (value === null || value === undefined) return false;
  if (spec.type === 'enum') return spec.values.includes(value);
  return typeof value === 'number' && Number.isFinite(value) && value >= spec.min && value <= spec.max;
}

export function factDisplay(key, value) {
  const spec = FACT_BY_KEY.get(key);
  if (!spec) return value === null || value === undefined ? '未识别' : String(value);
  if (value === null || value === undefined) return '未识别';
  if (spec.type === 'enum') return (spec.labels && spec.labels[value]) || String(value);
  // 0.1 要显示成 10%，否则会被读成 0.1%
  if (spec.format === 'percent') return (Math.round(value * 1000) / 10) + '%';
  return String(value);
}

/** 统计 8 类里哪些类别一个事实都没抽到 */
export function missingCategories(facts) {
  const hit = new Set();
  for (const spec of FACT_SPEC) {
    const v = facts[spec.key];
    if (v !== null && v !== undefined) hit.add(spec.category);
  }
  return REQUIRED_CATEGORIES.filter((c) => !hit.has(c));
}
