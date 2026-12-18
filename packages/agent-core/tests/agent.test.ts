import { describe, expect, it } from 'vitest';
import { MockProvider } from '@qdesk/providers';
import type { ProviderResponse } from '@qdesk/providers';
import { createAgent, echoTool } from '../src/index.js';
import type { ToolDef } from '../src/types.js';
import { baseBudget, collect, types } from './helpers.js';

const TASK = '做一次接口回归';

function makeAgent(
  script: ProviderResponse[],
  tools: ToolDef[] = [echoTool],
  budget = baseBudget,
) {
  return createAgent({
    workbench: 'api',
    systemPrompt: 'test system',
    tools,
    provider: new MockProvider(script),
    budget,
  });
}

const FULL_SCRIPT: ProviderResponse[] = [
  {
    toolCalls: [
      { id: 't1', name: 'plan', args: { steps: [{ id: 'p1', title: '第一步', status: 'running' }] } },
    ],
  },
  { toolCalls: [{ id: 'c1', name: 'echo', args: { text: 'hello' } }] },
  {
    toolCalls: [
      {
        id: 't2',
        name: 'report',
        args: { summary: '完成', metrics: [{ name: 'm', value: '1' }], artifacts: [] },
      },
    ],
  },
];

describe('事件顺序与 seq', () => {
  it('完整循环按契约顺序产出事件，seq 从 1 单调递增', async () => {
    const events = await collect(makeAgent(FULL_SCRIPT).run(TASK));

    expect(types(events)).toEqual(['message', 'plan', 'tool_call', 'tool_result', 'report']);
    expect(events.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5]);

    // 信封形状与 sessionId 一致、ts 为 ISO 8601
    const sessionIds = new Set(events.map((e) => e.sessionId));
    expect(sessionIds.size).toBe(1);
    for (const e of events) {
      expect(Object.keys(e).sort()).toEqual(['payload', 'seq', 'sessionId', 'ts', 'type']);
      expect(Number.isNaN(Date.parse(e.ts))).toBe(false);
    }
  });

  it('各事件 payload 形状符合契约', async () => {
    const events = await collect(makeAgent(FULL_SCRIPT).run(TASK));

    expect(events[0].payload).toEqual({ role: 'user', text: TASK });

    const plan = events[1].payload as { steps: Array<Record<string, unknown>> };
    expect(Object.keys(events[1].payload)).toEqual(['steps']);
    expect(Object.keys(plan.steps[0]).sort()).toEqual(['id', 'status', 'title']);
    expect(plan.steps[0].status).toBe('running');

    expect(events[2].payload).toEqual({ callId: 'c1', tool: 'echo', args: { text: 'hello' }, status: 'running' });
    expect(events[3].payload).toEqual({ callId: 'c1', tool: 'echo', status: 'ok', resultSummary: 'hello' });

    expect(Object.keys(events[4].payload).sort()).toEqual(['artifacts', 'metrics', 'summary']);
    expect(events[4].payload.summary).toBe('完成');
  });

  it('provider 无工具调用时以 assistant message 自然收束', async () => {
    const events = await collect(makeAgent([{ text: '收到，无需执行' }]).run(TASK));
    expect(types(events)).toEqual(['message', 'message']);
    expect(events[1].payload).toEqual({ role: 'assistant', text: '收到，无需执行' });
  });

  it('内置保留工具名冲突时 createAgent 直接抛错', () => {
    const bad: ToolDef = { ...echoTool, name: 'plan' };
    expect(() => makeAgent([], [bad])).toThrow(/保留名/);
  });
});

describe('abort()', () => {
  it('run 中途 abort：迭代器安静结束，不发 error 事件', async () => {
    const agent = makeAgent(FULL_SCRIPT);
    const it = agent.run(TASK)[Symbol.asyncIterator]();

    const first = await it.next();
    expect(first.done).toBe(false);
    expect(first.value?.type).toBe('message');

    agent.abort();
    const second = await it.next();
    expect(second.done).toBe(true);
  });

  it('先 abort 再 run：不产出任何事件', async () => {
    const agent = makeAgent(FULL_SCRIPT);
    agent.abort();
    expect(await collect(agent.run(TASK))).toEqual([]);
  });
});
