import { describe, expect, it } from 'vitest';
import { MockProvider } from '@qdesk/providers';
import type { ProviderResponse } from '@qdesk/providers';
import { createAgent } from '../src/index.js';
import type { Event, ToolDef } from '../src/types.js';
import { baseBudget, collect, types } from './helpers.js';

/** 一个后台长任务工具：start 立即返回 handle，done 稍后兑现 */
function makeBackgroundTool(settleMs = 0): ToolDef {
  return {
    name: 'run_suite',
    description: '后台跑一轮回归',
    parameters: { type: 'object', properties: {}, required: [] },
    risk: 'low',
    handler: async () => 'foreground fallback',
    background: {
      start: async () => {
        let resolveDone: (v: string) => void = () => {};
        const done = new Promise<string>((r) => {
          resolveDone = r;
        });
        setTimeout(() => resolveDone('全部通过（3/3）'), settleMs);
        return { handle: 'h-1', done };
      },
      stop: async () => 'stopped',
    },
  };
}

const REPORT: ProviderResponse = {
  toolCalls: [{ id: 'r1', name: 'report', args: { summary: '回归完成', metrics: [], artifacts: [] } }],
};

describe('全双工 · 后台长任务', () => {
  it('长任务不阻塞对话，结果异步回流为 task_result', async () => {
    let n = 0;
    const provider = new MockProvider(async () => {
      n += 1;
      return n === 1
        ? { toolCalls: [{ id: 'b1', name: 'run_suite', args: {} }] }
        : REPORT;
    });
    const agent = createAgent({
      workbench: 'ui-automation',
      systemPrompt: 'test',
      tools: [makeBackgroundTool()],
      provider,
      budget: { ...baseBudget, totalTimeoutMs: 5000 },
    });

    const events = await collect(agent.run('跑一轮 UI 回归'));
    expect(types(events)).toEqual(['message', 'tool_call', 'task_started', 'task_result', 'report']);

    const started = events[2].payload as { handle: string };
    expect(started.handle).toBe('h-1');
    const result = events[3].payload as { status: string; resultSummary: string };
    expect(result.status).toBe('ok');
    expect(result.resultSummary).toContain('全部通过');
  });

  it('后台任务未完成时模型可以继续决策（不阻塞）', async () => {
    let n = 0;
    const provider = new MockProvider(async () => {
      n += 1;
      return n === 1
        ? { toolCalls: [{ id: 'b1', name: 'run_suite', args: {} }] }
        : REPORT;
    });
    const agent = createAgent({
      workbench: 'ui-automation',
      systemPrompt: 'test',
      tools: [makeBackgroundTool(50)],
      provider,
      budget: { ...baseBudget, totalTimeoutMs: 5000 },
    });
    const events = await collect(agent.run('跑回归'));
    expect(n).toBeGreaterThan(1);
    expect(types(events)).toContain('task_result');
  });

  it('运行中可用 send() 注入新指令（前台不阻塞）', async () => {
    let n = 0;
    const provider = new MockProvider(async () => {
      n += 1;
      return n === 1
        ? { toolCalls: [{ id: 'b1', name: 'run_suite', args: {} }] }
        : { text: '收到' };
    });
    const agent = createAgent({
      workbench: 'api',
      systemPrompt: 'test',
      tools: [makeBackgroundTool(30)],
      provider,
      budget: { ...baseBudget, totalTimeoutMs: 5000 },
    });

    const it = agent.run('先跑一轮')[Symbol.asyncIterator]();
    const events: Event[] = [];
    let injected = false;
    for (;;) {
      const next = await it.next();
      if (next.done) break;
      events.push(next.value);
      if (next.value.type === 'task_started' && !injected) {
        injected = true;
        expect(agent.isRunning()).toBe(true);
        expect(agent.send('只跑 Chromium')).toBe(true);
      }
    }

    const userMessages = events.filter((e) => e.type === 'message' && e.payload.role === 'user');
    expect(userMessages).toHaveLength(2);
    expect((userMessages[1].payload as { text: string }).text).toBe('只跑 Chromium');
    expect(agent.isRunning()).toBe(false);
  });

  it('stopTask() 终止后台任务并发 task_stopped 事件', async () => {
    let n = 0;
    const provider = new MockProvider(async () => {
      n += 1;
      return n === 1
        ? { toolCalls: [{ id: 'b1', name: 'run_suite', args: {} }] }
        : { text: '已终止' };
    });
    const agent = createAgent({
      workbench: 'api',
      systemPrompt: 'test',
      tools: [makeBackgroundTool(10_000)],
      provider,
      budget: { ...baseBudget, totalTimeoutMs: 5000 },
    });

    const it = agent.run('跑一个很长的任务')[Symbol.asyncIterator]();
    const events: Event[] = [];
    for (;;) {
      const next = await it.next();
      if (next.done) break;
      events.push(next.value);
      if (next.value.type === 'task_started') {
        await agent.stopTask('h-1');
      }
    }
    expect(types(events)).toContain('task_stopped');
  });

  it('未运行时 send() 返回 false', () => {
    const agent = createAgent({
      workbench: 'api',
      systemPrompt: 'test',
      tools: [],
      provider: new MockProvider([{ text: 'ok' }]),
      budget: baseBudget,
    });
    expect(agent.send('你好')).toBe(false);
  });
});