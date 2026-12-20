import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseOpenApi, primarySuccessCode } from "../src/index.js";

const spec = JSON.parse(
  readFileSync(fileURLToPath(new URL("../fixtures/orders.openapi.json", import.meta.url)), "utf8"),
) as unknown;

describe("OpenAPI 解析", () => {
  it("解析出接口清单", () => {
    const endpoints = parseOpenApi(spec);
    expect(endpoints.map((e) => e.id).sort()).toEqual([
      "GET /api/orders/{orderId}",
      "POST /api/login",
      "POST /api/orders",
    ]);
  });

  it("解析 path/query 参数与必填标记", () => {
    const endpoint = parseOpenApi(spec).find((e) => e.id === "GET /api/orders/{orderId}")!;
    const orderId = endpoint.parameters.find((p) => p.name === "orderId")!;
    expect(orderId.in).toBe("path");
    expect(orderId.required).toBe(true);
    expect(orderId.schema.maxLength).toBe(32);
    const verbose = endpoint.parameters.find((p) => p.name === "verbose")!;
    expect(verbose.in).toBe("query");
    expect(verbose.required).toBe(false);
  });

  it("解析请求体（$ref 解析到 components/schemas）", () => {
    const login = parseOpenApi(spec).find((e) => e.id === "POST /api/login")!;
    expect(login.requestBody?.properties?.username?.type).toBe("string");
    expect(login.requestBody?.required).toEqual(["username", "password"]);
  });

  it("识别鉴权接口与幂等性", () => {
    const endpoints = parseOpenApi(spec);
    const getOrder = endpoints.find((e) => e.id === "GET /api/orders/{orderId}")!;
    const postOrder = endpoints.find((e) => e.id === "POST /api/orders")!;
    expect(getOrder.secured).toBe(true);
    expect(getOrder.idempotent).toBe(true);
    expect(postOrder.secured).toBe(false);
    expect(postOrder.idempotent).toBe(false);
  });

  it("主成功码取定义里的 2xx", () => {
    const login = parseOpenApi(spec).find((e) => e.id === "POST /api/login")!;
    const created = parseOpenApi(spec).find((e) => e.id === "POST /api/orders")!;
    expect(primarySuccessCode(login.responses)).toBe(200);
    expect(primarySuccessCode(created.responses)).toBe(201);
  });

  it("非法输入不炸", () => {
    expect(parseOpenApi(null)).toEqual([]);
    expect(parseOpenApi({})).toEqual([]);
    expect(parseOpenApi({ paths: "not-an-object" })).toEqual([]);
  });
});