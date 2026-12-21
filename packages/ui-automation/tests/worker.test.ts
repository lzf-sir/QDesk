/**
 * UI Worker：服务端这一半的行为。
 *
 * 重点验三条红线：
 *   ① 生产环境无人工确认 → **一个任务都不下发**；
 *   ② 端侧离线 → 任务照入队（挂起而非失败），但**不谎称执行过**；
 *   ③ 模拟驱动的结果 → 结论只能是 inconclusive，不能是 passed。
 */
import { describe, expect, it } from 'vitest';
import type { Mandate, Ticket, Trigger } from 'orchestrator';
import { createUiWorker } from '../src/index.js';
import type { UiRunnerGateway, UiRunnerResult, UiRunnerTaskKind } from '../src/index.js';

class FakeGateway implements UiRunnerGateway {
  online = true;
  enqueued: {
    id: string;
    kind: UiRunnerTaskKind;
    spec: Record<string, unknown>;
    ticketId?: string;
    threadId?: string;
  }[] = [];
  result: UiRunnerResult | undefined;

  hasOnlineRunner(kind: UiRunnerTaskKind): boolean {
    return this.online;
  }
  enqueue(task: {
    id: string;
    kind: UiRunnerTaskKind;
    spec: Record<string, unknown>;
    env?: Record<string, string>;
    timeoutMs?: number;
    ticketId?: string;
    threadId?: string;
  }): { id: string } {
    this.enqueued.push(task);
    return { id: task.id };
  }
  async waitForResult(): Promise<UiRunnerResult | undefined> {
    return this.result;
  }
}

const trigger: Trigger = {
  id: 'trg-1',
  source: 'ci',
  type: 'test_failed',
  idempotencyKey: 'idem-1',
  threadKey: 'feature:login',
  title: 'UI 失败',
  body: JSON.stringify({
    baseUrl: 'http://app.test',
    env: 'dev',
    target: 'ui',
    cases: [
      {
        id: 'login-ok',
        title: '登录成功',
        steps: [
          { kind: 'goto', url: '/login' },
          { kind: 'expectText', text: '欢迎回来' },
        ],
      },
    ],
  }),
  at: '2026-12-20T10:00:00.000Z',
};

const ticket: Ticket = {
  id: 'tkt-1',
  threadId: 'thr-1',
  title: 'UI 失败',
  kind: 'execute',
  status: 'open',
  mandateId: 'mdt-1',
  createdAt: '2026-12-20T10:00:00.000Z',
  updatedAt: '2026-12-20T10:00:00.000Z',
};

const mandate = (intensity: Mandate['intensity'] = 'execute'): Mandate => ({
  id: 'mdt-1',
  scope: [],
  intensity,
  policyVersion: 'v1',
});

function makeWorker(gateway: FakeGateway, deps: Record<string, unknown> = {}) {
  return createUiWorker({
    runner: gateway,
    newId: (prefix) => `${prefix}-fixed`,
    waitTimeoutMs: 50,
    ...deps,
  });
}

describe('UI Worker · 基本闭环', () => {
  it('真实浏览器驱动 → 下发任务并给出结论与证据引用', async () => {
    const gateway = new FakeGateway();
    gateway.result = {
      status: 'ok',
      outcome: 'passed',
      summary: '1 条 UI 用例全部通过',
      meta: { driver: 'playwright', real: true },
      artifacts: [
        { kind: 'screenshot', name: 'login-ok-failure.png', uri: 'file:///e/a.png', bytes: 12 },
      ],
    };
    const report = await makeWorker(gateway).execute(ticket, trigger, mandate());
    expect(gateway.enqueued).toHaveLength(1);
    expect(gateway.enqueued[0].kind).toBe('playwright');
    expect(gateway.enqueued[0].ticketId).toBe('tkt-1');
    expect(report.outcome).toBe('passed');
    expect(report.artifacts?.[0].uri).toBe('file:///e/a.png');
    expect(report.facts?.some((f) => f.source.startsWith('runner-task:'))).toBe(true);
  });

  it('模拟驱动 → 结论降级成 inconclusive（不能算通过）', async () => {
    const gateway = new FakeGateway();
    gateway.result = {
      status: 'ok',
      outcome: 'passed',
      summary: '1 条 UI 用例全部通过',
      meta: { driver: 'mock', real: false },
    };
    const report = await makeWorker(gateway).execute(ticket, trigger, mandate());
    expect(report.outcome).toBe('inconclusive');
    expect(report.summary).toContain('模拟执行');
  });

  it('端侧没回报 → blocked（没等到 ≠ 通过）', async () => {
    const gateway = new FakeGateway();
    gateway.result = undefined;
    const report = await makeWorker(gateway).execute(ticket, trigger, mandate());
    expect(report.outcome).toBe('blocked');
    expect(report.summary).toContain('未在时限内回报');
  });
});

describe('UI Worker · 红线', () => {
  it('生产环境无人工确认 → 一个任务都不下发', async () => {
    const gateway = new FakeGateway();
    const approvals: string[] = [];
    const worker = makeWorker(gateway, {
      approval: {
        request: async () => 'rejected' as const,
        register: (i: { action: string }) => {
          approvals.push(i.action);
          return { id: 'ap-1' };
        },
        approvedFor: () => false,
      },
    });
    const prodTrigger: Trigger = {
      ...trigger,
      body: JSON.stringify({
        baseUrl: 'http://prod.test',
        env: 'prod',
        cases: [{ id: 'c', title: 'c', steps: [{ kind: 'goto', url: '/' }] }],
      }),
    };
    const report = await worker.execute(ticket, prodTrigger, mandate('external'));
    expect(gateway.enqueued).toHaveLength(0);
    expect(report.outcome).toBe('blocked');
    expect(report.needsHuman).toBe(true);
    expect(approvals).toHaveLength(1);
  });

  it('生产环境已获批准 → 照常下发', async () => {
    const gateway = new FakeGateway();
    gateway.result = { status: 'ok', outcome: 'passed', summary: 'ok', meta: { driver: 'playwright' } };
    const worker = makeWorker(gateway, {
      approval: {
        request: async () => 'rejected' as const,
        approvedFor: () => true,
      },
    });
    const prodTrigger: Trigger = {
      ...trigger,
      body: JSON.stringify({
        baseUrl: 'http://prod.test',
        env: 'prod',
        cases: [{ id: 'c', title: 'c', steps: [{ kind: 'goto', url: '/' }] }],
      }),
    };
    const report = await worker.execute(ticket, prodTrigger, mandate('external'));
    expect(gateway.enqueued).toHaveLength(1);
    expect(report.outcome).toBe('passed');
  });

  it('mandate 强度为 external → 同样要人工确认（与 env 无关）', async () => {
    const gateway = new FakeGateway();
    const worker = makeWorker(gateway, {
      approval: {
        request: async () => 'rejected' as const,
        approvedFor: () => false,
      },
    });
    const report = await worker.execute(ticket, trigger, mandate('external'));
    expect(gateway.enqueued).toHaveLength(0);
    expect(report.outcome).toBe('blocked');
  });

  it('端侧离线 → 任务照入队（等上线续做），但不谎称执行过', async () => {
    const gateway = new FakeGateway();
    gateway.online = false;
    const report = await makeWorker(gateway).execute(ticket, trigger, mandate());
    expect(gateway.enqueued).toHaveLength(1);
    expect(report.outcome).toBe('blocked');
    expect(report.summary).toContain('端侧执行器不在线');
    expect(report.needsHuman).toBe(false);
  });
});

describe('UI Worker · 输入校验', () => {
  it('没有用例 → blocked 且要人补信息', async () => {
    const gateway = new FakeGateway();
    const empty: Trigger = { ...trigger, body: JSON.stringify({ baseUrl: 'http://x' }) };
    const report = await makeWorker(gateway).execute(ticket, empty, mandate());
    expect(report.outcome).toBe('blocked');
    expect(report.needsHuman).toBe(true);
    expect(gateway.enqueued).toHaveLength(0);
  });

  it('用例不合法 → blocked，且不下发', async () => {
    const gateway = new FakeGateway();
    const bad: Trigger = {
      ...trigger,
      body: JSON.stringify({ cases: [{ id: 'c', title: 'c', steps: [{ kind: 'click' }] }] }),
    };
    const report = await makeWorker(gateway).execute(ticket, bad, mandate());
    expect(report.outcome).toBe('blocked');
    expect(gateway.enqueued).toHaveLength(0);
  });

  it('批准已被用掉 → 停住，不再下发任务（M5：批一次只放行一次）', async () => {
    const gateway = new FakeGateway();
    gateway.result = { status: 'ok', outcome: 'passed', summary: 'ok', meta: { driver: 'playwright' } };
    let consumeCalls = 0;
    const worker = makeWorker(gateway, {
      approval: {
        request: async () => 'rejected' as const,
        approvedFor: () => true,
        consume: () => {
          consumeCalls += 1;
          return false; // 批准已经被上一次执行用掉了
        },
      },
    });
    const prodTrigger: Trigger = {
      ...trigger,
      body: JSON.stringify({
        baseUrl: 'http://prod.test',
        env: 'prod',
        cases: [{ id: 'c', title: 'c', steps: [{ kind: 'goto', url: '/' }] }],
      }),
    };
    const report = await worker.execute(ticket, prodTrigger, mandate('external'));
    expect(consumeCalls).toBe(1);
    expect(gateway.enqueued).toHaveLength(0);
    expect(report.outcome).toBe('blocked');
    expect(report.needsHuman).toBe(true);
  });
});