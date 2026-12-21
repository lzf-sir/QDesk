/**
 * 接口测试台的 Worker：编排层的执行体。
 *
 * Worker 的职责：按 Ticket 的类型把「活」干完，然后**只向 Router 汇报**：
 * 一句话结论 + 事实（带来源）+ 产物引用。它不直接对话用户。
 *
 * Ticket 类型 → 动作：
 *   design    → 导入接口定义并生成用例
 *   execute   → **闭环单票**：设计（缺定义时）→ 执行 → 归因
 *   attribute → 对失败做归因（产品 / 环境 / 用例 / 待确认）
 *   report    → 汇总报告
 *
 * 为什么 execute 是「闭环单票」而不是三张票：
 * Router 的职责是**分派**，不是编排步骤。让 Router 开 design→execute→attribute
 * 三张票并串起来，Router 就退化成了工作流引擎——那是 Worker 内部的事。
 * 一次事件对应一张票、一个结论，人在看板上看的是「这件事怎么样了」，
 * 而不是「系统内部跑了几步」。
 */
import { summarizeReport } from '@qdesk/test-core';
import type { Mandate, WorkerReport, WorkerRuntime } from 'orchestrator';
import { attributeReport, summarizeAttribution } from './attribute.js';
import { ApprovalGrant, createApiTools, type ApiWorkbenchDeps } from './tools.js';
import type { ApiWorkbenchState } from './state.js';

/** 从触发事件里解析工作台输入 */
export interface ApiTaskInput {
  spec?: unknown;
  specText?: string;
  /** 接口定义地址（Worker 去拉） */
  specUrl?: string;
  baseUrl?: string;
  env?: 'dev' | 'staging' | 'prod';
  /** 触发本次执行的用例名（CI 失败场景） */
  caseName?: string;
  /** CI 运行标识 */
  runId?: string;
  project?: string;
}

export function parseTaskInput(body: string): ApiTaskInput {
  const text = body.trim();
  if (!text.startsWith('{') && !text.startsWith('[')) return {};
  try {
    const parsed = JSON.parse(text) as ApiTaskInput;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export interface ApiWorkerDeps extends Omit<ApiWorkbenchDeps, 'state'> {
  /** 单份状态（会话面用法）；与 stateFor 二选一 */
  state?: ApiWorkbenchState;
  /** 按 Thread 隔离的状态（编排面用法）：一条线索一份现场 */
  stateFor?: (threadId: string) => ApiWorkbenchState;
  id?: string;
}

/** 工具集按状态缓存：同一份现场复用同一批工具，工具里闭包住的状态才不会串 */
function createToolCache() {
  const cache = new WeakMap<ApiWorkbenchState, Map<string, { handler: (args: object) => Promise<string> }>>();
  return (state: ApiWorkbenchState, deps: ApiWorkerDeps) => {
    let map = cache.get(state);
    if (!map) {
      const tools = createApiTools({
        state,
        env: deps.env,
        secrets: deps.secrets,
        approval: deps.approval,
        fetchImpl: deps.fetchImpl,
        timeoutMs: deps.timeoutMs,
      });
      map = new Map(tools.map((t) => [t.name, t]));
      cache.set(state, map);
    }
    return map;
  };
}

export function createApiWorker(deps: ApiWorkerDeps): WorkerRuntime {
  const toolsFor = createToolCache();
  const fallbackState = deps.state;
  const resolveState = (threadId: string): ApiWorkbenchState => {
    if (deps.stateFor) return deps.stateFor(threadId);
    if (fallbackState) return fallbackState;
    throw new Error('缺少工作台状态：需要 state 或 stateFor');
  };

  const call = async (
    state: ApiWorkbenchState,
    name: string,
    args: object,
  ): Promise<string> => {
    const tool = toolsFor(state, deps).get(name);
    if (!tool) throw new Error(`未知工具 ${name}`);
    return tool.handler(args);
  };

  /** 阶段：设计（导入定义 → 生成用例）。返回 false 表示没有可用定义。 */
  const designStage = async (
    state: ApiWorkbenchState,
    input: ApiTaskInput,
    facts: NonNullable<WorkerReport['facts']>,
  ): Promise<boolean> => {
    const hasSpec = Boolean(input.spec || input.specText || input.specUrl);
    if (!hasSpec) return false;
    await call(state, 'import_openapi', {
      spec: input.spec,
      specText: input.specText,
      url: input.specUrl,
    });
    await call(state, 'generate_cases', {});
    facts.push({
      statement: `已导入接口定义并生成 ${state.cases.length} 条用例`,
      source: 'import_openapi+generate_cases',
    });
    return true;
  };

  return {
    id: deps.id ?? 'wk-api-1',
    workbench: 'api',
    async execute(ticket, trigger, mandate): Promise<WorkerReport> {
      const state = resolveState(ticket.threadId);
      const input = parseTaskInput(trigger.body);
      const facts: WorkerReport['facts'] = [];

      try {
        switch (ticket.kind) {
          case 'design': {
            // designStage 已经生成过用例，别再生成一遍
            const designed = await designStage(state, input, facts);
            if (!designed) {
              if (state.endpoints.length === 0) {
                return {
                  summary: '缺少接口定义，未生成用例',
                  outcome: 'blocked',
                  facts,
                  needsHuman: true,
                  question: '接口定义（OpenAPI）在哪里？给一份 JSON 或地址即可。',
                };
              }
              const generated = await call(state, 'generate_cases', {});
              facts.push({
                statement: generated.split('\n')[0] ?? generated,
                source: 'generate_cases',
              });
            }
            return {
              summary: `已生成 ${state.cases.length} 条用例`,
              outcome: state.cases.length > 0 ? 'passed' : 'blocked',
              facts,
              artifacts: [
                {
                  kind: 'table',
                  name: '用例集',
                  summary: `${state.cases.length} 条`,
                },
              ],
            };
          }

          case 'execute': {
            // —— 闭环单票：设计 → 执行 → 归因 ——
            if (state.cases.length === 0) {
              const designed = await designStage(state, input, facts);
              if (!designed && state.endpoints.length === 0) {
                return {
                  summary: '缺少接口定义，未执行',
                  outcome: 'blocked',
                  facts,
                  needsHuman: true,
                  question: '接口定义（OpenAPI）在哪里？给一份 JSON 或地址即可。',
                };
              }
              if (!designed) {
                await call(state, 'generate_cases', {});
              }
            }

            const baseUrl = input.baseUrl ?? deps.env?.baseUrl ?? state.baseUrl;
            if (!baseUrl) {
              return {
                summary: '缺少目标地址，未执行',
                outcome: 'blocked',
                facts,
                needsHuman: true,
                question: '目标环境地址是什么？（例如 http://staging.internal）',
              };
            }

            const envName = input.env ?? state.targetEnv ?? 'dev';

            // 授权红线：先卡住再动手。
            // 触发条件有两个：票据强度是 external，或目标环境就是生产——
            // 后者不依赖票据，因为「目标是生产」这件事本身就要求人工确认。
            const isProd = envName === 'prod';
            const external = mandate?.intensity === 'external';
            let approvalGrant: ApprovalGrant | undefined;

            if (isProd || external) {
              if (!deps.approval) {
                return {
                  summary: '目标环境为生产且无人工确认通道，已拒绝执行（未发出任何请求）',
                  outcome: 'blocked',
                  facts,
                  needsHuman: true,
                  question: '生产环境执行需要人工确认，请在看板确认后重跑。',
                };
              }
              if (external && !isProd) {
                return {
                  summary: '授权票据强度与目标环境不一致，已拒绝执行',
                  outcome: 'blocked',
                  facts,
                  needsHuman: true,
                  question: '这张 external 授权票据对应的目标环境是哪一个？',
                };
              }
              // 「能不能查批准」决定了两种现场：
              //   能查（编排面）→ 没批就**停住**（登记待确认），批了就带凭据继续
              //   不能查（等待式通道）→ 交给工具去请求（人在线，模型等着）
              const canCheck = typeof deps.approval.approvedFor === 'function';
              if (canCheck && deps.approval.approvedFor?.(baseUrl) !== true) {
                // 只登记不等待：队列不能挂在人的审批上
                const pending = deps.approval.register?.({
                  action: '向生产环境发送测试请求',
                  target: baseUrl,
                  detail: `生产环境请求可能产生真实副作用，必须人工确认（${state.cases.length} 条用例）`,
                });
                return {
                  summary: `生产环境执行需要人工确认，已暂停（未发出任何请求）${pending ? `，待确认 ${pending.id}` : ''}`,
                  outcome: 'blocked',
                  facts,
                  needsHuman: true,
                  question: pending
                    ? `请在看板批准 ${pending.id}，然后重跑这张票。`
                    : '请人工确认生产环境执行后重跑。',
                };
              }
              if (canCheck) {
                // 批准是**一次性**的：批一次只放行一次执行。
                // 拿不到就说明别人已经用掉了——停下来重新请人批。
                const consumed = deps.approval.consume ? deps.approval.consume(baseUrl) : true;
                if (!consumed) {
                  return {
                    summary: '生产环境执行需要人工确认，已暂停（批准已被使用，需要重新确认）',
                    outcome: 'blocked',
                    facts,
                    needsHuman: true,
                    question: '请重新批准生产环境执行后重跑这张票。',
                  };
                }
                // 已经有人批准过这个目标 → 带上凭据继续（模型伪造不了）
                approvalGrant = new ApprovalGrant(baseUrl);
              }
            }

            const output = await call(state, 'run_cases', {
              baseUrl,
              env: envName,
              approvalGrant,
            });
            const report = state.report;
            if (!report) {
              return { summary: output, outcome: 'blocked', facts };
            }
            facts.push({
              statement: summarizeReport(report),
              source: 'run_cases',
            });
            const { counts } = attributeReport(report);
            facts.push({
              statement: summarizeAttribution(counts),
              source: 'attribute',
            });
            const needsHuman = report.failed > 0 || report.errored > 0;
            return {
              summary: output.split('\n')[0] ?? output,
              outcome:
                report.errored > 0
                  ? 'blocked'
                  : report.failed > 0
                    ? 'failed'
                    : 'passed',
              facts,
              needsHuman,
              question: needsHuman
                ? `${report.failed + report.errored} 条未通过，是否要开缺陷单？`
                : undefined,
              artifacts: [
                {
                  kind: 'report',
                  name: '执行报告',
                  summary: summarizeReport(report),
                  uri: `run:${report.runId}`,
                },
              ],
            };
          }

          case 'attribute': {
            if (!state.report) {
              return {
                summary: '还没有执行报告，无法归因',
                outcome: 'blocked',
                facts,
                needsHuman: true,
                question: '要归因的话，需要先跑一轮用例。',
              };
            }
            const { attributions, counts } = attributeReport(state.report);
            facts.push({ statement: summarizeAttribution(counts), source: 'attribute' });
            return {
              summary: `归因完成：${summarizeAttribution(counts)}`,
              outcome: 'passed',
              facts,
              artifacts: [
                {
                  kind: 'table',
                  name: '失败归因',
                  summary: `${attributions.length} 条`,
                },
              ],
            };
          }

          case 'report':
          default: {
            const output = await call(state, 'get_report', {});
            return {
              summary: output.split('\n')[0] ?? output,
              outcome: state.report ? 'passed' : 'blocked',
              facts,
              artifacts: state.report
                ? [
                    {
                      kind: 'report',
                      name: '执行报告',
                      summary: summarizeReport(state.report),
                      uri: `run:${state.report.runId}`,
                    },
                  ]
                : [],
            };
          }
        }
      } catch (err) {
        // 执行失败要说清楚原因，不含糊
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