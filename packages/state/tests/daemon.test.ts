import { describe, expect, it } from 'vitest';
import { RunnerDaemon } from '../src/daemon.js';
import type { RunnerTask } from '../src/runner.js';

const TASK: RunnerTask = {
  id: 't1',
  kind: 'playwright',
  spec: { suite: 'login.spec.ts' },
  env: { LOGIN_TOKEN: '{{env.LOGIN_TOKEN}}' },
  timeoutMs: 5000,
  state: 'leased',
  runnerId: 'r-1',
  createdAt: '2026-12-20T10:00:00.000Z',
  updatedAt: '2026-12-20T10:00:00.000Z',
};

/** 记录请求的假 fetch */
function fakeFetch(handlers: {
  onHeartbeat?: () => void;
  onClaim?: () => RunnerTask | undefined;
  onReport?: (body: unknown) => void;
}): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/runner/heartbeat')) {
      handlers.onHeartbeat?.();
      return new Response('{}', { status: 200 });
    }
    if (url.includes('/runner/tasks/next')) {
      const task = handlers.onClaim?.();
      if (!task) return new Response(null, { status: 204 });
      return new Response(JSON.stringify({ task }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.includes('/result')) {
      handlers.onReport?.(JSON.parse(String(init?.body ?? '{}')));
      return new Response('{}', { status: 200 });
    }
    return new Response('{}', { status: 404 });
  }) as unknown as typeof fetch;
}

describe('RunnerDaemon · 协议', () => {
  it('心跳 → 领任务 → 执行 → 回报', async () => {
    let reported: unknown;
    const daemon = new RunnerDaemon({
      apiBase: 'http://api',
      runnerId: 'r-1',
      capabilities: ['playwright'],
      fetchImpl: fakeFetch({
        onClaim: () => TASK,
        onReport: (body) => {
          reported = body;
        },
      }),
      execute: async () => ({ status: 'ok', summary: '12 条用例全部通过' }),
    });

    await daemon.tick();
    expect(reported).toMatchObject({ status: 'ok', summary: '12 条用例全部通过' });
  });

  it('执行失败 → 如实上报 error，不冒充通过', async () => {
    let reported: { status?: string; summary?: string } | undefined;
    const daemon = new RunnerDaemon({
      apiBase: 'http://api',
      runnerId: 'r-1',
      capabilities: ['playwright'],
      fetchImpl: fakeFetch({
        onClaim: () => TASK,
        onReport: (body) => {
          reported = body as { status?: string; summary?: string };
        },
      }),
      execute: async () => {
        throw new Error('浏览器崩溃');
      },
    });

    await daemon.tick();
    expect(reported?.status).toBe('error');
    expect(reported?.summary).toContain('浏览器崩溃');
  });

  it('执行超时 → 报超时', async () => {
    let reported: { status?: string; summary?: string } | undefined;
    const daemon = new RunnerDaemon({
      apiBase: 'http://api',
      runnerId: 'r-1',
      capabilities: ['playwright'],
      fetchImpl: fakeFetch({
        onClaim: () => ({ ...TASK, timeoutMs: 50 }),
        onReport: (body) => {
          reported = body as { status?: string; summary?: string };
        },
      }),
      execute: () => new Promise(() => {}),
    });

    await daemon.tick();
    expect(reported?.status).toBe('error');
    expect(reported?.summary).toContain('超时');
  });

  it('没有任务 → 不执行也不回报', async () => {
    let executed = false;
    let reported = false;
    const daemon = new RunnerDaemon({
      apiBase: 'http://api',
      runnerId: 'r-1',
      capabilities: ['playwright'],
      fetchImpl: fakeFetch({
        onClaim: () => undefined,
        onReport: () => {
          reported = true;
        },
      }),
      execute: async () => {
        executed = true;
        return { status: 'ok', summary: 'x' };
      },
    });

    await daemon.tick();
    expect(executed).toBe(false);
    expect(reported).toBe(false);
  });

  it('心跳先于领任务（顺序保证）', async () => {
    const order: string[] = [];
    const daemon = new RunnerDaemon({
      apiBase: 'http://api',
      runnerId: 'r-1',
      capabilities: ['playwright'],
      fetchImpl: fakeFetch({
        onHeartbeat: () => order.push('heartbeat'),
        onClaim: () => {
          order.push('claim');
          return TASK;
        },
        onReport: () => order.push('report'),
      }),
      execute: async () => ({ status: 'ok', summary: 'x' }),
    });

    await daemon.tick();
    expect(order).toEqual(['heartbeat', 'claim', 'report']);
  });
});