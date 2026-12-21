/**
 * 缺陷单草稿：**只有失败才开单**，而且只开草稿。
 *
 * 三条纪律：
 *   ① 只有 outcome=failed 才进候选——passed 没得开，blocked 是环境问题，
 *      not_run 是没测（没测不等于通过，更不等于有缺陷）。
 *   ② 归因不是「产品实现」或「证据不足」的，一律**不开单**。
 *      需求歧义、环境抖动、执行偏差被开成缺陷，就是噪声，噪声会让人麻木。
 *   ③ 只产草稿（status='draft'），不写任何外部缺陷系统——
 *      写外部系统是不可逆动作，得等 M5 的审批流。
 */
import type {
  CaseResult,
  DefectDraft,
  DefectSeverity,
  FunctionalCase,
  FunctionalFailureKind,
  CriterionPriority,
  TestPoint,
} from './types.js';

/** 严重级阶梯（从轻到重） */
const SEVERITY_LADDER: DefectSeverity[] = ['minor', 'major', 'critical', 'blocker'];

function step(severity: DefectSeverity, delta: number): DefectSeverity {
  const i = SEVERITY_LADDER.indexOf(severity) + delta;
  return SEVERITY_LADDER[Math.max(0, Math.min(SEVERITY_LADDER.length - 1, i))];
}

/** 验收标准优先级 → 基础严重级 */
const BASE_BY_PRIORITY: Record<CriterionPriority, DefectSeverity> = {
  P0: 'blocker',
  P1: 'critical',
  P2: 'major',
} as const;

/** 会加重严重级的维度：这些维度一旦错，影响面/可恢复性都更糟 */
const ESCALATING_DIMENSIONS = new Set(['permission', 'concurrency']);

export interface DefectBuildInput {
  cases: FunctionalCase[];
  points: TestPoint[];
  results: CaseResult[];
  /** 归因结果（caseId → 归因），有归因就按归因决定开不开单 */
  attributions?: Map<string, FunctionalFailureKind>;
}

export interface SkippedDefect {
  caseId: string;
  kind: FunctionalFailureKind;
  reason: string;
}

export interface DefectBuildResult {
  drafts: DefectDraft[];
  /** 被跳过的失败（以及为什么不开单）——透明，不静默丢弃 */
  skipped: SkippedDefect[];
}

/**
 * 推导严重级。
 *
 * 推导链是公开的：优先级打底 → 维度/不可逆性加权 → 归因不确定时不加权。
 * 每一步都写进 severityReason，人可以逐条反驳。
 */
export function deriveSeverity(
  point: TestPoint | undefined,
  attribution?: FunctionalFailureKind,
): { severity: DefectSeverity; reason: string } {
  const priority = point?.priority ?? 'P1';
  let severity = BASE_BY_PRIORITY[priority];
  const reasons: string[] = [`验收标准优先级 ${priority} → ${severity}`];

  if (point) {
    if (ESCALATING_DIMENSIONS.has(point.dimension)) {
      severity = step(severity, 1);
      reasons.push(`${point.dimension} 维度影响面更大 → ${severity}`);
    }
    if (point.irreversible) {
      severity = step(severity, 1);
      reasons.push(`涉及不可逆动作 → ${severity}`);
    }
  }

  if (attribution === 'unknown') {
    reasons.push('归因证据不足，严重级未加权，需人工复核');
  }

  return { severity, reason: reasons.join('；') };
}

/** 从失败结果里生成缺陷单草稿 */
export function buildDefectDrafts(input: DefectBuildInput): DefectBuildResult {
  const caseById = new Map(input.cases.map((c) => [c.id, c]));
  const pointById = new Map(input.points.map((p) => [p.id, p]));

  const drafts: DefectDraft[] = [];
  const skipped: SkippedDefect[] = [];
  let seq = 0;

  for (const r of input.results) {
    // ① 只有失败才进候选
    if (r.outcome !== 'failed') continue;

    const c = caseById.get(r.caseId);
    const point = c ? pointById.get(c.pointId) : undefined;
    const kind = input.attributions?.get(r.caseId);

    // ② 归因不是产品/未知 → 不开单，但说清楚为什么
    if (kind && kind !== 'product' && kind !== 'unknown') {
      skipped.push({
        caseId: r.caseId,
        kind,
        reason:
          kind === 'environment'
            ? '环境问题，不是产品缺陷'
            : kind === 'requirement'
              ? '需求/验收标准待澄清，澄清前不开单'
              : '执行过程问题，先修正用例再重跑',
      });
      continue;
    }

    const actual = (r.actual ?? '').trim();
    const { severity, reason } = deriveSeverity(point, kind);
    seq += 1;

    drafts.push({
      id: `def-${seq}`,
      title: c?.title ?? `用例 ${r.caseId} 执行失败`,
      severity,
      severityReason: reason,
      steps: c?.steps ?? [],
      expected: c?.expected ?? '（用例已不存在，无法还原预期）',
      actual,
      sourceCaseId: r.caseId,
      sourcePointId: point?.id ?? c?.pointId ?? '',
      sourceCriterionId: c?.criterionId ?? point?.criterionId ?? '',
      ...(kind ? { attribution: kind } : {}),
      ...(kind ? { attributionReason: `归因：${kind}` } : {}),
      status: 'draft',
    });
  }

  return { drafts, skipped };
}