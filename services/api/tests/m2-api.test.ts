/**
 * M2 端到端：接口定义 → 用例生成 → 执行断言 → 报告。
 *
 * 走的是**真实工具链**（import_openapi / generate_cases / run_cases / get_report），
 * 目标是一个真的本地 HTTP 服务——不是 mock 的 mock。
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

const spec = readFileSync(
  fileURLToPath(new URL("../../../packages/test-core/fixtures/orders.openapi.json", import.meta.url)),
  "utf8",
);

async function startMockApi(): Promise<string> {
  server = createServer((req, res) => {
    const url = req.url ?? "";
    const send = (status: number, body: unknown): void => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (url.startsWith("/api/login")) return send(200, { token: "t-1", expiresIn: 3600 });
    if (url.startsWith("/api/orders")) {
      if (req.method === "POST") return send(201, { id: "o-1" });
      return send(200, { id: "o-1", amount: 12.5 });
    }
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

describe("M2 接口测试台（真实工具链）", () => {
  it("导入 → 生成 → 执行 → 报告", async () => {
    const baseUrl = await startMockApi();
    app = buildServer({ logger: false });

    const created = await app.inject({
      method: "POST",
      url: "/sessions",
      payload: { workbench: "api", title: "订单接口回归" },
    });
    const sessionId = created.json().session.id;

    const content = [
      `请对 ${baseUrl} 跑一轮接口回归。接口定义如下：`,
      "```json",
      spec,
      "```",
    ].join("\n");

    const res = await app.inject({
      method: "POST",
      url: `/sessions/${sessionId}/messages`,
      payload: { content },
    });
    expect(res.statusCode).toBe(200);

    const events = res.json().events as { type: string; payload: Record<string, unknown> }[];
    const calledTools = events
      .filter((e) => e.type === "tool_call")
      .map((e) => String(e.payload.tool));
    expect(calledTools).toEqual(["import_openapi", "generate_cases", "run_cases", "get_report"]);

    // 报告事件收束
    const report = events.find((e) => e.type === "report");
    expect(report).toBeDefined();

    // 关键：工具**真的执行了**（而不是脚本假装）
    const importResult = events.find(
      (e) => e.type === "tool_result" && e.payload.tool === "import_openapi",
    );
    expect(String(importResult?.payload.resultSummary)).toContain("已导入");

    const runResult = events.find(
      (e) => e.type === "tool_result" && e.payload.tool === "run_cases",
    );
    expect(String(runResult?.payload.resultSummary)).toContain("执行完成");

    // 断言真的判定过（不是只数个数）
    const summary = String(runResult?.payload.resultSummary);
    expect(summary).toMatch(/通过|失败/);
  });

  it("没有接口定义时如实说明未执行，不编造结果", async () => {
    app = buildServer({ logger: false });
    const created = await app.inject({
      method: "POST",
      url: "/sessions",
      payload: { workbench: "api" },
    });
    const sessionId = created.json().session.id;

    const res = await app.inject({
      method: "POST",
      url: `/sessions/${sessionId}/messages`,
      payload: { content: "做一次接口回归" },
    });
    const events = res.json().events as { type: string; payload: Record<string, unknown> }[];
    const report = events.find((e) => e.type === "report");
    expect(String(report?.payload.summary)).toContain("未执行");
  });

  it("审批接口：决策非法 → 400；未知审批 → 404", async () => {
    app = buildServer({ logger: false });
    const created = await app.inject({
      method: "POST",
      url: "/sessions",
      payload: { workbench: "api" },
    });
    const sessionId = created.json().session.id;

    const list = await app.inject({ method: "GET", url: `/sessions/${sessionId}/approvals` });
    expect(list.statusCode).toBe(200);
    expect(list.json().approvals).toEqual([]);

    const bad = await app.inject({
      method: "POST",
      url: `/sessions/${sessionId}/approvals/apr-nope`,
      payload: { decision: "maybe" },
    });
    expect(bad.statusCode).toBe(400);

    const missing = await app.inject({
      method: "POST",
      url: `/sessions/${sessionId}/approvals/apr-nope`,
      payload: { decision: "approved" },
    });
    expect(missing.statusCode).toBe(404);
  });
});