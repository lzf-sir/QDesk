import type {
  Assessment,
  AssessmentContext,
  Mandate,
  Ticket,
  Trigger,
  WorkerReport,
  WorkerRuntime,
  Workbench,
} from '../src/types.js';
import type { Assessor } from '../src/filters.js';

export function trigger(over: Partial<Trigger> = {}): Trigger {
  return {
    id: 'trg-1',
    source: 'ci',
    type: 'test_failed',
    idempotencyKey: 'idem-1',
    threadKey: 'feature:login',
    title: '登录接口断言失败',
    body: 'assert status == 200 实际 401',
    at: '2026-12-20T10:00:00.000Z',
    ...over,
  };
}

export class FakeWorker implements WorkerRuntime {
  readonly id: string;
  readonly workbench: Workbench;
  readonly received: { ticket: Ticket; trigger: Trigger; mandate: Mandate }[] = [];

  constructor(id: string, workbench: Workbench = 'api') {
    this.id = id;
    this.workbench = workbench;
  }

  async execute(ticket: Ticket, t: Trigger, mandate: Mandate): Promise<WorkerReport> {
    this.received.push({ ticket, trigger: t, mandate });
    return {
      summary: `已执行 ${ticket.title}`,
      outcome: 'failed',
      facts: [{ statement: '断言 status==200 未通过', source: 'http_assert' }],
      artifacts: [{ kind: 'table', name: '断言明细' }],
      needsHuman: true,
      question: '确认是产品缺陷还是环境问题？',
    };
  }
}

/** 记录调用次数的研判器，用于验证批处理 */
export class CountingAssessor implements Assessor {
  calls = 0;

  constructor(private readonly action: Assessment['action'] = 'open_ticket') {}

  async assess(_t: Trigger, _ctx: AssessmentContext): Promise<Assessment> {
    this.calls += 1;
    return { action: this.action, reason: '测试研判', kind: 'execute' };
  }

  async assessBatch(triggers: Trigger[], _ctx: AssessmentContext): Promise<Assessment[]> {
    this.calls += 1;
    return triggers.map(() => ({ action: this.action, reason: '测试研判', kind: 'execute' as const }));
  }
}