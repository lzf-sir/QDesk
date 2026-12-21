/**
 * 功能测试台的 Worker：编排层的执行体。
 *
 * Worker 的职责：按 Ticket 的类型把「活」干完，然后**只向 Router 汇报**：
 * 一句话结论 + 事实（带来源）+ 产物引用。它不直接对话用户。
 *
 * Ticket 类型 → 动作：
 *   design    → 导入需求 → 测试点 → 用例
 *   execute   → **闭环单票**：设计 → 归因 → 缺陷草稿（人执行结果进来才走完）
 *   attribute → 对失败做归因（产品 / 需求 / 环境 / 执行 / 待确认）
 *   report    → 覆盖情况汇总
 *
 * 与另两台最大的不同：**执行者是人**。
 * 所以这里不存在「我跑完了」这种结论——没有回填结果就只能说
 * 「清单已就绪，待人工执行」。这条要是松了，功能台就变成了
 * 「自动生一堆看起来很像测试的用例」的幻觉机器。
 */
import type { Mandate, WorkerReport, WorkerRuntime } from 'orchestrator';
import { attributeResults, summarizeAttribution } from './attribute.js';
import { buildDefectDrafts } from './defects.js';
import { parseRequirement } from './requirements.js';
import { renderChecklist, renderClarifications, renderCoverage, renderDefects } from './render.js';
import { setDefects, setRequirement, setResults, type FunctionalWorkbenchState } from './state.js';
import { createFunctionalTools, type FunctionalWorkbenchDeps } from './tools.js';
import type { CaseResult } from './types.js';

/** 从触发事件里解析工作台输入 */
export interface FunctionalTaskInput {
  /** 需求正文（JSON 或 Markdown） */
  requirementText?: string;
  /** 需求对象（结构化） */
  requirement?: unknown;
  /** 需求来源说明 */
  source?: string;
  id?: string;
  title?: string;
  /** 回填的执行结果 */
  results?: unknown;
}

export function parseTaskInput(body: string): FunctionalTaskInput {
  const text = body.trim();
  if (!text.startsWith('{') && !text.startsWith('[')) return {};
  try {
    const parsed = JSON.parse(text) as FunctionalTaskInput;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export interface FunctionalWorkerDeps extends Omit<FunctionalWorkbenchDeps, 'state'> {
  /** 单份状态（会话面用法）；与 stateFor 二选一 */
  state?: FunctionalWorkbenchState;
  /** 按 Thread 隔离的状态（编排面用法）：一条线索一份现场 */
  stateFor?: (threadId: string) => FunctionalWorkbenchState;
  id?: string;
}

/** 工具集按状态缓存：同一份现场复用同一批工具 */
function createToolCache() {
  const cache = new WeakMap<FunctionalWorkbenchState, Map<string, { handler: (args: object) => Promise<string> }>>();
  return (state: FunctionalWorkbenchState, deps: FunctionalWorkerDeps) => {
    let map = cache.get(state);
    if (!map) {
      const tools = createFunctionalTools({ state });
      map = new Map(tools.map((t) => [t.name, t]));
      cache.set(state, map);
    }
    return map;
  };
}

export function createFunctionalWorker(deps: FunctionalWorkerDeps): WorkerRuntime {
  const toolsFor = createToolCache();
  const fallbackState = deps.state;
  const resolveState = (threadId: string): FunctionalWorkbenchState => {
    if (deps.stateFor) return deps.stateFor(threadId);
    if (fallbackState) return fallbackState;
    throw new Error('缺少工作台状态：需要 state 或 stateFor');
  };

  const call = async (state: FunctionalWorkbenchState, name: string, args: object): Promise<string> => {
    const tool = toolsFor(state, deps).get(name);
    if (!tool) throw new Error(`未知工具 ${name}`);
    return tool.handler(args);
  };

  /** 导入需求（只导入，不生成任何东西）。返回是否导入成功。 */
  const importStage = async (
    state: FunctionalWorkbenchState,
    input: FunctionalTaskInput,
    facts: NonNullable<WorkerReport['facts']>,
  ): Promise<boolean> => {
    const text = input.requirementText ?? (input.requirement !== undefined ? JSON.stringify(input.requirement) : undefined);
    if (!text || !text.trim()) return false;
    const parsed = parseRequirement({
      text,
      ...(input.source ? { source: input.source } : {}),
      ...(input.id ? { id: input.id } : {}),
      ...(input.title ? { title: input.title } : {}),
    });
    setRequirement(state, parsed.requirement, parsed.questions, input.source);
    facts.push({
      statement: `已导入需求「${parsed.requirement?.title ?? '未命名'}」，验收标准 ${parsed.requirement?.criteria.length ?? 0} 条`,
      source: 'import_requirement',
    });
    if (parsed.questions.length > 0) {
      facts.push({
        statement: `需求信息不足，澄清问题 ${parsed.questions.length} 个`,
        source: 'import_requirement',
      });
    }
    return true;
  };

  /**
   * 阶段：设计（需求 → 测试点 → 用例）。
   * 返回 false = 没做（缺需求，或信息不足）。
   */
  const designStage = async (
    state: FunctionalWorkbenchState,
    input: FunctionalTaskInput,
    facts: NonNullable<WorkerReport['facts']>,
  ): Promise<boolean> => {
    if (!state.requirement) {
      const imported = await importStage(state, input, facts);
      if (!imported) return false;
    }
    if (state.questions.length > 0) return false;
    if (state.points.length === 0) {
      const out = await call(state, 'generate_test_points', {});
      facts.push({ statement: out.split('\n')[0] ?? out, source: 'generate_test_points' });
    }
    if (state.cases.length === 0) {
      const out = await call(state, 'generate_cases', {});
      facts.push({ statement: out.split('\n')[0] ?? out, source: 'generate_cases' });
    }
    return state.cases.length > 0;
  };

  /** 提交回填结果（如果事件里带了） */
  const submitResults = async (
    state: FunctionalWorkbenchState,
    input: FunctionalTaskInput,
    facts: NonNullable<WorkerReport['facts']>,
  ): Promise<void> => {
    if (input.results === undefined) return;
    const known = new Set(state.cases.map((c) => c.id));
    const incoming: CaseResult[] = [];
    if (Array.isArray(input.results)) {
      for (const item of input.results) {
        if (typeof item !== 'object' || item === null) continue;
        const o = item as Record<string, unknown>;
        const caseId = typeof o.caseId === 'string' ? o.caseId : '';
        if (!caseId || !known.has(caseId)) continue;
        const outcome = o.outcome;
        incoming.push({
          caseId,
          outcome:
            outcome === 'passed' || outcome === 'failed' || outcome === 'blocked' || outcome === 'not_run'
              ? outcome
              : 'not_run',
          ...(typeof o.actual === 'string' ? { actual: o.actual } : {}),
          ...(typeof o.note === 'string' ? { note: o.note } : {}),
          at: new Date().toISOString(),
        });
      }
    }
    if (incoming.length === 0) return;
    setResults(state, incoming);
    facts.push({ statement: `已回填 ${incoming.length} 条执行结果`, source: 'submit_case_results' });
  };

  /** 归因 + 开缺陷草稿（只有失败才进候选） */
  const analyze = async (
    state: FunctionalWorkbenchState,
    facts: NonNullable<WorkerReport['facts']>,
  ): Promise<{ failed: number; drafts: number; skipped: number; counts: ReturnType<typeof attributeResults>['counts'] }> => {
    const { attributions, counts } = attributeResults(state.results, state.cases, state.points);
    facts.push({ statement: summarizeAttribution(counts), source: 'attribute' });
    const kindByCase = new Map(attributions.map((a) => [a.caseId, a.kind]));
    const built = buildDefectDrafts({
      cases: state.cases,
      points: state.points,
      results: state.results,
      attributions: kindByCase,
    });
    setDefects(state, built.drafts);
    if (built.drafts.length > 0) {
      facts.push({
        statement: `开出缺陷单草稿 ${built.drafts.length} 条（仅草稿，未写入外部系统）`,
        source: 'open_defect_drafts',
      });
    }
    if (built.skipped.length > 0) {
      facts.push({
        statement: `${built.skipped.length} 条失败未开单（归因为需求/环境/执行问题）`,
        source: 'open_defect_drafts',
      });
    }
    return {
      failed: state.results.filter((r) => r.outcome === 'failed').length,
      drafts: built.drafts.length,
      skipped: built.skipped.length,
      counts,
    };
  };

  return {
    id: deps.id ?? 'wk-functional-1',
    workbench: 'functional',
    async execute(ticket, trigger, mandate?: Mandate): Promise<WorkerReport> {
      const state = resolveState(ticket.threadId);
      const input = parseTaskInput(trigger.body);
      const facts: WorkerReport['facts'] = [];

      try {
        switch (ticket.kind) {
          case 'design': {
            const designed = await designStage(state, input, facts);
            if (!designed) {
              if (state.questions.length > 0) {
                return {
                  summary: '需求信息不足，未生成用例（先澄清）',
                  outcome: 'blocked',
                  facts,
                  needsHuman: true,
                  question: renderClarifications(state.questions),
                };
              }
              return {
                summary: '缺少需求内容，未生成用例',
                outcome: 'blocked',
                facts,
                needsHuman: true,
                question: '需求正文是什么？给一份 JSON 或 Markdown 即可。',
              };
            }
            return {
              summary: `已生成 ${state.points.length} 个测试点、${state.cases.length} 条用例`,
              outcome: 'passed',
              facts,
              artifacts: [
                { kind: 'table', name: '用例清单', summary: `${state.cases.length} 条` },
              ],
            };
          }

          case 'execute': {
            // —— 闭环单票：设计 → 归因 → 缺陷草稿 ——
            const designed = await designStage(state, input, facts);
            if (!designed) {
              if (state.questions.length > 0) {
                return {
                  summary: '需求信息不足，未执行（先澄清）',
                  outcome: 'blocked',
                  facts,
                  needsHuman: true,
                  question: renderClarifications(state.questions),
                };
              }
              return {
                summary: '缺少需求内容，未执行',
                outcome: 'blocked',
                facts,
                needsHuman: true,
                question: '需求正文是什么？给一份 JSON 或 Markdown 即可。',
              };
            }

            await submitResults(state, input, facts);
            const irreversible = state.cases.filter((c) => c.irreversible).length;

            // 没有回填结果 = 没人执行过 → 只能 inconclusive，绝不记通过
            if (state.results.length === 0) {
              return {
                summary: `已备好 ${state.cases.length} 条用例，待人工执行并回填结果`,
                outcome: 'inconclusive',
                facts,
                needsHuman: true,
                question: irreversible > 0
                  ? `其中 ${irreversible} 条是不可逆动作，执行前必须取得人工授权。执行完回填结果即可归因并出缺陷草稿。`
                  : '执行完成后回填结果，即可归因并出缺陷草稿。',
                artifacts: [
                  { kind: 'table', name: '可执行用例清单', summary: `${state.cases.length} 条` },
                ],
              };
            }

            const analyzed = await analyze(state, facts);
            const executed = state.results.filter((r) => r.outcome !== 'not_run').length;
            const allPassed =
              state.results.length >= state.cases.length &&
              state.results.every((r) => r.outcome === 'passed');
            const outcome = analyzed.failed > 0 ? 'failed' : allPassed ? 'passed' : 'inconclusive';

            const artifacts: NonNullable<WorkerReport['artifacts']> = [
              { kind: 'table', name: '可执行用例清单', summary: `${state.cases.length} 条` },
              { kind: 'report', name: '覆盖报告', summary: renderCoverage({ ...(state.requirement ? { requirement: state.requirement } : {}), points: state.points, cases: state.cases, results: state.results }) },
            ];
            if (analyzed.drafts > 0) {
              artifacts.push({
                kind: 'json',
                name: '缺陷单草稿',
                summary: renderDefects(state.defects).split('\n')[0] ?? `${analyzed.drafts} 条`,
              });
            }

            return {
              summary:
                outcome === 'failed'
                  ? `${analyzed.failed} 条用例未通过，开出缺陷草稿 ${analyzed.drafts} 条`
                  : outcome === 'passed'
                    ? `${state.cases.length} 条用例全部通过`
                    : `已执行 ${executed}/${state.cases.length} 条，其余未执行`,
              outcome,
              facts,
              needsHuman: analyzed.failed > 0 || irreversible > 0,
              question:
                analyzed.failed > 0
                  ? `${analyzed.failed} 条失败（缺陷草稿 ${analyzed.drafts} 条，未开单 ${analyzed.skipped} 条），请复核后决定是否提交。`
                  : undefined,
              artifacts,
            };
          }

          case 'attribute': {
            if (state.results.length === 0) {
              return {
                summary: '还没有执行结果，无法归因',
                outcome: 'blocked',
                facts,
                needsHuman: true,
                question: '要归因的话，需要先有回填的执行结果。',
              };
            }
            const analyzed = await analyze(state, facts);
            return {
              summary: `归因完成：${summarizeAttribution(analyzed.counts)}`,
              outcome: 'passed',
              facts,
              needsHuman: analyzed.failed > 0,
              artifacts: [{ kind: 'table', name: '失败归因', summary: summarizeAttribution(analyzed.counts) }],
            };
          }

          case 'report':
          default: {
            if (!state.requirement) {
              return {
                summary: '还没有需求，无法出报告',
                outcome: 'blocked',
                facts,
                needsHuman: true,
                question: '先导入需求。',
              };
            }
            const summary = renderCoverage({
              requirement: state.requirement,
              points: state.points,
              cases: state.cases,
              results: state.results,
            });
            return {
              summary: summary.split('\n')[0] ?? summary,
              outcome: 'passed',
              facts,
              artifacts: [{ kind: 'report', name: '覆盖报告', summary }],
            };
          }
        }
      } catch (err) {
        return {
          summary: `执行失败：${err instanceof Error ? err.message : String(err)}`,
          outcome: 'blocked',
          facts,
          needsHuman: true,
          question: '需要补充信息后重试，还是换一种做法？',
        };
      }
    },
  };
}