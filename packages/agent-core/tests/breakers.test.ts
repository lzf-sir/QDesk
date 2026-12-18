import { describe, expect, it } from 'vitest';
import { MockProvider } from '@qdesk/providers';
import type { ProviderResponse } from '@qdesk/providers';
import { createAgent, echoTool } from '../src/index.js';
import { baseBudget, collect, types } from './helpers.js';

const TASK = '熔断测试';

function runWith(script: ProviderResponse[] | ((req: never) => ProviderResponse), budget = baseBudget) {
  const agent = createAgent({
    workbench: 'api',
    systemPrompt: 'test',
    tools: [echoTool],
    provider: new MockProvider(script as ProviderResponse[]),
    budget,
  });
  return collect(agent.run(TASK));
}

function expectErrorEvent(events: Array<{ type: string; payload: Record<string, unknown> }>, code: string) {
  const last = events[events.length - 1];
  expect(last.type).toBe('error');
  expect(Object.keys(last.payload).sort()).toEqual(['code', 'message', 'retryable']);
  expect(last.payload.code).toBe(code);
  expect(last.payload.retryable).toBe(false);
}

describe('三层熔断', () => {
  it('maxSteps：超过步数上限发 error(MAX_STEPS) 后结束', async () => {
    const script: ProviderResponse[] = [
      { toolCalls: [{ id: 'c1', name: 'echo', args: { text: 'a' } }] },
      { toolCalls: [{ id: 'c2', name: 'echo', args: { text: 'b' } }] },
      { toolCalls: [{ id: 'c3', name: 'echo', args: { text: 'c' } }] },
    ];
    const events = await runWith(script, { ...baseBudget, maxSteps: 1 });

    expect(types(events)).toEqual(['message', 'tool_call', 'tool_result', 'error']);
    expectErrorEvent(events, 'MAX_STEPS');
  });

  it('stepTimeoutMs：provider 挂起超单步预算发 error(STEP_TIMEOUT) 后结束', async () => {
    const events = await runWith(() => new Promise<ProviderResponse>(() => {}), {
      ...baseBudget,
      stepTimeoutMs: 40,
      totalTimeoutMs: 5000,
    });

    expect(types(events)).toEqual(['message', 'error']);
    expectErrorEvent(events, 'STEP_TIMEOUT');
  });

  it('totalTimeoutMs：超过总时长预算发 error(TOTAL_TIMEOUT) 后结束', async () => {
    const events = await runWith(
      () =>
        new Promise<ProviderResponse>((resolve) =>
          setTimeout(() => resolve({ toolCalls: [{ name: 'echo', args: { text: 'late' } }] }), 120),
        ),
      { ...baseBudget, stepTimeoutMs: 5000, totalTimeoutMs: 40 },
    );

    expect(types(events)).toEqual(['message', 'error']);
    expectErrorEvent(events, 'TOTAL_TIMEOUT');
  });

  it('maxTokens：token 估算超上限发 error(MAX_TOKENS) 且不执行工具', async () => {
    const script: ProviderResponse[] = [
      {
        toolCalls: [{ id: 'c1', name: 'echo', args: { text: 'x' } }],
        usage: { promptTokens: 500, completionTokens: 500 },
      },
    ];
    const events = await runWith(script, { ...baseBudget, maxTokens: 100 });

    expect(types(events)).toEqual(['message', 'error']);
    expectErrorEvent(events, 'MAX_TOKENS');
  });

  it('无 usage 时按响应 JSON 长度 /4 估算 token', async () => {
    // 响应无 usage：估算 ≈ JSON 长度/4；用极小上限触发 MAX_TOKENS
    const big = 'x'.repeat(400); // JSON > 400 字符 → 估算 > 100
    const script: ProviderResponse[] = [
      { toolCalls: [{ id: 'c1', name: 'echo', args: { text: big } }] },
    ];
    const events = await runWith(script, { ...baseBudget, maxTokens: 50 });
    expectErrorEvent(events, 'MAX_TOKENS');
  });
});
