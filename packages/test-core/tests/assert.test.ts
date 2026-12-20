import { describe, expect, it } from "vitest";
import { checkSchema, evaluate, jsonPath } from "../src/index.js";

const ctx = {
  status: 200,
  headers: { "content-type": "application/json", "x-trace-id": "abc-123" },
  body: { data: { id: 42, name: "order-1" }, items: [{ sku: "A" }, { sku: "B" }] },
  durationMs: 120,
};

describe("JSON 路径", () => {
  it("取值：属性、数组下标、根", () => {
    expect(jsonPath(ctx.body, "$.data.id").value).toBe(42);
    expect(jsonPath(ctx.body, "$.items[1].sku").value).toBe("B");
    expect(jsonPath(ctx.body, "$").value).toBe(ctx.body);
  });

  it("取不到时 found=false", () => {
    expect(jsonPath(ctx.body, "$.data.missing").found).toBe(false);
    expect(jsonPath(ctx.body, "$.items[9].sku").found).toBe(false);
    expect(jsonPath(ctx.body, "not-a-path").found).toBe(false);
  });
});

describe("断言判定", () => {
  it("状态码断言", () => {
    const ok = evaluate({ kind: "status", operator: "equals", expected: 200 }, ctx);
    expect(ok.passed).toBe(true);
    const bad = evaluate({ kind: "status", operator: "equals", expected: 201 }, ctx);
    expect(bad.passed).toBe(false);
    expect(bad.actual).toBe(200);
  });

  it("状态码属于集合（边界用例的宽松断言）", () => {
    expect(evaluate({ kind: "status", operator: "in", expected: [200, 400, 422] }, ctx).passed).toBe(true);
    expect(evaluate({ kind: "status", operator: "in", expected: [400, 422] }, ctx).passed).toBe(false);
  });

  it("JSON 路径存在性断言", () => {
    expect(evaluate({ kind: "json_path", path: "$.data.id", operator: "exists" }, ctx).passed).toBe(true);
    expect(evaluate({ kind: "json_path", path: "$.data.nope", operator: "exists" }, ctx).passed).toBe(false);
  });

  it("JSON 路径取值比较", () => {
    expect(
      evaluate({ kind: "json_path", path: "$.data.name", operator: "equals", expected: "order-1" }, ctx)
        .passed,
    ).toBe(true);
    expect(
      evaluate({ kind: "json_path", path: "$.data.name", operator: "not_equals", expected: "order-2" }, ctx)
        .passed,
    ).toBe(true);
  });

  it("响应时间断言", () => {
    expect(evaluate({ kind: "response_time", operator: "lt", expected: 1000 }, ctx).passed).toBe(true);
    expect(evaluate({ kind: "response_time", operator: "lt", expected: 50 }, ctx).passed).toBe(false);
  });

  it("响应头断言", () => {
    expect(
      evaluate({ kind: "header", path: "x-trace-id", operator: "equals", expected: "abc-123" }, ctx)
        .passed,
    ).toBe(true);
  });

  it("Schema 校验：类型、必填、枚举", () => {
    expect(checkSchema({ a: 1 }, { type: "object", properties: { a: { type: "integer" } }, required: ["a"] })).toEqual([]);
    expect(checkSchema({ a: "x" }, { type: "object", properties: { a: { type: "integer" } }, required: ["a"] }).length).toBeGreaterThan(0);
    expect(checkSchema({ a: 1 }, { type: "object", properties: { a: { type: "integer" } }, required: ["b"] }).length).toBeGreaterThan(0);
    expect(checkSchema("x", { type: "integer" }).length).toBeGreaterThan(0);
    expect(checkSchema("x", { enum: ["x", "y"] })).toEqual([]);
  });
});