/**
 * 演示：M5 的三处「把假的变成真的」。
 *
 *   pnpm demo:m5
 *
 * 干了什么：
 *   ① 订阅直通：事件真的落到了 Worker 手上（旧的实现只数个数，从不执行）
 *   ② Watchdog 巡检：卡住的票被**挂起**；事件风暴让批量研判暂缓（事件不丢）
 *   ③ 审批一次性：批一次只放行一次执行；过期即作废
 *   ④ 质量门禁：指标低于基线就非零退出
 *
 * 全程跑的是编排内核的真代码，没有 mock。
 */
import {
  EventLog,
  InMemoryOrchestratorStore,
  Router,
  policyAssessor,
  type Assessor,
  type Assessment,
  type AssessmentContext,
  type Mandate,
  type Ticket,
  type Trigger,
  type WorkerReport,
  type WorkerRuntime,
} from 'orchestrator';
import { loadBaseline, renderGateReport, runQualityGate } from '@qdesk/evals';
import { ApprovalRegistry } from '../services/api/src/approvals.js';

const line = (t: string): void => console.log(t);
const head = (t: string): void => {
  console.log('');
  console.log(`── ${t} ${'─'.repeat(Math.max(0, 60 - t.length))}`);
};

/** 记录自己收到什么的 Worker */
class DemoWorker implements WorkerRuntime {
  readonly id = 'wk-demo';
  readonly workbench = 'api' as const;
  readonly received: { ticket: Ticket; trigger: Trigger }[] = [];

  async execute(ticket: Ticket, trigger: Trigger, _mandate?: Mandate): Promise<WorkerReport> {
    this.received.push({ ticket, trigger });
    return {
      summary: `已处理「${ticket.title}」`,
      outcome: 'passed',
      facts: [{ statement: `Worker 真的收到了 ${trigger.id}`, source: 'demo-worker' }],
    };
  }
}

/** 数自己被调用了几次的研判器 */
class CountingAssessor implements Assessor {
  calls = 0;

  async assess(_t: Trigger, _ctx: AssessmentContext): Promise<Assessment> {
    this.calls += 1;
    return { action: 'open_ticket', reason: 'demo', kind: 'execute' };
  }

  async assessBatch(triggers: Trigger[], _ctx: AssessmentContext): Promise<Assessment[]> {
    this.calls += 1;
    return triggers.map(() => ({ action: 'open_ticket' as const, reason: 'demo', kind: 'execute' as const }));
  }
}

function makeTrigger(over: Partial<Trigger> = {}): Trigger {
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

// ===========================================================================
head('① 订阅直通：事件真的落到了 Worker 手上');
// ===========================================================================

const store = new InMemoryOrchestratorStore();
const log = new EventLog();
const worker = new DemoWorker();
const assessor = new CountingAssessor();
const router = new Router({
  store,
  workers: [worker],
  assessor,
  sink: log,
  now: () => '2026-12-20T10:00:00.000Z',
});

await router.subscribe('feature:login', 'wk-demo');
const out = await router.ingest(makeTrigger());

line(`研判 verdict      : ${out.verdict}`);
line(`回执              : ${out.reason}`);
line(`开了几张票        : ${out.ticketIds?.length ?? 0} 张（${(out.ticketIds ?? []).join('、')}）`);
line(`Worker 真的被调用 : ${worker.received.length} 次`);
line(`Worker 收到的触发  : ${worker.received[0]?.trigger.id ?? '（没有）'}`);
line(`语义层被调用       : ${assessor.calls} 次（直通不该经过它）`);
line('');
line('旧实现在这里只会说「直通投递给 1 个 Worker」，然后什么都不做。');
line('假的工作比没有工作更糟——它让人以为闭环已经成立。');

// ===========================================================================
head('② Watchdog：卡住的票被挂起');
// ===========================================================================

let clock = '2026-12-20T10:00:00.000Z';
const wStore = new InMemoryOrchestratorStore();
const wLog = new EventLog();
const wRouter = new Router({
  store: wStore,
  workers: [worker],
  assessor,
  sink: wLog,
  now: () => clock,
});

const thread = await wRouter.subscribe('feature:login', 'wk-demo');
await wStore.saveTicket({
  id: 'tkt-stuck',
  threadId: thread.id,
  title: '卡住的那张票',
  kind: 'execute',
  status: 'open',
  mandateId: 'mdt-1',
  assignee: 'wk-demo',
  createdAt: clock,
  updatedAt: clock,
});

clock = '2026-12-20T10:05:00.000Z';
const sweep = await wRouter.sweepWatchdog();
const stuck = await wStore.getTicket('tkt-stuck');

for (const f of sweep.findings) {
  line(`发现 [${f.check}/${f.severity}] ${f.verdict}`);
}
line(`票据状态          : ${stuck?.status}（${stuck?.suspendedReason ?? ''}）`);
line(`需要人决策        : ${stuck?.needsHuman === true}`);
line(`事件流里有介入记录: ${wLog.all().some((e) => e.type === 'watchdog' && e.payload.action === 'suspend-ticket')}`);

// ===========================================================================
head('③ 事件风暴：暂缓批量研判，但事件不丢');
// ===========================================================================

let stormClock = '2026-12-20T11:00:00.000Z';
const sAssessor = new CountingAssessor();
const sRouter = new Router({
  store: new InMemoryOrchestratorStore(),
  workers: [],
  assessor: sAssessor,
  sink: new EventLog(),
  now: () => stormClock,
  baselineTriggerRate: 1,
});

for (let i = 0; i < 8; i += 1) {
  await sRouter.ingest(makeTrigger({ id: `trg-s${i}`, idempotencyKey: `idem-s${i}` }));
}
const stormSweep = await sRouter.sweepWatchdog();
line(`巡检发现          : ${stormSweep.findings.map((f) => f.check).join('、')}`);
line(`风暴模式          : ${sRouter.isStormMode()}`);

const deferred = await sRouter.flush();
line(`风暴期间 flush     : 处理了 ${deferred.length} 条，研判器被调用 ${sAssessor.calls} 次`);
line('（事件**留在队列里**，一条都没丢）');

stormClock = '2026-12-20T11:05:00.000Z';
await sRouter.sweepWatchdog();
line(`速率回落后风暴模式 : ${sRouter.isStormMode()}`);
const after = await sRouter.flush();
line(`恢复后 flush       : 处理了 ${after.length} 条（积压的事件一条不丢）`);

// ===========================================================================
head('④ 审批一次性：批一次只放行一次');
// ===========================================================================

const approvals = new ApprovalRegistry();
const record = approvals.register({ action: '向生产环境发送测试请求', target: 'http://prod', detail: 'x' });
approvals.decide(record.id, 'approved');

line(`批准后 approvedFor : ${approvals.approvedFor('http://prod')}`);
line(`消费掉（执行一次）  : ${approvals.consume('http://prod')}`);
line(`再用一次 approvedFor: ${approvals.approvedFor('http://prod')}`);
line(`记录状态            : ${approvals.get(record.id)?.status}`);

let expClock = '2026-12-20T12:00:00.000Z';
const expiring = new ApprovalRegistry({ ttlMs: 60_000, now: () => expClock });
const rec2 = expiring.register({ action: 'x', target: 'http://prod', detail: 'x' });
expiring.decide(rec2.id, 'approved');
line('');
line(`过期前 approvedFor : ${expiring.approvedFor('http://prod')}`);
expClock = '2026-12-20T12:01:01.000Z';
line(`过期后 approvedFor : ${expiring.approvedFor('http://prod')}（批准不是永久通行证）`);
line(`记录状态            : ${expiring.get(rec2.id)?.status}`);

// ===========================================================================
head('⑤ 质量门禁：指标低于基线就非零退出');
// ===========================================================================

const gate = await runQualityGate(loadBaseline());
line(renderGateReport(gate));
line('');
line(`门禁结论            : ${gate.ok ? '通过' : `未通过（${gate.regressions.length} 项回归）`}`);

console.log('');
console.log('演示结束。');