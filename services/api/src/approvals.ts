/**
 * 人工确认登记簿：不可逆动作（生产环境请求、对外提交）必须经它。
 *
 * 两种用法，对应两种现场：
 *   request  —— **等待**（会话面：人在线，模型等着；人点了才继续）
 *   register —— **只登记**（编排面：一条 CI 失败不能把 webhook 挂住两分钟；
 *               登记完就返回，人批了再重跑那张票）
 *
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

  /**
   * 登记一条待确认并**等待**决策。
   *
   * 等待是有代价的：调用方（HTTP 请求/Worker）会挂住。
   * 队列里的活要用 register()，别用这个。
   */
  request(req: ApprovalRequest): Promise<"approved" | "rejected"> {
    const record = this.register(req);

    return new Promise<"approved" | "rejected">((resolve) => {
      const timer = setTimeout(() => {
        this.waiters.delete(record.id);
        record.status = "timeout";
        record.decidedAt = this.now();
        this.sink?.publish({
          type: "approval_decided",
          payload: { approvalId: record.id, decision: "timeout" },
        });
        resolve("rejected");
      }, this.timeoutMs);
      timer.unref?.();

      this.waiters.set(record.id, (decision) => {
        clearTimeout(timer);
        record.status = decision;
        record.decidedAt = this.now();
        this.sink?.publish({
          type: "approval_decided",
          payload: { approvalId: record.id, decision },
        });
        resolve(decision);
      });
    });
  }

  /** 登记一条待确认，**不等待**决策（编排面用） */
  register(req: ApprovalRequest): PendingApproval {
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
    return record;
  }

  /** 给出决策 */
  decide(id: string, decision: "approved" | "rejected"): boolean {
    const waiter = this.waiters.get(id);
    if (waiter) {
      this.waiters.delete(id);
      waiter(decision);
      return true;
    }
    // 没有等待者 = 走的是 register() 路径：记下决策，等着人重跑
    const record = this.pending.get(id);
    if (record && record.status === "pending") {
      record.status = decision;
      record.decidedAt = this.now();
      this.sink?.publish({
        type: "approval_decided",
        payload: { approvalId: id, decision },
      });
      return true;
    }
    return false;
  }

  /**
   * 这个目标有没有被批准过。
   *
   * 编排面重跑生产任务时查它：批过了才发请求，没批过就还停着。
   */
  approvedFor(target: string): boolean {
    for (const record of this.pending.values()) {
      if (record.target === target && record.status === "approved") return true;
    }
    return false;
  }

  /** 待确认列表 */
  list(): PendingApproval[] {
    return [...this.pending.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  get(id: string): PendingApproval | undefined {
    return this.pending.get(id);
  }
}