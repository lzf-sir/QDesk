/**
 * 编排内核接线（v2）。
 *
 * 把 Super-agent 的双层架构接到服务层：Router 常驻、Worker 隔离执行。
 * 触发源（CI / PR / 需求 / OpenAPI / 定时 / 人工）以 Trigger 形式进入，
 * 经过 Fast Path 滤噪 → 语义层研判 → 开票分派 → Worker 执行 → 汇报。
 *
 * 依赖方向：本文件只依赖 orchestrator 的**接口**，Worker 实现可替换。
 */
import {
  EventLog,
  InMemoryOrchestratorStore,
  Router,
  policyAssessor,
  type Assessor,
  type EventSink,
  type GateContext,
  type OrchestratorStore,
  type Ticket,
  type Trigger,
  type WorkerReport,
  type WorkerRuntime,
  type Workbench,
} from "orchestrator";
import {
  createApiStateRegistry,
  createApiWorker,
  type ApiStateRegistry,
  type ApiWorkbenchDeps,
  type ApprovalRequester,
} from "@qdesk/api-workbench";
import {
  createUiWorker,
  type UiApprovalRequester,
  type UiEnvName,
  type UiRunnerGateway,
} from "@qdesk/ui-automation";
import {
  createFunctionalStateRegistry,
  createFunctionalWorker,
  type FunctionalStateRegistry,
} from "@qdesk/functional-workbench";

export interface OrchestratorBundle {
  router: Router;
  store: OrchestratorStore;
  log: EventLog;
  workers: WorkerRuntime[];
}

/**
 * M1 占位 Worker：真实工作台工具集尚未接入，这里如实汇报「未执行」，
 * 绝不伪造测试结果（红线：不发明测试结果）。
 */
export function createPlaceholderWorker(
  id = "wk-placeholder",
  workbench: Workbench = "api",
): WorkerRuntime {
  return {
    id,
    workbench,
    async execute(ticket: Ticket, trigger: Trigger): Promise<WorkerReport> {
      return {
        summary: `（M1 占位）${workbench} 工具集尚未接入，未执行：${ticket.title}`,
        outcome: "inconclusive",
        facts: [{ statement: "任务未执行：工作台工具集未接入", source: "placeholder-worker" }],
        needsHuman: true,
        question: "该工作台工具集接入了吗？",
      };
    },
  };
}

export interface ApiWorkerOptions {
  /** 人工确认通道（生产环境执行必需） */
  approval?: ApprovalRequester;
  env?: ApiWorkbenchDeps["env"];
  secrets?: Record<string, string>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** 现场登记表；缺省新建一个（按 Thread 隔离） */
  registry?: ApiStateRegistry;
}

/**
 * 接口测试台 Worker 族：跑**真实工具链**（import_openapi → generate_cases →
 * run_cases → get_report），不是占位实现。
 *
 * 状态按 Thread 隔离：一条线索（feature:login）有自己的用例集与报告，
 * 不会与另一条线索串味。
 */
export function createApiWorkers(
  opts: ApiWorkerOptions = {},
): { workers: WorkerRuntime[]; registry: ApiStateRegistry } {
  const registry = opts.registry ?? createApiStateRegistry();
  const worker = createApiWorker({
    id: "wk-api-1",
    stateFor: (threadId: string) => registry.get(threadId),
    approval: opts.approval,
    env: opts.env,
    secrets: opts.secrets,
    fetchImpl: opts.fetchImpl,
    timeoutMs: opts.timeoutMs,
  });
  return { workers: [worker], registry };
}

export interface UiWorkerOptions {
  /** 端侧网关（状态层的 RunnerRegistry 直接满足这个接口） */
  runner: UiRunnerGateway;
  id?: string;
  /** 等端侧回报的时限（毫秒） */
  waitTimeoutMs?: number;
  /** 下发给端侧的任务时限（毫秒） */
  taskTimeoutMs?: number;
  /** 人工确认通道（生产环境红线必需） */
  approval?: UiApprovalRequester;
  /** 缺省目标环境 */
  env?: UiEnvName;
  /** 凭据引用（引用 → 真值由端侧解析） */
  secrets?: Record<string, string>;
}

/**
 * UI 自动化台 Worker 族：**服务端不跑浏览器**。
 *
 * 它只做三件事——判断能不能跑（红线）、把结构化用例下发给端侧、等回报。
 * 浏览器、内网、真实凭据全在端侧（计算↔环境分离）。
 */
export function createUiWorkers(opts: UiWorkerOptions): { workers: WorkerRuntime[] } {
  const worker = createUiWorker({
    runner: opts.runner,
    id: opts.id ?? "wk-ui-1",
    waitTimeoutMs: opts.waitTimeoutMs,
    taskTimeoutMs: opts.taskTimeoutMs,
    approval: opts.approval,
    env: opts.env,
    secrets: opts.secrets,
  });
  return { workers: [worker] };
}

export interface FunctionalWorkerOptions {
  id?: string;
  /** 现场登记表；缺省新建一个（按 Thread 隔离） */
  registry?: FunctionalStateRegistry;
}

/**
 * 功能测试台 Worker 族：需求 → 测试点 → 用例 → 归因 → 缺陷草稿。
 *
 * 状态按 Thread 隔离：一条线索一份现场，
 * 需求、测试点、用例、结果、缺陷草稿都不与别的线索串味。
 */
export function createFunctionalWorkers(
  opts: FunctionalWorkerOptions = {},
): { workers: WorkerRuntime[]; registry: FunctionalStateRegistry } {
  const registry = opts.registry ?? createFunctionalStateRegistry();
  const worker = createFunctionalWorker({
    id: opts.id ?? "wk-functional-1",
    stateFor: (threadId: string) => registry.get(threadId),
  });
  return { workers: [worker], registry };
}

/**
 * 默认研判规则：把常见的测试事件映射成动作；未命中则保守忽略。
 *
 * 规则本体在 orchestrator 包里（内核的默认行为），服务层只是引用它——
 * 这样评测包与服务层用的是**同一份**策略，评测结果才有意义。
 */
export function defaultAssessor(): Assessor {
  return policyAssessor();
}

export interface CreateOrchestratorOptions {
  workers?: WorkerRuntime[];
  assessor?: Assessor;
  gateContext?: GateContext;
  /** 状态层（存算分离）：缺省内存实现 */
  store?: OrchestratorStore;
  /** 编排事件出口（缺省内部 EventLog） */
  sink?: EventSink;
}

export function createOrchestrator(opts: CreateOrchestratorOptions = {}): OrchestratorBundle {
  const store = opts.store ?? new InMemoryOrchestratorStore();
  const log = opts.sink instanceof EventLog ? opts.sink : new EventLog();
  const workers = opts.workers ?? createApiWorkers().workers;
  const router = new Router({
    store,
    workers,
    assessor: opts.assessor ?? defaultAssessor(),
    sink: log,
    gateContext: opts.gateContext,
  });
  return { router, store, log, workers };
}

let triggerCounter = 0;

/** 把请求体解析成 Trigger；缺字段返回 null（调用方回 400） */
export function parseTrigger(
  body: unknown,
  now: () => string = () => new Date().toISOString(),
): Trigger | null {
  if (typeof body !== "object" || body === null) return null;
  const b = body as Record<string, unknown>;
  const str = (v: unknown): string | undefined =>
    typeof v === "string" && v.trim().length > 0 ? v : undefined;

  const source = str(b.source);
  const type = str(b.type);
  const threadKey = str(b.threadKey);
  const title = str(b.title);
  const bodyText = typeof b.body === "string" ? b.body : "";
  if (!source || !type || !threadKey || !title) return null;

  const labels =
    typeof b.labels === "object" && b.labels !== null
      ? (Object.fromEntries(
          Object.entries(b.labels as Record<string, unknown>).filter(([, v]) => typeof v === "string"),
        ) as Record<string, string>)
      : undefined;

  triggerCounter += 1;
  return {
    id: str(b.id) ?? `trg-http-${triggerCounter}`,
    source: source as Trigger["source"],
    type: type as Trigger["type"],
    idempotencyKey: str(b.idempotencyKey) ?? str(b.id) ?? `${threadKey}:${type}:${title}`,
    threadKey,
    title,
    body: bodyText,
    at: str(b.at) ?? now(),
    ...(labels ? { labels } : {}),
  };
}