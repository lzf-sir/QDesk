import { pathToFileURL } from 'node:url';
import { MockProvider } from '@qdesk/providers';
import type { ProviderResponse } from '@qdesk/providers';
import { createAgent, echoTool } from '../src/index.js';
import type { Event, Session } from '../src/types.js';

export const DEMO_TASK = '对订单模块做接口回归：登录→创建订单→查询订单';

const usage = { promptTokens: 60, completionTokens: 30 };

/**
 * 与 docs/contracts/fixtures/m1-demo-events.json 同构的确定性脚本：
 * MockProvider 离线逐轮返回，驱动 message → plan → tool_call/tool_result ×3
 * → reflect → plan → report 的完整循环（与 fixture 相同的事件类型序列）。
 */
export const DEMO_SCRIPT: ProviderResponse[] = [
  {
    toolCalls: [
      {
        id: 't1',
        name: 'plan',
        args: {
          steps: [
            { id: 'p1', title: '导入接口定义', status: 'running' },
            { id: 'p2', title: '生成测试用例', status: 'pending' },
            { id: 'p3', title: '执行断言', status: 'pending' },
            { id: 'p4', title: '汇总报告', status: 'pending' },
          ],
        },
      },
    ],
    usage,
  },
  { toolCalls: [{ id: 'c1', name: 'echo', args: { text: '解析 3 个接口、12 个参数' } }], usage },
  {
    toolCalls: [
      {
        id: 't2',
        name: 'plan',
        args: {
          steps: [
            { id: 'p1', title: '导入接口定义', status: 'done' },
            { id: 'p2', title: '生成测试用例', status: 'running' },
            { id: 'p3', title: '执行断言', status: 'pending' },
            { id: 'p4', title: '汇总报告', status: 'pending' },
          ],
        },
      },
    ],
    usage,
  },
  {
    toolCalls: [
      { id: 'c2', name: 'echo', args: { text: '生成 18 条用例' } },
      { id: 'c3', name: 'echo', args: { text: '16/18 通过，2 条失败' } },
    ],
    usage,
  },
  {
    toolCalls: [
      {
        id: 't3',
        name: 'reflect',
        args: { note: '2 条失败集中在库存边界值，属断言预期过严，修正预期后重跑通过' },
      },
    ],
    usage,
  },
  {
    toolCalls: [
      {
        id: 't4',
        name: 'plan',
        args: {
          steps: [
            { id: 'p1', title: '导入接口定义', status: 'done' },
            { id: 'p2', title: '生成测试用例', status: 'done' },
            { id: 'p3', title: '执行断言', status: 'done' },
            { id: 'p4', title: '汇总报告', status: 'done' },
          ],
        },
      },
    ],
    usage,
  },
  {
    toolCalls: [
      {
        id: 't5',
        name: 'report',
        args: {
          summary: '订单模块 3 接口 18 用例，修正断言预期后全部通过',
          metrics: [
            { name: '接口覆盖率', value: '100%' },
            { name: '用例通过率', value: '18/18' },
            { name: '执行时长', value: '15s' },
          ],
          artifacts: [
            { kind: 'case_set', name: 'orders-cases.json', uri: 'fixtures/orders-cases.json' },
            { kind: 'response', name: 'run-report.html', uri: 'reports/s-001.html' },
          ],
        },
      },
    ],
    usage,
  },
];

/** 离线跑一遍完整循环，返回与 fixture 同构的 { session, events } */
export async function runDemo(): Promise<{ session: Session; events: Event[] }> {
  const provider = new MockProvider(DEMO_SCRIPT);
  const agent = createAgent({
    workbench: 'api',
    systemPrompt: '你是 QDesk 接口测试工作台的测试 Agent，负责计划、执行与汇报。',
    tools: [echoTool],
    provider,
    budget: { maxSteps: 20, stepTimeoutMs: 5_000, totalTimeoutMs: 60_000, maxTokens: 100_000 },
  });

  const events: Event[] = [];
  for await (const e of agent.run(DEMO_TASK)) events.push(e);

  const first = events[0];
  const hasError = events.some((e) => e.type === 'error');
  const session: Session = {
    id: first?.sessionId ?? 's-unknown',
    workbench: 'api',
    title: DEMO_TASK,
    createdAt: first?.ts ?? new Date().toISOString(),
    status: hasError ? 'error' : 'done',
  };
  return { session, events };
}

async function main(): Promise<void> {
  const out = await runDemo();
  process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e: unknown) => {
    console.error(e);
    process.exit(1);
  });
}
