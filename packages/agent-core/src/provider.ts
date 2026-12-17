/**
 * Provider 适配。
 *
 * - OpenAIChatProvider：OpenAI 兼容 chat completions，原生 fetch 实现；
 *   API key 只从环境变量读（默认 OPENAI_API_KEY，可用 envVar 覆盖），
 *   绝不写入日志、错误信息或轨迹。
 * - MockProvider：脚本化应答，无 key 即可跑通完整循环（测试与 demo 用）。
 */
import type {
  ChatProvider,
  ProviderRequest,
  ProviderResponse,
  TokenUsage,
  ToolCall,
} from "./types.js";

export interface OpenAIChatProviderOptions {
  /** 显式传入 key（优先）；不传则读 process.env[envVar]。 */
  apiKey?: string;
  /** 环境变量名，默认 OPENAI_API_KEY。 */
  envVar?: string;
  /** 默认 https://api.openai.com/v1（兼容网关可覆盖）。 */
  baseUrl?: string;
  /** 默认 gpt-4o-mini。 */
  model?: string;
  /** 可注入的 fetch（测试用）。 */
  fetchImpl?: typeof fetch;
}

function readEnv(name: string): string | undefined {
  return typeof process !== "undefined" ? process.env[name] : undefined;
}

/** 构造 OpenAI 兼容请求体（纯函数，便于单测）。 */
export function buildChatRequestBody(
  req: ProviderRequest,
  model: string,
): Record<string, unknown> {
  const messages = req.messages.map((m) => {
    if (m.role === "tool") {
      return { role: "tool", tool_call_id: m.toolCallId ?? "", content: m.content };
    }
    if (m.role === "assistant" && m.toolCalls && m.toolCalls.length > 0) {
      return {
        role: "assistant",
        content: m.content === "" ? null : m.content,
        tool_calls: m.toolCalls.map((c) => ({
          id: c.id,
          type: "function",
          function: { name: c.name, arguments: JSON.stringify(c.arguments) },
        })),
      };
    }
    return { role: m.role, content: m.content };
  });

  const body: Record<string, unknown> = { model, messages };
  if (req.tools.length > 0) {
    body.tools = req.tools.map((t) => ({
      type: "function",
      function: { name: t.name, description: t.description, parameters: t.parameters },
    }));
    body.tool_choice = "auto";
  }
  return body;
}

function toNum(v: unknown, fallback = 0): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

/** 解析 OpenAI 兼容响应（纯函数，便于单测）。失败抛 Error。 */
export function parseChatResponseBody(body: unknown): ProviderResponse {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new Error("provider response is not a JSON object");
  }
  const b = body as Record<string, unknown>;
  const choices = b.choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    throw new Error("provider response has no choices");
  }
  const first = choices[0];
  if (typeof first !== "object" || first === null) {
    throw new Error("provider response choice is not an object");
  }
  const msg = ((first as Record<string, unknown>).message ?? {}) as Record<string, unknown>;
  const content = typeof msg.content === "string" ? msg.content : "";

  const toolCalls: ToolCall[] = [];
  const rawCalls = msg.tool_calls;
  if (rawCalls !== undefined && !Array.isArray(rawCalls)) {
    throw new Error("provider response tool_calls is not an array");
  }
  if (Array.isArray(rawCalls)) {
    for (let i = 0; i < rawCalls.length; i++) {
      const tc = rawCalls[i] as Record<string, unknown> | null;
      if (typeof tc !== "object" || tc === null) {
        throw new Error(`tool_calls[${i}] is not an object`);
      }
      const fn = (tc.function ?? {}) as Record<string, unknown>;
      const name = typeof fn.name === "string" ? fn.name : "";
      if (!name) throw new Error(`tool_calls[${i}] missing function.name`);
      const id = typeof tc.id === "string" && tc.id !== "" ? tc.id : `call_${i}`;
      let args: Record<string, unknown> = {};
      const rawArgs = fn.arguments;
      if (typeof rawArgs === "string" && rawArgs.trim() !== "") {
        let parsed: unknown;
        try {
          parsed = JSON.parse(rawArgs);
        } catch {
          throw new Error(`tool_calls[${i}] ("${name}") arguments is not valid JSON`);
        }
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          throw new Error(`tool_calls[${i}] ("${name}") arguments must be a JSON object`);
        }
        args = parsed as Record<string, unknown>;
      }
      toolCalls.push({ id, name, arguments: args });
    }
  }

  const u = (typeof b.usage === "object" && b.usage !== null ? b.usage : {}) as Record<
    string,
    unknown
  >;
  const promptTokens = toNum(u.prompt_tokens);
  const completionTokens = toNum(u.completion_tokens);
  const usage: TokenUsage = {
    promptTokens,
    completionTokens,
    totalTokens: toNum(u.total_tokens, promptTokens + completionTokens),
  };

  return { content, toolCalls, usage };
}

/** OpenAI 兼容 chat completions provider（原生 fetch）。 */
export class OpenAIChatProvider implements ChatProvider {
  readonly name = "openai-compat";
  private readonly apiKey: string;
  private readonly envVar: string;
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: OpenAIChatProviderOptions = {}) {
    this.envVar = opts.envVar ?? "OPENAI_API_KEY";
    const key = opts.apiKey ?? readEnv(this.envVar);
    if (!key) {
      // 只提示环境变量名，绝不回显任何 key 内容
      throw new Error(
        `OpenAIChatProvider: missing API key; set the ${this.envVar} environment variable (keys are read from env only)`,
      );
    }
    this.apiKey = key;
    this.baseUrl = (opts.baseUrl ?? "https://api.openai.com/v1").replace(/\/+$/, "");
    this.model = opts.model ?? "gpt-4o-mini";
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  async complete(req: ProviderRequest): Promise<ProviderResponse> {
    const init: RequestInit = {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify(buildChatRequestBody(req, this.model)),
    };
    if (req.signal) init.signal = req.signal;

    const res = await this.fetchImpl(`${this.baseUrl}/chat/completions`, init);
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      // 响应体来自服务端，不含本方 key；截断避免日志爆炸
      throw new Error(`provider HTTP ${res.status}: ${text.slice(0, 300)}`);
    }
    const json: unknown = await res.json();
    return parseChatResponseBody(json);
  }
}

/** mock 的一轮应答。 */
export interface MockTurn {
  content?: string;
  toolCalls?: ToolCall[];
}

/**
 * 脚本化 mock provider：按顺序出牌，牌出完后固定以 content 收尾。
 * 无 API key 即可驱动完整循环。
 */
export class MockProvider implements ChatProvider {
  readonly name = "mock";
  /** 记录收到的每次请求（测试断言用）。 */
  readonly requests: ProviderRequest[] = [];
  private remaining: MockTurn[];

  constructor(
    script: MockTurn[],
    private readonly usagePerCall: TokenUsage = {
      promptTokens: 12,
      completionTokens: 8,
      totalTokens: 20,
    },
  ) {
    this.remaining = [...script];
  }

  async complete(req: ProviderRequest): Promise<ProviderResponse> {
    this.requests.push(req);
    const turn = this.remaining.shift() ?? { content: "(mock: script exhausted)" };
    return {
      content: turn.content ?? "",
      toolCalls: turn.toolCalls ?? [],
      usage: { ...this.usagePerCall },
    };
  }
}
