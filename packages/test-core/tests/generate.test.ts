import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { generateCases, generateCasesForEndpoint, parseOpenApi } from "../src/index.js";

const spec = JSON.parse(
  readFileSync(fileURLToPath(new URL("../fixtures/orders.openapi.json", import.meta.url)), "utf8"),
) as unknown;

const endpoints = parseOpenApi(spec);

describe("用例生成（确定性，不靠模型猜）", () => {
  it("每个接口都产出正常用例", () => {
    const cases = generateCases(endpoints);
    for (const endpoint of endpoints) {
      const happy = cases.filter((c) => c.endpointId === endpoint.id && c.category === "happy");
      expect(happy).toHaveLength(1);
    }
  });

  it("正常用例断言定义里的成功码", () => {
    const created = endpoints.find((e) => e.id === "POST /api/orders")!;
    const cases = generateCasesForEndpoint(created);
    const happy = cases.find((c) => c.category === "happy")!;
    const status = happy.assertions.find((a) => a.kind === "status")!;
    expect(status.expected).toBe(201);
  });

  it("数值来源的边界值用例（min/max/越界），参数与请求体字段都覆盖", () => {
    const created = endpoints.find((e) => e.id === "POST /api/orders")!;
    const cases = generateCasesForEndpoint(created);
    const boundaries = cases.filter((c) => c.category === "boundary");
    // quantity 是**请求体字段**，边界值应落在 body 上
    const bodyValues = boundaries.map(
      (c) => (c.request.body as Record<string, unknown> | undefined)?.quantity,
    );
    expect(bodyValues).toContain(1);
    expect(bodyValues).toContain(100);
    expect(bodyValues).toContain(0);
    expect(bodyValues).toContain(101);
    // 边界用例的断言是宽松集合（合法边界可能被接受，也可能被拒绝）
    const status = boundaries[0].assertions.find((a) => a.kind === "status")!;
    expect(status.expected).toEqual([201, 400, 422]);
  });

  it("缺必填参数与类型错误的错误用例", () => {
    const cases = generateCases(endpoints);
    const errors = cases.filter((c) => c.category === "error");
    expect(errors.length).toBeGreaterThan(0);
    for (const e of errors) {
      const status = e.assertions.find((a) => a.kind === "status")!;
      expect(status.expected).toEqual([400, 422]);
    }
  });

  it("鉴权失败用例只出现在 secured 接口上", () => {
    const cases = generateCases(endpoints);
    const authCases = cases.filter((c) => c.category === "auth");
    expect(authCases).toHaveLength(1);
    expect(authCases[0].endpointId).toBe("GET /api/orders/{orderId}");
    expect(authCases[0].request.authenticated).toBe(false);
  });

  it("幂等重放用例只出现在非幂等写操作上", () => {
    const cases = generateCases(endpoints);
    const idem = cases.filter((c) => c.category === "idempotency");
    expect(idem).toHaveLength(1);
    expect(idem[0].endpointId).toBe("POST /api/orders");
  });

  it("请求体样本只取必填字段", () => {
    const created = endpoints.find((e) => e.id === "POST /api/orders")!;
    const cases = generateCasesForEndpoint(created);
    const happy = cases.find((c) => c.category === "happy")!;
    expect(happy.request.body).toEqual({ sku: 'test-value', quantity: 1 });
  });

  it("每个接口的用例数有上限（防止大接口爆炸）", () => {
    const cases = generateCases(endpoints, { maxCasesPerEndpoint: 3 });
    const perEndpoint = new Map<string, number>();
    for (const c of cases) {
      perEndpoint.set(c.endpointId, (perEndpoint.get(c.endpointId) ?? 0) + 1);
    }
    for (const count of perEndpoint.values()) expect(count).toBeLessThanOrEqual(3);
  });
});