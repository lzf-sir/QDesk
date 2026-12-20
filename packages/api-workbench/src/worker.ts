/**
 * 接口测试台的 Worker：编排层的执行体。
 *
 * Worker 的职责：按 Ticket 的类型把「活」干完，然后**只向 Router 汇报**：
 * 一句话结论 + 事实（带来源）+ 产物引用。它不直接对话用户。
 *
 * Ticket 类型 → 动作：
 *   design    → 导入接口定义并生成用例
 *   execute   → 执行用例并判定断言
 *   attribute → 对失败做归因（产品 / 环境 / 用例）
 *   report    → 汇总报告
 */
import { summarizeReport } from '@qdesk/test-core';
import type { WorkerReport, WorkerRuntime } from 'orchestrator';
import { attributeReport, summarizeAttribution } from './attribute.js';
import { createApiTools, type ApiWorkbenchDeps } from './tools.js';
import type { ApiWorkbenchState } from './state.js';

/** 从触发事件里解析工作台输入 */
export interface ApiTaskInput {
  spec?: unknown;
  specText?: string;
  baseUrl?: string;
  env?: 'dev' | 'staging' | 'prod';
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

export interface ApiWorkerDeps extends ApiWorkbenchDeps {
  state: ApiWorkbenchState;
  id?: string;
}

export function createApiWorker(deps: ApiWorkerDeps): WorkerRuntime {
  const tools = createApiTools(deps);
  const byName = new Map(tools.map((t) => [t.name, t]));

  const call = async (name: string, args: object): Promise<string> => {
    const tool = byName.get(name);
    if (!tool) throw new Error(`未知工具 ${name}`);
    return tool.handler(args);
  };

  return {
    id: deps.id ?? 'wk-api-1',
    workbench: 'api',
    async execute(ticket, trigger): Promise<WorkerReport> {
      const input = parseTaskInput(trigger.body);
      const facts: WorkerReport['facts'] = [];

      try {
        switch (ticket.kind) {
          case 'design': {
            if (input.spec || input.specText) {
              await call('import_openapi', {
                spec: input.spec,
                specText: input.specText,
              });
            }
            const generated = await call('generate_cases', {});
            facts.push({ statement: generated.split('\n')[0] ?? generated, source: 'generate_cases' });
            return {
              summary: `已生成 ${deps.state.cases.length} 条用例`,
              outcome: deps.state.cases.length > 0 ? 'passed' : 'blocked',
              facts,
              artifacts: [
                {
                  kind: 'table',
                  name: '用例集',
                  summary: `${deps.state.cases.length} 条`,
                },
              ],
            };
          }

          case 'execute': {
            const baseUrl = input.baseUrl ?? deps.env?.baseUrl ?? deps.state.baseUrl;
            if (!baseUrl) {
              return {
                summary: '缺少目标地址，未执行',
                outcome: 'blocked',
                facts,
                needsHuman: true,
                question: '目标环境地址是什么？（例如 http://staging.internal）',
              };
            }
            const output = await call('run_cases', {
              baseUrl,
              env: input.env ?? deps.state.targetEnv ?? 'dev',
            });
            const report = deps.state.report;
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
            if (!deps.state.report) {
              return {
                summary: '还没有执行报告，无法归因',
                outcome: 'blocked',
                facts,
                needsHuman: true,
                question: '要归因的话，需要先跑一轮用例。',
              };
            }
            const { attributions, counts } = attributeReport(deps.state.report);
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
            const output = await call('get_report', {});
            return {
              summary: output.split('\n')[0] ?? output,
              outcome: deps.state.report ? 'passed' : 'blocked',
              facts,
              artifacts: deps.state.report
                ? [
                    {
                      kind: 'report',
                      name: '执行报告',
                      summary: summarizeReport(deps.state.report),
                      uri: `run:${deps.state.report.runId}`,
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