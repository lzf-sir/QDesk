/**
 * 人工确认登记簿：不可逆动作（生产环境请求、对外提交）必须经它。
 *
 * 机制：请求方登记一条待确认并**等待**；客户端调用决策接口给出批准/拒绝。
 * 超时未决 → 视为拒绝（保守默认：宁可不做，不可乱做）。
 */
import { randomUUID } from "node:crypto";
import type { EventSink } from "orchestrator";

export interface ApprovalRequest {
  action: string;
  target: string;
  detail: string;
}

export interface PendingApproval extends ApprovalRequest {
  id: string;
  status: "pending" | "approved" | "rejected" | "timeout";
  createdAt: string;
  decidedAt?: string;
}

export interface ApprovalRegistryOptions {
  /** 等待决策的最长时间（毫秒），默认 120s */
  timeoutMs?: number;
  /** 编排事件出口（让审批在事件流里可见） */
  sink?: EventSink;
  now?: () => string;
}

export class ApprovalRegistry {
  private readonly pending = new Map<string, PendingApproval>();
  private readonly waiters = new Map<string, (decision: "approved" | "rejected") => void>();
  private readonly timeoutMs: number;
  private readonly sink?: EventSink;
  private readonly now: () => string;

  constructor(opts: ApprovalRegistryOptions = {}) {
    this.timeoutMs = opts.timeoutMs ?? 120_000;
    this.sink = opts.sink;
    this.now = opts.now ?? (() => new Date().toISOString());
  }

  /** 登记一条待确认并等待决策 */
  request(req: ApprovalRequest): Promise<"approved" | "rejected"> {
    const id = `apr-${randomUUID()}`;
    const record: PendingApproval = {
      ...req,
      id,
      status: "pending",
      createdAt: this.now(),
    };
    this.pending.set(id, record);
    this.sink?.publish({
      type: "approval_requested",
      payload: { approvalId: id, action: req.action, target: req.target, detail: req.detail },
    });

    return new Promise<"approved" | "rejected">((resolve) => {
      const timer = setTimeout(() => {
        this.waiters.delete(id);
        record.status = "timeout";
        record.decidedAt = this.now();
        this.sink?.publish({
          type: "approval_decided",
          payload: { approvalId: id, decision: "timeout" },
        });
        resolve("rejected");
      }, this.timeoutMs);
      timer.unref?.();

      this.waiters.set(id, (decision) => {
        clearTimeout(timer);
        record.status = decision;
        record.decidedAt = this.now();
        this.sink?.publish({
          type: "approval_decided",
          payload: { approvalId: id, decision },
        });
        resolve(decision);
      });
    });
  }

  /** 给出决策 */
  decide(id: string, decision: "approved" | "rejected"): boolean {
    const waiter = this.waiters.get(id);
    if (!waiter) return false;
    this.waiters.delete(id);
    waiter(decision);
    return true;
  }

  /** 待确认列表 */
  list(): PendingApproval[] {
    return [...this.pending.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  get(id: string): PendingApproval | undefined {
    return this.pending.get(id);
  }
}