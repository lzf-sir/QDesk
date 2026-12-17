import { describe, expect, it, vi } from "vitest";
import { ToolRegistry } from "../src/index.js";

function registry(handler?: (args: Record<string, unknown>) => unknown): ToolRegistry {
  const r = new ToolRegistry();
  r.register({
    name: "greet",
    description: "greet someone",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", minLength: 1 },
        times: { type: "integer", minimum: 1, maximum: 3 },
      },
      required: ["name"],
      additionalProperties: false,
    },
    handler: handler ?? ((args) => `hello ${String(args.name)}`),
  });
  return r;
}

describe("工具注册", () => {
  it("注册后可列出 name/description/schema", () => {
    const r = registry();
    expect(r.list()).toHaveLength(1);
    expect(r.list()[0]?.name).toBe("greet");
    expect(r.list()[0]?.parameters).toHaveProperty("required");
  });

  it("重复注册同名工具抛错", () => {
    const r = registry();
    expect(() =>
      r.register({
        name: "greet",
        description: "dup",
        parameters: { type: "object" },
        handler: () => "",
      }),
    ).toThrow("already registered");
  });

  it("缺少 handler 或空名字抛错", () => {
    const r = new ToolRegistry();
    expect(() =>
      r.register({ name: "", description: "x", parameters: {}, handler: () => "" }),
    ).toThrow("non-empty");
  });
});

describe("参数校验失败路径（invoke）", () => {
  it("缺少必填字段 → invalid_arguments，handler 不执行", async () => {
    const handler = vi.fn(() => "done");
    const r = registry(handler);
    const res = await r.invoke("greet", {});
    expect(res.ok).toBe(false);
    expect(res.errorKind).toBe("invalid_arguments");
    expect(res.output).toContain('missing required property "name"');
    expect(res.validationErrors?.length).toBeGreaterThan(0);
    expect(handler).not.toHaveBeenCalled();
  });

  it("类型不符 → invalid_arguments，handler 不执行", async () => {
    const handler = vi.fn(() => "done");
    const r = registry(handler);
    const res = await r.invoke("greet", { name: 123 });
    expect(res.ok).toBe(false);
    expect(res.errorKind).toBe("invalid_arguments");
    expect(res.output).toContain("expected type string");
    expect(handler).not.toHaveBeenCalled();
  });

  it("范围/枚举违规 → invalid_arguments", async () => {
    const r = registry();
    const res = await r.invoke("greet", { name: "a", times: 99 });
    expect(res.ok).toBe(false);
    expect(res.errorKind).toBe("invalid_arguments");
    expect(res.output).toContain("maximum");
  });

  it("additionalProperties: false → 多余字段被拒绝", async () => {
    const r = registry();
    const res = await r.invoke("greet", { name: "a", evil: true });
    expect(res.ok).toBe(false);
    expect(res.output).toContain('unexpected property "evil"');
  });

  it("未知工具 → unknown_tool，且列出已注册工具", async () => {
    const r = registry();
    const res = await r.invoke("nope", {});
    expect(res.ok).toBe(false);
    expect(res.errorKind).toBe("unknown_tool");
    expect(res.output).toContain("greet");
  });

  it("handler 抛错 → tool_error，不向上抛", async () => {
    const r = registry(() => {
      throw new Error("boom");
    });
    const res = await r.invoke("greet", { name: "a" });
    expect(res.ok).toBe(false);
    expect(res.errorKind).toBe("tool_error");
    expect(res.output).toContain("boom");
  });

  it("校验通过时正常执行", async () => {
    const r = registry();
    const res = await r.invoke("greet", { name: "loop", times: 2 });
    expect(res.ok).toBe(true);
    expect(res.output).toBe("hello loop");
  });
});

describe("权限级别（需审批）", () => {
  function approvalRegistry(): ToolRegistry {
    const r = new ToolRegistry();
    r.register({
      name: "delete_asset",
      description: "dangerous",
      parameters: { type: "object", properties: {} },
      permission: "approval",
      handler: () => "deleted",
    });
    return r;
  }

  it("无审批回调 → approval_required，handler 不执行", async () => {
    const r = approvalRegistry();
    const spy = vi.spyOn(r.get("delete_asset")!, "handler");
    const res = await r.invoke("delete_asset", {});
    expect(res.ok).toBe(false);
    expect(res.errorKind).toBe("approval_required");
    expect(spy).not.toHaveBeenCalled();
  });

  it("审批拒绝 → approval_required，handler 不执行", async () => {
    const r = approvalRegistry();
    const res = await r.invoke("delete_asset", {}, { approve: () => false });
    expect(res.ok).toBe(false);
    expect(res.errorKind).toBe("approval_required");
  });

  it("审批通过 → 正常执行", async () => {
    const r = approvalRegistry();
    const res = await r.invoke("delete_asset", {}, { approve: () => true });
    expect(res.ok).toBe(true);
    expect(res.output).toBe("deleted");
  });

  it("低权限工具不需要审批", async () => {
    const r = registry();
    const res = await r.invoke("greet", { name: "a" }, { approve: () => false });
    expect(res.ok).toBe(true);
  });
});
