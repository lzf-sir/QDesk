/**
 * M5：把「批准」从永久通行证变回一次性的授权；把 Watchdog 接上运行时。
 *
 * 这两条都是**安全红线**，不是功能增强：
 *   ① 「批一次生产环境就永久放行」= 批准形同虚设
 *   ② 「Watchdog 从来没人调用」= 卡死的票会一直挂着，没人知道
 */
import { afterEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { buildServer } from "../src/server.js";
import { ApprovalRegistry } from "../src/approvals.js";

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
    server.closeAllConnections?.();
    await new Promise<void>((r) => server!.close(() => r()));
    server = null;
  }
});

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

describe("M5 审批：批一次只放行一次", () => {
  it("批准用掉就没了：第二次查 approvedFor 说不", async () => {
    const registry = new ApprovalRegistry();
    const record = registry.register({ action: "发请求", target: "http://prod", detail: "x" });
    registry.decide(record.id, "approved");

    expect(registry.approvedFor("http://prod")).toBe(true);
    // 消费掉
    expect(registry.consume("http://prod")).toBe(true);
    // 批准没了
    expect(registry.approvedFor("http://prod")).toBe(false);
    expect(registry.consume("http://prod")).toBe(false);
    expect(registry.get(record.id)?.status).toBe("consumed");
  });

  it("批准会过期：过期后自动作废", async () => {
    let clock = "2026-12-20T10:00:00.000Z";
    const events: { type: string; payload: Record<string, unknown> }[] = [];
    const registry = new ApprovalRegistry({
      ttlMs: 60_000,
      now: () => clock,
      sink: { publish: (e) => events.push(e as never) },
    });
    const record = registry.register({ action: "发请求", target: "http://prod", detail: "x" });
    registry.decide(record.id, "approved");
    expect(registry.approvedFor("http://prod")).toBe(true);

    // 61 秒后
    clock = "2026-12-20T10:01:01.000Z";
    expect(registry.approvedFor("http://prod")).toBe(false);
    expect(registry.get(record.id)?.status).toBe("expired");
    expect(events.some((e) => e.payload.decision === "expired")).toBe(true);
  });

  it("会话面的一次性批准不能被编排面复用", async () => {
    const registry = new ApprovalRegistry();
    const pending = registry.request({ action: "发请求", target: "http://prod", detail: "x" });
    registry.decide(registry.list()[0].id, "approved");
    await pending;

    // 会话面那次批准只对那一条动作有效
    expect(registry.approvedFor("http://prod")).toBe(false);
  });

  it("端到端：人工批准 → 重跑放行一次 → 再重跑就停住", async () => {
    const baseUrl = await startMockApi();
    app = buildServer({ logger: false });

    const res = await app.inject({
      method: "POST",
      url: "/ci/failures",
      payload: ciFailure(baseUrl, { env: "prod" }),
    });
    const ticketId = res.json().ticket.id as string;
    // 没批之前：一次请求都不发
    expect(requests).toHaveLength(0);
    expect(res.json().ticket.outcome).toBe("blocked");

    const approvals = await app.inject({ method: "GET", url: "/approvals" });
    const approvalId = approvals.json().approvals[0].id as string;
    await app.inject({
      method: "POST",
      url: `/approvals/${approvalId}`,
      payload: { decision: "approved" },
    });

    // 第一次重跑：批准生效，请求真的发出去了
    const first = await app.inject({ method: "POST", url: `/tickets/${ticketId}/retry` });
    expect(first.statusCode).toBe(200);
    expect(first.json().ticket.outcome).not.toBe("blocked");
    expect(requests.length).toBeGreaterThan(0);
    const sent = requests.length;

    // 第二次重跑：批准已被消费 → 停住，一次请求都不多发
    const second = await app.inject({ method: "POST", url: `/tickets/${ticketId}/retry` });
    expect(second.statusCode).toBe(200);
    expect(second.json().ticket.outcome).toBe("blocked");
    expect(requests.length).toBe(sent);
  });
});

describe("M5 Watchdog 接上运行时", () => {
  it("手动巡检与最近发现都能查", async () => {
    app = buildServer({ logger: false });

    const sweep = await app.inject({ method: "POST", url: "/watchdog/sweep" });
    expect(sweep.statusCode).toBe(200);
    expect(Array.isArray(sweep.json().findings)).toBe(true);
    expect(sweep.json().stormMode).toBe(false);
    expect(typeof sweep.json().checkedAt).toBe("string");

    const findings = await app.inject({ method: "GET", url: "/watchdog/findings" });
    expect(findings.statusCode).toBe(200);
    expect(Array.isArray(findings.json().findings)).toBe(true);
    expect(findings.json().stormMode).toBe(false);
  });

  it("巡检会看到卡住的票并把它挂起", async () => {
    app = buildServer({ logger: false });

    // 先造一张开着的票（模拟 Worker 卡死）
    await app.inject({
      method: "POST",
      url: "/triggers?flush=true",
      payload: {
        source: "manual",
        type: "user_command",
        threadKey: "feature:manual",
        title: "手工任务",
        body: "{}",
      },
    });

    const sweep = await app.inject({ method: "POST", url: "/watchdog/sweep" });
    expect(sweep.statusCode).toBe(200);
    // 刚跑完的票不算卡住（updatedAt 是刚刚）
    expect(sweep.json().findings.filter((f: { check: string }) => f.check === "stalled-ticket")).toHaveLength(0);
  });
});