/**
 * 端侧执行守护进程路由的集成测试（计算↔环境分离）。
 * 守护进程：登记/心跳 → 领任务 → 回报结果。
 */
import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { buildServer } from "../src/server.js";
import { createStateLayer, type StateLayer } from "../src/state.js";

let app: FastifyInstance | null = null;
let dir: string | null = null;
/** 注入的状态层由测试自己持有：服务不负责关它（避免误关共享资源） */
const ownedStates: StateLayer[] = [];

function makeApp(withRunner: boolean): FastifyInstance {
  const env = { ...process.env };
  if (withRunner) {
    dir = mkdtempSync(join(tmpdir(), "qdesk-runner-"));
    env.QDESK_STATE_DB = join(dir, "state.db");
  } else {
    delete env.QDESK_STATE_DB;
  }
  const state = createStateLayer(env);
  ownedStates.push(state);
  app = buildServer({ logger: false, state });
  return app;
}

afterEach(async () => {
  await app?.close();
  app = null;
  for (const s of ownedStates.splice(0)) s.close();
  if (dir) {
    rmSync(dir, { recursive: true, force: true });
    dir = null;
  }
});

describe("端侧执行守护进程", () => {
  it("完整链路：心跳登记 → 入队 → 领任务 → 回报", async () => {
    const s = makeApp(true);

    const hb = await s.inject({
      method: "POST",
      url: "/runner/heartbeat",
      payload: { id: "r-1", capabilities: ["playwright"], capacity: 1 },
    });
    expect(hb.statusCode).toBe(200);
    expect(hb.json().runner.id).toBe("r-1");
    expect(hb.json().runner.online).toBe(true);

    const enqueue = await s.inject({
      method: "POST",
      url: "/runner/tasks",
      payload: {
        id: "t1",
        kind: "playwright",
        spec: { suite: "login.spec.ts" },
        env: { LOGIN_TOKEN: "{{env.LOGIN_TOKEN}}" },
      },
    });
    expect(enqueue.statusCode).toBe(201);
    expect(enqueue.json().task.state).toBe("queued");

    const next = await s.inject({ method: "GET", url: "/runner/tasks/next?runnerId=r-1" });
    expect(next.statusCode).toBe(200);
    expect(next.json().task.id).toBe("t1");
    expect(next.json().task.state).toBe("leased");
    // 凭据只以引用下发
    expect(next.json().task.env.LOGIN_TOKEN).toBe("{{env.LOGIN_TOKEN}}");

    const done = await s.inject({
      method: "POST",
      url: "/runner/tasks/t1/result",
      payload: {
        status: "ok",
        summary: "12 条用例全部通过",
        artifacts: [{ kind: "trace", name: "trace.zip", uri: "file:///evidence/trace.zip" }],
      },
    });
    expect(done.statusCode).toBe(200);
    expect(done.json().task.state).toBe("done");

    const list = await s.inject({ method: "GET", url: "/runner/tasks" });
    expect(list.json().tasks).toHaveLength(1);
    expect(list.json().tasks[0].result.summary).toBe("12 条用例全部通过");
  });

  it("无任务可领 → 204", async () => {
    const s = makeApp(true);
    await s.inject({
      method: "POST",
      url: "/runner/heartbeat",
      payload: { id: "r-1", capabilities: ["http"] },
    });
    const res = await s.inject({ method: "GET", url: "/runner/tasks/next?runnerId=r-1" });
    expect(res.statusCode).toBe(204);
  });

  it("能力不匹配 → 不给领任务", async () => {
    const s = makeApp(true);
    await s.inject({
      method: "POST",
      url: "/runner/heartbeat",
      payload: { id: "r-http", capabilities: ["http"] },
    });
    await s.inject({
      method: "POST",
      url: "/runner/tasks",
      payload: { id: "t1", kind: "playwright", spec: {} },
    });
    const res = await s.inject({ method: "GET", url: "/runner/tasks/next?runnerId=r-http" });
    expect(res.statusCode).toBe(204);
  });

  it("入队参数非法 → 400；回报不存在的任务 → 404", async () => {
    const s = makeApp(true);
    const bad = await s.inject({
      method: "POST",
      url: "/runner/tasks",
      payload: { kind: "rm -rf", spec: {} },
    });
    expect(bad.statusCode).toBe(400);

    const missing = await s.inject({
      method: "POST",
      url: "/runner/tasks/nope/result",
      payload: { status: "ok", summary: "x" },
    });
    expect(missing.statusCode).toBe(404);
  });

  it("未设状态库 → 登记簿仍然可用（M3 起内存模式也建），只是不持久", async () => {
    const s = makeApp(false);
    const res = await s.inject({
      method: "POST",
      url: "/runner/heartbeat",
      payload: { id: "r-1" },
    });
    // M3 起内存模式也建 RunnerRegistry：
    // 否则开发期根本没有任务队列，「端侧执行」这条链路在本地根本跑不起来。
    expect(res.statusCode).toBe(200);
    expect(res.json().runner.id).toBe("r-1");
  });
});

describe("状态层：服务重启不丢状态", () => {
  it("同一状态库：重启后 Thread 与任务仍在", async () => {
    const dir2 = mkdtempSync(join(tmpdir(), "qdesk-persist-"));
    const path = join(dir2, "state.db");
    const locals: StateLayer[] = [];
    try {
      const firstState = createStateLayer({
        ...process.env,
        QDESK_STATE_DB: path,
      } as NodeJS.ProcessEnv);
      ownedStates.push(firstState);
      locals.push(firstState);
      const first = buildServer({ logger: false, state: firstState });
      await first.inject({
        method: "POST",
        url: "/triggers",
        payload: {
          source: "ci",
          type: "test_failed",
          threadKey: "feature:login",
          title: "登录断言失败",
          idempotencyKey: "ci-1",
        },
      });
      await first.inject({ method: "GET", url: "/orchestrator/flush" });
      await first.close();

      const secondState = createStateLayer({
        ...process.env,
        QDESK_STATE_DB: path,
      } as NodeJS.ProcessEnv);
      ownedStates.push(secondState);
      locals.push(secondState);
      const second = buildServer({ logger: false, state: secondState });
      const threads = await second.inject({ method: "GET", url: "/threads" });
      expect(threads.json().threads).toHaveLength(1);
      expect(threads.json().threads[0].key).toBe("feature:login");
      await second.close();
    } finally {
      // 先关库再删目录：Windows 上文件被占用时删不掉
      for (const s of locals) s.close();
      rmSync(dir2, { recursive: true, force: true });
    }
  });
});