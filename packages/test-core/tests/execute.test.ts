import { describe, expect, it } from 'vitest';
import { buildUrl, runCase, runCases, summarizeReport, type TestCase } from "../src/index.js";

function caseOf(over: Partial<TestCase> = {}): TestCase {
  return {
    id: "c1",
    endpointId: "GET /api/orders/{orderId}",
    method: "GET",
    path: "/api/orders/{orderId}",
    title: "查询订单",
    category: "happy",
    request: { params: { orderId: "42" }, headers: {}, authenticated: true },
    assertions: [{ kind: "status", operator: "equals", expected: 200 }],
    ...over,
  };
}

/** 记录每次请求的 fake fetch */
function fakeFetch(
  responses: { status: number; body: unknown }[],
): { impl: typeof fetch; calls: { url: string; init: RequestInit }[] } {
  const calls: { url: string; init: RequestInit }[] = [];
  let i = 0;
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    const r = responses[Math.min(i, responses.length - 1)];
    i += 1;
    return new Response(JSON.stringify(r.body), {
      status: r.status,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
  return { impl, calls };
}

/** 永远失败的 fetch（网络异常） */
function failingFetch(error: string): typeof fetch {
  return (async () => {
    throw new Error(error);
  }) as unknown as typeof fetch;
}

describe("URL 组装", () => {
  it("替换路径参数并拼 query", () => {
    const { url } = buildUrl("http://api/", "/api/orders/{orderId}", { orderId: "42", verbose: true });
    expect(url).toBe("http://api/api/orders/42?verbose=true");
  });
});

describe("执行", () => {
  it("断言全过 → passed", async () => {
    const { impl } = fakeFetch([{ status: 200, body: { id: 1 } }]);
    const result = await runCase(caseOf(), { baseUrl: "http://api", fetchImpl: impl });
    expect(result.outcome).toBe("passed");
    expect(result.status).toBe(200);
  });

  it("状态码不符 → failed（不是 errored）", async () => {
    const { impl } = fakeFetch([{ status: 401, body: { error: "unauthorized" } }]);
    const result = await runCase(caseOf(), { baseUrl: "http://api", fetchImpl: impl });
    expect(result.outcome).toBe("failed");
    expect(result.status).toBe(401);
    expect(result.assertions[0].passed).toBe(false);
  });

  it("网络异常 → errored（与断言失败分开归因）", async () => {
    const impl = failingFetch("ECONNREFUSED");
    const result = await runCase(caseOf(), { baseUrl: "http://api", fetchImpl: impl });
    expect(result.outcome).toBe("errored");
    expect(result.status).toBeNull();
    expect(result.error).toContain("ECONNREFUSED");
  });

  it("不带凭据的用例：鉴权头真的不发", async () => {
    const { impl, calls } = fakeFetch([{ status: 401, body: {} }]);
    await runCase(
      caseOf({
        request: { params: { orderId: "42" }, headers: {}, authenticated: false },
      }),
      {
        baseUrl: "http://api",
        fetchImpl: impl,
        env: { name: "staging", baseUrl: "http://api", headers: { Authorization: "Bearer secret" }, requiresApproval: false },
        secrets: { TOKEN: 'real-secret' },
      },
    );
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers.Authorization).toBeUndefined();
  });

  it("带凭据的用例：引用换成本机真值，但明文不进摘要", async () => {
    const { impl, calls } = fakeFetch([{ status: 200, body: {} }]);
    const result = await runCase(caseOf(), {
      baseUrl: "http://api",
      fetchImpl: impl,
      env: {
        name: "staging",
        baseUrl: "http://api",
        headers: { Authorization: "{{env.TOKEN}}" },
        requiresApproval: false,
      },
      secrets: { TOKEN: "super-secret-value" },
    });
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("super-secret-value");
    expect(result.requestSummary).not.toContain("super-secret-value");
  });

  it("幂等用例：连发两次并比较 id", async () => {
    const { impl, calls } = fakeFetch([
      { status: 201, body: { id: "o-1" } },
      { status: 201, body: { id: "o-1" } },
    ]);
    const result = await runCase(
      caseOf({
        method: "POST",
        path: "/api/orders",
        category: "idempotency",
        request: { params: {}, headers: {}, body: { sku: "A" }, authenticated: true },
      }),
      { baseUrl: "http://api", fetchImpl: impl },
    );
    expect(calls).toHaveLength(2);
    const idAssertion = result.assertions.find((a) => a.assertion.label?.includes("幂等"))!;
    expect(idAssertion.passed).toBe(true);
  });

  it("幂等但 id 不同 → 断言失败", async () => {
    const { impl } = fakeFetch([
      { status: 201, body: { id: "o-1" } },
      { status: 201, body: { id: "o-2" } },
    ]);
    const result = await runCase(
      caseOf({
        method: "POST",
        path: "/api/orders",
        category: "idempotency",
        request: { params: {}, headers: {}, body: {}, authenticated: true },
      }),
      { baseUrl: "http://api", fetchImpl: impl },
    );
    expect(result.outcome).toBe("failed");
  });
});

describe("报告", () => {
  it("汇总通过/失败/执行失败，并按接口聚合", async () => {
    const queue = [
      { status: 200, body: { id: 1 } },
      { status: 500, body: { error: "boom" } },
    ];
    let i = 0;
    const impl = (async () => {
      const r = queue[Math.min(i, queue.length - 1)];
      i += 1;
      return new Response(JSON.stringify(r.body), { status: r.status });
    }) as unknown as typeof fetch;
    const report = await runCases(
      [
        caseOf({ id: "c1" }),
        caseOf({ id: "c2", assertions: [{ kind: "status", operator: "equals", expected: 201 }] }),
      ],
      { baseUrl: "http://api", fetchImpl: impl },
    );
    expect(report.caseCount).toBe(2);
    expect(report.passed).toBe(1);
    expect(report.failed).toBe(1);
    expect(report.errored).toBe(0);
    expect(report.byEndpoint[0].total).toBe(2);
    expect(summarizeReport(report)).toContain("1/2 通过");
  });

  it("生产环境未获确认 → 拒绝执行（红线）", async () => {
    const { impl } = fakeFetch([{ status: 200, body: {} }]);
    await expect(
      runCases([caseOf()], {
        baseUrl: "http://prod",
        fetchImpl: impl,
        env: { name: "prod", baseUrl: "http://prod", headers: {}, requiresApproval: true },
      }),
    ).rejects.toThrow(/人工确认/);
  });

  it("生产环境已确认 → 放行", async () => {
    const { impl } = fakeFetch([{ status: 200, body: {} }]);
    const report = await runCases([caseOf()], {
      baseUrl: "http://prod",
      fetchImpl: impl,
      approved: true,
      env: { name: "prod", baseUrl: "http://prod", headers: {}, requiresApproval: true },
    });
    expect(report.caseCount).toBe(1);
  });
});