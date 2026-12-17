import { afterEach, describe, expect, it } from "vitest";
import {
  MockProvider,
  OpenAIChatProvider,
  buildChatRequestBody,
  parseChatResponseBody,
} from "../src/index.js";

afterEach(() => {
  delete process.env.OPENAI_API_KEY;
  delete process.env.QDESK_TEST_KEY;
});

describe("buildChatRequestBody", () => {
  it("映射 system/user/assistant(tool_calls)/tool 消息与工具清单", () => {
    const body = buildChatRequestBody(
      {
        messages: [
          { role: "system", content: "sys" },
          { role: "user", content: "hi" },
          {
            role: "assistant",
            content: "",
            toolCalls: [{ id: "c1", name: "t1", arguments: { x: 1 } }],
          },
          { role: "tool", toolCallId: "c1", content: "result" },
        ],
        tools: [{ name: "t1", description: "d", parameters: { type: "object" } }],
      },
      "test-model",
    );
    expect(body.model).toBe("test-model");
    const msgs = body.messages as Array<Record<string, unknown>>;
    expect(msgs).toHaveLength(4);
    expect(msgs[2]?.tool_calls).toEqual([
      { id: "c1", type: "function", function: { name: "t1", arguments: '{"x":1}' } },
    ]);
    expect(msgs[3]).toEqual({ role: "tool", tool_call_id: "c1", content: "result" });
    const tools = body.tools as Array<Record<string, unknown>>;
    expect(tools[0]).toMatchObject({ type: "function", function: { name: "t1" } });
  });

  it("无工具时不带 tools 字段", () => {
    const body = buildChatRequestBody(
      { messages: [{ role: "user", content: "hi" }], tools: [] },
      "m",
    );
    expect("tools" in body).toBe(false);
  });
});

describe("parseChatResponseBody", () => {
  it("解析文本应答与 usage", () => {
    const r = parseChatResponseBody({
      choices: [{ message: { role: "assistant", content: "hello" } }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    });
    expect(r.content).toBe("hello");
    expect(r.toolCalls).toEqual([]);
    expect(r.usage).toEqual({ promptTokens: 10, completionTokens: 5, totalTokens: 15 });
  });

  it("解析 tool_calls，arguments 是 JSON 字符串", () => {
    const r = parseChatResponseBody({
      choices: [
        {
          message: {
            content: "",
            tool_calls: [
              { id: "c1", function: { name: "f", arguments: '{"a":"b"}' } },
            ],
          },
        },
      ],
    });
    expect(r.toolCalls).toEqual([{ id: "c1", name: "f", arguments: { a: "b" } }]);
  });

  it("total_tokens 缺失时回退为 prompt+completion", () => {
    const r = parseChatResponseBody({
      choices: [{ message: { content: "x" } }],
      usage: { prompt_tokens: 3, completion_tokens: 4 },
    });
    expect(r.usage.totalTokens).toBe(7);
  });

  it("失败路径：arguments 非法 JSON → 抛错", () => {
    expect(() =>
      parseChatResponseBody({
        choices: [
          {
            message: {
              tool_calls: [{ id: "c1", function: { name: "f", arguments: "{oops" } }],
            },
          },
        ],
      }),
    ).toThrow("not valid JSON");
  });

  it("失败路径：choices 为空 → 抛错", () => {
    expect(() => parseChatResponseBody({ choices: [] })).toThrow("no choices");
  });
});

describe("OpenAIChatProvider", () => {
  it("无环境变量 key → 构造即抛错，且只提示变量名", () => {
    process.env.OPENAI_API_KEY = "";
    expect(() => new OpenAIChatProvider()).toThrow("OPENAI_API_KEY");
    expect(() => new OpenAIChatProvider()).not.toThrow(/sk-/);
  });

  it("支持自定义环境变量名", () => {
    expect(() => new OpenAIChatProvider({ envVar: "QDESK_TEST_KEY" })).toThrow(
      "QDESK_TEST_KEY",
    );
  });

  it("带 key 时通过注入的 fetch 发请求（不触网）", async () => {
    let capturedUrl = "";
    let capturedInit: RequestInit | undefined;
    const fakeFetch: typeof fetch = async (url, init) => {
      capturedUrl = String(url);
      capturedInit = init as RequestInit;
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: "ok" } }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };
    const p = new OpenAIChatProvider({
      apiKey: "test-key-not-real",
      baseUrl: "https://example.invalid/v1/",
      model: "m1",
      fetchImpl: fakeFetch,
    });
    const r = await p.complete({ messages: [{ role: "user", content: "hi" }], tools: [] });
    expect(r.content).toBe("ok");
    expect(capturedUrl).toBe("https://example.invalid/v1/chat/completions");
    const auth = (capturedInit?.headers as Record<string, string>).authorization;
    expect(auth).toBe("Bearer test-key-not-real");
    // 请求体中不含 key
    expect(String(capturedInit?.body)).not.toContain("test-key-not-real");
  });

  it("HTTP 非 2xx → 抛出含状态码的错误", async () => {
    const fakeFetch: typeof fetch = async () =>
      new Response("server error", { status: 500 });
    const p = new OpenAIChatProvider({ apiKey: "k", fetchImpl: fakeFetch });
    await expect(
      p.complete({ messages: [{ role: "user", content: "hi" }], tools: [] }),
    ).rejects.toThrow("HTTP 500");
  });
});

describe("MockProvider", () => {
  it("按脚本出牌，出完后固定收尾", async () => {
    const m = new MockProvider([{ content: "first" }]);
    const req = { messages: [], tools: [] };
    expect((await m.complete(req)).content).toBe("first");
    expect((await m.complete(req)).content).toContain("exhausted");
    expect(m.requests).toHaveLength(2);
  });
});
