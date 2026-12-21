/**
 * Router：常驻的全局路由层（Super-agent 双层架构的上层）。
 *
 * 刻意做得很轻——**只分派、不执行**：Router 不注册执行类工具，
 * 维护全局上下文（项目/环境/用例库/已知缺陷），把具体工作交给 Worker。
 *
 * 三条关键路径：
 *   ① Fast Path 门禁 → 滤掉噪音（确定性规则，不调模型）
 *   ② 订阅直通     → 已订阅 Thread 的事件程序直通 Worker，不经 Router 推理
 *   ③ Slow Path 研判 → 未订阅的新事件交给语义层判断是否值得开任务（可批处理）
 */

import { notification, type Notification } from './channels.js';
import {
  DEFAULT_GATE_CONTEXT,
  Gate,
  type Assessor,
  type GateContext,
} from './filters.js';
import type { OrchestratorStore } from './store.js';
import type {
  Assessment,
  AssessmentContext,
  Channel,
  EventSink,
  Mandate,
  MandateIntensity,
  Ticket,
  TicketKind,
  Thread,
  Trigger,
  WorkerReport,
  WorkerRuntime,
  Workbench,
} from './types.js';

export type IngestVerdict =
  | 'dropped'    // Fast Path 滤除 / 重复事件
  | 'queued'     // 通过 Fast Path，等待批处理研判
  | 'passthrough'// 已订阅，程序直通 Worker（Router 未参与推理）
  | 'dispatched' // 研判后开任务并执行
  | 'attached'   // 研判后挂到已有 Thread
  | 'ignored';   // 研判后判定不值得行动

/** 重跑一张票的结果 */
export interface RetryOutcome {
  ok: boolean;
  reason?: string;
  ticket?: Ticket;
  report?: WorkerReport;
}

export interface IngestOutcome {
  triggerId: string;
  verdict: IngestVerdict;
  reason: string;
  /** Fast Path 命中的规则名 */
  rule?: string;
  threadId?: string;
  ticketId?: string;
  notifications: Notification[];
}

export interface RouterDeps {
  store: OrchestratorStore;
  workers: WorkerRuntime[];
  assessor: Assessor;
  gate?: Gate;
  gateContext?: GateContext;
  /** 对外通知默认信道 */
  channel?: Channel;
  now?: () => string;
  /** ID 生成（测试可注入以获得确定性） */
  newId?: (prefix: string) => string;
  /** 编排事件出口 */
  sink?: EventSink;
  /** 已知的全局事实（Router 的事实视图），可由 Worker 汇报回写 */
  knownFacts?: string[];
  /** 默认授权强度；`external` 必须人工确认，Router 不自动执行 */
  defaultIntensity?: MandateIntensity;
  /**
   * 逐事件决定授权强度。返回 undefined 表示用默认推导。
   * 典型用途：目标是生产环境时把强度抬到 `external`（无自动执行路径）。
   */
  intensityOf?: (trigger: Trigger) => MandateIntensity | undefined;
}

const ID_PREFIX = {
  thread: 'thr',
  ticket: 'tkt',
  mandate: 'mdt',
} as const;

export class Router {
  private readonly store: OrchestratorStore;
  private readonly workers: WorkerRuntime[];
  private readonly assessor: Assessor;
  private readonly gate: Gate;
  private readonly gateContext: GateContext;
  private readonly channel: Channel;
  private readonly now: () => string;
  private readonly newId: (prefix: string) => string;
  private readonly sink?: EventSink;
  private readonly facts: string[];
  private readonly defaultIntensity: MandateIntensity;
  private readonly intensityOf?: (trigger: Trigger) => MandateIntensity | undefined;

  /** 积压的 Trigger：批处理时合并成一次研判 */
  private pending: Trigger[] = [];
  private counter = 0;

  constructor(deps: RouterDeps) {
    this.store = deps.store;
    this.workers = deps.workers;
    this.assessor = deps.assessor;
    this.gate = deps.gate ?? new Gate();
    this.gateContext = deps.gateContext ?? DEFAULT_GATE_CONTEXT;
    this.channel = deps.channel ?? 'board';
    this.now = deps.now ?? (() => new Date().toISOString());
    this.newId = deps.newId ?? ((prefix) => `${prefix}-${++this.counter}`);
    this.sink = deps.sink;
    this.facts = [...(deps.knownFacts ?? [])];
    this.defaultIntensity = deps.defaultIntensity ?? 'execute';
    this.intensityOf = deps.intensityOf;
  }

  // -------------------------------------------------------------------------
  // 入口：事件进来
  // -------------------------------------------------------------------------

  /**
   * 接收一条 Trigger。返回的 verdict 说明了它在系统里走了哪条路。
   * 注意：本方法**不调用语义层**——研判发生在 flush()（批处理）。
   */
  async ingest(trigger: Trigger): Promise<IngestOutcome> {
    // 幂等优先：重复投递的事件不重复劳动
    if (await this.store.hasIdempotencyKey(trigger.idempotencyKey)) {
      return this.outcome(trigger, 'dropped', `重复事件（幂等键 ${trigger.idempotencyKey}）`);
    }
    await this.store.rememberIdempotencyKey(trigger.idempotencyKey);

    // Fast Path：程序层滤噪
    const gate = this.gate.evaluate(trigger, this.gateContext);
    if (gate.verdict === 'drop') {
      await this.store.saveTrigger(trigger);
      this.publish('trigger_received', { verdict: 'dropped', rule: gate.rule, reason: gate.reason }, trigger);
      return { triggerId: trigger.id, verdict: 'dropped', reason: gate.reason ?? 'Fast Path 滤除', rule: gate.rule, notifications: [] };
    }

    await this.store.saveTrigger(trigger);

    // 订阅直通：已有 Thread 且有订阅者 → 程序直通，不经 Router 推理
    const thread = await this.resolveThread(trigger.threadKey, trigger.title);
    const subscribers = await this.store.subscribers(thread.id);
    if (subscribers.length > 0) {
      await this.attachTrigger(thread, trigger);
      const delivered = await this.deliverToSubscribers(subscribers, trigger);
      this.publish(
        'trigger_received',
        { verdict: 'passthrough', rule: gate.rule, delivered },
        trigger,
        thread.id,
      );
      return {
        triggerId: trigger.id,
        verdict: 'passthrough',
        reason: `已订阅 Thread，直通投递给 ${delivered} 个 Worker`,
        rule: gate.rule,
        threadId: thread.id,
        notifications: [],
      };
    }

    // 其余进积压队列，等待批处理研判
    this.pending.push(trigger);
    this.publish('trigger_received', { verdict: 'queued', rule: gate.rule }, trigger, thread.id);
    return {
      triggerId: trigger.id,
      verdict: 'queued',
      reason: '通过 Fast Path，等待语义层研判',
      rule: gate.rule,
      threadId: thread.id,
      notifications: [],
    };
  }

  /**
   * 批处理：把积压的 Trigger 合并成**一次**语义层调用。
   *
   * 这是 Super-agent 批处理机制的直接落地：事件拥堵时，多条 Trigger 合并进
   * 一次 LLM 调用，Prefill 阶段并行计算，单次请求耗时的增长远慢于批处理大小。
   */
  async flush(): Promise<IngestOutcome[]> {
    if (this.pending.length === 0) return [];
    const batch = this.pending;
    this.pending = [];

    const context = await this.assessmentContext();
    let assessments: Assessment[];
    if (this.assessor.assessBatch) {
      assessments = await this.assessor.assessBatch(batch, context);
    } else {
      assessments = await Promise.all(batch.map((t) => this.assessor.assess(t, context)));
    }
    // 研判器返回数量不足时保守补齐：不确定就不开任务
    while (assessments.length < batch.length) {
      assessments.push({ action: 'ignore', reason: '研判结果缺失，保守默认不开任务' });
    }

    const outcomes: IngestOutcome[] = [];
    for (let i = 0; i < batch.length; i++) {
      outcomes.push(await this.applyAssessment(batch[i], assessments[i]));
    }
    return outcomes;
  }

  /** 把一条研判结论落到系统里 */
  private async applyAssessment(trigger: Trigger, assessment: Assessment): Promise<IngestOutcome> {
    switch (assessment.action) {
      case 'ignore':
        this.publish('trigger_received', { verdict: 'ignored', reason: assessment.reason }, trigger);
        return this.outcome(trigger, 'ignored', assessment.reason);

      case 'attach': {
        const key = assessment.threadKey ?? trigger.threadKey;
        const thread = await this.resolveThread(key, trigger.title);
        await this.attachTrigger(thread, trigger);
        this.publish('trigger_received', { verdict: 'attached', reason: assessment.reason }, trigger, thread.id);
        return { ...this.outcome(trigger, 'attached', assessment.reason), threadId: thread.id };
      }

      case 'passthrough': {
        const thread = await this.resolveThread(trigger.threadKey, trigger.title);
        const subscribers = await this.store.subscribers(thread.id);
        if (subscribers.length > 0) {
          await this.attachTrigger(thread, trigger);
          const delivered = await this.deliverToSubscribers(subscribers, trigger);
          return {
            ...this.outcome(trigger, 'passthrough', `直通 ${delivered} 个 Worker`),
            threadId: thread.id,
          };
        }
        return this.outcome(trigger, 'ignored', '研判要求直通但该 Thread 无订阅者');
      }

      case 'open_ticket':
        return this.openTicket(trigger, assessment);
    }
  }

  /** 开一张 Ticket 并派给 Worker 执行 */
  private async openTicket(trigger: Trigger, assessment: Assessment): Promise<IngestOutcome> {
    const thread = await this.resolveThread(trigger.threadKey, trigger.title);
    await this.attachTrigger(thread, trigger);

    const kind: TicketKind = assessment.kind ?? 'execute';
    const worker = this.pickWorker(thread, assessment.workbench);
    if (!worker) {
      return {
        ...this.outcome(trigger, 'ignored', '没有匹配的 Worker 可执行'),
        threadId: thread.id,
      };
    }

    // Mandate：把审批红线变成可下发的授权票据
    const mandate: Mandate = {
      id: this.newId(ID_PREFIX.mandate),
      scope: this.scopeOf(trigger, worker),
      intensity: this.intensityFor(trigger),
      policyVersion: 'v1',
    };
    await this.store.saveMandate(mandate);

    const ts = this.now();
    const ticket: Ticket = {
      id: this.newId(ID_PREFIX.ticket),
      threadId: thread.id,
      title: trigger.title,
      kind,
      status: 'open',
      mandateId: mandate.id,
      assignee: worker.id,
      triggerId: trigger.id,
      createdAt: ts,
      updatedAt: ts,
    };
    await this.store.saveTicket(ticket);
    thread.ticketIds.push(ticket.id);
    thread.updatedAt = ts;
    await this.store.saveThread(thread);

    this.publish(
      'ticket_opened',
      { title: ticket.title, kind, workbench: worker.workbench },
      trigger,
      thread.id,
      ticket.id,
    );
    this.publish(
      'dispatched',
      { workerId: worker.id, mandateId: mandate.id, workbench: worker.workbench },
      trigger,
      thread.id,
      ticket.id,
    );

    // 执行
    let report: WorkerReport;
    try {
      report = await worker.execute(ticket, trigger, mandate);
    } catch (err) {
      report = {
        summary: `执行失败：${err instanceof Error ? err.message : String(err)}`,
        outcome: 'blocked',
        needsHuman: true,
        question: 'Worker 执行异常，是否重试或换执行环境？',
      };
    }

    ticket.status = 'ended';
    ticket.updatedAt = this.now();
    // 把 Worker 的结论写回 Ticket：看板的「待办」与状态徽标都从这里取
    ticket.outcome = report.outcome;
    ticket.summary = report.summary;
    ticket.needsHuman = report.needsHuman === true;
    ticket.question = report.question;
    await this.store.saveTicket(ticket);

    // Worker 汇报的事实回写全局事实视图（链式召回的原料）
    for (const fact of report.facts ?? []) {
      this.rememberFact(`${fact.statement}（来源：${fact.source}）`);
    }

    this.publish(
      'ticket_closed',
      { outcome: report.outcome, summary: report.summary, needsHuman: report.needsHuman === true },
      trigger,
      thread.id,
      ticket.id,
    );

    const note = notification(this.renderReport(report), this.channel, {
      threadId: thread.id,
      ticketId: ticket.id,
    });
    this.publish(
      'notify',
      { channel: note.channel, text: note.text, wordCount: note.wordCount },
      trigger,
      thread.id,
      ticket.id,
    );

    return {
      triggerId: trigger.id,
      verdict: 'dispatched',
      reason: report.summary,
      threadId: thread.id,
      ticketId: ticket.id,
      notifications: [note],
    };
  }

  /**
   * 重跑一张票：拿回原始 Trigger，重新派给同一个 Worker。
   *
   * 场景：生产环境的任务停在「待人工确认」；人批了之后，在看板上重跑。
   *
   * 为什么允许绕过幂等键：幂等键防的是**事件重复投递**，
   * 而这里是**人明确要求重跑**——同一张票本来就该能再跑一次。
   */
  async retry(ticketId: string): Promise<RetryOutcome> {
    const ticket = await this.store.getTicket(ticketId);
    if (!ticket) return { ok: false, reason: '票据不存在' };
    if (ticket.status === 'open') return { ok: false, reason: '票据正在执行中' };

    const trigger = ticket.triggerId
      ? await this.store.getTrigger(ticket.triggerId)
      : undefined;
    if (!trigger) return { ok: false, reason: '找不到原始触发事件' };

    const worker = this.workers.find((w) => w.id === ticket.assignee);
    if (!worker) return { ok: false, reason: '找不到责任 Worker' };

    const mandate = ticket.mandateId
      ? await this.store.getMandate(ticket.mandateId)
      : undefined;

    ticket.status = 'open';
    ticket.updatedAt = this.now();
    await this.store.saveTicket(ticket);
    this.publish('dispatched', { workerId: worker.id, retry: true }, trigger, ticket.threadId, ticket.id);

    let report: WorkerReport;
    try {
      report = await worker.execute(ticket, trigger, mandate);
    } catch (err) {
      report = {
        summary: `执行失败：${err instanceof Error ? err.message : String(err)}`,
        outcome: 'blocked',
        needsHuman: true,
        question: 'Worker 执行异常，是否重试或换执行环境？',
      };
    }

    ticket.status = 'ended';
    ticket.updatedAt = this.now();
    ticket.outcome = report.outcome;
    ticket.summary = report.summary;
    ticket.needsHuman = report.needsHuman === true;
    ticket.question = report.question;
    await this.store.saveTicket(ticket);

    for (const fact of report.facts ?? []) {
      this.rememberFact(`${fact.statement}（来源：${fact.source}）`);
    }

    this.publish(
      'ticket_closed',
      { outcome: report.outcome, summary: report.summary, needsHuman: report.needsHuman === true, retry: true },
      trigger,
      ticket.threadId,
      ticket.id,
    );

    const note = notification(this.renderReport(report), this.channel, {
      threadId: ticket.threadId,
      ticketId: ticket.id,
    });
    this.publish(
      'notify',
      { channel: note.channel, text: note.text, wordCount: note.wordCount },
      trigger,
      ticket.threadId,
      ticket.id,
    );

    return { ok: true, ticket, report };
  }

  // -------------------------------------------------------------------------
  // 订阅与全局视图
  // -------------------------------------------------------------------------

  /** 让 Worker 订阅 Thread（多对多）。订阅后该 Thread 的新事件将直通该 Worker。 */
  async subscribe(threadKey: string, workerId: string): Promise<Thread> {
    const thread = await this.resolveThread(threadKey, threadKey);
    await this.store.subscribe(thread.id, workerId);
    await this.store.saveThread(thread);
    return thread;
  }

  /** 记录一条全局事实（带来源），进入事实视图 */
  rememberFact(statement: string): void {
    if (statement && !this.facts.includes(statement)) this.facts.push(statement);
  }

  factsView(): string[] {
    return [...this.facts];
  }

  private async assessmentContext(): Promise<AssessmentContext> {
    const threads = await this.store.listThreads();
    return {
      knownThreadKeys: threads.map((t) => t.key),
      knownFacts: [...this.facts],
      seenIdempotencyKeys: [],
    };
  }

  // -------------------------------------------------------------------------
  // 内部工具
  // -------------------------------------------------------------------------

  /** 找到或创建 Thread（业务键唯一） */
  private async resolveThread(key: string, title: string): Promise<Thread> {
    const existing = await this.store.getThreadByKey(key);
    if (existing) return existing;
    const ts = this.now();
    const thread: Thread = {
      id: this.newId(ID_PREFIX.thread),
      key,
      title,
      status: 'open',
      createdAt: ts,
      updatedAt: ts,
      triggerIds: [],
      ticketIds: [],
      subscriberWorkerIds: [],
    };
    await this.store.saveThread(thread);
    return thread;
  }

  private async attachTrigger(thread: Thread, trigger: Trigger): Promise<void> {
    if (!thread.triggerIds.includes(trigger.id)) thread.triggerIds.push(trigger.id);
    thread.updatedAt = this.now();
    await this.store.saveThread(thread);
  }

  /** 选 Worker：优先用研判指定的工作台族，否则用 Thread 的订阅者，否则任意 */
  private pickWorker(thread: Thread, preferred?: Workbench): WorkerRuntime | undefined {
    if (preferred) {
      const hit = this.workers.find((w) => w.workbench === preferred);
      if (hit) return hit;
    }
    for (const id of thread.subscriberWorkerIds) {
      const hit = this.workers.find((w) => w.id === id);
      if (hit) return hit;
    }
    return this.workers[0];
  }

  /**
   * 授权强度：显式指定优先；否则按目标环境推导。
   *
   * 生产环境默认抬到 `external`——`external` 强度**没有自动执行路径**，
   * Worker 拿到它就必须先拿到人工批准，否则一次请求都不发。
   */
  private intensityFor(trigger: Trigger): MandateIntensity {
    const explicit = this.intensityOf?.(trigger);
    if (explicit) return explicit;
    if (trigger.labels?.env === 'prod') return 'external';
    return this.defaultIntensity;
  }

  /** 授权范围：项目 + 工作台族 + Trigger 标签 */
  private scopeOf(trigger: Trigger, worker: WorkerRuntime): string[] {
    const scope = new Set<string>();
    const project = trigger.labels?.project;
    if (project) scope.add(`project:${project}`);
    scope.add(`workbench:${worker.workbench}`);
    for (const [k, v] of Object.entries(trigger.labels ?? {})) {
      scope.add(`${k}:${v}`);
    }
    return [...scope];
  }

  /** 直通：把事件投递给订阅 Worker（真实实现里会调用 Worker 的异步入口） */
  private async deliverToSubscribers(subscribers: string[], trigger: Trigger): Promise<number> {
    let delivered = 0;
    for (const id of subscribers) {
      if (this.workers.some((w) => w.id === id)) delivered += 1;
    }
    return delivered;
  }

  /** 把 Worker 结论渲染成人类可读的一行结论（按信道裁剪） */
  private renderReport(report: WorkerReport): string {
    const parts: string[] = [report.summary];
    const artifacts = (report.artifacts ?? []).map((a) => a.name);
    if (artifacts.length > 0) parts.push(`产物：${artifacts.join('、')}`);
    if (report.question) parts.push(`待确认：${report.question}`);
    return parts.join('；');
  }

  private outcome(trigger: Trigger, verdict: IngestVerdict, reason: string): IngestOutcome {
    return { triggerId: trigger.id, verdict, reason, notifications: [] };
  }

  private publish(
    type: Parameters<EventSink['publish']>[0]['type'],
    payload: Record<string, unknown>,
    trigger?: Trigger,
    threadId?: string,
    ticketId?: string,
  ): void {
    this.sink?.publish({
      type,
      ts: this.now(),
      payload,
      threadId,
      ticketId,
      triggerId: trigger?.id,
    });
  }
}