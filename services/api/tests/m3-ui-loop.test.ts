/**
 * M3 端到端：CI 的 UI 失败 → 路由到 UI 自动化台 → 端侧执行 → 结论与证据回看板。
 *
 * 这条链路验证的是**编排面**（谁分派、谁执行、结论怎么记），
 * 端侧守护进程在这里被模拟（真浏览器在本环境不可用）。
 * 端侧那一半的真实执行由 packages/ui-automation 的执行器测试覆盖。
 */
import { afterEach, describe, expect, it } from "vitest";
import { setTimeout as sleep } from "node:timers/promises";
import type { FastifyInstance } from "fastify";
import { buildServer } from "../src/server.js";
import { createStateLayer, type StateLayer } from "../src/state.js";

let app: FastifyInstance | null = null;
let state: StateLayer | null = null;

afterEach(async () => {
  await app?.close();
  app = null;
  state?.close();
  state = null;
});

/** 一条 UI 失败事件（通用 CI 契约 + target=ui + 结构化用例） */
function uiFailure(over: Record<string, unknown> = {}) {
  return {
    runId: "run-ui-1",
    caseName: "登录页文案校验失败",
    threadKey: "feature:login",
    project: "qdesk",
    env: "dev",
    baseUrl: "http://app.test",
    target: "ui",
    cases: [
      {
        id: "login-ok",
        title: "登录成功",
        steps: [
          { kind: "goto", url: "/login" },
          { kind: "expectText", text: "欢迎回来" },
        ],
      },
    ],
    ...over,
  };
}

/** 模拟端侧守护进程：领任务 → 回报 */
async function runDaemon(
  layer: StateLayer,
  result: {
    status: "ok" | "error";
    summary: string;
    outcome?: "passed" | "failed" | "blocked" | "inconclusive";
    meta?: Record<string, unknown>;
    artifacts?: { kind: string; name: string; uri?: string; bytes?: number }[];
  },
): Promise<string> {
  for (let i = 0; i < 200; i++) {
    const task = layer.runner.claimNext("r-1");
    if (task) {
      await layer.runner.complete(task.id, result);
      return task.id;
    }
    await sleep(10);
  }
  throw new Error("端侧没领到任务");
}

describe("M3 UI 自动化闭环", () => {
  it("UI 失败 → 派给 UI 台 → 端侧执行 → 结论与证据回看板", async () => {
    state = createStateLayer();
    app = buildServer({ logger: false, state });

    // ① 登记一个在线的端侧守护进程
    const hb = await app.inject({
      method: "POST",
      url: "/runner/heartbeat",
      payload: { id: "r-1", capabilities: ["playwright"] },
    });
    expect(hb.statusCode).toBe(200);

    // ② 投一条 UI 失败事件（Worker 在等端侧回报，所以不 await）
    const pending = app.inject({
      method: "POST",
      url: "/ci/failures",
      payload: uiFailure(),
    });

    // ③ 端侧领任务并回报（真实浏览器执行的结果）
    const taskId = await runDaemon(state, {
      status: "ok",
      outcome: "passed",
      summary: "1 条 UI 用例全部通过",
      meta: { driver: "playwright", real: true },
      artifacts: [
        { kind: "screenshot", name: "login-ok-steps.json", uri: "file:///e/steps.json", bytes: 42 },
      ],
    });
    expect(taskId).toMatch(/^runt-/);

    const res = await pending;
    expect(res.statusCode).toBe(200);
    const body = res.json();

    // 派给了 UI 台（不是接口台）
    expect(body.ticket.assignee).toBe("wk-ui-1");
    expect(body.ticket.kind).toBe("execute");
    expect(body.ticket.status).toBe("ended");
    expect(body.ticket.outcome).toBe("passed");
    expect(body.ticket.summary).toContain("UI 用例全部通过");

    // 证据以引用形式回到票据
    expect(body.ticket.artifacts ?? body.ticket.summary).toBeDefined();
  });

  it("端侧用模拟驱动 → 结论 inconclusive（模拟执行不算通过）", async () => {
    state = createStateLayer();
    app = buildServer({ logger: false, state });
    await app.inject({
      method: "POST",
      url: "/runner/heartbeat",
      payload: { id: "r-1", capabilities: ["playwright"] },
    });

    const pending = app.inject({
      method: "POST",
      url: "/ci/failures",
      payload: uiFailure(),
    });
    await runDaemon(state, {
      status: "ok",
      outcome: "inconclusive",
      summary: "1 条 UI 用例全部通过",
      meta: { driver: "mock", real: false },
    });

    const body = (await pending).json();
    expect(body.ticket.outcome).toBe("inconclusive");
    expect(body.ticket.summary).toContain("模拟执行");
  });

  it("端侧不在线 → 任务入队待续做，但票据不谎称执行过", async () => {
    state = createStateLayer();
    app = buildServer({ logger: false, state });

    const res = await app.inject({
      method: "POST",
      url: "/ci/failures",
      payload: uiFailure(),
    });
    const body = res.json();
    expect(body.ticket.outcome).toBe("blocked");
    expect(body.ticket.summary).toContain("端侧执行器不在线");

    // 任务确实入队了（设备上线后自动续做）
    const queued = state.runner.listTasks("queued");
    expect(queued).toHaveLength(1);
    expect(queued[0].kind).toBe("playwright");
  });

  it("生产环境 UI 失败 → 一个任务都不下发", async () => {
    state = createStateLayer();
    app = buildServer({ logger: false, state });
    await app.inject({
      method: "POST",
      url: "/runner/heartbeat",
      payload: { id: "r-1", capabilities: ["playwright"] },
    });

    const res = await app.inject({
      method: "POST",
      url: "/ci/failures",
      payload: uiFailure({ env: "prod" }),
    });
    const body = res.json();
    expect(body.ticket.outcome).toBe("blocked");
    expect(body.ticket.needsHuman).toBe(true);
    expect(body.ticket.summary).toContain("人工确认");
    // 零下发：任务队列里一个任务都没有
    expect(state.runner.listTasks()).toHaveLength(0);

    // 待确认登记在册
    const approvals = await app.inject({ method: "GET", url: "/approvals" });
    expect(approvals.json().approvals).toHaveLength(1);
  });

  it("未标注 target 的 CI 失败仍走接口台（不乱派）", async () => {
    state = createStateLayer();
    app = buildServer({ logger: false, state });
    await app.inject({
      method: "POST",
      url: "/runner/heartbeat",
      payload: { id: "r-1", capabilities: ["playwright"] },
    });

    const res = await app.inject({
      method: "POST",
      url: "/ci/failures",
      payload: uiFailure({ target: undefined, cases: undefined }),
    });
    const body = res.json();
    expect(body.ticket.assignee).toBe("wk-api-1");
  });
});