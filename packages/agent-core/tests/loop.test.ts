import { describe, expect, it } from "vitest";
import {
  MockProvider,
  ToolRegistry,
  runAgent,
  type ChatProvider,
  type ProviderRequest,
  type ProviderResponse,
  type TraceStep,
} from "../src/index.js";

function makeTools(): ToolRegistry {
  const r = new ToolRegistry();
  r.register({
    name: "noop",
    description: "do nothing",
    parameters: { type: "object", properties: {} },
    handler: () => "ok",
  });
  r.register({
    name: "hang",
    description: "never resolves",
    parameters: { type: "object", properties: {} },
    handler: () => new Promise<string>(() => {}),
  });
  return r;
}

const foreverToolCall: ChatProvider = {
  name: "forever",
  async complete(): Promise<ProviderResponse> {
    return {
      content: "",
      toolCalls: [{ id: `c_${Math.random()}`, name: "noop", arguments: {} }],
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
    };
  },
};

const hangingProvider: ChatProvider = {
  name: "hanging",
  complete: () => new Promise<ProviderResponse>(() => {}),
};

const failingProvider: ChatProvider = {
  name: "failing",
  async complete(): Promise<ProviderResponse> {
    throw new Error("HTTP 503 service unavailable");
  },
};

describe("runAgent 循环终止", () => {
  it("模型不再调用工具时正常结束，产出结构化报告与完整 trace", async () => {
    const provider = new MockProvider([
      {
        content: "",
        toolCalls: [{ id: "1", name: "noop", arguments: {} }],
      },
      { content: "全部完成。" },
    ]);
    const trace: TraceStep[] = [];
    const report = await runAgent({
      task: "demo task",
      provider,
      tools: makeTools(),
      onTrace: (s) => trace.push(s),
    });

    expect(report.status).toBe("completed");
    expect(report.stopReason).toBe("completed");
    expect(report.finalText).toBe("全部完成。");
    expect(report.steps).toBe(2);
    expect(report.reason).toContain("finished");
    expect(report.trace.map((s) => s.type)).toEqual([
      "plan",
      "act",
      "observe",
      "plan",
      "reflect",
    ]);
    // trace 与实时回调一致
    expect(trace).toEqual(report.trace);
    // token 累计（mock 每次 20）
    expect(report.usage.totalTokens).toBe(40);
    // 每条 trace 都有耗时与时间戳
    for (const s of report.trace) {
      expect(typeof s.durationMs).toBe("number");
      expect(s.at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    }
    // act 步记录了工具与参数
    const act = report.trace.find((s) => s.type === "act");
    expect(act?.toolName).toBe("noop");
    expect(act?.toolArgs).toEqual({});
  });

  it("provider 返回的工具参数即使未通过校验，也以观察文本回注而不中断", async () => {
    const tools = new ToolRegistry();
    let called = false;
    tools.register({
      name: "strict",
      description: "requires x:number",
      parameters: {
        type: "object",
        properties: { x: { type: "number" } },
        required: ["x"],
      },
      handler: () => {
        called = true;
        return "never";
      },
    });
    const provider = new MockProvider([
      {
        content: "",
        toolCalls: [{ id: "1", name: "strict", arguments: { x: "not-a-number" } }],
      },
      { content: "参数错误已收到，结束。" },
    ]);
    const report = await runAgent({ task: "t", provider, tools });

    expect(report.status).toBe("completed");
    expect(called).toBe(false); // 校验失败路径：handler 未执行
    const observe = report.trace.find((s) => s.type === "observe");
    expect(observe?.ok).toBe(false);
    expect(observe?.resultSummary).toContain("invalid arguments");
  });
});

describe("熔断层 1：单步超时", () => {
  it("provider 调用挂起 → step_timeout，优雅收束", async () => {
    const report = await runAgent({
      task: "t",
      provider: hangingProvider,
      tools: makeTools(),
      limits: { stepTimeoutMs: 50 },
    });
    expect(report.status).toBe("aborted");
    expect(report.stopReason).toBe("step_timeout");
    expect(report.breakers.stepTimeout).toBe(true);
    expect(report.reason).toContain("timed out");
    expect(report.finalText).toContain("任务未完成");
    expect(report.trace.some((s) => s.type === "plan" && s.ok === false)).toBe(true);
  });

  it("工具执行挂起 → step_timeout，优雅收束", async () => {
    const provider = new MockProvider([
      {
        content: "",
        toolCalls: [{ id: "1", name: "hang", arguments: {} }],
      },
    ]);
    const report = await runAgent({
      task: "t",
      provider,
      tools: makeTools(),
      limits: { stepTimeoutMs: 50, maxSteps: 5 },
    });
    expect(report.status).toBe("aborted");
    expect(report.stopReason).toBe("step_timeout");
    expect(report.breakers).toEqual({
      stepTimeout: true,
      maxSteps: false,
      budget: false,
    });
    const act = report.trace.find((s) => s.type === "act");
    expect(act?.ok).toBe(false);
    expect(act?.error).toContain("timed out");
  });
});

describe("熔断层 2：循环上限", () => {
  it("无限工具调用在默认上限 20 步收束", async () => {
    const report = await runAgent({ task: "t", provider: foreverToolCall, tools: makeTools() });
    expect(report.status).toBe("aborted");
    expect(report.stopReason).toBe("max_steps");
    expect(report.breakers.maxSteps).toBe(true);
    expect(report.steps).toBe(20);
    expect(report.reason).toContain("max steps (20)");
    expect(report.finalText).toContain("任务未完成");
  });

  it("自定义上限生效", async () => {
    const report = await runAgent({
      task: "t",
      provider: foreverToolCall,
      tools: makeTools(),
      limits: { maxSteps: 3 },
    });
    expect(report.stopReason).toBe("max_steps");
    expect(report.steps).toBe(3);
  });
});

describe("熔断层 3：总预算", () => {
  it("token 超预算 → budget_exceeded", async () => {
    // mock 每次调用 100 token；上限 150：第 1 步后 100，第 2 步 plan 后 200 ≥ 150
    const provider = new MockProvider(
      [
        { content: "", toolCalls: [{ id: "1", name: "noop", arguments: {} }] },
        { content: "", toolCalls: [{ id: "2", name: "noop", arguments: {} }] },
        { content: "done" },
      ],
      { promptTokens: 60, completionTokens: 40, totalTokens: 100 },
    );
    const report = await runAgent({
      task: "t",
      provider,
      tools: makeTools(),
      limits: { maxTokens: 150 },
    });
    expect(report.status).toBe("aborted");
    expect(report.stopReason).toBe("budget_exceeded");
    expect(report.breakers.budget).toBe(true);
    expect(report.usage.totalTokens).toBe(200);
    expect(report.reason).toContain("budget");
  });

  it("时间超预算 → budget_exceeded（在任何 provider 调用之前）", async () => {
    const provider = new MockProvider([{ content: "should not run" }]);
    const report = await runAgent({
      task: "t",
      provider,
      tools: makeTools(),
      limits: { maxElapsedMs: 0 },
    });
    expect(report.status).toBe("aborted");
    expect(report.stopReason).toBe("budget_exceeded");
    expect(report.breakers.budget).toBe(true);
    expect(report.steps).toBe(0);
    expect(provider.requests.length).toBe(0); // 没有发出任何模型调用
  });
});

describe("provider 错误", () => {
  it("provider 抛错 → provider_error，不向上抛", async () => {
    const report = await runAgent({ task: "t", provider: failingProvider, tools: makeTools() });
    expect(report.status).toBe("aborted");
    expect(report.stopReason).toBe("provider_error");
    expect(report.reason).toContain("503");
    const plan = report.trace.find((s) => s.type === "plan");
    expect(plan?.ok).toBe(false);
    expect(plan?.error).toContain("503");
  });
});
