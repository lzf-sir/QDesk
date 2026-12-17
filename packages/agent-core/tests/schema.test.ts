import { describe, expect, it } from "vitest";
import { validateSchema } from "../src/index.js";

describe("validateSchema（JSON Schema 子集）", () => {
  const schema = {
    type: "object",
    properties: {
      url: { type: "string", pattern: "^https?://" },
      retries: { type: "integer", minimum: 0, maximum: 5 },
      tags: { type: "array", items: { type: "string" }, maxItems: 3 },
      mode: { enum: ["fast", "safe"] },
    },
    required: ["url"],
    additionalProperties: false,
  };

  it("合法对象通过", () => {
    expect(validateSchema(schema, { url: "https://x.dev", retries: 1, tags: ["a"] })).toEqual(
      [],
    );
  });

  it("缺必填 + 类型错 + 多余字段一次全报", () => {
    const errs = validateSchema(schema, { retries: "x", extra: 1 });
    const paths = errs.map((e) => e.message);
    expect(paths.some((m) => m.includes('missing required property "url"'))).toBe(true);
    expect(paths.some((m) => m.includes("expected type integer"))).toBe(true);
    expect(paths.some((m) => m.includes('unexpected property "extra"'))).toBe(true);
  });

  it("嵌套路径可定位", () => {
    const errs = validateSchema(schema, { url: "ftp://x", tags: [1] });
    expect(errs.some((e) => e.path === "$.url" && e.message.includes("pattern"))).toBe(true);
    expect(errs.some((e) => e.path === "$.tags[0]")).toBe(true);
  });

  it("oneOf / anyOf", () => {
    const s = {
      anyOf: [
        { type: "object", properties: { a: { type: "string" } }, required: ["a"] },
        { type: "object", properties: { b: { type: "number" } }, required: ["b"] },
      ],
    };
    expect(validateSchema(s, { a: "x" })).toEqual([]);
    expect(validateSchema(s, { c: 1 }).length).toBeGreaterThan(0);

    const s2 = {
      oneOf: [
        { type: "string" },
        { type: "number" },
      ],
    };
    expect(validateSchema(s2, "x")).toEqual([]);
    expect(validateSchema(s2, true).length).toBeGreaterThan(0);
  });

  it("null 与 undefined 的区分：null 不满足 type object", () => {
    expect(validateSchema({ type: "object" }, null).length).toBe(1);
    // undefined 缺失由 required 负责；作为值不匹配任何类型
    expect(validateSchema({ type: "string" }, undefined).length).toBe(1);
  });
});
