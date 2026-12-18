import { describe, expect, it, vi } from 'vitest';
import { MockProvider } from '@qdesk/providers';
import type { ProviderResponse } from '@qdesk/providers';
import { createAgent } from '../src/index.js';
import type { ToolDef } from '../src/types.js';
import { baseBudget, collect, types } from './helpers.js';

const TASK = '工具错误路径';

function runWith(script: ProviderResponse[], tools: ToolDef[]) {
  const agent = createAgent({
    workbench: 'api',
    systemPrompt: 'test',
    tools,
    provider: new MockProvider(script),
    budget: baseBudget,
  });
  return collect(agent.run(TASK));
}

describe('工具错误路径', () => {
  it('handler 持续抛错：有界重试 1 次（共 2 次调用）后转 error 事件，循环不崩', async () => {
    const handler = vi.fn(async () => {
      throw new Error('boom');
    });
    const flaky: ToolDef = { name: 'flaky', description: '', parameters: { type: 'object' }, risk: 'low', handler };

    const script: ProviderResponse[] = [
      { toolCalls: [{ id: 'c1', name: 'flaky', args: {} }] },
      // 第二轮脚本不应被消费：失败后 run 已收束
      { toolCalls: [{ id: 't9', name: 'report', args: { summary: '不该出现' } }] },
    ];

    const events = await runWith(script, [flaky]);

    expect(handler).toHaveBeenCalledTimes(2); // 重试 1 次 = 初始 1 + 重试 1
    expect(types(events)).toEqual(['message', 'tool_call', 'tool_result', 'error']);

    expect(events[2].payload).toMatchObject({ callId: 'c1', tool: 'flaky', status: 'error' });
    expect(String(events[2].payload.resultSummary)).toContain('boom');

    const err = events[3].payload;
    expect(err.code).toBe('TOOL_FAILED');
    expect(err.retryable).toBe(false);
  });

  it('handler 首次失败、重试成功：tool_result 为 ok，无 error 事件', async () => {
    const handler = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error('temp'))
      .mockResolvedValue('ok2');
    const flaky: ToolDef = { name: 'flaky', description: '', parameters: { type: 'object' }, risk: 'low', handler };

    const script: ProviderResponse[] = [
      { toolCalls: [{ id: 'c1', name: 'flaky', args: {} }] },
      { toolCalls: [{ id: 't2', name: 'report', args: { summary: 'done', metrics: [], artifacts: [] } }] },
    ];

    const events = await runWith(script, [flaky]);

    expect(handler).toHaveBeenCalledTimes(2);
    expect(types(events)).toEqual(['message', 'tool_call', 'tool_result', 'report']);
    expect(events[2].payload).toMatchObject({ status: 'ok', resultSummary: 'ok2' });
  });

  it('未知工具：tool_call → tool_result(error) → error(TOOL_NOT_FOUND) 后结束', async () => {
    const script: ProviderResponse[] = [
      { toolCalls: [{ id: 'c1', name: 'ghost', args: {} }] },
      { toolCalls: [{ id: 't2', name: 'report', args: { summary: '不该出现' } }] },
    ];

    const events = await runWith(script, []);

    expect(types(events)).toEqual(['message', 'tool_call', 'tool_result', 'error']);
    expect(events[1].payload).toMatchObject({ tool: 'ghost', status: 'running' });
    expect(events[2].payload).toMatchObject({ status: 'error' });
    expect(events[3].payload.code).toBe('TOOL_NOT_FOUND');
  });

  it('provider 调用失败：转 error(PROVIDER_ERROR) 事件，不崩循环', async () => {
    const agent = createAgent({
      workbench: 'api',
      systemPrompt: 'test',
      tools: [],
      provider: new MockProvider(() => Promise.reject(new Error('连接被拒绝'))),
      budget: baseBudget,
    });

    const events = await collect(agent.run(TASK));
    expect(types(events)).toEqual(['message', 'error']);
    expect(events[1].payload.code).toBe('PROVIDER_ERROR');
    expect(String(events[1].payload.message)).toContain('连接被拒绝');
  });

  it('脚本耗尽（MockProvider 抛错）：转 error(PROVIDER_ERROR) 事件', async () => {
    const script: ProviderResponse[] = [{ toolCalls: [{ id: 'c1', name: 'echo', args: { text: 'a' } }] }];
    const events = await runWith(script, [
      { name: 'echo', description: '', parameters: { type: 'object' }, risk: 'low', handler: async () => 'a' },
    ]);
    // 第二轮脚本耗尽
    expect(types(events)).toEqual(['message', 'tool_call', 'tool_result', 'error']);
    expect(events[3].payload.code).toBe('PROVIDER_ERROR');
  });
});
