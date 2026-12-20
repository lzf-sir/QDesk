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
  createRuleBasedAssessor,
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

/** 默认研判规则：把常见的测试事件映射成动作；未命中则保守忽略 */
export function defaultAssessor(): Assessor {
  return createRuleBasedAssessor({
    test_failed: { action: "open_ticket", reason: "CI 失败需复现与归因", kind: "attribute" },
    pr_opened: { action: "open_ticket", reason: "PR 打开需跑受影响回归", kind: "execute" },
    spec_changed: { action: "open_ticket", reason: "接口定义变更需重新生成用例", kind: "design" },
    doc_changed: { action: "open_ticket", reason: "需求变更需重估测试点", kind: "design" },
    regression_due: { action: "open_ticket", reason: "回归到期", kind: "execute" },
    defect_returned: { action: "open_ticket", reason: "缺陷回流需复核", kind: "attribute" },
    user_command: { action: "open_ticket", reason: "人工指令直接执行", kind: "execute" },
  });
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
  const workers = opts.workers ?? [createPlaceholderWorker()];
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