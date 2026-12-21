/**
 * SQLite 版编排状态（计算↔状态分离的「状态」那一半）。
 *
 * 与内存版同接口：换存储只改注入，不改 Router/Worker/调用方。
 * 价值：服务重启不丢任务、事件流可回放、同一条 Thread 可由新 Worker 接手。
 */
import type {
  Mandate,
  OrchestratorStore,
  Ticket,
  Thread,
  Trigger,
} from 'orchestrator';
import { decode, encode, openDb, type Db } from './db.js';

function triggerFromRow(row: Record<string, unknown>): Trigger {
  return {
    id: String(row.id),
    source: row.source as Trigger['source'],
    type: row.type as Trigger['type'],
    idempotencyKey: String(row.idempotency_key),
    threadKey: String(row.thread_key),
    title: String(row.title),
    body: String(row.body ?? ''),
    at: String(row.at),
    labels: decode<Record<string, string>>(row.labels, {}),
  };
}

function threadFromRow(row: Record<string, unknown>): Thread {
  return {
    id: String(row.id),
    key: String(row.key),
    title: String(row.title),
    status: row.status as Thread['status'],
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    triggerIds: decode<string[]>(row.trigger_ids, []),
    ticketIds: decode<string[]>(row.ticket_ids, []),
    subscriberWorkerIds: decode<string[]>(row.subscriber_worker_ids, []),
  };
}

function ticketFromRow(row: Record<string, unknown>): Ticket {
  const needsHuman = Number(row.needs_human ?? 0) === 1;
  return {
    id: String(row.id),
    threadId: String(row.thread_id),
    title: String(row.title),
    kind: row.kind as Ticket['kind'],
    status: row.status as Ticket['status'],
    mandateId: String(row.mandate_id),
    assignee: row.assignee ? String(row.assignee) : undefined,
    triggerId: row.trigger_id ? String(row.trigger_id) : undefined,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    suspendedReason: row.suspended_reason ? String(row.suspended_reason) : undefined,
    outcome: (row.outcome as Ticket['outcome']) ?? undefined,
    summary: row.summary ? String(row.summary) : undefined,
    needsHuman: needsHuman || undefined,
    question: row.question ? String(row.question) : undefined,
  };
}

export class SqliteOrchestratorStore implements OrchestratorStore {
  constructor(private readonly db: Db) {}

  /** 打开（或创建）一个状态库 */
  static open(path: string): SqliteOrchestratorStore {
    return new SqliteOrchestratorStore(openDb(path));
  }

  close(): void {
    this.db.close();
  }

  // --- Trigger ---

  async hasIdempotencyKey(key: string): Promise<boolean> {
    const row = this.db.prepare('SELECT key FROM idempotency WHERE key = ?').get(key);
    return row !== undefined;
  }

  async rememberIdempotencyKey(key: string): Promise<void> {
    this.db
      .prepare('INSERT OR IGNORE INTO idempotency (key, seen_at) VALUES (?, ?)')
      .run(key, new Date().toISOString());
  }

  async saveTrigger(trigger: Trigger): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO triggers (id, source, type, idempotency_key, thread_key, title, body, at, labels)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           source = excluded.source, type = excluded.type,
           idempotency_key = excluded.idempotency_key, thread_key = excluded.thread_key,
           title = excluded.title, body = excluded.body, at = excluded.at, labels = excluded.labels`,
      )
      .run(
        trigger.id,
        trigger.source,
        trigger.type,
        trigger.idempotencyKey,
        trigger.threadKey,
        trigger.title,
        trigger.body,
        trigger.at,
        encode(trigger.labels ?? {}),
      );
  }

  async getTrigger(id: string): Promise<Trigger | undefined> {
    const row = this.db.prepare('SELECT * FROM triggers WHERE id = ?').get(id);
    return row ? triggerFromRow(row as Record<string, unknown>) : undefined;
  }

  async listTriggers(threadId: string): Promise<Trigger[]> {
    const thread = await this.getThread(threadId);
    if (!thread) return [];
    const out: Trigger[] = [];
    for (const id of thread.triggerIds) {
      const t = await this.getTrigger(id);
      if (t) out.push(t);
    }
    return out;
  }

  // --- Thread ---

  async getThreadByKey(key: string): Promise<Thread | undefined> {
    const row = this.db.prepare('SELECT * FROM threads WHERE key = ?').get(key);
    return row ? threadFromRow(row as Record<string, unknown>) : undefined;
  }

  async getThread(id: string): Promise<Thread | undefined> {
    const row = this.db.prepare('SELECT * FROM threads WHERE id = ?').get(id);
    return row ? threadFromRow(row as Record<string, unknown>) : undefined;
  }

  async saveThread(thread: Thread): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO threads (id, key, title, status, created_at, updated_at, trigger_ids, ticket_ids, subscriber_worker_ids)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           title = excluded.title, status = excluded.status, updated_at = excluded.updated_at,
           trigger_ids = excluded.trigger_ids, ticket_ids = excluded.ticket_ids,
           subscriber_worker_ids = excluded.subscriber_worker_ids`,
      )
      .run(
        thread.id,
        thread.key,
        thread.title,
        thread.status,
        thread.createdAt,
        thread.updatedAt,
        encode(thread.triggerIds),
        encode(thread.ticketIds),
        encode(thread.subscriberWorkerIds),
      );
  }

  async listThreads(): Promise<Thread[]> {
    const rows = this.db.prepare('SELECT * FROM threads ORDER BY created_at ASC').all();
    return rows.map((r) => threadFromRow(r as Record<string, unknown>));
  }

  // --- Ticket ---

  async saveTicket(ticket: Ticket): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO tickets (id, thread_id, title, kind, status, mandate_id, assignee, trigger_id,
                             created_at, updated_at, suspended_reason, outcome, summary, needs_human, question)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           title = excluded.title, kind = excluded.kind, status = excluded.status,
           assignee = excluded.assignee, updated_at = excluded.updated_at,
           suspended_reason = excluded.suspended_reason, outcome = excluded.outcome,
           summary = excluded.summary, needs_human = excluded.needs_human, question = excluded.question`,
      )
      .run(
        ticket.id,
        ticket.threadId,
        ticket.title,
        ticket.kind,
        ticket.status,
        ticket.mandateId,
        ticket.assignee ?? null,
        ticket.triggerId ?? null,
        ticket.createdAt,
        ticket.updatedAt,
        ticket.suspendedReason ?? null,
        ticket.outcome ?? null,
        ticket.summary ?? null,
        ticket.needsHuman ? 1 : 0,
        ticket.question ?? null,
      );
  }

  async getTicket(id: string): Promise<Ticket | undefined> {
    const row = this.db.prepare('SELECT * FROM tickets WHERE id = ?').get(id);
    return row ? ticketFromRow(row as Record<string, unknown>) : undefined;
  }

  async listTickets(threadId: string): Promise<Ticket[]> {
    const rows = this.db
      .prepare('SELECT * FROM tickets WHERE thread_id = ? ORDER BY created_at ASC')
      .all(threadId);
    return rows.map((r) => ticketFromRow(r as Record<string, unknown>));
  }

  /** 还没收束的票据（open / suspended）：Watchdog 巡检用 */
  async listUnfinishedTickets(): Promise<Ticket[]> {
    const rows = this.db
      .prepare("SELECT * FROM tickets WHERE status != 'ended' ORDER BY created_at ASC")
      .all();
    return rows.map((r) => ticketFromRow(r as Record<string, unknown>));
  }

  // --- Mandate ---

  async saveMandate(mandate: Mandate): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO mandates (id, scope, intensity, policy_version) VALUES (?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET scope = excluded.scope, intensity = excluded.intensity,
           policy_version = excluded.policy_version`,
      )
      .run(mandate.id, encode(mandate.scope), mandate.intensity, mandate.policyVersion);
  }

  async getMandate(id: string): Promise<Mandate | undefined> {
    const row = this.db.prepare('SELECT * FROM mandates WHERE id = ?').get(id);
    if (!row) return undefined;
    const r = row as Record<string, unknown>;
    return {
      id: String(r.id),
      scope: decode<string[]>(r.scope, []),
      intensity: r.intensity as Mandate['intensity'],
      policyVersion: String(r.policy_version),
    };
  }

  // --- Subscription ---

  async subscribe(threadId: string, workerId: string): Promise<void> {
    this.db
      .prepare('INSERT OR IGNORE INTO subscriptions (thread_id, worker_id) VALUES (?, ?)')
      .run(threadId, workerId);
  }

  async subscribers(threadId: string): Promise<string[]> {
    const rows = this.db
      .prepare('SELECT worker_id FROM subscriptions WHERE thread_id = ? ORDER BY worker_id')
      .all(threadId);
    return rows.map((r) => String((r as Record<string, unknown>).worker_id));
  }
}