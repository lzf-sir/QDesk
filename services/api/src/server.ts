/**
 * QDesk 服务层 REST 接口（Fastify）。
 *
 * 路由（v1 会话面）：
 * - GET    /health                       健康检查
 * - POST   /sessions                     创建会话（body.workbench 必填）
 * - GET    /sessions?workbench=<id>      按工作台列会话（每台列表独立）
 * - GET    /sessions/:id                 取单个会话（含消息历史）
 * - POST   /sessions/:id/messages        发送消息 → createAgent().run() → Event[]（契约事件流）
 *
 * 路由（v2 编排面，Super-agent 双层架构）：
 * - POST   /triggers                     事件进入（CI/PR/需求/OpenAPI/定时/人工）→ 两级过滤
 * - GET/POST /orchestrator/flush          批处理：积压 Trigger 合并成一次语义层研判
 * - GET    /threads                      任务看板：列出 Thread
 * - GET    /threads/:id                  Thread 详情（含 Ticket）
 * - POST   /threads/:id/subscribe        Worker 订阅 Thread（订阅直通的依据）
 * - GET    /events                       编排事件流（SSE，看板实时刷新）
 *
 * 存储与 provider 均通过依赖注入留缝：M1 默认内存存储 + 环境变量选 provider，
 * 后续换存储/接任务队列只改注入，不改路由。
 */
import Fastify, { type FastifyInstance } from "fastify";
import { createAgent, type Budget, type Event, type ToolDef } from "agent-core";
import type { Provider } from "@qdesk/providers";
import {
  InMemorySessionStore,
  type AppendMessageInput,
  type SessionStore,
} from "./store.js";
import {
  createMockApiFlow,
  createMockFunctionalFlow,
  createMockUiFlow,
  createProviderFromEnv,
  envProviderFactory,
  type ProviderFactory,
} from "./provider.js";
import {
  SYSTEM_PROMPTS,
  WORKBENCH_IDS,
  isWorkbenchId,
  type WorkbenchId,
} from "./types.js";
import {
  createApiWorkers,
  createFunctionalWorkers,
  createOrchestrator,
  createUiWorkers,
  parseTrigger,
  type OrchestratorBundle,
} from "./orchestrator.js";
import {
  buildWorkerIndex,
  summarizeThreadWorkbenches,
  summarizeThreads,
} from "./threadSummary.js";
import {
  ciFailureToTrigger,
  parseCiFailure,
  type EventSink,
  type IngestOutcome,
} from "orchestrator";
import { createAssessor } from "./assessor.js";
import { ApprovalRegistry } from "./approvals.js";
import { LiveFrameHub } from "./liveFrames.js";
import {
  createApiTools,
  createApiWorkbenchState,
  type ApiWorkbenchState,
} from "@qdesk/api-workbench";
import {
  createFunctionalTools,
  createFunctionalWorkbenchState,
  type FunctionalWorkbenchState,
} from "@qdesk/functional-workbench";
import { createUiTools } from "@qdesk/ui-automation";
import { createStateLayer, type StateLayer } from "./state.js";
import type { RunnerTaskKind } from "@qdesk/state";
import { randomUUID } from "node:crypto";

export interface BuildServerOptions {
  /** 缺省 InMemorySessionStore（M1）。 */
  store?: SessionStore;
  /** 缺省按环境变量选 provider；每条消息调用一次。 */
  providerFactory?: ProviderFactory;
  /** fastify logger 开关；测试缺省关闭。 */
  logger?: boolean;
  /** 缺省创建默认编排内核（Router + 占位 Worker）；可注入替换。 */
  orchestrator?: OrchestratorBundle;
  /** 状态层（存算分离）；缺省按 QDESK_STATE_DB 选择 SQLite 或内存。 */
  state?: StateLayer;
}

interface SessionBody {
  workbench?: unknown;
  title?: unknown;
}

interface MessageBody {
  content?: unknown;
}

/** 运行预算（契约 Budget）：对齐 M1 默认熔断值。 */
const BUDGET: Budget = {
  maxSteps: 20,
  stepTimeoutMs: 30_000,
  totalTimeoutMs: 600_000,
  maxTokens: 200_000,
};

/**
 * 从事件流提取最终文本：report.summary > assistant message.text >
 * error 描述 > 空串（契约保证 report 与 assistant message 互斥收束）。
 */
export function finalTextOf(events: readonly Event[]): string {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e.type === "report") return String(e.payload.summary ?? "");
    if (e.type === "message" && e.payload.role === "assistant") {
      return String(e.payload.text ?? "");
    }
  }
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i].type === "error") {
      return `运行失败：${String(events[i].payload.code)} ${String(events[i].payload.message)}`;
    }
  }
  return "";
}

export function buildServer(opts: BuildServerOptions = {}): FastifyInstance {
  const store = opts.store ?? new InMemorySessionStore();
  const providerFactory = opts.providerFactory ?? envProviderFactory;
  /**
   * provider 选择：注入了工厂就用工厂（测试可注入）；
   * 否则——有 key 用真实接口；无 key 时**三台各走自己的 mock 剧本**：
   *   接口台 import_openapi → generate_cases → run_cases → get_report（M2）
   *   功能台 import_requirement → … → get_report（M4）
   *   UI 台 list_runners / run_ui_cases（M3）
   * 于是没有 key 也能完整跑通每台的真工具链。
   */
  const providerFor = (workbench: WorkbenchId): Provider => {
    if (opts.providerFactory) return opts.providerFactory();
    if (process.env.QDESK_API_KEY?.trim()) return createProviderFromEnv();
    switch (workbench) {
      case "api":
        return createMockApiFlow();
      case "functional":
        return createMockFunctionalFlow();
      case "ui-automation":
        return createMockUiFlow();
    }
  };
  const ownsState = !opts.state;
  const state = opts.state ?? createStateLayer();

  /**
   * 人工确认登记簿：编排面与工作台共用一条通道。
   *
   * 顺序上有个小循环：审批要往编排事件流里发事件，而编排器里又装着
   * 需要审批通道的 Worker。用一层可变引用解开——先建审批簿（暂不发事件），
   * 编排器建好后把出口接上。
   */
  let eventSink: EventSink = { publish: () => {} };
  const approvals = new ApprovalRegistry({
    sink: { publish: (event) => eventSink.publish(event) },
  });

  /**
   * 编排面的人工确认通道（接口台与 UI 台共用一条）。
   *
   * 编排面**不阻塞**：登记待确认即可，人批了再重跑那张票。
   * 一条 CI 失败不能把 webhook 挂住两分钟——那是会话面的做法。
   */
  const approvalChannel = {
    request: async (req: { action: string; target: string; detail: string }) => {
      approvals.register(req);
      return "rejected" as const;
    },
    register: (req: { action: string; target: string; detail: string }) => approvals.register(req),
    approvedFor: (target: string) => approvals.approvedFor(target),
    // 批准一次性：批一次只放行一次执行
    consume: (target: string) => approvals.consume(target),
  };

  const orchestrator =
    opts.orchestrator ??
    createOrchestrator({
      store: state.store,
      assessor: createAssessor({ providerFactory }),
      // 缺省 Worker 族 = 接口测试台（真实工具链）+ UI 自动化台（端侧执行），
      // 每条 Thread 一份现场
      workers: [
        ...createApiWorkers({ approval: approvalChannel }).workers,
        // UI 台：服务端不跑浏览器，只下发任务、等端侧回报
        ...createUiWorkers({ runner: state.runner, approval: approvalChannel }).workers,
        // 功能台：需求 → 测试点 → 用例 → 缺陷草稿（执行者是人，不自动执行）
        ...createFunctionalWorkers().workers,
      ],
    });
  eventSink = orchestrator.log;
  const app = Fastify({ logger: opts.logger ?? false });

  // 工具注册表：按工作台注册，**三台都有真实工具**（接口台 M2、功能台 M4、UI 台 M3）。
  // 会话状态按会话隔离：接口台的用例集、功能台的需求/用例互不串味。
  const workbenchStates = new Map<string, ApiWorkbenchState>();
  const stateFor = (sessionId: string): ApiWorkbenchState => {
    let state = workbenchStates.get(sessionId);
    if (!state) {
      state = createApiWorkbenchState();
      workbenchStates.set(sessionId, state);
    }
    return state;
  };

  const functionalStates = new Map<string, FunctionalWorkbenchState>();
  const functionalStateFor = (sessionId: string): FunctionalWorkbenchState => {
    let state = functionalStates.get(sessionId);
    if (!state) {
      state = createFunctionalWorkbenchState();
      functionalStates.set(sessionId, state);
    }
    return state;
  };

  const toolsFor = (workbench: WorkbenchId, sessionId: string): ToolDef[] => {
    if (workbench === "api") {
      return createApiTools({
        state: stateFor(sessionId),
        secrets: {},
        approval: {
          // 带上 sessionId：会话面审批按会话隔离（M5 的 target 统一不受影响）
          request: async (req) => approvals.request({ ...req, sessionId }),
        },
      });
    }
    if (workbench === "functional") {
      return createFunctionalTools({ state: functionalStateFor(sessionId) });
    }
    if (workbench === "ui-automation") {
      return createUiTools({
        runner: state.runner,
        secrets: {},
        approval: {
          request: async (req) => approvals.request({ ...req, sessionId }),
        },
      });
    }
    return [];
  };

  // 容忍空 JSON 体：POST /orchestrator/flush 这类无请求体的操作不该被 415 拦下，
  // 顺带把畸形 JSON 的报错变成可读信息。
  app.addContentTypeParser(
    "application/json",
    { parseAs: "string" },
    (_req, body: string, done) => {
      const text = body.trim();
      if (text.length === 0) {
        done(null, {});
        return;
      }
      try {
        done(null, JSON.parse(text));
      } catch (err) {
        done(err as Error, undefined);
      }
    },
  );
  // 兜底解析器：无 Content-Type 的 POST（如 POST /orchestrator/flush 不带请求体）
  // 不该被 415 拦下；带体时按 JSON 解析。
  app.addContentTypeParser("*", { parseAs: "string" }, (_req, body: string, done) => {
    const text = body.trim();
    if (text.length === 0) {
      done(null, {});
      return;
    }
    try {
      done(null, JSON.parse(text));
    } catch (err) {
      done(err as Error, undefined);
    }
  });
  // 开发期 CORS：Web 壳（5173）要直接调编排面（3000）。
  // 不引第三方插件，手写最小实现；生产部署应收紧允许来源。
  app.addHook("onRequest", async (req, reply) => {
    reply.header("Access-Control-Allow-Origin", "*");
    reply.header("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
    reply.header("Access-Control-Allow-Headers", "content-type");
    if (req.method === "OPTIONS") {
      // 返回 reply 即终止链，避免继续走到路由处理器
      return reply.code(204).send();
    }
  });
  app.get("/health", async () => ({
    status: "ok",
    time: new Date().toISOString(),
  }));

  // ---- 会话 CRUD ----

  app.post<{ Body: SessionBody }>("/sessions", async (req, reply) => {
    const body = req.body ?? {};
    if (!isWorkbenchId(body.workbench)) {
      return reply.code(400).send({
        error: `workbench is required and must be one of: ${WORKBENCH_IDS.join(", ")}`,
      });
    }
    if (body.title !== undefined && typeof body.title !== "string") {
      return reply.code(400).send({ error: "title must be a string" });
    }
    const title =
      (typeof body.title === "string" && body.title.trim()) ||
      `${body.workbench} 会话 ${new Date().toISOString()}`;
    const session = await store.create({ workbench: body.workbench, title });
    return reply.code(201).send({ session });
  });

  app.get<{ Querystring: { workbench?: string } }>("/sessions", async (req, reply) => {
    const { workbench } = req.query;
    if (!isWorkbenchId(workbench)) {
      return reply.code(400).send({
        error: `workbench query is required and must be one of: ${WORKBENCH_IDS.join(", ")}`,
      });
    }
    const sessions = await store.list(workbench);
    return { sessions };
  });

  app.get<{ Params: { id: string } }>("/sessions/:id", async (req, reply) => {
    const session = await store.get(req.params.id);
    if (!session) return reply.code(404).send({ error: "session not found" });
    return { session };
  });

  // ---- 发送消息：POST → createAgent().run() → 收集 Event[] ----

  app.post<{ Params: { id: string }; Body: MessageBody }>(
    "/sessions/:id/messages",
    async (req, reply) => {
      const session = await store.get(req.params.id);
      if (!session) return reply.code(404).send({ error: "session not found" });

      const content = req.body?.content;
      if (typeof content !== "string" || content.trim() === "") {
        return reply.code(400).send({ error: "content is required and must be a non-empty string" });
      }

      const userMessage = await store.appendMessage(session.id, {
        role: "user",
        content,
      });

      // 收集 agent.run() 的完整事件流。agent-core 的迭代器从不向外抛异常
      // （内部错误一律转 error 事件）；这里只兜住 createAgent 的 fail-fast
      // 校验与 provider 工厂的配置错误（其消息只含环境变量名，不含 key）。
      let events: Event[];
      try {
        const agent = createAgent({
          workbench: session.workbench,
          systemPrompt: SYSTEM_PROMPTS[session.workbench],
          tools: toolsFor(session.workbench, session.id),
          provider: providerFor(session.workbench),
          budget: BUDGET,
        });
        events = [];
        for await (const ev of agent.run(content)) {
          events.push(ev);
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return reply.code(500).send({ error: `agent 启动失败：${message}` });
      }

      const assistantInput: AppendMessageInput = {
        role: "assistant",
        content: finalTextOf(events),
        events,
      };
      const assistantMessage = await store.appendMessage(session.id, assistantInput);

      return reply.send({
        message: assistantMessage,
        events,
      });
    },
  );

  // ---- 人工确认（不可逆动作） ----
  //
  // 会话面审批按会话隔离：带 sessionId 的记录只出现在自己的会话里；
  // 编排面审批（无 sessionId，对应票据）两面都可见——这正是 M5
  // 「审批 target 统一，会话面与编排面看到的是同一条待确认」的语义。

  app.get<{ Params: { id: string } }>("/sessions/:id/approvals", async (req, reply) => {
    const session = await store.get(req.params.id);
    if (!session) return reply.code(404).send({ error: "session not found" });
    const list = approvals
      .list()
      .filter((a) => a.sessionId === undefined || a.sessionId === req.params.id);
    return { approvals: list };
  });

  app.post<{
    Params: { id: string; approvalId: string };
    Body: { decision?: unknown };
  }>("/sessions/:id/approvals/:approvalId", async (req, reply) => {
    const session = await store.get(req.params.id);
    if (!session) return reply.code(404).send({ error: "session not found" });
    const decision = req.body?.decision;
    if (decision !== "approved" && decision !== "rejected") {
      return reply.code(400).send({ error: 'decision must be "approved" or "rejected"' });
    }
    // 别的会话的审批不能在这里批：记录带 sessionId 且不匹配 → 按不存在处理
    const record = approvals.get(req.params.approvalId);
    if (record?.sessionId !== undefined && record.sessionId !== req.params.id) {
      return reply.code(404).send({ error: "approval not found or already decided" });
    }
    const ok = approvals.decide(req.params.approvalId, decision);
    if (!ok) return reply.code(404).send({ error: "approval not found or already decided" });
    return { approvalId: req.params.approvalId, decision };
  });
  // ---- v2 编排面：事件驱动 ----

  /**
   * 需要时立刻批处理：把「入站」与「闭环」合成一次调用。
   *
   * flush 是**批量**动作（一次研判调用处理积压的若干条），这里只取回
   * 本次触发那条的结论。批处理本身仍由 Router 决定批多大。
   */
  const maybeFlush = async (
    outcome: IngestOutcome,
    flush?: string,
  ): Promise<IngestOutcome> => {
    const want = flush === "true" || flush === "1";
    if (!want || outcome.verdict !== "queued") return outcome;
    const flushed = await orchestrator.router.flush();
    return flushed.find((o) => o.triggerId === outcome.triggerId) ?? outcome;
  };

  app.post<{ Body: unknown; Querystring: { flush?: string } }>(
    "/triggers",
    async (req, reply) => {
      const trigger = parseTrigger(req.body);
      if (!trigger) {
        return reply.code(400).send({
          error:
            "trigger requires source, type, threadKey and title (optional: body, idempotencyKey, labels, at)",
        });
      }
      const outcome = await orchestrator.router.ingest(trigger);
      // ?flush=true → 入站即闭环（CI 场景用）
      const final = await maybeFlush(outcome, req.query.flush);
      return reply.send({ trigger, outcome: final });
    },
  );

  /**
   * CI 失败事件入口：一条请求走完
   * 「入站 → 两级过滤 → 研判 → 开票 → 执行 → 结论」。
   *
   * 这是 Super-agent 的「主动闭环」在 QDesk 的落地形态：
   * 没人敲键，环境自己说话；Router 判断该不该管，Worker 去干，结论回看板。
   */
  app.post<{ Body: unknown }>("/ci/failures", async (req, reply) => {
    const failure = parseCiFailure(req.body);
    if (!failure) {
      return reply.code(400).send({
        error:
          "无法识别的 CI 失败负载：支持 GitHub workflow_run/check_run、GitLab pipeline，或 { runId, ... } 通用格式",
      });
    }
    const trigger = ciFailureToTrigger(failure, {
      baseUrl: process.env.QDESK_CI_BASE_URL,
    });
    const outcome = await orchestrator.router.ingest(trigger);
    const final = await maybeFlush(outcome, "true");
    const ticket = final.ticketId
      ? await orchestrator.store.getTicket(final.ticketId)
      : undefined;
    const thread = final.threadId
      ? await orchestrator.store.getThread(final.threadId)
      : undefined;
    return reply.send({ trigger, outcome: final, ticket, thread });
  });

  /** 重跑一张票（生产环境人工确认之后） */
  app.post<{ Params: { id: string } }>("/tickets/:id/retry", async (req, reply) => {
    const result = await orchestrator.router.retry(req.params.id);
    if (!result.ok) {
      const code = result.reason === "票据不存在" ? 404 : 409;
      return reply.code(code).send({ error: result.reason });
    }
    return { ticket: result.ticket, report: result.report };
  });

  // ---- 编排面的人工确认（生产环境等不可逆动作）----
  //
  // 会话面的审批挂在会话下；编排面的审批是全局的——它对应的是
  // 「这张 external 授权票据放不放行」，与哪个会话无关。

  app.get("/approvals", async () => ({ approvals: approvals.list() }));

  app.post<{ Params: { id: string }; Body: { decision?: unknown } }>(
    "/approvals/:id",
    async (req, reply) => {
      const decision = req.body?.decision;
      if (decision !== "approved" && decision !== "rejected") {
        return reply.code(400).send({ error: 'decision must be "approved" or "rejected"' });
      }
      const ok = approvals.decide(req.params.id, decision);
      if (!ok) {
        return reply.code(404).send({ error: "approval not found or already decided" });
      }
      return { approvalId: req.params.id, decision };
    },
  );

  // ---- Watchdog：系统之外的控制回路 ----
  //
  // 巡检不是「打印一下问题」：卡住的票会被**挂起**、事件风暴会**暂缓**批量研判。
  // 这些动作都在 Router 里执行，这里只负责驱动它、把结果如实报出来。

  /** 手动巡检一次 */
  app.post("/watchdog/sweep", async () => {
    const result = await orchestrator.router.sweepWatchdog();
    return {
      checkedAt: result.checkedAt,
      stormMode: result.stormMode,
      findings: result.findings,
    };
  });

  /** 最近一次巡检的发现（看板用） */
  app.get("/watchdog/findings", async () => ({
    findings: orchestrator.router.watchdogFindings(),
    stormMode: orchestrator.router.isStormMode(),
  }));

  /** 批处理：把积压 Trigger 合并成一次语义层研判 */
  // 同时接受 GET：POST 不带请求体时 Fastify 判 415（无 Content-Type），
  // 而这个动作本身就是「立刻处理积压」，用 GET 触发同样自然。
  // （路径用 /orchestrator/flush 而非 /threads/flush：后者会被 /threads/:id 抢走）
  const flushHandler = async (): Promise<{ outcomes: unknown[] }> => {
    const outcomes = await orchestrator.router.flush();
    return { outcomes };
  };
  app.get("/orchestrator/flush", flushHandler);
  app.post("/orchestrator/flush", flushHandler);

  /** 任务看板：Thread 列表（带各工作台的汇总） */
  app.get("/threads", async () => {
    const threads = await orchestrator.store.listThreads();
    const workerIndex = buildWorkerIndex(orchestrator.workers);
    const summaries = await summarizeThreads(
      orchestrator.store,
      workerIndex,
      threads.map((t) => t.id),
    );
    return {
      threads: threads.map((t) => ({
        ...t,
        workbenches: summaries.get(t.id) ?? [],
      })),
    };
  });

  app.get<{ Params: { id: string } }>("/threads/:id", async (req, reply) => {
    const thread = await orchestrator.store.getThread(req.params.id);
    if (!thread) return reply.code(404).send({ error: "thread not found" });
    const tickets = await orchestrator.store.listTickets(thread.id);
    const workerIndex = buildWorkerIndex(orchestrator.workers);
    const workbenches = await summarizeThreadWorkbenches(
      orchestrator.store,
      workerIndex,
      thread.id,
    );
    return { thread, tickets, workbenches };
  });

  /** Worker 订阅 Thread：订阅后该 Thread 的新事件直通该 Worker */
  app.post<{ Params: { id: string }; Body: { workerId?: unknown } }>(
    "/threads/:id/subscribe",
    async (req, reply) => {
      const workerId = req.body?.workerId;
      if (typeof workerId !== "string" || workerId.trim().length === 0) {
        return reply.code(400).send({ error: "workerId is required" });
      }
      const thread = await orchestrator.store.getThread(req.params.id);
      if (!thread) return reply.code(404).send({ error: "thread not found" });
      const subscribers = await orchestrator.store.subscribers(thread.id);
      if (!subscribers.includes(workerId)) {
        await orchestrator.store.subscribe(thread.id, workerId);
        thread.subscriberWorkerIds = [...thread.subscriberWorkerIds, workerId];
        await orchestrator.store.saveThread(thread);
      }
      return { thread, subscribers: await orchestrator.store.subscribers(thread.id) };
    },
  );

  /** 编排事件流（SSE）：看板实时刷新 */
  app.get("/events", (req, reply) => {
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });
    reply.raw.write(": connected\n\n");

    const unsubscribe = orchestrator.log.on((event) => {
      reply.raw.write(`data: ${JSON.stringify(event)}\n\n`);
    });
    req.raw.on("close", () => {
      unsubscribe();
      reply.raw.end();
    });
    return reply;
  });

  // ---- 端侧执行守护进程（计算↔环境分离）----
  //
  // 守护进程只做三件事：登记/心跳、领任务、回报结果。
  // 它不保存会话状态；重环境（浏览器/内网）留在它那一侧。

  const runner = state.runner;
  const runnerDisabled = {
    error: "runner registry 未启用：状态层初始化失败",
  };

  // 实时帧中枢：端侧推帧 → 内存 ring → SSE 广播给「内置浏览器视窗」。
  // 帧是瞬时预览不是证据：不落盘、不进状态库，重启即失（见 liveFrames.ts）。
  const liveFrames = new LiveFrameHub();

  /**
   * 端侧推一帧（守护进程 fire-and-forget）。
   * 帧不合法 → 400；合法 → 202 入 ring 并广播。
   */
  app.post<{
    Params: { id: string };
    Body: Record<string, unknown>;
  }>("/runner/tasks/:id/frames", async (req, reply) => {
    const ok = liveFrames.push(req.params.id, req.body as never);
    if (!ok) {
      return reply.code(400).send({ error: "invalid frame (missing fields or data too large)" });
    }
    return reply.code(202).send({ accepted: true });
  });

  /** 某任务的最近帧（前端迟到接入时先拉快照，再听 SSE 增量） */
  app.get<{ Params: { id: string } }>("/runner/tasks/:id/frames", async (req, reply) => {
    if (!runner) return reply.code(503).send(runnerDisabled);
    const task = runner.getTask(req.params.id);
    if (!task) return reply.code(404).send({ error: "task not found" });
    return { frames: liveFrames.recent(req.params.id) };
  });

  /** 实时帧直播（SSE）：每帧一条 data；接入时先发一条 snapshot 帧集 */
  app.get("/runner/live", (req, reply) => {
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });
    reply.raw.write(`: connected\n\n`);
    reply.raw.write(
      `data: ${JSON.stringify({ type: "snapshot", frames: liveFrames.snapshot() })}\n\n`,
    );

    const unsubscribe = liveFrames.subscribe((frame) => {
      reply.raw.write(`data: ${JSON.stringify({ type: "frame", frame })}\n\n`);
    });
    req.raw.on("close", () => {
      unsubscribe();
      reply.raw.end();
    });
    return reply;
  });

  app.post<{ Body: { id?: unknown; capabilities?: unknown; capacity?: unknown } }>(
    "/runner/heartbeat",
    async (req, reply) => {
      if (!runner) return reply.code(503).send(runnerDisabled);
      const id = req.body?.id;
      if (typeof id !== "string" || id.trim().length === 0) {
        return reply.code(400).send({ error: "id is required" });
      }
      const capabilities = Array.isArray(req.body?.capabilities)
        ? (req.body.capabilities as unknown[]).filter(
            (c): c is RunnerTaskKind => c === "playwright" || c === "http" || c === "shell",
          )
        : undefined;
      const capacity = typeof req.body?.capacity === "number" ? req.body.capacity : undefined;
      return { runner: runner.heartbeat(id, { capabilities, capacity }) };
    },
  );

  app.get<{ Querystring: { runnerId?: string } }>("/runner/tasks/next", async (req, reply) => {
    if (!runner) return reply.code(503).send(runnerDisabled);
    const runnerId = req.query.runnerId;
    if (!runnerId) return reply.code(400).send({ error: "runnerId is required" });
    const task = runner.claimNext(runnerId);
    if (!task) return reply.code(204).send();
    return { task };
  });

  app.post<{
    Body: {
      id?: unknown;
      kind?: unknown;
      spec?: unknown;
      env?: unknown;
      timeoutMs?: unknown;
      ticketId?: unknown;
      threadId?: unknown;
    };
  }>("/runner/tasks", async (req, reply) => {
    if (!runner) return reply.code(503).send(runnerDisabled);
    const kind = req.body?.kind;
    if (kind !== "playwright" && kind !== "http" && kind !== "shell") {
      return reply.code(400).send({ error: "kind must be one of: playwright, http, shell" });
    }
    const spec =
      typeof req.body?.spec === "object" && req.body.spec !== null
        ? (req.body.spec as Record<string, unknown>)
        : {};
    const env =
      typeof req.body?.env === "object" && req.body.env !== null
        ? (req.body.env as Record<string, string>)
        : {};
    const task = runner.enqueue({
      id: typeof req.body?.id === "string" ? req.body.id : `runt-${randomUUID()}`,
      kind,
      spec,
      env,
      timeoutMs: typeof req.body?.timeoutMs === "number" ? req.body.timeoutMs : undefined,
      ticketId: typeof req.body?.ticketId === "string" ? req.body.ticketId : undefined,
      threadId: typeof req.body?.threadId === "string" ? req.body.threadId : undefined,
    });
    return reply.code(201).send({ task });
  });

  app.post<{
    Params: { id: string };
    Body: { status?: unknown; summary?: unknown; artifacts?: unknown; facts?: unknown; outcome?: unknown; meta?: unknown };
  }>("/runner/tasks/:id/result", async (req, reply) => {
    if (!runner) return reply.code(503).send(runnerDisabled);
    const status = req.body?.status === "ok" ? "ok" : "error";
    const summary = typeof req.body?.summary === "string" ? req.body.summary : "";
    const artifacts = Array.isArray(req.body?.artifacts)
      ? (req.body.artifacts as { kind: string; name: string; uri?: string; bytes?: number; summary?: string }[])
      : undefined;
    const facts = Array.isArray(req.body?.facts)
      ? (req.body.facts as { statement: string; source: string }[])
      : undefined;
    const outcome =
      req.body?.outcome === "passed" ||
      req.body?.outcome === "failed" ||
      req.body?.outcome === "blocked" ||
      req.body?.outcome === "inconclusive"
        ? req.body.outcome
        : undefined;
    const meta =
      typeof req.body?.meta === "object" && req.body.meta !== null
        ? (req.body.meta as Record<string, unknown>)
        : undefined;
    const task =
      status === "ok"
        ? await runner.complete(req.params.id, { status: "ok", summary, artifacts, facts, outcome, meta })
        : await runner.fail(req.params.id, summary);
    if (!task) return reply.code(404).send({ error: "task not found" });
    return { task };
  });

  app.get("/runner/tasks", async () => ({ tasks: runner ? runner.listTasks() : [] }));
  app.get("/runner/list", async () => ({ runners: runner ? runner.list() : [] }));
  app.post("/runner/sweep", async () => (runner ? runner.sweep() : { suspended: 0, requeued: 0 }));

  // 离线巡检：心跳超时 → 设备离线 → 其任务挂起；上线后自动续做
  const sweepTimer = runner
    ? setInterval(() => {
        void runner.sweep();
      }, 30_000)
    : null;
  sweepTimer?.unref?.();

  // Watchdog 巡检：卡住的票会被挂起，事件风暴会暂缓批量研判。
  // 旧实现里 Watchdog 是个孤岛——检查写得挺好，却没人调用它。
  const watchdogTimer = setInterval(() => {
    void orchestrator.router.sweepWatchdog();
  }, 30_000);
  watchdogTimer.unref?.();

  app.addHook("onClose", async () => {
    if (sweepTimer) clearInterval(sweepTimer);
    clearInterval(watchdogTimer);
    if (ownsState) state.close();
  });

  return app;
}