/**
 * QDesk 服务层 REST 接口（Fastify，M1）。
 *
 * 路由：
 * - GET    /health                       健康检查
 * - POST   /sessions                     创建会话（body.workbench 必填）
 * - GET    /sessions?workbench=<id>      按工作台列会话（每台列表独立）
 * - GET    /sessions/:id                 取单个会话（含消息历史）
 * - POST   /sessions/:id/messages        发送消息 → createAgent().run() → Event[]（契约事件流）
 *
 * 存储与 provider 均通过依赖注入留缝：M1 默认内存存储 + 环境变量选 provider，
 * 后续换存储/接任务队列只改注入，不改路由。
 *
 * M1 简单方案：事件一次性收集后随响应返回（不做 SSE/流式，见 README）。
 * 依赖新 agent-core（createAgent）；旧 runAgent / ToolRegistry API 已随 PR #5 移除。
 */
import Fastify, { type FastifyInstance } from "fastify";
import { createAgent, type Budget, type Event, type ToolDef } from "agent-core";
import {
  InMemorySessionStore,
  type AppendMessageInput,
  type SessionStore,
} from "./store.js";
import { envProviderFactory, type ProviderFactory } from "./provider.js";
import { SYSTEM_PROMPTS, WORKBENCH_IDS, isWorkbenchId } from "./types.js";

export interface BuildServerOptions {
  /** 缺省 InMemorySessionStore（M1）。 */
  store?: SessionStore;
  /** 缺省按环境变量选 provider；每条消息调用一次。 */
  providerFactory?: ProviderFactory;
  /** fastify logger 开关；测试缺省关闭。 */
  logger?: boolean;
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
    const e = events[i];
    if (e.type === "error") {
      return `运行失败：${String(e.payload.code)} ${String(e.payload.message)}`;
    }
  }
  return "";
}

export function buildServer(opts: BuildServerOptions = {}): FastifyInstance {
  const store = opts.store ?? new InMemorySessionStore();
  const providerFactory = opts.providerFactory ?? envProviderFactory;
  const app = Fastify({ logger: opts.logger ?? false });

  // 工具注册表：M1 尚未接入各工作台工具集（见 docs/workbenches.md §0.2 规划），
  // 预留为按会话 workbench 构造的扩展点；内置 plan/reflect/report 由 agent-core 提供。
  const toolsFor = (): ToolDef[] => [];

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
          tools: toolsFor(),
          provider: providerFactory(),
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

  return app;
}
