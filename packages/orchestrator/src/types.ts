/**
 * QDesk v2 编排领域模型。
 *
 * 对应 docs/superagent-design.md §4 的领域模型：
 *   Source → Trigger → Thread → Eval（两级过滤）→ Mandate → Ticket → Assignment → Subscription
 *
 * 角色隔离在类型层面成立：Source 只能上报事件，Router 只能分派，
 * Worker 只能汇报给 Router（不直接对话用户）。
 */

/** 三大工作台 = Worker 族（执行角色），v2 起可挂在同一 Thread 下 */
export type Workbench = 'functional' | 'api' | 'ui-automation';

export const WORKBENCHES: readonly Workbench[] = ['functional', 'api', 'ui-automation'];

/** 事件源：只负责上报，不可执行 */
export type TriggerSource =
  | 'ci'
  | 'git'
  | 'pr'
  | 'requirement'
  | 'openapi'
  | 'schedule'
  | 'im'
  | 'manual'
  | 'defect';

export type TriggerType =
  | 'build_failed'
  | 'test_failed'
  | 'pr_opened'
  | 'pr_comment'
  | 'doc_changed'
  | 'spec_changed'
  | 'schedule_tick'
  | 'user_command'
  | 'regression_due'
  | 'defect_returned'
  /**
   * 功能测试台的**人工执行结果回填**（M4）。
   *
   * 为什么单开一个事件类型，而不是把结果塞进 doc_changed 的正文里：
   * 「需求变了」与「人跑完了」是**两件事**，发生在两个时间点，
   * 混在一个事件里就分不清哪个结论对应哪一次输入。
   * 分开之后，结果事件靠 threadKey 找回同一条线索上的需求与用例。
   */
  | 'test_result';

// ---------------------------------------------------------------------------
// Trigger：不可变事件，幂等单元
// ---------------------------------------------------------------------------

export interface Trigger {
  /** 全局唯一 ID（'trg-' 前缀），链式召回的锚点 */
  id: string;
  source: TriggerSource;
  type: TriggerType;
  /** 幂等键：同一事件重复投递只处理一次 */
  idempotencyKey: string;
  /** 归属 Thread 的业务键（如 'feature:login'、'pr:128'、'suite:regression'） */
  threadKey: string;
  title: string;
  /**
   * 事件正文。
   * ⚠️ 不可信内容：可能携带提示词注入。进入上下文时必须标记为数据而非指令。
   */
  body: string;
  /** ISO 8601 */
  at: string;
  labels?: Record<string, string>;
}

// ---------------------------------------------------------------------------
// Thread：连续事件的容器，跨工作台聚合的锚点
// ---------------------------------------------------------------------------

export type ThreadStatus = 'open' | 'ended';

export interface Thread {
  /** 全局唯一 ID（'thr-' 前缀） */
  id: string;
  /** 业务键，唯一 */
  key: string;
  title: string;
  status: ThreadStatus;
  createdAt: string;
  updatedAt: string;
  /** 按时间序排列的触发器 ID */
  triggerIds: string[];
  /** 挂在本 Thread 下的任务 ID */
  ticketIds: string[];
  /** 订阅本 Thread 的 Worker（直通依据；多对多） */
  subscriberWorkerIds: string[];
}

// ---------------------------------------------------------------------------
// Mandate：授权票据（把审批红线变成可下发的授权）
// ---------------------------------------------------------------------------

/**
 * 授权强度。`external` 强度**不存在自动执行路径**——对外提交必须人工确认，
 * 这是代码级保证，不是提示词约定。
 */
export type MandateIntensity = 'read' | 'write' | 'execute' | 'external';

export interface Mandate {
  id: string;
  /** 允许的范围（路径、接口、页面、仓库…） */
  scope: string[];
  intensity: MandateIntensity;
  /** 策略版本：策略变更后旧票据失效，便于审计 */
  policyVersion: string;
}

// ---------------------------------------------------------------------------
// Ticket：授权工作单位，有终态才能被追踪与验收
// ---------------------------------------------------------------------------

export type TicketKind = 'design' | 'execute' | 'attribute' | 'report';
export type TicketStatus = 'open' | 'ended' | 'suspended';

export interface Ticket {
  /** 全局唯一 ID（'tkt-' 前缀） */
  id: string;
  threadId: string;
  title: string;
  kind: TicketKind;
  status: TicketStatus;
  mandateId: string;
  /** 责任 Worker（Assignment） */
  assignee?: string;
  /** 触发本次任务的 Trigger */
  triggerId?: string;
  createdAt: string;
  updatedAt: string;
  /** 挂起原因（设备离线等） */
  suspendedReason?: string;
  // —— 收束时的结论（Worker 汇报的事实）——
  /** 结论状态：Worker 判定 */
  outcome?: WorkerOutcome;
  /** 一句话结论 */
  summary?: string;
  /** 需要人决策（看板「待办」的来源） */
  needsHuman?: boolean;
  /** 需要人决策时抛给人的问题 */
  question?: string;
}

// ---------------------------------------------------------------------------
// Worker：隔离执行体
// ---------------------------------------------------------------------------

/** 带来源的事实：模型断言必须可追溯 */
export interface Fact {
  statement: string;
  /** 来源：工具名、事件 ID、文档路径… */
  source: string;
  at?: string;
}

export interface ArtifactRef {
  kind: 'table' | 'json' | 'diff' | 'trace' | 'screenshot' | 'video' | 'dom' | 'report' | 'script';
  name: string;
  /** 引用（本地路径、URL 或 ID），不是内容本身 */
  uri?: string;
  summary?: string;
}

export type WorkerOutcome = 'passed' | 'failed' | 'blocked' | 'inconclusive';

/**
 * Worker 的进展上报（给 Watchdog 看）。
 *
 * 为什么需要它：Watchdog 要判断「这个 Worker 是不是卡死了」，
 * 光看「开始了多久」不够——一个正在推进的长任务和一个原地打转的任务，
 * 从外面看都是「跑了很久」。只有 Worker 自己知道它有没有在动。
 */
export interface WorkerProgress {
  /** 最近的工具调用指纹（同样的指纹反复出现 = 原地打转） */
  calls?: string[];
  /** 最近一次有实质进展的时间（ISO 8601） */
  lastProgressAt?: string;
}

export interface WorkerReport {
  /** 给 Router 的一句话结论 */
  summary: string;
  outcome: WorkerOutcome;
  facts?: Fact[];
  artifacts?: ArtifactRef[];
  /** 需要人决策时为 true，Router 负责决定如何打扰人 */
  needsHuman?: boolean;
  /** 需要人决策时抛给人的问题 */
  question?: string;
  /** 进展痕迹（可选）：Worker 报告自己跑过哪些调用 */
  progress?: WorkerProgress;
}

/**
 * Worker 执行时的上下文：让 Worker 能**报告进展**。
 *
 * 这是 Watchdog 的观察窗口。没有它，Watchdog 只能看见
 * 「任务开始了、还没结束」，分不清「在推进」与「卡死」。
 */
export interface WorkerExecutionContext {
  /** 报告一次进展（工具调用指纹 / 最近进展时间） */
  reportProgress(progress: WorkerProgress): void;
}

/** Worker 执行一个 Ticket 的入口。实现方不得直接对话用户。 */
export interface WorkerRuntime {
  readonly id: string;
  readonly workbench: Workbench;
  /**
   * 执行任务并汇报事实。实现必须自行处理超时与错误上报。
   * mandate（授权票据）对不需要权限边界的 Worker 可以不接。
   *
   * `ctx` 是可选的进展上报通道：不实现也不影响执行，
   * 但实现了 Watchdog 就能看出「卡死」与「在推进」的区别。
   */
  execute(
    ticket: Ticket,
    trigger: Trigger,
    mandate?: Mandate,
    ctx?: WorkerExecutionContext,
  ): Promise<WorkerReport>;
}

// ---------------------------------------------------------------------------
// 两级过滤（Eval）
// ---------------------------------------------------------------------------

/** Fast Path 判定结果 */
export type GateVerdict = 'accept' | 'drop';

export interface GateDecision {
  verdict: GateVerdict;
  /** 命中的规则名（便于审计「为什么这条没被处理」） */
  rule: string;
  reason?: string;
}

/** Slow Path 语义研判的动作 */
export type AssessmentAction =
  | 'open_ticket'   // 值得开新任务
  | 'ignore'        // 不值得打扰人（已知 flaky / 已知缺陷 / 重复）
  | 'attach'        // 挂到已有 Thread，不开新任务
  | 'passthrough';  // 已订阅，直通 Worker（Router 不参与）

export interface Assessment {
  action: AssessmentAction;
  reason: string;
  /** action=open_ticket 时建议的任务类型 */
  kind?: TicketKind;
  /** action=attach 时的目标 Thread 键 */
  threadKey?: string;
  /** 建议的 Worker 族；不指定则由 Router 按 Thread 订阅关系决定 */
  workbench?: Workbench;
}

/** 语义层研判器：由 LLM 实现，接口保持可替换以便离线测试 */
export interface SlowPathAssessor {
  assess(trigger: Trigger, context: AssessmentContext): Promise<Assessment>;
}

/** 研判时可用的上下文（Router 的全局视图摘要） */
export interface AssessmentContext {
  /** 已知 Thread 键 */
  knownThreadKeys: string[];
  /** 已知事实摘要（如「该断言历史上 flaky」） */
  knownFacts: string[];
  /** 已处理的幂等键 */
  seenIdempotencyKeys: string[];
}

// ---------------------------------------------------------------------------
// 编排事件（全局事件流，v2 契约）
// ---------------------------------------------------------------------------

export type OrchestratorEventType =
  | 'trigger_received'
  | 'ticket_opened'
  | 'ticket_closed'
  | 'dispatched'
  | 'notify'
  | 'watchdog'
  // —— 审批（生产环境等不可逆动作）——
  | 'approval_requested'
  | 'approval_decided';

export interface OrchestratorEvent {
  /** 全局单调递增序号 */
  seq: number;
  ts: string;
  type: OrchestratorEventType;
  threadId?: string;
  ticketId?: string;
  triggerId?: string;
  payload: Record<string, unknown>;
}

/** 事件发布端 */
export interface EventSink {
  publish(event: Omit<OrchestratorEvent, 'seq' | 'ts'> & { ts?: string }): void;
}

// ---------------------------------------------------------------------------
// 渠道（多信道带宽匹配）
// ---------------------------------------------------------------------------

export type Channel = 'board' | 'im' | 'email' | 'ci' | 'defect';

/** IM 渠道单次回复的硬上限（词） */
export const IM_WORD_LIMIT = 100;