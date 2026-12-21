/**
 * 功能测试台的工具集（Agent 可调用的工具）。
 *
 * 工具是「能力」，提示词是「用法」——两者分开是这个仓库一贯的做法。
 * 每个工具的返回值都是**事实**（数量、清单、结论），不写推测。
 *
 * 工具之间的顺序是有讲究的：
 *   import_requirement → generate_test_points → generate_cases → submit_case_results
 *   → open_defect_drafts → get_report
 * 但**每一步都检查前置**：缺需求就不生成用例，缺结果就不开缺陷单。
 */
import type { ToolDef } from 'agent-core';
import { attributeResults, summarizeAttribution } from './attribute.js';
import { buildDefectDrafts } from './defects.js';
import { buildCases } from './cases.js';
import { generateTestPoints } from './points.js';
import { parseRequirement } from './requirements.js';
import { renderChecklist, renderClarifications, renderCoverage, renderDefects } from './render.js';
import {
  setCases,
  setDefects,
  setPoints,
  setRequirement,
  setResults,
  type FunctionalWorkbenchState,
} from './state.js';
import type { CaseOutcome, CaseResult } from './types.js';

export interface FunctionalWorkbenchDeps {
  state: FunctionalWorkbenchState;
}

const OUTCOMES: CaseOutcome[] = ['passed', 'failed', 'blocked', 'not_run'];

function normalizeResults(raw: unknown, knownCaseIds: Set<string>): {
  results: CaseResult[];
  unknown: string[];
} {
  const results: CaseResult[] = [];
  const unknown: string[] = [];
  if (!Array.isArray(raw)) return { results, unknown };
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) continue;
    const o = item as Record<string, unknown>;
    const caseId = typeof o.caseId === 'string' ? o.caseId.trim() : '';
    if (!caseId) continue;
    if (!knownCaseIds.has(caseId)) {
      unknown.push(caseId);
      continue;
    }
    const outcome = OUTCOMES.includes(o.outcome as CaseOutcome)
      ? (o.outcome as CaseOutcome)
      : 'not_run';
    results.push({
      caseId,
      outcome,
      ...(typeof o.actual === 'string' && o.actual.trim() ? { actual: o.actual.trim() } : {}),
      ...(typeof o.note === 'string' && o.note.trim() ? { note: o.note.trim() } : {}),
      ...(Array.isArray(o.artifacts) ? { artifacts: o.artifacts as CaseResult['artifacts'] } : {}),
      at: typeof o.at === 'string' ? o.at : new Date().toISOString(),
    });
  }
  return { results, unknown };
}

export function createFunctionalTools(deps: FunctionalWorkbenchDeps): ToolDef[] {
  const { state } = deps;

  const importRequirement: ToolDef = {
    name: 'import_requirement',
    description:
      '导入需求（JSON 文本或 Markdown 文本），解析出验收标准清单。参数：text（必填）、source（来源说明）、id、title。信息不足时返回澄清问题清单，不生成用例。',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '需求正文（JSON 或 Markdown）' },
        source: { type: 'string', description: '需求来源（文件名 / URL）' },
        id: { type: 'string', description: '需求 id' },
        title: { type: 'string', description: '需求标题' },
      },
    },
    risk: 'low',
    handler: async (args) => {
      const a = args as { text?: unknown; source?: unknown; id?: unknown; title?: unknown };
      const text = typeof a.text === 'string' ? a.text : '';
      if (!text.trim()) throw new Error('需要提供需求正文（text）');

      const parsed = parseRequirement({
        text,
        ...(typeof a.source === 'string' ? { source: a.source } : {}),
        ...(typeof a.id === 'string' ? { id: a.id } : {}),
        ...(typeof a.title === 'string' ? { title: a.title } : {}),
      });
      setRequirement(
        state,
        parsed.requirement,
        parsed.questions,
        typeof a.source === 'string' ? a.source : undefined,
      );

      const req = parsed.requirement;
      const lines: string[] = [];
      if (req) {
        lines.push(`已导入需求「${req.title}」（${req.id}）`);
        lines.push(`验收标准 ${req.criteria.length} 条`);
        for (const c of req.criteria) {
          lines.push(`  ${c.id} [${c.priority}]${c.irreversible ? ' [不可逆]' : ''} ${c.text}`);
        }
      }
      if (parsed.notes.length > 0) lines.push(...parsed.notes.map((n) => `提示：${n}`));
      if (parsed.questions.length > 0) {
        lines.push('');
        lines.push(renderClarifications(parsed.questions));
        lines.push('（信息不足，未生成用例）');
      }
      return lines.join('\n');
    },
  };

  const generatePoints: ToolDef = {
    name: 'generate_test_points',
    description:
      '按确定性规则从验收标准生成测试点（正向/反向/边界/权限/并发/不可逆）。每条测试点记录生成规则名，可追溯。',
    parameters: { type: 'object', properties: {} },
    risk: 'low',
    handler: async () => {
      const req = state.requirement;
      if (!req) throw new Error('还没有需求，请先导入需求');
      if (state.questions.length > 0) {
        throw new Error('需求信息不足，先澄清再生成测试点');
      }
      const points = generateTestPoints(req);
      setPoints(state, points);
      const byRule = new Map<string, number>();
      for (const p of points) byRule.set(p.rule, (byRule.get(p.rule) ?? 0) + 1);
      const lines = [`已生成 ${points.length} 个测试点（确定性规则，无模型参与）：`];
      for (const [rule, n] of byRule) lines.push(`  ${rule}: ${n} 个`);
      return lines.join('\n');
    },
  };

  const generateCases: ToolDef = {
    name: 'generate_cases',
    description: '把测试点转成可执行用例（前置条件 / 步骤 / 预期）。',
    parameters: { type: 'object', properties: {} },
    risk: 'low',
    handler: async () => {
      const req = state.requirement;
      if (!req) throw new Error('还没有需求，请先导入需求');
      if (state.points.length === 0) throw new Error('还没有测试点，请先生成测试点');
      const cases = buildCases(req, state.points);
      setCases(state, cases);
      const irreversible = cases.filter((c) => c.irreversible).length;
      return [
        `已生成 ${cases.length} 条用例`,
        irreversible > 0 ? `其中 ${irreversible} 条涉及不可逆动作（执行前需人工授权）` : '不涉及不可逆动作',
      ].join('\n');
    },
  };

  const submitResults: ToolDef = {
    name: 'submit_case_results',
    description:
      '回填用例执行结果。参数：results（数组，元素含 caseId、outcome、actual、note、artifacts）。outcome 取值：passed / failed / blocked / not_run。',
    parameters: {
      type: 'object',
      properties: {
        results: {
          type: 'array',
          description: '执行结果数组',
          items: { type: 'object' },
        },
      },
    },
    risk: 'low',
    handler: async (args) => {
      const a = args as { results?: unknown };
      if (state.cases.length === 0) throw new Error('还没有用例，无法回填结果');
      const known = new Set(state.cases.map((c) => c.id));
      const { results, unknown } = normalizeResults(a.results, known);
      if (results.length === 0) throw new Error('没有可用的执行结果（每条结果需要 caseId 与 outcome）');
      setResults(state, results);
      const counts: Record<string, number> = {};
      for (const r of state.results) counts[r.outcome] = (counts[r.outcome] ?? 0) + 1;
      const lines = [`已回填 ${results.length} 条执行结果`];
      for (const [k, v] of Object.entries(counts)) lines.push(`  ${k}: ${v}`);
      if (unknown.length > 0) lines.push(`  忽略 ${unknown.length} 条未知用例的结果：${unknown.join('、')}`);
      return lines.join('\n');
    },
  };

  const openDefects: ToolDef = {
    name: 'open_defect_drafts',
    description:
      '根据执行结果开缺陷单草稿。只有 failed 才进候选；归因为需求/环境/执行问题的失败不开单。产出的都是草稿，不写外部系统。',
    parameters: { type: 'object', properties: {} },
    risk: 'low',
    handler: async () => {
      if (state.cases.length === 0) throw new Error('还没有用例，无法开缺陷单');
      const { attributions, counts } = attributeResults(state.results, state.cases, state.points);
      const kindByCase = new Map(attributions.map((a) => [a.caseId, a.kind]));
      const built = buildDefectDrafts({
        cases: state.cases,
        points: state.points,
        results: state.results,
        attributions: kindByCase,
      });
      setDefects(state, built.drafts);
      const lines = [renderDefects(built.drafts)];
      lines.push(`归因汇总：${summarizeAttribution(counts)}`);
      if (built.skipped.length > 0) {
        lines.push(`未开单的失败 ${built.skipped.length} 条：`);
        for (const s of built.skipped) lines.push(`  ${s.caseId}（${s.kind}）：${s.reason}`);
      }
      return lines.join('\n');
    },
  };

  const getReport: ToolDef = {
    name: 'get_report',
    description: '输出覆盖情况汇总：验收标准覆盖、测试点、用例数、执行结果分布。',
    parameters: { type: 'object', properties: {} },
    risk: 'low',
    handler: async () => {
      const summary = renderCoverage({
        ...(state.requirement ? { requirement: state.requirement } : {}),
        points: state.points,
        cases: state.cases,
        results: state.results,
      });
      const lines = [summary];
      if (state.cases.length > 0) {
        lines.push('');
        lines.push(renderChecklist(state.cases, state.results));
      }
      return lines.join('\n');
    },
  };

  return [
    importRequirement,
    generatePoints,
    generateCases,
    submitResults,
    openDefects,
    getReport,
  ];
}