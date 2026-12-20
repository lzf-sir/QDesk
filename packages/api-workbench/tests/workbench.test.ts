import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createApiTools, createApiWorker, createApiWorkbenchState, parseTaskInput } from "../src/index.js";

const spec = readFileSync(
  fileURLToPath(new URL("../../test-core/fixtures/orders.openapi.json", import.meta.url)),
  "utf8",
);

/** 假服务：按路径返回不同结果 */
function fakeServer(): { impl: typeof fetch; requests: { url: string; headers: Record<string, string> }[] } {
  const requests: { url: string; headers: Record<string, string> }[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    requests.push({ url, headers });
    if (url.includes("/api/login")) {
      return new Response(JSON.stringify({ token: "t-1", expiresIn: 3600 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.includes("/api/orders/o-1") || url.includes("/api/orders/test-value")) {
      return new Response(JSON.stringify({ id: "o-1", amount: 12.5 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ error: "not found" }), {
      status: 404,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
  return { impl, requests };
}

describe("接口测试台工具", () => {
  it("导入 → 列表 → 生成用例 → 执行 → 报告", async () => {
    const state = createApiWorkbenchState();
    const { impl } = fakeServer();
    const tools = createApiTools({ state, fetchImpl: impl });
    const call = async (name: string, args: object): Promise<string> => {
      const tool = tools.find((t) => t.name === name)!;
      return tool.handler(args);
    };

    const imported = await call("import_openapi", { specText: spec });
    expect(imported).toContain("已导入 3 个接口");
    expect(state.endpoints).toHaveLength(3);

    const listed = await call("list_endpoints", {});
    expect(listed).toContain("POST /api/login");

    const generated = await call("generate_cases", {});
    expect(generated).toContain("已生成");
    expect(state.cases.length).toBeGreaterThan(0);

    const output = await call("run_cases", { baseUrl: "http://api" });
    expect(output).toContain("执行完成");
    expect(state.report).toBeDefined();
    expect(state.report!.caseCount).toBe(state.cases.length);

    const report = await call("get_report", {});
    expect(report).toContain("报告");
  });

  it("非法 JSON 的接口定义 → 明确报错", async () => {
    const state = createApiWorkbenchState();
    const tools = createApiTools({ state });
    const tool = tools.find((t) => t.name === "import_openapi")!;
    await expect(tool.handler({ specText: "{not json" })).rejects.toThrow(/不是合法 JSON/);
  });

  it("没有接口定义就生成用例 → 报错而不是空跑", async () => {
    const state = createApiWorkbenchState();
    const tools = createApiTools({ state });
    const tool = tools.find((t) => t.name === "generate_cases")!;
    await expect(tool.handler({})).rejects.toThrow(/还没有接口定义/);
  });

  it("生产环境：没有确认通道 → 拒绝执行（红线）", async () => {
    const state = createApiWorkbenchState();
    const { impl, requests } = fakeServer();
    const tools = createApiTools({ state, fetchImpl: impl });
    const imp = tools.find((t) => t.name === "import_openapi")!;
    const gen = tools.find((t) => t.name === "generate_cases")!;
    const run = tools.find((t) => t.name === "run_cases")!;
    await imp.handler({ specText: spec });
    await gen.handler({});

    await expect(run.handler({ baseUrl: "http://prod", env: "prod" })).rejects.toThrow(/人工确认/);
    // 关键：一次请求都不该发出去
    expect(requests).toHaveLength(0);
  });

  it("生产环境：人工批准 → 放行；拒绝 → 不执行", async () => {
    const state = createApiWorkbenchState();
    const { impl, requests } = fakeServer();
    const tools = createApiTools({
      state,
      fetchImpl: impl,
      approval: { request: async () => "approved" },
    });
    const imp = tools.find((t) => t.name === "import_openapi")!;
    const gen = tools.find((t) => t.name === "generate_cases")!;
    const run = tools.find((t) => t.name === "run_cases")!;
    await imp.handler({ specText: spec });
    await gen.handler({});

    await run.handler({ baseUrl: "http://prod", env: "prod" });
    expect(requests.length).toBeGreaterThan(0);

    const rejecting = createApiTools({
      state: createApiWorkbenchState(),
      fetchImpl: impl,
      approval: { request: async () => "rejected" },
    });
    await rejecting.find((t) => t.name === "import_openapi")!.handler({ specText: spec });
    await rejecting.find((t) => t.name === "generate_cases")!.handler({});
    await expect(
      rejecting.find((t) => t.name === "run_cases")!.handler({ baseUrl: "http://prod", env: "prod" }),
    ).rejects.toThrow(/未获批准/);
  });
});

describe("失败归因", () => {
  it("401/403 → 用例/凭据问题，不是产品缺陷", async () => {
    const state = createApiWorkbenchState();
    const impl = (async () =>
      new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 })) as unknown as typeof fetch;
    const tools = createApiTools({ state, fetchImpl: impl });
    await tools.find((t) => t.name === "import_openapi")!.handler({ specText: spec });
    await tools.find((t) => t.name === "generate_cases")!.handler({});
    await tools.find((t) => t.name === "run_cases")!.handler({ baseUrl: "http://api" });

    const output = tools.find((t) => t.name === "get_report")!;
    const text = await output.handler({});
    expect(text).toContain("用例/脚本问题");
    expect(text).not.toContain("疑似产品缺陷");
  });

  it("连接被拒 → 环境问题（不冒充产品缺陷）", async () => {
    const state = createApiWorkbenchState();
    const impl = (async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof fetch;
    const tools = createApiTools({ state, fetchImpl: impl });
    await tools.find((t) => t.name === "import_openapi")!.handler({ specText: spec });
    await tools.find((t) => t.name === "generate_cases")!.handler({});
    await tools.find((t) => t.name === "run_cases")!.handler({ baseUrl: "http://api" });

    const text = await tools.find((t) => t.name === "get_report")!.handler({});
    expect(text).toContain("环境问题");
  });
});

describe("接口测试台 Worker", () => {
  it("design 票：导入定义并生成用例", async () => {
    const state = createApiWorkbenchState();
    const { impl } = fakeServer();
    const worker = createApiWorker({ state, fetchImpl: impl });
    const report = await worker.execute(
      { id: "t1", threadId: "thr-1", title: "生成用例", kind: "design", status: "open", mandateId: "m1", createdAt: "", updatedAt: "" },
      { id: "trg-1", source: "ci", type: "user_command", idempotencyKey: "i1", threadKey: "k", title: "导入", body: JSON.stringify({ specText: spec }), at: "" },
    );
    expect(report.outcome).toBe("passed");
    expect(report.summary).toContain("用例");
    expect(state.cases.length).toBeGreaterThan(0);
  });

  it("execute 票：缺地址 → blocked 并向人提问（不编造结果）", async () => {
    const state = createApiWorkbenchState();
    const worker = createApiWorker({ state });
    const report = await worker.execute(
      { id: "t2", threadId: "thr-1", title: "执行", kind: "execute", status: "open", mandateId: "m1", createdAt: "", updatedAt: "" },
      { id: "trg-2", source: "ci", type: "user_command", idempotencyKey: "i2", threadKey: "k", title: "执行", body: "{}", at: "" },
    );
    expect(report.outcome).toBe("blocked");
    expect(report.needsHuman).toBe(true);
    expect(report.question).toContain("地址");
  });

  it("非 JSON 的触发正文 → 解析为空输入而不是崩溃", () => {
    expect(parseTaskInput("随便一段话")).toEqual({});
    expect(parseTaskInput('{"baseUrl":"http://x"}')).toEqual({ baseUrl: "http://x" });
  });
});