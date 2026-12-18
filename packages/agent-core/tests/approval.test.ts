import { describe, expect, it } from 'vitest';
import { MockProvider } from '@qdesk/providers';
import type { ProviderResponse } from '@qdesk/providers';
import { createAgent, echoTool } from '../src/index.js';
import type { ToolDef } from '../src/types.js';
import { baseBudget, collect, types } from './helpers.js';

const TASK = '审批路径';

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

const deployTool: ToolDef = {
  name: 'deploy',
  description: '高风险：部署到生产',
  parameters: { type: 'object', properties: { env: { type: 'string' } }, required: ['env'] },
  risk: 'high',
  handler: async (args) => `deployed to ${(args as { env: string }).env}`,
};

describe('approval_request（risk: high）', () => {
  it('高风险工具先发 approval_request（pending → approved），再执行工具', async () => {
    const script: ProviderResponse[] = [
      { toolCalls: [{ id: 'c1', name: 'deploy', args: { env: 'prod' } }] },
      { toolCalls: [{ id: 't2', name: 'report', args: { summary: 'done', metrics: [], artifacts: [] } }] },
    ];

    const events = await runWith(script, [deployTool]);

    expect(types(events)).toEqual([
      'message',
      'approval_request',
      'approval_request',
      'tool_call',
      'tool_result',
      'report',
    ]);

    const pending = events[1].payload;
    const approved = events[2].payload;

    // payload 键集合严格符合契约
    expect(Object.keys(pending).sort()).toEqual(['action', 'approvalId', 'risk', 'status']);
    expect(pending.risk).toBe('high');
    expect(pending.status).toBe('pending');
    expect(approved.status).toBe('approved');
    expect(approved.risk).toBe('high');
    expect(approved.approvalId).toBe(pending.approvalId);
    expect(pending.action).toBe('deploy');

    // 审批通过后工具确实执行
    expect(events[4].payload).toMatchObject({ tool: 'deploy', status: 'ok', resultSummary: 'deployed to prod' });
  });

  it('低风险工具不产生 approval_request', async () => {
    const script: ProviderResponse[] = [
      { toolCalls: [{ id: 'c1', name: 'echo', args: { text: 'hi' } }] },
      { toolCalls: [{ id: 't2', name: 'report', args: { summary: 'done', metrics: [], artifacts: [] } }] },
    ];

    const events = await runWith(script, [echoTool]);
    expect(events.some((e) => e.type === 'approval_request')).toBe(false);
    expect(types(events)).toEqual(['message', 'tool_call', 'tool_result', 'report']);
  });
});
