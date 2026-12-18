/**
 * 集成测试：mock provider 端到端
 * 会话创建 → 发送消息 → 拿到完整事件流（Event[]，契约 m1-event-contract.md v1）
 * 与落库消息（fastify inject，无需起端口）。
 */
import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Provider } from "@qdesk/providers";
import { MockProvider, OpenAICompatibleProvider } from "@qdesk/providers";
import { buildServer } from "../src/server.js";
import { createProviderFromEnv } from "../src/provider.js";
import { InMemorySessionStore } from "../src/store.js";

let app: FastifyInstance | null = null;

function makeApp(init: Parameters<typeof buildServer>[0] = {}): FastifyInstance {
  app = buildServer({ logger: false, ...init });
  return app;
}

afterEach(async () => {
  await app?.close();
  app = null;
});

describe("GET /health", () => {
  it("返回 ok", async () => {
    const res = await makeApp().inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: "ok" });
  });
});

describe("会话 CRUD", () => {
  it("创建会话：缺 workbench 或非法值 → 400", async () => {
    const s = makeApp();
    for (const body of [{}, { workbench: "nope" }, { workbench: 42 }]) {
      const res = await s.inject({ method: "POST", url: "/sessions", payload: body });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toHaveProperty("error");
    }
  });

  it("创建会话：合法 workbench → 201，返回会话结构", async () => {
    const res = await makeApp().inject({
      method: "POST",
      url: "/sessions",
      payload: { workbench: "api", title: "登录接口回归" },
    });
    expect(res.statusCode).toBe(201);
    const { session } = res.json();
    expect(session).toMatchObject({ workbench: "api", title: "登录接口回归", messages: [] });
    expect(typeof session.id).toBe("string");
    expect(session.id.length).toBeGreaterThan(0);
  });

  it("按工作台列会话：三台列表互相独立", async () => {
    const s = makeApp();
    for (const workbench of ["functional", "api", "ui-automation"] as const) {
      const res = await s.inject({
        method: "POST",
        url: "/sessions",
        payload: { workbench, title: `会话-${workbench}` },
      });
      expect(res.statusCode).toBe(201);
    }

    const apiList = await s.inject({ method: "GET", url: "/sessions?workbench=api" });
    expect(apiList.statusCode).toBe(200);
    const sessions = apiList.json().sessions;
    expect(sessions).toHaveLength(1);
    expect(sessions[0].workbench).toBe("api");

    const fnList = await s.inject({ method: "GET", url: "/sessions?workbench=functional" });
    expect(fnList.json().sessions).toHaveLength(1);
    expect(fnList.json().sessions[0].workbench).toBe("functional");

    const missing = await s.inject({ method: "GET", url: "/sessions" });
    expect(missing.statusCode).toBe(400);
  });

  it("取单个会话：存在 → 200；不存在 → 404", async () => {
    const s = makeApp();
    const created = await s.inject({
      method: "POST",
      url: "/sessions",
      payload: { workbench: "functional" },
    });
    const id = created.json().session.id;

    const ok = await s.inject({ method: "GET", url: `/sessions/${id}` });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().session.id).toBe(id);

    const notFound = await s.inject({ method: "GET", url: "/sessions/does-not-exist" });
    expect(notFound.statusCode).toBe(404);
  });
});

describe("发送消息：mock provider 端到端", () => {
  async function createSession(s: FastifyInstance, workbench = "api"): Promise<string> {
    const res = await s.inject({ method: "POST", url: "/sessions", payload: { workbench } });
    expect(res.statusCode).toBe(201);
    return res.json().session.id;
  }

  it("创建 → 发消息 → 返回完整事件流（信封 + seq + payload 键）并落库", async () => {
    const s = makeApp();
    const id = await createSession(s);

    const res = await s.inject({
      method: "POST",
      url: `/sessions/${id}/messages`,
      payload: { content: "为登录接口设计正常与异常用例" },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();

    // 事件流完整：mock 脚本一轮 plan → reflect → report
    const events = body.events;
    expect(Array.isArray(events)).toBe(true);
    expect(events.map((e: { type: string }) => e.type)).toEqual([
      "message",
      "plan",
      "reflect",
      "report",
    ]);

    // 事件信封（契约 v1）：seq 从 1 单调递增、同一 sessionId、ISO 时间戳
    const sessionId = events[0].sessionId;
    expect(sessionId).toMatch(/^s-/);
    events.forEach((e: { seq: number; sessionId: string; ts: string }, i: number) => {
      expect(e.seq).toBe(i + 1);
      expect(e.sessionId).toBe(sessionId);
      expect(Number.isNaN(Date.parse(e.ts))).toBe(false);
    });

    // 各 type 的 payload 键集合（契约表）
    expect(events[0].payload).toEqual({ role: "user", text: "为登录接口设计正常与异常用例" });
    expect(Object.keys(events[1].payload)).toEqual(["steps"]);
    expect(events[1].payload.steps).toEqual([
      { id: "s1", title: "读取接口定义与历史用例", status: "done" },
      { id: "s2", title: "设计断言与异常用例", status: "done" },
    ]);
    expect(Object.keys(events[2].payload)).toEqual(["note"]);
    expect(Object.keys(events[3].payload).sort()).toEqual(["artifacts", "metrics", "summary"]);
    expect(typeof events[3].payload.summary).toBe("string");
    expect(Array.isArray(events[3].payload.metrics)).toBe(true);
    expect(Array.isArray(events[3].payload.artifacts)).toBe(true);

    // assistant 消息内容 = report.summary，且携带同一份事件流
    const summary = events[3].payload.summary as string;
    expect(summary.length).toBeGreaterThan(0);
    expect(body.message.role).toBe("assistant");
    expect(body.message.content).toBe(summary);
    expect(body.message.events).toEqual(events);

    // 消息落库：user + assistant，assistant 携带 events
    const fetched = await s.inject({ method: "GET", url: `/sessions/${id}` });
    const messages = fetched.json().session.messages;
    expect(messages).toHaveLength(2);
    expect(messages[0]).toMatchObject({ role: "user", content: "为登录接口设计正常与异常用例" });
    expect(messages[1].role).toBe("assistant");
    expect(messages[1].events).toEqual(events);
  });

  it("连续两条消息各自拿到独立事件流（seq 各自从 1、sessionId 不同）", async () => {
    const s = makeApp();
    const id = await createSession(s, "functional");

    const runs: Array<{ events: Array<{ seq: number; sessionId: string }> }> = [];
    for (const content of ["第一条", "第二条"]) {
      const res = await s.inject({
        method: "POST",
        url: `/sessions/${id}/messages`,
        payload: { content },
      });
      expect(res.statusCode).toBe(200);
      const { events } = res.json();
      expect(events.length).toBeGreaterThanOrEqual(4);
      expect(events[0].seq).toBe(1);
      expect(events[0].sessionId).toMatch(/^s-/);
      expect(events[events.length - 1].type).toBe("report");
      runs.push({ events });
    }
    expect(runs[0].events[0].sessionId).not.toBe(runs[1].events[0].sessionId);

    const fetched = await s.inject({ method: "GET", url: `/sessions/${id}` });
    const messages = fetched.json().session.messages;
    expect(messages).toHaveLength(4);
    expect(messages[1].events).toEqual(runs[0].events);
    expect(messages[3].events).toEqual(runs[1].events);
  });

  it("发消息的失败路径：未知会话 404、空内容 400", async () => {
    const s = makeApp();
    const notFound = await s.inject({
      method: "POST",
      url: "/sessions/nope/messages",
      payload: { content: "hi" },
    });
    expect(notFound.statusCode).toBe(404);

    const id = await createSession(s);
    for (const payload of [{}, { content: "" }, { content: "  " }, { content: 42 }]) {
      const bad = await s.inject({
        method: "POST",
        url: `/sessions/${id}/messages`,
        payload,
      });
      expect(bad.statusCode).toBe(400);
    }
  });

  it("provider 脚本耗尽 → 200 + error 事件（PROVIDER_ERROR），消息内容标注失败", async () => {
    const s = makeApp({ providerFactory: () => new MockProvider([]) });
    const id = await createSession(s);

    const res = await s.inject({
      method: "POST",
      url: `/sessions/${id}/messages`,
      payload: { content: "任意任务" },
    });
    expect(res.statusCode).toBe(200);
    const { events, message } = res.json();
    expect(events.map((e: { type: string }) => e.type)).toEqual(["message", "error"]);
    const err = events[1];
    expect(err.payload.code).toBe("PROVIDER_ERROR");
    expect(err.payload.retryable).toBe(false);
    expect(message.content).toContain("PROVIDER_ERROR");
    expect(message.events).toEqual(events);
  });

  it("provider 工厂抛配置错 → 500，错误信息只含变量名、不含 key", async () => {
    const s = makeApp({
      providerFactory: () => {
        throw new Error(
          "OpenAICompatibleProvider 需要 QDESK_API_BASE / QDESK_API_KEY / QDESK_MODEL（只经环境变量或构造参数传入，禁止提交到仓库）",
        );
      },
    });
    const id = await createSession(s);

    const res = await s.inject({
      method: "POST",
      url: `/sessions/${id}/messages`,
      payload: { content: "任意任务" },
    });
    expect(res.statusCode).toBe(500);
    const body = res.json();
    expect(body.error).toContain("QDESK_API_BASE");
    expect(body.error).not.toContain("sk-");
  });
});

describe("provider 选择", () => {
  it("无 QDESK_API_KEY → MockProvider；每消息新建实例", async () => {
    const seen: Provider[] = [];
    const s = makeApp({
      providerFactory: () => {
        const p = new MockProvider([{ text: "ok" }]);
        seen.push(p);
        return p;
      },
    });
    const created = await s.inject({
      method: "POST",
      url: "/sessions",
      payload: { workbench: "api" },
    });
    const id = created.json().session.id;
    await s.inject({ method: "POST", url: `/sessions/${id}/messages`, payload: { content: "a" } });
    await s.inject({ method: "POST", url: `/sessions/${id}/messages`, payload: { content: "b" } });
    expect(seen).toHaveLength(2);
    expect(seen[0]).not.toBe(seen[1]);
    expect(seen[0]).toBeInstanceOf(MockProvider);
  });

  it("createProviderFromEnv：无 key → mock；完整配置 → openai-compat；缺配置抛错且不泄漏 key", () => {
    const saved = { ...process.env };
    try {
      delete process.env.QDESK_API_KEY;
      delete process.env.QDESK_API_BASE;
      delete process.env.QDESK_MODEL;
      expect(createProviderFromEnv(process.env)).toBeInstanceOf(MockProvider);

      process.env.QDESK_API_KEY = "unit-test-key-value";
      process.env.QDESK_API_BASE = "https://example.invalid/v1";
      process.env.QDESK_MODEL = "test-model";
      const real = createProviderFromEnv(process.env);
      expect(real).toBeInstanceOf(OpenAICompatibleProvider);

      // 缺 base：构造抛错，消息只提变量名，绝不见 key 取值
      delete process.env.QDESK_API_BASE;
      let thrown: unknown;
      try {
        createProviderFromEnv(process.env);
      } catch (e) {
        thrown = e;
      }
      expect(thrown).toBeInstanceOf(Error);
      expect(String(thrown)).toContain("QDESK_API_BASE");
      expect(String(thrown)).not.toContain("unit-test-key-value");
    } finally {
      for (const k of ["QDESK_API_KEY", "QDESK_API_BASE", "QDESK_MODEL"] as const) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    }
  });
});

describe("存储缝：注入自定义 store", () => {
  it("路由只依赖 SessionStore 接口，可注入替换", async () => {
    const store = new InMemorySessionStore();
    const s = makeApp({ store });
    const res = await s.inject({
      method: "POST",
      url: "/sessions",
      payload: { workbench: "ui-automation" },
    });
    expect(res.statusCode).toBe(201);
    const id = res.json().session.id;
    expect((await store.get(id))?.workbench).toBe("ui-automation");
    expect(await store.list("ui-automation")).toHaveLength(1);
    expect(await store.list("api")).toHaveLength(0);
  });
});
