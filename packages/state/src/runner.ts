/**
 * 端侧执行守护进程（Runner）的登记与任务队列（计算↔环境分离的「环境」那一半）。
 *
 * 为什么要它：Playwright 浏览器、内网服务、真实凭据都很难搬进云容器。
 * 于是 Agent Loop 留在服务端（无状态），重环境留在用户机器：
 * 守护进程只做三件事——领任务、跑、回报；它**不保存会话状态**。
 *
 * 离线语义（Super-agent §4.4）：
 *   设备离线 → 任务**挂起**（不是失败）；设备重新上线 → 自动续做。
 */
import { setTimeout as sleep } from 'node:timers/promises';
import type { OrchestratorStore } from 'orchestrator';
import { decode, encode, type Db } from './db.js';

export type RunnerTaskKind = 'playwright' | 'http' | 'shell';

export type RunnerTaskState = 'queued' | 'leased' | 'done' | 'error' | 'suspended';

export interface RunnerTaskResult {
  status: 'ok' | 'error';
  summary: string;
  artifacts?: { kind: string; name: string; uri?: string; bytes?: number; summary?: string }[];
  facts?: { statement: string; source: string }[];
  /**
   * 更细的结论。`status=ok` 只说明「命令跑完了」，
   * `outcome` 才是结论（通过了？失败了？结论不可信？）。缺省按 status 推导。
   */
  outcome?: 'passed' | 'failed' | 'blocked' | 'inconclusive';
  /** 结构化元信息（驱动名、用例数…） */
  meta?: Record<string, unknown>;
}

export interface RunnerTask {
  id: string;
  kind: RunnerTaskKind;
  /** 任务描述（白名单内的结构化参数，不含明文凭据） */
  spec: Record<string, unknown>;
  /** 凭据**引用**（如 {{env.LOGIN_TOKEN}}），明文留在本机 */
  env: Record<string, string>;
  timeoutMs: number;
  ticketId?: string;
  threadId?: string;
  state: RunnerTaskState;
  runnerId?: string;
  leaseUntil?: string;
  createdAt: string;
  updatedAt: string;
  result?: RunnerTaskResult;
}

export interface RunnerInfo {
  id: string;
  capabilities: RunnerTaskKind[];
  /** 并发槽位 */
  capacity: number;
  labels: Record<string, string>;
  lastSeenAt: string;
  online: boolean;
}

export interface RunnerRegistryOptions {
  db: Db;
  /** 任务收束时把结论回写到 Ticket */
  tickets?: OrchestratorStore;
  now?: () => string;
  /** 心跳超时（毫秒）→ 判定离线 */
  offlineMs?: number;
  /** 租约时长（毫秒）：超时未回报则重新入队 */
  leaseMs?: number;
}

const DEFAULT_OFFLINE_MS = 60_000;
const DEFAULT_LEASE_MS = 120_000;

function taskFromRow(row: Record<string, unknown>): RunnerTask {
  return {
    id: String(row.id),
    kind: row.kind as RunnerTaskKind,
    spec: decode<Record<string, unknown>>(row.spec, {}),
    env: decode<Record<string, string>>(row.env, {}),
    timeoutMs: Number(row.timeout_ms ?? 0),
    ticketId: row.ticket_id ? String(row.ticket_id) : undefined,
    threadId: row.thread_id ? String(row.thread_id) : undefined,
    state: row.state as RunnerTaskState,
    runnerId: row.runner_id ? String(row.runner_id) : undefined,
    leaseUntil: row.lease_until ? String(row.lease_until) : undefined,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    result: decode<RunnerTaskResult | undefined>(row.result, undefined),
  };
}

export class RunnerRegistry {
  private readonly db: Db;
  private readonly tickets?: OrchestratorStore;
  private readonly now: () => string;
  private readonly offlineMs: number;
  private readonly leaseMs: number;

  constructor(opts: RunnerRegistryOptions) {
    this.db = opts.db;
    this.tickets = opts.tickets;
    this.now = opts.now ?? (() => new Date().toISOString());
    this.offlineMs = opts.offlineMs ?? DEFAULT_OFFLINE_MS;
    this.leaseMs = opts.leaseMs ?? DEFAULT_LEASE_MS;
  }

  // --- 登记与心跳 ---

  /** 登记（或更新）一个守护进程；上线时自动续做它此前被挂起的任务 */
  register(info: {
    id: string;
    capabilities?: RunnerTaskKind[];
    capacity?: number;
    labels?: Record<string, string>;
  }): RunnerInfo {
    const ts = this.now();
    this.db
      .prepare(
        `INSERT INTO runners (id, capabilities, capacity, labels, last_seen_at, online)
         VALUES (?, ?, ?, ?, ?, 1)
         ON CONFLICT(id) DO UPDATE SET
           capabilities = excluded.capabilities, capacity = excluded.capacity,
           labels = excluded.labels, last_seen_at = excluded.last_seen_at, online = 1`,
      )
      .run(
        info.id,
        encode(info.capabilities ?? []),
        info.capacity ?? 1,
        encode(info.labels ?? {}),
        ts,
      );
    this.resumeFor(info.id);
    return this.get(info.id)!;
  }

  /** 心跳：更新能力与在线时间 */
  heartbeat(id: string, patch: { capabilities?: RunnerTaskKind[]; capacity?: number }): RunnerInfo | undefined {
    const existing = this.get(id);
    if (!existing) {
      return this.register({ id, capabilities: patch.capabilities, capacity: patch.capacity });
    }
    this.db
      .prepare(
        `UPDATE runners SET capabilities = ?, capacity = ?, last_seen_at = ?, online = 1 WHERE id = ?`,
      )
      .run(
        encode(patch.capabilities ?? existing.capabilities),
        patch.capacity ?? existing.capacity,
        this.now(),
        id,
      );
    this.resumeFor(id);
    return this.get(id);
  }

  get(id: string): RunnerInfo | undefined {
    const row = this.db.prepare('SELECT * FROM runners WHERE id = ?').get(id);
    if (!row) return undefined;
    const r = row as Record<string, unknown>;
    return {
      id: String(r.id),
      capabilities: decode<RunnerTaskKind[]>(r.capabilities, []),
      capacity: Number(r.capacity ?? 1),
      labels: decode<Record<string, string>>(r.labels, {}),
      lastSeenAt: String(r.last_seen_at),
      online: Number(r.online ?? 1) === 1,
    };
  }

  list(): RunnerInfo[] {
    return this.db
      .prepare('SELECT * FROM runners ORDER BY id')
      .all()
      .map((r) => {
        const row = r as Record<string, unknown>;
        return {
          id: String(row.id),
          capabilities: decode<RunnerTaskKind[]>(row.capabilities, []),
          capacity: Number(row.capacity ?? 1),
          labels: decode<Record<string, string>>(row.labels, {}),
          lastSeenAt: String(row.last_seen_at),
          online: Number(row.online ?? 1) === 1,
        };
      });
  }

  /**
   * 有没有**在线**且具备该能力的守护进程。
   *
   * 为什么要单独判断：设备离线不是失败，是「暂时做不了」。
   * 离线时任务照样入队，设备上线后自动续做（见 resumeFor）。
   */
  hasOnlineRunner(kind: RunnerTaskKind): boolean {
    const cutoff = Date.parse(this.now()) - this.offlineMs;
    return this.list().some(
      (r) =>
        r.online &&
        r.capabilities.includes(kind) &&
        Date.parse(r.lastSeenAt) >= cutoff,
    );
  }

  /**
   * 等任务回报结果（轮询即可——任务量级是「一张票几个用例」，不值得引入订阅机制）。
   *
   * 返回 undefined 表示「没等到」：超时、设备离线导致任务被挂起、或任务不存在。
   * 调用方必须区分这两种情况：**没等到 ≠ 通过**。
   */
  async waitForResult(
    taskId: string,
    timeoutMs: number,
    pollMs = 100,
  ): Promise<RunnerTaskResult | undefined> {
    const deadline = Date.now() + Math.max(0, timeoutMs);
    for (;;) {
      const task = this.getTask(taskId);
      if (!task) return undefined;
      if (task.state === 'done') return task.result;
      if (task.state === 'suspended') return undefined; // 设备离线 → 挂起，等上线续做
      const remaining = deadline - Date.now();
      if (remaining <= 0) return undefined;
      await sleep(Math.min(pollMs, remaining));
    }
  }

  // --- 任务队列 ---

  /** 入队一个待执行任务 */
  enqueue(task: {
    id: string;
    kind: RunnerTaskKind;
    spec: Record<string, unknown>;
    env?: Record<string, string>;
    timeoutMs?: number;
    ticketId?: string;
    threadId?: string;
  }): RunnerTask {
    const ts = this.now();
    this.db
      .prepare(
        `INSERT INTO runner_tasks (id, kind, spec, env, timeout_ms, ticket_id, thread_id, state, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           kind = excluded.kind, spec = excluded.spec, env = excluded.env,
           timeout_ms = excluded.timeout_ms, ticket_id = excluded.ticket_id,
           thread_id = excluded.thread_id, state = 'queued', updated_at = excluded.updated_at`,
      )
      .run(
        task.id,
        task.kind,
        encode(task.spec),
        encode(task.env ?? {}),
        task.timeoutMs ?? 600_000,
        task.ticketId ?? null,
        task.threadId ?? null,
        ts,
        ts,
      );
    return this.getTask(task.id)!;
  }

  getTask(id: string): RunnerTask | undefined {
    const row = this.db.prepare('SELECT * FROM runner_tasks WHERE id = ?').get(id);
    return row ? taskFromRow(row as Record<string, unknown>) : undefined;
  }

  listTasks(state?: RunnerTaskState): RunnerTask[] {
    const rows = state
      ? this.db.prepare('SELECT * FROM runner_tasks WHERE state = ? ORDER BY created_at ASC').all(state)
      : this.db.prepare('SELECT * FROM runner_tasks ORDER BY created_at ASC').all();
    return rows.map((r) => taskFromRow(r as Record<string, unknown>));
  }

  /**
   * 领下一个任务：能力匹配 + 并发槽位够 + 最早的排队任务。
   * 租约到期仍未回报 → 由 sweep() 重新入队（设备还在线的情况）。
   */
  claimNext(runnerId: string): RunnerTask | undefined {
    const runner = this.get(runnerId);
    if (!runner || !runner.online) return undefined;

    const leased = this.db
      .prepare("SELECT count(*) c FROM runner_tasks WHERE runner_id = ? AND state = 'leased'")
      .get(runnerId) as { c: number };
    if (Number(leased.c) >= runner.capacity) return undefined;

    const candidates = this.listTasks('queued').filter((t) =>
      runner.capabilities.includes(t.kind),
    );
    const next = candidates[0];
    if (!next) return undefined;

    const ts = this.now();
    const leaseUntil = new Date(Date.parse(ts) + this.leaseMs).toISOString();
    this.db
      .prepare(
        "UPDATE runner_tasks SET state = 'leased', runner_id = ?, lease_until = ?, updated_at = ? WHERE id = ?",
      )
      .run(runnerId, leaseUntil, ts, next.id);
    return this.getTask(next.id);
  }

  /** 任务完成：回写 Ticket 结论 */
  async complete(taskId: string, result: RunnerTaskResult): Promise<RunnerTask | undefined> {
    const task = this.getTask(taskId);
    if (!task) return undefined;
    const ts = this.now();
    this.db
      .prepare("UPDATE runner_tasks SET state = 'done', result = ?, updated_at = ? WHERE id = ?")
      .run(encode(result), ts, taskId);
    await this.applyResult(
      task,
      result.outcome ?? (result.status === 'ok' ? 'passed' : 'blocked'),
      result.summary,
    );
    return this.getTask(taskId);
  }

  /** 任务失败：Ticket 记为受阻（blocked），不冒充通过 */
  async fail(taskId: string, summary: string): Promise<RunnerTask | undefined> {
    return this.complete(taskId, { status: 'error', summary });
  }

  /**
   * 巡检：
   * - 心跳超时的守护进程 → 离线；它租出的任务 → **挂起**（suspended）
   * - 在线但租约过期的任务 → 重新入队
   */
  async sweep(): Promise<{ suspended: number; requeued: number }> {
    const ts = this.now();
    const nowMs = Date.parse(ts);
    let suspended = 0;
    let requeued = 0;

    for (const runner of this.list()) {
      if (runner.online && nowMs - Date.parse(runner.lastSeenAt) > this.offlineMs) {
        this.db.prepare('UPDATE runners SET online = 0 WHERE id = ?').run(runner.id);
        const leased = this.listTasks('leased').filter((t) => t.runnerId === runner.id);
        for (const task of leased) {
          this.db
            .prepare("UPDATE runner_tasks SET state = 'suspended', updated_at = ? WHERE id = ?")
            .run(ts, task.id);
          await this.suspendTicket(task, '守护进程离线，任务挂起');
          suspended += 1;
        }
      }
    }

    // 在线守护进程的租约过期 → 重新入队
    for (const task of this.listTasks('leased')) {
      if (!task.leaseUntil) continue;
      if (nowMs - Date.parse(task.leaseUntil) <= 0) continue;
      const runner = task.runnerId ? this.get(task.runnerId) : undefined;
      if (runner && !runner.online) continue; // 离线的走挂起分支
      this.db
        .prepare(
          "UPDATE runner_tasks SET state = 'queued', runner_id = NULL, lease_until = NULL, updated_at = ? WHERE id = ?",
        )
        .run(ts, task.id);
      requeued += 1;
    }

    return { suspended, requeued };
  }

  /** 守护进程重新上线：把它此前被挂起的任务放回队列 */
  async resumeFor(runnerId: string): Promise<number> {
    const ts = this.now();
    const suspended = this.listTasks('suspended').filter((t) => t.runnerId === runnerId);
    for (const task of suspended) {
      this.db
        .prepare(
          "UPDATE runner_tasks SET state = 'queued', runner_id = NULL, lease_until = NULL, updated_at = ? WHERE id = ?",
        )
        .run(ts, task.id);
      await this.resumeTicket(task);
    }
    return suspended.length;
  }

  // --- Ticket 联动 ---

  private async suspendTicket(task: RunnerTask, reason: string): Promise<void> {
    if (!task.ticketId || !this.tickets) return;
    const ticket = await this.tickets.getTicket(task.ticketId);
    if (!ticket) return;
    ticket.status = 'suspended';
    ticket.suspendedReason = reason;
    ticket.updatedAt = this.now();
    await this.tickets.saveTicket(ticket);
  }

  private async resumeTicket(task: RunnerTask): Promise<void> {
    if (!task.ticketId || !this.tickets) return;
    const ticket = await this.tickets.getTicket(task.ticketId);
    if (!ticket || ticket.status !== 'suspended') return;
    ticket.status = 'open';
    ticket.suspendedReason = undefined;
    ticket.updatedAt = this.now();
    await this.tickets.saveTicket(ticket);
  }

  private async applyResult(
    task: RunnerTask,
    outcome: 'passed' | 'failed' | 'blocked' | 'inconclusive',
    summary: string,
  ): Promise<void> {
    if (!task.ticketId || !this.tickets) return;
    const ticket = await this.tickets.getTicket(task.ticketId);
    if (!ticket) return;
    ticket.status = 'ended';
    ticket.outcome = outcome;
    ticket.summary = summary;
    ticket.updatedAt = this.now();
    await this.tickets.saveTicket(ticket);
  }
}