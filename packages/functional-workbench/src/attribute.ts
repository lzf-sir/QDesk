/**
 * 失败归因：把「红了」拆成 产品实现 / 需求歧义 / 环境 / 执行过程 四类。
 *
 * 与接口台同一条纪律：**只用证据**。这里的证据就是人回填的
 * 「实际结果」与「执行说明」——不猜、不从用例标题脑补。
 *
 * 为什么功能台更需要归因：功能台的开销主要来自**人**。
 * 人手有限，一个 flaky 的失败被当成真缺陷开单，
 * 很快就会让人对功能台的结论失去信任——信任一丢，整台就废了。
 */
import type {
  CaseResult,
  FunctionalAttribution,
  FunctionalFailureKind,
  FunctionalCase,
  TestPoint,
} from './types.js';

/** 需求/验收标准本身有问题的证据词 */
const REQUIREMENT_MARKERS = [
  '需求', '验收标准', '不明确', '未定义', '歧义', '含糊', '没写', '缺少规则',
  'ambiguous', 'unclear', 'undefined',
];

/** 执行过程有问题的证据词 */
const EXECUTION_MARKERS = [
  '步骤', '前置条件', '操作有误', '误操作', '已过期', '用例有误', '没按步骤',
  '按错', '手工改',
];

/** 环境问题的证据词 */
const ENVIRONMENT_MARKERS = [
  '环境', '不可用', '未启动', '起不来', '宕机', '超时', '网络', '维护中',
  '打不开', '连不上', 'timeout', 'unavailable', 'offline',
];

function hasAny(text: string, markers: string[]): boolean {
  const lower = text.toLowerCase();
  return markers.some((m) => lower.includes(m.toLowerCase()));
}

/**
 * 单条结果的归因。
 *
 * `passed` / `not_run` 不产生归因——没红就没有失败可归。
 */
export function attributeResult(
  result: CaseResult,
  ctx: { case?: FunctionalCase; point?: TestPoint } = {},
): FunctionalAttribution | undefined {
  if (result.outcome === 'passed' || result.outcome === 'not_run') return undefined;

  const actual = (result.actual ?? '').trim();
  const note = (result.note ?? '').trim();
  const evidence = [actual, note].filter((s) => s.length > 0);

  if (result.outcome === 'blocked') {
    return {
      caseId: result.caseId,
      kind: 'environment',
      confidence: 'medium',
      reason: '用例被阻塞（未执行完成），通常是环境不可用，不算产品缺陷',
      suggestion: '恢复环境后重跑；**不要据此开缺陷单**',
      evidence,
    };
  }

  // failed
  const text = `${actual} ${note}`;

  if (hasAny(text, REQUIREMENT_MARKERS)) {
    return {
      caseId: result.caseId,
      kind: 'requirement',
      confidence: 'medium',
      reason: '证据指向需求/验收标准本身有歧义或缺失，先澄清再判缺陷',
      suggestion: '回到需求澄清环节确认判定条件；澄清前不开缺陷单',
      evidence,
    };
  }

  if (hasAny(text, EXECUTION_MARKERS)) {
    return {
      caseId: result.caseId,
      kind: 'execution',
      confidence: 'medium',
      reason: '证据指向执行过程问题（步骤过期、前置条件不具备、操作偏差）',
      suggestion: '修正用例或补齐前置条件后重跑；重跑仍红再开缺陷单',
      evidence,
    };
  }

  if (hasAny(text, ENVIRONMENT_MARKERS)) {
    return {
      caseId: result.caseId,
      kind: 'environment',
      confidence: 'medium',
      reason: '证据指向环境问题（环境不可用/超时/网络不通）',
      suggestion: '恢复环境后重跑；**不要据此开缺陷单**',
      evidence,
    };
  }

  if (!actual) {
    return {
      caseId: result.caseId,
      kind: 'unknown',
      confidence: 'low',
      reason: '失败没有记录「实际结果」，证据不足以归因',
      suggestion: '补录实际结果与复现步骤后再判；未补录前严重级需人工复核',
      evidence,
    };
  }

  return {
    caseId: result.caseId,
    kind: 'product',
    confidence: 'medium',
    reason: '实际结果与验收标准不符，且证据中没有环境/需求/执行问题的迹象',
    suggestion: '按复现步骤在干净环境复现一次，确认后开缺陷单',
    evidence,
  };
}

/** 整批结果的归因汇总 */
export function attributeResults(
  results: CaseResult[],
  cases: FunctionalCase[] = [],
  points: TestPoint[] = [],
): { attributions: FunctionalAttribution[]; counts: Record<FunctionalFailureKind, number> } {
  const caseById = new Map(cases.map((c) => [c.id, c]));
  const pointById = new Map(points.map((p) => [p.id, p]));
  const attributions: FunctionalAttribution[] = [];
  const counts: Record<FunctionalFailureKind, number> = {
    product: 0,
    requirement: 0,
    environment: 0,
    execution: 0,
    unknown: 0,
  };
  for (const r of results) {
    const c = caseById.get(r.caseId);
    const a = attributeResult(r, { case: c, point: c ? pointById.get(c.pointId) : undefined });
    if (!a) continue;
    attributions.push(a);
    counts[a.kind] += 1;
  }
  return { attributions, counts };
}

/** 归因摘要（给人看的） */
export function summarizeAttribution(counts: Record<FunctionalFailureKind, number>): string {
  const parts: string[] = [];
  if (counts.product > 0) parts.push(`${counts.product} 条疑似产品缺陷`);
  if (counts.requirement > 0) parts.push(`${counts.requirement} 条需求待澄清`);
  if (counts.environment > 0) parts.push(`${counts.environment} 条环境问题`);
  if (counts.execution > 0) parts.push(`${counts.execution} 条执行过程问题`);
  if (counts.unknown > 0) parts.push(`${counts.unknown} 条证据不足待人工复核`);
  return parts.length > 0 ? parts.join('，') : '无失败';
}