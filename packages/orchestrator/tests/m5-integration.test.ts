/**
 * M5：把「假的闭环」变成「真的闭环」。
 *
 * 这一组测试盯的是三件此前**没人验证过**的事：
 *   ① 订阅直通到底有没有真的执行 Worker（旧的实现只数个数）
 *   ② Watchdog 到底有没有被调用（旧的实现是个孤岛）
 *   ③ 挂起的票会不会被迟到的结论覆盖掉
 */
import { describe, expect, it } from 'vitest';
import {
  EventLog,
  InMemoryOrchestratorStore,
  Router,
  type Mandate,
  type Ticket,
  type Trigger,
  type WorkerReport,
  type WorkerRuntime,
} from '../src/index.js';
import { CountingAssessor, trigger } from './helpers.js';

/** 会记录收到什么的 Worker */
class RecordingWorker implements WorkerRuntime {
  readonly id: string;
  readonly workbench = 'api' as const;
  readonly received: { ticket: Ticket; trigger: Trigger; mandate?: Mandate }[] = [];

  constructor(id: string) {
    this.id = id;
  }

  async execute(ticket: Ticket, t: Trigger, mandate?: Mandate): Promise<WorkerReport> {
    this.received.push({ ticket, trigger: t, mandate });
    return {
      summary: `已执行 ${ticket.title}`,
      outcome: 'passed',
      facts: [{ statement: '断言全通过', source: 'http_assert' }],
    };
  }
}

/** 执行时会把票据「卡住」的 Worker：它自己不会醒 */
class StuckWorker implements WorkerRuntime {
  readonly id = 'wk-stuck';
  readonly workbench = 'api' as const;
  constructor(private readonly onStuck: () => Promise<void> | void) {}

  async execute(): Promise<WorkerReport> {
    // 等挂起动作真的做完再返回——否则测的是竞态，不是语义
    await this.onStuck();
    return { summary: '迟到的结论', outcome: 'passed' };
  }
}

/** 执行时抛异常的 Worker */
class ThrowingWorker implements WorkerRuntime {
  readonly id = 'wk-boom';
  readonly workbench = 'api' as const;

  async execute(): Promise<WorkerReport> {
    throw new Error('执行环境炸了');
  }
}

function makeRouter(opts: {
  workers?: WorkerRuntime[];
  assessor?: CountingAssessor;
  now?: () => string;
  baselineTriggerRate?: number;
} = {}) {
  const store = new InMemoryOrchestratorStore();
  const log = new EventLog();
  const assessor = opts.assessor ?? new CountingAssessor();
  const router = new Router({
    store,
    workers: opts.workers ?? [new RecordingWorker('wk-a1')],
    assessor,
    sink: log,
    now: opts.now,
    baselineTriggerRate: opts.baselineTriggerRate,
  });
  return { router, store, log, assessor };
}

describe('M5-① 订阅直通：真的执行', () => {
  it('直通的票真的落到了 Worker 手上（不再是空壳）', async () => {
    const worker = new RecordingWorker('wk-a1');
    const { router, store } = makeRouter({ workers: [worker] });
    await router.subscribe('feature:login', 'wk-a1');

    const out = await router.ingest(trigger());

    expect(out.verdict).toBe('passthrough');
    // 关键断言：Worker **真的被调用了**
    expect(worker.received).toHaveLength(1);
    expect(worker.received[0].trigger.id).toBe('trg-1');
    // 票据真的存在，并且挂在 Thread 上
    expect(out.ticketIds).toHaveLength(1);
    const ticket = await store.getTicket(out.ticketIds![0]);
    expect(ticket).toBeDefined();
    expect(ticket!.status).toBe('ended');
    expect(ticket!.kind).toBe('execute');
    expect(ticket!.assignee).toBe('wk-a1');
  });

  it('直通路径**不调用语义层**（订阅就是人已经表过态）', async () => {
    const assessor = new CountingAssessor();
    const { router } = makeRouter({ assessor });
    await router.subscribe('feature:login', 'wk-a1');

    await router.ingest(trigger());
    expect(assessor.calls).toBe(0);
  });

  it('每个订阅者各开一张票', async () => {
    const w1 = new RecordingWorker('wk-a1');
    const w2 = new RecordingWorker('wk-a2');
    const { router } = makeRouter({ workers: [w1, w2] });
    await router.subscribe('feature:login', 'wk-a1');
    await router.subscribe('feature:login', 'wk-a2');

    const out = await router.ingest(trigger());

    expect(w1.received).toHaveLength(1);
    expect(w2.received).toHaveLength(1);
    expect(out.ticketIds).toHaveLength(2);
  });

  it('订阅者不在 Worker 注册表里 → 如实报告「没投递」，不假装', async () => {
    const { router } = makeRouter();
    await router.subscribe('feature:login', 'wk-不存在');

    const out = await router.ingest(trigger());

    expect(out.verdict).toBe('passthrough');
    expect(out.ticketIds ?? []).toHaveLength(0);
    expect(out.reason).toContain('直通投递给 0 个 Worker');
  });

  it('直通也发通知（结论要回到人看得见的地方）', async () => {
    const { router } = makeRouter();
    await router.subscribe('feature:login', 'wk-a1');

    const out = await router.ingest(trigger());
    expect(out.notifications.length).toBe(1);
    expect(out.notifications[0].text).toContain('已执行');
  });
});

describe('M5-② Watchdog：接上运行时', () => {
  it('巡检发现卡住的票 → 挂起 + 通知人工', async () => {
    let clock = '2026-12-20T10:00:00.000Z';
    const { router, store, log } = makeRouter({ now: () => clock });

    // 先造一张「开着很久没动」的票
    const thread = await router.subscribe('feature:login', 'wk-a1');
    const ticket: Ticket = {
      id: 'tkt-stuck',
      threadId: thread.id,
      title: '卡住的票',
      kind: 'execute',
      status: 'open',
      mandateId: 'mdt-1',
      assignee: 'wk-a1',
      createdAt: clock,
      updatedAt: clock,
    };
    await store.saveTicket(ticket);

    clock = '2026-12-20T10:05:00.000Z'; // 5 分钟过去
    const sweep = await router.sweepWatchdog();

    expect(sweep.findings.some((f) => f.check === 'stalled-ticket')).toBe(true);
    const after = await store.getTicket('tkt-stuck');
    expect(after!.status).toBe('suspended');
    expect(after!.needsHuman).toBe(true);
    expect(after!.suspendedReason).toContain('未收束');
    // 事件流里看得见这次介入
    expect(log.all().some((e) => e.type === 'watchdog' && e.payload.action === 'suspend-ticket')).toBe(
      true,
    );
  });

  it('迟到的结论**不能**把挂起的票改回 ended', async () => {
    let clock = '2026-12-20T10:00:00.000Z';
    const store = new InMemoryOrchestratorStore();
    const log = new EventLog();
    let router!: Router;

    const worker = new StuckWorker(async () => {
      // 执行期间把时钟推过去，让 Watchdog 判定这张票卡死
      clock = '2026-12-20T10:05:00.000Z';
      await router.sweepWatchdog();
    });

    router = new Router({
      store,
      workers: [worker],
      assessor: new CountingAssessor(),
      sink: log,
      now: () => clock,
    });

    await router.subscribe('feature:login', 'wk-stuck');
    const out = await router.ingest(trigger());

    expect(out.verdict).toBe('passthrough');
    const ticket = await store.getTicket(out.ticketIds![0]);
    expect(ticket!.status).toBe('suspended');
    // 结论照样记下来（人要看），但状态不被覆盖
    expect(ticket!.summary).toBe('迟到的结论');
  });

  it('执行异常会被记成基础设施故障信号，下一轮巡检能看见', async () => {
    const { router, log } = makeRouter({ workers: [new ThrowingWorker()] });
    await router.subscribe('feature:login', 'wk-boom');

    const out = await router.ingest(trigger());
    expect(out.verdict).toBe('passthrough');

    const sweep = await router.sweepWatchdog();
    expect(sweep.findings.some((f) => f.check === 'infra-error')).toBe(true);
    expect(log.all().some((e) => e.payload.code === 'INFRA_WORKER_THROW')).toBe(true);
  });

  it('事件风暴 → 暂缓批量研判，但**事件不丢**', async () => {
    let clock = '2026-12-20T10:00:00.000Z';
    const assessor = new CountingAssessor();
    const { router } = makeRouter({
      assessor,
      now: () => clock,
      baselineTriggerRate: 1,
    });

    for (let i = 0; i < 8; i += 1) {
      await router.ingest(trigger({ id: `trg-${i}`, idempotencyKey: `i-${i}` }));
    }

    const sweep = await router.sweepWatchdog();
    expect(sweep.findings.some((f) => f.check === 'event-storm')).toBe(true);
    expect(router.isStormMode()).toBe(true);

    // 风暴期间 flush 暂缓：研判器没被调用，事件也没被处理
    const flushed = await router.flush();
    expect(flushed).toHaveLength(0);
    expect(assessor.calls).toBe(0);

    // 速率回落后自动解除，积压的事件照常处理
    clock = '2026-12-20T10:05:00.000Z';
    const sweep2 = await router.sweepWatchdog();
    expect(router.isStormMode()).toBe(false);
    expect(sweep2.findings.some((f) => f.check === 'event-storm')).toBe(false);

    const flushed2 = await router.flush();
    expect(flushed2).toHaveLength(8);
    expect(assessor.calls).toBe(1);
  });
});