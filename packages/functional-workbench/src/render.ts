/**
 * 渲染：把工作台现场变成**人能直接用的东西**。
 *
 * 功能台的产物不是数据，是清单：给人执行、给人勾、给人看覆盖情况。
 * 所以这里的输出格式是可读文本而不是 JSON——
 * JSON 是给机器的，清单才是给人用的。
 */
import type {
  CaseResult,
  ClarificationQuestion,
  DefectDraft,
  FunctionalCase,
  Requirement,
  TestPoint,
} from './types.js';

const OUTCOME_MARK: Record<CaseResult['outcome'], string> = {
  passed: '[x]',
  failed: '[!]',
  blocked: '[-]',
  not_run: '[ ]',
};

/** 澄清问题清单 */
export function renderClarifications(questions: ClarificationQuestion[]): string {
  if (questions.length === 0) return '需求信息充足，无需澄清';
  const lines = [`需求信息不足，需要澄清 ${questions.length} 个问题：`];
  for (const q of questions) {
    lines.push(`${q.id}. ${q.question}`);
    lines.push(`   为什么需要：${q.reason}`);
  }
  return lines.join('\n');
}

/**
 * 可执行清单：给人拿着跑的用例。
 *
 * 有结果时把结果标在旁边——清单与结论必须**同屏**，
 * 不然人会把「清单」和「报告」当成两件事。
 */
export function renderChecklist(cases: FunctionalCase[], results: CaseResult[] = []): string {
  if (cases.length === 0) return '还没有用例';
  const byCase = new Map(results.map((r) => [r.caseId, r]));
  const lines: string[] = [`可执行用例清单（${cases.length} 条）：`];
  for (const c of cases) {
    const r = byCase.get(c.id);
    const mark = r ? OUTCOME_MARK[r.outcome] : OUTCOME_MARK.not_run;
    lines.push('');
    lines.push(`${mark} ${c.id}  ${c.title}`);
    lines.push(`   前置：${c.preconditions.join('；')}`);
    c.steps.forEach((s, i) => lines.push(`   ${i + 1}. ${s}`));
    lines.push(`   预期：${c.expected}`);
    if (r) {
      lines.push(`   结果：${r.outcome}${r.actual ? ` —— ${r.actual}` : ''}`);
      if (r.artifacts && r.artifacts.length > 0) {
        lines.push(`   证据：${r.artifacts.map((a) => a.uri ?? a.name).join('、')}`);
      }
    }
    if (c.irreversible) {
      lines.push('   ⚠ 不可逆动作：执行前必须取得人工授权');
    }
  }
  return lines.join('\n');
}

export interface CoverageInput {
  requirement?: Requirement;
  points: TestPoint[];
  cases: FunctionalCase[];
  results: CaseResult[];
}

/** 覆盖情况汇总：验收标准 → 测试点 → 用例 → 结果 */
export function renderCoverage(input: CoverageInput): string {
  const { requirement, points, cases, results } = input;
  const lines: string[] = [];

  if (!requirement) {
    lines.push('尚未导入需求');
    return lines.join('\n');
  }

  const criteria = requirement.criteria;
  const covered = new Set(points.map((p) => p.criterionId));
  const uncovered = criteria.filter((c) => !covered.has(c.id));
  const pct = ((covered.size / (criteria.length || 1)) * 100).toFixed(0);

  const counts: Record<CaseResult['outcome'], number> = { passed: 0, failed: 0, blocked: 0, not_run: 0 };
  for (const r of results) counts[r.outcome] += 1;
  const executed = results.filter((r) => r.outcome !== 'not_run').length;

  lines.push(`需求：${requirement.title}（${requirement.id}）`);
  lines.push(`验收标准 ${criteria.length} 条 | 已覆盖 ${covered.size} 条 | 覆盖比例 ${pct}%`);
  lines.push(`测试点 ${points.length} 个 | 用例 ${cases.length} 条`);
  lines.push(
    `执行结果：通过 ${counts.passed} / 失败 ${counts.failed} / 阻塞 ${counts.blocked} / 已执行 ${executed} / 未执行 ${cases.length - executed}`,
  );
  if (uncovered.length > 0) {
    lines.push(`未覆盖的验收标准：${uncovered.map((c) => c.id).join('、')}`);
  }
  return lines.join('\n');
}

/** 缺陷草稿清单 */
export function renderDefects(drafts: DefectDraft[]): string {
  if (drafts.length === 0) return '没有需要开的缺陷单';
  const lines = [`缺陷单草稿 ${drafts.length} 条（草稿，未写入任何外部系统）：`];
  for (const d of drafts) {
    lines.push('');
    lines.push(`${d.id}  [${d.severity}]  ${d.title}`);
    lines.push(`   严重级依据：${d.severityReason}`);
    lines.push(`   预期：${d.expected}`);
    lines.push(`   实际：${d.actual || '（未记录）'}`);
    d.steps.forEach((s, i) => lines.push(`   ${i + 1}. ${s}`));
    if (d.attribution) lines.push(`   归因：${d.attribution}`);
    lines.push(`   来源：用例 ${d.sourceCaseId} / 测试点 ${d.sourcePointId} / 验收标准 ${d.sourceCriterionId}`);
  }
  return lines.join('\n');
}