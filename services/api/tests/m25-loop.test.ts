/**
 * M2.5 端到端：CI 失败 → 事件入站 → 两级过滤 → 研判 → 开票 → 真实执行 → 结论回看板。
 *
 * 这是 Super-agent「主动闭环」在 QDesk 的落地形态：
 * 没人敲键，环境自己说话；Router 判断该不该管，Worker 去干，结论回看板。
 *
 * 走的全是真东西：真的 HTTP 服务、真的工具链、真的请求。
 */
import { afterEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { buildServer } from "../src/server.js";

let app: FastifyInstance | null = null;
let server: Server | null = null;
let requests: string[] = [];

const spec = readFileSync(
  fileURLToPath(new URL("../../../packages/test-core/fixtures/orders.openapi.json", import.meta.url)),
  "utf8",
);

async function startMockApi(): Promise<string> {
  requests = [];
  server = createServer((req, res) => {
    requests.push(`${req.method ?? "GET"} ${req.url ?? ""}`);
    const url = req.url ?? "";
    const send = (status: number, body: unknown): void => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (url.startsWith("/api/login")) return send(200, { token: "t-1", expiresIn: 3600 });
    if (url.startsWith("/api/orders/o-1")) return send(200, { id: "o-1", amount: 12.5 });
    if (url.startsWith("/api/orders") && req.method === "POST") return send(201, { id: "o-1" });
    return send(404, { error: "not found" });
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  return `http://127.0.0.1:${port}`;
}

afterEach(async () => {
  await app?.close();
  app = null;
  if (server) {
    await new Promise<void>((r) => server!.close(() => r()));
    server = null;
  }
});

/** 一条 CI 失败负载（通用契约） */
function ciFailure(baseUrl: string, over: Record<string, unknown> = {}) {
  return {
    runId: "run-1",
    caseName: "POST /api/login 断言失败",
    threadKey: "feature:login",
    project: "qdesk",
    env: "dev",
    baseUrl,
    specText: spec,
    ...over,
  };
}

describe("M2.5 事件驱动闭环", () => {
  it("CI 失败 → 开票 → 真实执行 → 结论回看板", async () => {
    const baseUrl = await startMockApi();
    app = buildServer({ logger: false });

    const res = await app.inject({
      method: "POST",
      url: "/ci/failures",
      payload: ciFailure(baseUrl),
    });
    expect(res.statusCode).toBe(200);

    const body = res.json();
    // 一条请求走完闭环
    expect(body.outcome.verdict).toBe("dispatched");
    expect(body.ticket.kind).toBe("execute");
    expect(body.ticket.status).toBe("ended");
    expect(body.ticket.outcome).not.toBe("blocked");
    expect(body.ticket.summary).toContain("执行完成");

    // 真的发过请求（不是脚本假装）
    expect(requests.length).toBeGreaterThan(0);

    // 看板能查到这条线索与这张票
    const threads = await app.inject({ method: "GET", url: "/threads" });
    expect(threads.json().threads).toHaveLength(1);
    const threadId = threads.json().threads[0].id;
    const detail = await app.inject({ method: "GET", url: `/threads/${threadId}` });
    expect(detail.json().tickets).toHaveLength(1);
    expect(detail.json().tickets[0].outcome).toBe(body.ticket.outcome);
  });

  it("幂等：同一次 CI 运行只闭环一次", async () => {
    const baseUrl = await startMockApi();
    app = buildServer({ logger: false });

    const first = await app.inject({
      method: "POST",
      url: "/ci/failures",
      payload: ciFailure(baseUrl),
    });
    expect(first.json().outcome.verdict).toBe("dispatched");

    const second = await app.inject({
      method: "POST",
      url: "/ci/failures",
      payload: ciFailure(baseUrl),
    });
    expect(second.json().outcome.verdict).toBe("dropped");
    expect(second.json().outcome.reason).toContain("重复事件");

    // 只开了一张票、只跑了一轮
    const threads = await app.inject({ method: "GET", url: "/threads" });
    const detail = await app.inject({
      method: "GET",
      url: `/threads/${threads.json().threads[0].id}`,
    });
    expect(detail.json().tickets).toHaveLength(1);
  });

  it("不是失败事件的 CI 负载 → 400，不猜", async () => {
    const baseUrl = await startMockApi();
    app = buildServer({ logger: false });

    const res = await app.inject({
      method: "POST",
      url: "/ci/failures",
      payload: { action: "completed", workflow_run: { id: 1, conclusion: "success" } },
    });
    expect(res.statusCode).toBe(400);
  });

  it("Fast Path 拦下非动作类型（只记录，不开票）", async () => {
    const baseUrl = await startMockApi();
    app = buildServer({ logger: false });

    const res = await app.inject({
      method: "POST",
      url: "/triggers",
      payload: {
        source: "ci",
        type: "build_failed",
        threadKey: "feature:login",
        title: "构建失败",
        body: "",
      },
    });
    expect(res.json().outcome.verdict).toBe("dropped");
    expect(res.json().outcome.rule).toBe("not-actionable");
  });

  it("生产环境：一次请求都不发，票据停住等人工确认", async () => {
    const baseUrl = await startMockApi();
    app = buildServer({ logger: false });

    const res = await app.inject({
      method: "POST",
      url: "/ci/failures",
      payload: ciFailure(baseUrl, { env: "prod" }),
    });
    expect(res.statusCode).toBe(200);

    const body = res.json();
    expect(body.ticket.outcome).toBe("blocked");
    expect(body.ticket.needsHuman).toBe(true);
    expect(requests).toHaveLength(0);

    // 待确认登记在册，票据里能看到它的 ID
    const approvals = await app.inject({ method: "GET", url: "/approvals" });
    expect(approvals.json().approvals).toHaveLength(1);
    const approvalId = approvals.json().approvals[0].id as string;
    expect(body.ticket.summary).toContain(approvalId);
  });

  it("人工批准后重跑：这次真的发请求了", async () => {
    const baseUrl = await startMockApi();
    app = buildServer({ logger: false });

    const res = await app.inject({
      method: "POST",
      url: "/ci/failures",
      payload: ciFailure(baseUrl, { env: "prod" }),
    });
    const ticketId = res.json().ticket.id as string;
    const approvals = await app.inject({ method: "GET", url: "/approvals" });
    const approvalId = approvals.json().approvals[0].id as string;

    // 人批了
    const decided = await app.inject({
      method: "POST",
      url: `/approvals/${approvalId}`,
      payload: { decision: "approved" },
    });
    expect(decided.statusCode).toBe(200);

    // 重跑那张票
    const retried = await app.inject({ method: "POST", url: `/tickets/${ticketId}/retry` });
    expect(retried.statusCode).toBe(200);
    expect(retried.json().ticket.outcome).not.toBe("blocked");
    expect(requests.length).toBeGreaterThan(0);
  });

  it("重跑不存在的票据 → 404", async () => {
    app = buildServer({ logger: false });
    const res = await app.inject({ method: "POST", url: "/tickets/nope/retry" });
    expect(res.statusCode).toBe(404);
  });
});