/**
 * 接口测试台 Worker：闭环单票、状态隔离、授权红线。
 *
 * 这些是 M2.5 的地基——事件驱动接上来之后，Worker 就不再是「会话里的工具」
 * 而是「编排层的执行体」，行为必须一样，且不因谁来调用而变。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Mandate, Ticket, Trigger } from 'orchestrator';
import { createApiStateRegistry, createApiWorker } from '../src/index.js';

const spec = readFileSync(
  fileURLToPath(new URL('../../test-core/fixtures/orders.openapi.json', import.meta.url)),
  'utf8',
);

/** 假被测服务：记录收到的请求 */
function fakeServer(): { impl: typeof fetch; requests: string[] } {
  const requests: string[] = [];
  const impl = (async (input: RequestInfo | URL) => {
    const url = String(input);
    requests.push(url);
    const json = (status: number, body: unknown): Response =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      });
    if (url.includes('/api/login')) return json(200, { token: 't-1', expiresIn: 3600 });
    if (url.includes('/api/orders/o-1')) return json(200, { id: 'o-1', amount: 12.5 });
    if (url.includes('/api/orders') && url.includes('POST')) return json(201, { id: 'o-1' });
    return json(404, { error: 'not found' });
  }) as unknown as typeof fetch;
  return { impl, requests };
}

function ticket(over: Partial<Ticket> = {}): Ticket {
  return {
    id: 'tkt-1',
    threadId: 'thr-1',
    title: '登录接口回归',
    kind: 'execute',
    status: 'open',
    mandateId: 'mdt-1',
    createdAt: '2026-12-20T10:00:00.000Z',
    updatedAt: '2026-12-20T10:00:00.000Z',
    ...over,
  };
}

function trigger(body: unknown, over: Partial<Trigger> = {}): Trigger {
  return {
    id: 'trg-1',
    source: 'ci',
    type: 'test_failed',
    idempotencyKey: 'ci:run-1',
    threadKey: 'feature:login',
    title: 'CI 失败：登录接口断言失败',
    body: typeof body === 'string' ? body : JSON.stringify(body),
    at: '2026-12-20T10:00:00.000Z',
    ...over,
  };
}

const mandate = (intensity: Mandate['intensity'] = 'execute'): Mandate => ({
  id: 'mdt-1',
  scope: ['workbench:api'],
  intensity,
  policyVersion: 'v1',
});

describe('闭环单票', () => {
  it('一张 execute 票跑完 设计 → 执行 → 归因', async () => {
    const { impl } = fakeServer();
    const registry = createApiStateRegistry();
    const worker = createApiWorker({ stateFor: (id) => registry.get(id), fetchImpl: impl });

    const report = await worker.execute(
      ticket(),
      trigger({ specText: spec, baseUrl: 'http://api', env: 'dev' }),
      mandate(),
    );

    // 不是「未执行」：真的跑了
    expect(report.outcome).not.toBe('blocked');
    const sources = (report.facts ?? []).map((f) => f.source);
    expect(sources).toContain('run_cases');
    expect(sources).toContain('attribute');
    expect(report.artifacts?.some((a) => a.kind === 'report')).toBe(true);

    // 工作台现场：接口、用例、报告都在
    const state = registry.get('thr-1');
    expect(state.endpoints.length).toBeGreaterThan(0);
    expect(state.cases.length).toBeGreaterThan(0);
    expect(state.report).toBeDefined();
  });

  it('没有接口定义时如实说未执行，不编造结果', async () => {
    const { impl, requests } = fakeServer();
    const registry = createApiStateRegistry();
    const worker = createApiWorker({ stateFor: (id) => registry.get(id), fetchImpl: impl });

    const report = await worker.execute(
      ticket(),
      trigger({ baseUrl: 'http://api', env: 'dev' }),
      mandate(),
    );
    expect(report.outcome).toBe('blocked');
    expect(report.summary).toContain('未执行');
    expect(report.needsHuman).toBe(true);
    expect(requests).toHaveLength(0);
  });

  it('design 票：导入定义并生成用例', async () => {
    const { impl } = fakeServer();
    const registry = createApiStateRegistry();
    const worker = createApiWorker({ stateFor: (id) => registry.get(id), fetchImpl: impl });

    const report = await worker.execute(
      ticket({ kind: 'design' }),
      trigger({ specText: spec }),
      mandate(),
    );
    expect(report.outcome).toBe('passed');
    expect(registry.get('thr-1').cases.length).toBeGreaterThan(0);
  });
});

describe('状态隔离', () => {
  it('两条线索的用例集互不串味', async () => {
    const { impl } = fakeServer();
    const registry = createApiStateRegistry();
    const worker = createApiWorker({ stateFor: (id) => registry.get(id), fetchImpl: impl });

    await worker.execute(
      ticket({ threadId: 'thr-a' }),
      trigger({ specText: spec, baseUrl: 'http://api' }, { id: 'trg-a' }),
      mandate(),
    );
    // 第二条线索没有定义 → 应当独立地「未执行」，而不是复用 A 的用例
    const reportB = await worker.execute(
      ticket({ threadId: 'thr-b' }),
      trigger({ baseUrl: 'http://api' }, { id: 'trg-b' }),
      mandate(),
    );

    expect(registry.get('thr-a').cases.length).toBeGreaterThan(0);
    expect(registry.get('thr-b').cases).toHaveLength(0);
    expect(reportB.outcome).toBe('blocked');
  });
});

describe('授权红线', () => {
  it('external 强度 + 无确认通道 → 拒绝执行，一次请求都不发', async () => {
    const { impl, requests } = fakeServer();
    const registry = createApiStateRegistry();
    const worker = createApiWorker({ stateFor: (id) => registry.get(id), fetchImpl: impl });

    const report = await worker.execute(
      ticket(),
      trigger({ specText: spec, baseUrl: 'http://api', env: 'prod' }),
      mandate('external'),
    );
    expect(report.outcome).toBe('blocked');
    expect(report.summary).toContain('已拒绝执行');
    expect(requests).toHaveLength(0);
  });

  it('external 强度 + 目标不是生产 → 拒绝执行（票据与环境不一致）', async () => {
    const { impl, requests } = fakeServer();
    const registry = createApiStateRegistry();
    const worker = createApiWorker({ stateFor: (id) => registry.get(id), fetchImpl: impl });

    const report = await worker.execute(
      ticket(),
      trigger({ specText: spec, baseUrl: 'http://api', env: 'dev' }),
      mandate('external'),
    );
    expect(report.outcome).toBe('blocked');
    expect(requests).toHaveLength(0);
  });

  it('external 强度 + 生产 + 人工批准 → 才真的发请求', async () => {
    const { impl, requests } = fakeServer();
    const registry = createApiStateRegistry();
    const asked: string[] = [];
    const worker = createApiWorker({
      stateFor: (id) => registry.get(id),
      fetchImpl: impl,
      approval: {
        request: async (req) => {
          asked.push(req.action);
          return 'approved';
        },
      },
    });

    const report = await worker.execute(
      ticket(),
      trigger({ specText: spec, baseUrl: 'http://api', env: 'prod' }),
      mandate('external'),
    );
    expect(asked).toHaveLength(1);
    expect(requests.length).toBeGreaterThan(0);
    expect(report.outcome).not.toBe('blocked');
  });

  it('生产环境但人工拒绝 → 不发请求，如实报被拒', async () => {
    const { impl, requests } = fakeServer();
    const registry = createApiStateRegistry();
    const worker = createApiWorker({
      stateFor: (id) => registry.get(id),
      fetchImpl: impl,
      approval: { request: async () => 'rejected' },
    });

    const report = await worker.execute(
      ticket(),
      trigger({ specText: spec, baseUrl: 'http://api', env: 'prod' }),
      mandate('external'),
    );
    expect(report.outcome).toBe('blocked');
    expect(requests).toHaveLength(0);
  });
});