/**
 * v2 编排面集成测试：事件驱动链路
 * POST /triggers → 两级过滤 → 批处理研判 → 开票分派 → Thread/Ticket 查询 → 订阅直通。
 */
import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildServer } from "../src/server.js";
import { createOrchestrator } from "../src/orchestrator.js";

let app: FastifyInstance | null = null;

function makeApp(): FastifyInstance {
  app = buildServer({ logger: false, orchestrator: createOrchestrator() });
  return app;
}

afterEach(async () => {
  await app?.close();
  app = null;
});

const CI_TRIGGER = {
  source: "ci",
  type: "test_failed",
  threadKey: "feature:login",
  title: "登录接口断言失败",
  body: "assert status == 200 实际 401",
  idempotencyKey: "ci-run-42",
  labels: { project: "qdesk" },
};

describe("POST /triggers", () => {
  it("合法 Trigger → 200，进入待研判队列", async () => {
    const res = await makeApp().inject({
      method: "POST",
      url: "/triggers",
      payload: CI_TRIGGER,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().outcome.verdict).toBe("queued");
    expect(res.json().trigger.idempotencyKey).toBe("ci-run-42");
  });

  it("缺字段 → 400", async () => {
    const res = await makeApp().inject({
      method: "POST",
      url: "/triggers",
      payload: { source: "ci" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toHaveProperty("error");
  });

  it("Fast Path 滤除非动作类型（build_failed 只记录）", async () => {
    const res = await makeApp().inject({
      method: "POST",
      url: "/triggers",
      payload: { ...CI_TRIGGER, type: "build_failed" },
    });
    expect(res.json().outcome.verdict).toBe("dropped");
    expect(res.json().outcome.rule).toBe("not-actionable");
  });

  it("幂等：同一 idempotencyKey 只处理一次", async () => {
    const s = makeApp();
    const first = await s.inject({ method: "POST", url: "/triggers", payload: CI_TRIGGER });
    expect(first.json().outcome.verdict).toBe("queued");
    const second = await s.inject({ method: "POST", url: "/triggers", payload: CI_TRIGGER });
    expect(second.json().outcome.verdict).toBe("dropped");
    expect(second.json().outcome.reason).toContain("重复事件");
  });
});

describe("批处理与看板", () => {
  it("flush → 开票分派 → Thread/Ticket 可查", async () => {
    const s = makeApp();
    await s.inject({ method: "POST", url: "/triggers", payload: CI_TRIGGER });

    const flushed = await s.inject({ method: "GET", url: "/orchestrator/flush" });
    expect(flushed.statusCode).toBe(200);
    const outcomes = flushed.json().outcomes;
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0].verdict).toBe("dispatched");
    expect(outcomes[0].ticketId).toBeTruthy();

    const list = await s.inject({ method: "GET", url: "/threads" });
    expect(list.json().threads).toHaveLength(1);
    const threadId = list.json().threads[0].id;

    const detail = await s.inject({ method: "GET", url: `/threads/${threadId}` });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().thread.key).toBe("feature:login");
    expect(detail.json().tickets).toHaveLength(1);
    expect(detail.json().tickets[0].status).toBe("ended");
  });

  it("Thread 不存在 → 404", async () => {
    const res = await makeApp().inject({ method: "GET", url: "/threads/nope" });
    expect(res.statusCode).toBe(404);
  });
});

describe("订阅直通", () => {
  it("Worker 订阅后，同一 Thread 的新事件直通（不开新任务）", async () => {
    const s = makeApp();
    await s.inject({ method: "POST", url: "/triggers", payload: CI_TRIGGER });
    await s.inject({ method: "GET", url: "/orchestrator/flush" });

    const list = await s.inject({ method: "GET", url: "/threads" });
    const threadId = list.json().threads[0].id;

    const sub = await s.inject({
      method: "POST",
      url: `/threads/${threadId}/subscribe`,
      payload: { workerId: "wk-a1" },
    });
    expect(sub.statusCode).toBe(200);
    expect(sub.json().subscribers).toContain("wk-a1");

    const next = await s.inject({
      method: "POST",
      url: "/triggers",
      payload: { ...CI_TRIGGER, idempotencyKey: "ci-run-43" },
    });
    expect(next.json().outcome.verdict).toBe("passthrough");
  });

  it("subscribe 缺 workerId → 400；Thread 不存在 → 404", async () => {
    const s = makeApp();
    const bad = await s.inject({
      method: "POST",
      url: "/threads/x/subscribe",
      payload: {},
    });
    expect(bad.statusCode).toBe(400);
    const missing = await s.inject({
      method: "POST",
      url: "/threads/nope/subscribe",
      payload: { workerId: "wk-a1" },
    });
    expect(missing.statusCode).toBe(404);
  });
});

describe("批处理端点", () => {
  it("GET 与 POST 都能触发批处理", async () => {
    const s = makeApp();
    await s.inject({ method: "POST", url: "/triggers", payload: CI_TRIGGER });

    const post = await s.inject({
      method: "POST",
      url: "/orchestrator/flush",
      headers: { "content-type": "application/json" },
    });
    expect(post.statusCode).toBe(200);
    expect(post.json().outcomes).toHaveLength(1);

    // 队列已空，再触发一次是空操作
    const again = await s.inject({ method: "GET", url: "/orchestrator/flush" });
    expect(again.json().outcomes).toEqual([]);
  });
});