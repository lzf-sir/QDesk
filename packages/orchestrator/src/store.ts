/**
 * 状态层（存算分离的计算↔状态那一半）。
 *
 * 接口先定义、内存实现先落地：M2 起换 SQLite / PostgreSQL + 事件表，
 * 只换实现不改调用方。状态入库后，服务重启不丢任务、事件流可回放。
 */

import type {
  EventSink,
  Mandate,
  OrchestratorEvent,
  Ticket,
  Thread,
  Trigger,
} from './types.js';

export interface OrchestratorStore {
  // --- Trigger ---
  hasIdempotencyKey(key: string): Promise<boolean>;
  rememberIdempotencyKey(key: string): Promise<void>;
  saveTrigger(trigger: Trigger): Promise<void>;
  getTrigger(id: string): Promise<Trigger | undefined>;
  listTriggers(threadId: string): Promise<Trigger[]>;

  // --- Thread ---
  getThreadByKey(key: string): Promise<Thread | undefined>;
  getThread(id: string): Promise<Thread | undefined>;
  saveThread(thread: Thread): Promise<void>;
  listThreads(): Promise<Thread[]>;

  // --- Ticket ---
  saveTicket(ticket: Ticket): Promise<void>;
  getTicket(id: string): Promise<Ticket | undefined>;
  listTickets(threadId: string): Promise<Ticket[]>;
  /**
   * 还没收束的票据（open / suspended）。
   *
   * Watchdog 巡检要遍历**全部**没结束的票——只按 Thread 查是不够的，
   * 卡死的票可能挂在任何一条线索上。
   */
  listUnfinishedTickets(): Promise<Ticket[]>;

  // --- Mandate ---
  saveMandate(mandate: Mandate): Promise<void>;
  getMandate(id: string): Promise<Mandate | undefined>;

  // --- Subscription（多对多） ---
  subscribe(threadId: string, workerId: string): Promise<void>;
  subscribers(threadId: string): Promise<string[]>;
}

export class InMemoryOrchestratorStore implements OrchestratorStore {
  private readonly triggers = new Map<string, Trigger>();
  private readonly threads = new Map<string, Thread>();
  private readonly tickets = new Map<string, Ticket>();
  private readonly mandates = new Map<string, Mandate>();
  private readonly idempotency = new Set<string>();
  private readonly subs = new Map<string, Set<string>>();

  async hasIdempotencyKey(key: string): Promise<boolean> {
    return this.idempotency.has(key);
  }

  async rememberIdempotencyKey(key: string): Promise<void> {
    this.idempotency.add(key);
  }

  async saveTrigger(trigger: Trigger): Promise<void> {
    this.triggers.set(trigger.id, trigger);
  }

  async getTrigger(id: string): Promise<Trigger | undefined> {
    return this.triggers.get(id);
  }

  async listTriggers(threadId: string): Promise<Trigger[]> {
    const thread = this.threads.get(threadId);
    if (!thread) return [];
    const out: Trigger[] = [];
    for (const id of thread.triggerIds) {
      const t = this.triggers.get(id);
      if (t) out.push(t);
    }
    return out;
  }

  async getThreadByKey(key: string): Promise<Thread | undefined> {
    for (const t of this.threads.values()) {
      if (t.key === key) return t;
    }
    return undefined;
  }

  async getThread(id: string): Promise<Thread | undefined> {
    return this.threads.get(id);
  }

  async saveThread(thread: Thread): Promise<void> {
    this.threads.set(thread.id, thread);
  }

  async listThreads(): Promise<Thread[]> {
    return [...this.threads.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async saveTicket(ticket: Ticket): Promise<void> {
    this.tickets.set(ticket.id, ticket);
  }

  async getTicket(id: string): Promise<Ticket | undefined> {
    return this.tickets.get(id);
  }

  async listTickets(threadId: string): Promise<Ticket[]> {
    return [...this.tickets.values()].filter((t) => t.threadId === threadId);
  }

  async listUnfinishedTickets(): Promise<Ticket[]> {
    return [...this.tickets.values()].filter((t) => t.status !== 'ended');
  }

  async saveMandate(mandate: Mandate): Promise<void> {
    this.mandates.set(mandate.id, mandate);
  }

  async getMandate(id: string): Promise<Mandate | undefined> {
    return this.mandates.get(id);
  }

  async subscribe(threadId: string, workerId: string): Promise<void> {
    const set = this.subs.get(threadId) ?? new Set<string>();
    set.add(workerId);
    this.subs.set(threadId, set);

    const thread = this.threads.get(threadId);
    if (thread && !thread.subscriberWorkerIds.includes(workerId)) {
      thread.subscriberWorkerIds.push(workerId);
    }
  }

  async subscribers(threadId: string): Promise<string[]> {
    return [...(this.subs.get(threadId) ?? new Set<string>())];
  }
}

/** 事件流出口：编排事件写入全局有序流（v2 契约） */
export class EventLog implements EventSink {
  private seq = 0;
  private readonly events: OrchestratorEvent[] = [];
  private readonly listeners = new Set<(e: OrchestratorEvent) => void>();

  publish(event: Omit<OrchestratorEvent, 'seq' | 'ts'> & { ts?: string }): void {
    const full: OrchestratorEvent = {
      ...event,
      seq: ++this.seq,
      ts: event.ts ?? new Date().toISOString(),
    };
    this.events.push(full);
    for (const fn of this.listeners) fn(full);
  }

  all(): OrchestratorEvent[] {
    return [...this.events];
  }

  on(fn: (e: OrchestratorEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
}

