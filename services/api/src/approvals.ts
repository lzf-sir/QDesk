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
  /**
   * 发起会话（仅会话面审批带）。
   * 带了它，`GET /sessions/:id/approvals` 就能只返回该会话的待确认——
   * 编排面审批不带 sessionId（它对应票据，与哪个会话无关）。
   */
  sessionId?: string;
}

/**
 * 审批状态。
 *
 * `expired` / `consumed` 是 M5 补上的两个终态：
 *   expired  —— 批准过了有效期（批一次不是永久放行）
 *   consumed —— 批准已经被用掉（批一次只放行一次执行）
 */
export type ApprovalStatus =
  | "pending"
  | "approved"
  | "rejected"
  | "timeout"
  | "expired"
  | "consumed";

export interface PendingApproval extends ApprovalRequest {
  id: string;
  status: ApprovalStatus;
  createdAt: string;
  decidedAt?: string;
  /** 有效期截止（ISO 8601）：过了这个点，批准自动作废 */
  expiresAt: string;
  /** 被消费掉的时间（一次性授权用完即止） */
  consumedAt?: string;
  /**
   * 一次性授权（会话面现场等待式批准）。
   *
   * 一次性批准**不能**被编排面复用：人当时批准的是「这一条动作」，
   * 不是「这个目标以后随便跑」。编排面要用，得在编排面重新批一次。
   */
  oneShot: boolean;
}

export interface ApprovalRegistryOptions {
  /** 等待决策的最长时间（毫秒），默认 120s */
  timeoutMs?: number;
  /** 批准的有效期（毫秒），默认 30 分钟 */
  ttlMs?: number;
  /** 编排事件出口（让审批在事件流里可见） */
  sink?: EventSink;
  now?: () => string;
}

export class ApprovalRegistry {
  private readonly pending = new Map<string, PendingApproval>();
  private readonly waiters = new Map<string, (decision: "approved" | "rejected") => void>();
  private readonly timeoutMs: number;
  private readonly ttlMs: number;
  private readonly sink?: EventSink;
  private readonly now: () => string;

  constructor(opts: ApprovalRegistryOptions = {}) {
    this.timeoutMs = opts.timeoutMs ?? 120_000;
    this.ttlMs = opts.ttlMs ?? 30 * 60_000;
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
    // 等待式批准是**一次性**的：人当时批准的是这一条动作，
    // 不是「这个目标以后随便跑」。
    const record = this.register(req, { oneShot: true });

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
  register(req: ApprovalRequest, opts: { oneShot?: boolean } = {}): PendingApproval {
    const id = `apr-${randomUUID()}`;
    const createdAt = this.now();
    const base = Date.parse(createdAt);
    const record: PendingApproval = {
      ...req,
      id,
      status: "pending",
      createdAt,
      expiresAt: new Date((Number.isFinite(base) ? base : Date.now()) + this.ttlMs).toISOString(),
      oneShot: opts.oneShot ?? false,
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
   * 这个目标有没有**有效的**批准。
   *
   * 三条限制，缺一不可：
   *   ① 没过有效期 —— 批一次不是永久放行
   *   ② 不是一次性批准 —— 会话面的现场批准不复用到编排面
   *   ③ 还没被消费掉 —— 批一次只放行一次执行
   *
   * 编排面重跑生产任务时查它：批过了才发请求，没批过就还停着。
   */
  approvedFor(target: string): boolean {
    return this.findUsable(target, this.now()) !== undefined;
  }

  /**
   * 消费一次批准：批一次只放行一次执行。
   *
   * 「批一次生产环境就永久放行」是 M5 修掉的漏洞之一——
   * 批准是**一次性的授权**，不是永久通行证。
   */
  consume(target: string): boolean {
    const now = this.now();
    const record = this.findUsable(target, now);
    if (!record) return false;
    record.status = "consumed";
    record.consumedAt = now;
    record.decidedAt = now;
    this.sink?.publish({
      type: "approval_decided",
      payload: { approvalId: record.id, decision: "consumed", target },
    });
    return true;
  }

  /** 找一条「现在还能用」的批准（过期了就地作废） */
  private findUsable(target: string, now: string): PendingApproval | undefined {
    for (const record of this.pending.values()) {
      if (record.target !== target) continue;
      if (record.status !== "approved") continue;
      if (record.oneShot) continue;
      if (this.isExpired(record, now)) {
        this.expire(record, now);
        continue;
      }
      return record;
    }
    return undefined;
  }

  private isExpired(record: PendingApproval, now: string): boolean {
    const at = Date.parse(now);
    const until = Date.parse(record.expiresAt);
    if (!Number.isFinite(at) || !Number.isFinite(until)) return false;
    return at >= until;
  }

  /** 批准过期：就地作废，并在事件流里说清楚 */
  private expire(record: PendingApproval, now: string): void {
    record.status = "expired";
    record.decidedAt = now;
    this.sink?.publish({
      type: "approval_decided",
      payload: { approvalId: record.id, decision: "expired", target: record.target },
    });
  }

  /** 待确认列表 */
  list(): PendingApproval[] {
    return [...this.pending.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  get(id: string): PendingApproval | undefined {
    return this.pending.get(id);
  }
}