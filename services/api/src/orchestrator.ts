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