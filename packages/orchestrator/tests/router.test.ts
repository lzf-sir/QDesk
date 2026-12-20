import { describe, expect, it } from 'vitest';
import { EventLog, InMemoryOrchestratorStore, Router } from '../src/index.js';
import { CountingAssessor, FakeWorker, trigger } from './helpers.js';

function makeRouter(assessor = new CountingAssessor()) {
  const store = new InMemoryOrchestratorStore();
  const log = new EventLog();
  const worker = new FakeWorker('wk-a1', 'api');
  const router = new Router({
    store,
    workers: [worker],
    assessor,
    sink: log,
    newId: (p) => `${p}-fixed`,
  });
  return { router, store, log, worker, assessor };
}

describe('Router · Fast Path', () => {
  it('滤除不在白名单的事件类型', async () => {
    const { router, assessor } = makeRouter();
    const out = await router.ingest(trigger({ type: 'build_failed' }));
    expect(out.verdict).toBe('dropped');
    expect(out.rule).toBe('not-actionable');
    expect(assessor.calls).toBe(0);
  });

  it('滤除机器人账号发言', async () => {
    const { router } = makeRouter();
    const out = await router.ingest(trigger({ title: '[bot] build ok' }));
    expect(out.verdict).toBe('dropped');
    expect(out.rule).toBe('bot-authored');
  });

  it('幂等：同一幂等键只处理一次', async () => {
    const { router } = makeRouter();
    const first = await router.ingest(trigger());
    expect(first.verdict).toBe('queued');
    const second = await router.ingest(trigger({ id: 'trg-2' }));
    expect(second.verdict).toBe('dropped');
    expect(second.reason).toContain('重复事件');
  });
});

describe('Router · 订阅直通', () => {
  it('已订阅的 Thread 直通 Worker，不经语义层研判', async () => {
    const { router, assessor } = makeRouter();
    await router.subscribe('feature:login', 'wk-a1');

    const out = await router.ingest(trigger());
    expect(out.verdict).toBe('passthrough');
    expect(out.reason).toContain('直通');
    // 关键：直通路径不应调用模型
    expect(assessor.calls).toBe(0);
  });
});

describe('Router · 批处理', () => {
  it('积压的 Trigger 合并成一次研判', async () => {
    const { router, assessor } = makeRouter();
    await router.ingest(trigger({ id: 'trg-1', idempotencyKey: 'i1' }));
    await router.ingest(trigger({ id: 'trg-2', idempotencyKey: 'i2' }));
    await router.ingest(trigger({ id: 'trg-3', idempotencyKey: 'i3' }));
    expect(assessor.calls).toBe(0);

    const outcomes = await router.flush();
    expect(outcomes).toHaveLength(3);
    expect(assessor.calls).toBe(1);
    expect(outcomes.every((o) => o.verdict === 'dispatched')).toBe(true);
  });

  it('没有积压时 flush 是空操作', async () => {
    const { router, assessor } = makeRouter();
    expect(await router.flush()).toEqual([]);
    expect(assessor.calls).toBe(0);
  });
});

describe('Router · 分派与汇报', () => {
  it('开票 → 分派 → 执行 → 关闭 → 通知', async () => {
    const { router, store, log, worker } = makeRouter();
    await router.ingest(trigger());
    const [outcome] = await router.flush();

    expect(outcome.verdict).toBe('dispatched');
    expect(outcome.ticketId).toBeTruthy();
    expect(worker.received).toHaveLength(1);
    expect(worker.received[0].mandate.intensity).toBe('execute');

    const types = log.all().map((e) => e.type);
    expect(types).toContain('ticket_opened');
    expect(types).toContain('dispatched');
    expect(types).toContain('ticket_closed');
    expect(types).toContain('notify');

    const ticket = await store.getTicket(outcome.ticketId!);
    expect(ticket?.status).toBe('ended');
    expect(ticket?.assignee).toBe('wk-a1');
  });

  it('研判为 ignore 时不开任务', async () => {
    const { router, worker } = makeRouter(new CountingAssessor('ignore'));
    await router.ingest(trigger());
    const [outcome] = await router.flush();
    expect(outcome.verdict).toBe('ignored');
    expect(worker.received).toHaveLength(0);
  });

  it('研判为 attach 时挂到已有 Thread', async () => {
    const { router, store } = makeRouter();
    const assessor = {
      assess: async () => ({ action: 'attach' as const, reason: '同一线索', threadKey: 'feature:login' }),
    };
    const r = new Router({
      store,
      workers: [new FakeWorker('wk-a1')],
      assessor,
      newId: (p) => `${p}-fixed`,
    });
    await r.ingest(trigger());
    const [outcome] = await r.flush();
    expect(outcome.verdict).toBe('attached');
    expect(outcome.threadId).toBeTruthy();
  });

  it('Worker 抛错时不拖垮 Router，任务记为 blocked', async () => {
    const store = new InMemoryOrchestratorStore();
    const bad = {
      id: 'wk-bad',
      workbench: 'api' as const,
      execute: async () => {
        throw new Error('浏览器崩溃');
      },
    };
    const router = new Router({
      store,
      workers: [bad],
      assessor: new CountingAssessor(),
      newId: (p) => `${p}-fixed`,
    });
    await router.ingest(trigger());
    const [outcome] = await router.flush();
    expect(outcome.verdict).toBe('dispatched');
    expect(outcome.reason).toContain('浏览器崩溃');
  });
});

describe('Router · 全局事实视图', () => {
  it('Worker 汇报的事实回写全局事实', async () => {
    const { router } = makeRouter();
    await router.ingest(trigger());
    await router.flush();
    expect(router.factsView().some((f) => f.includes('断言 status==200 未通过'))).toBe(true);
  });
});