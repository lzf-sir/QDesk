import type {
  ChatMessage,
  Provider,
  ProviderRequest,
  ProviderResponse,
  ToolCallRequest,
} from './types.js';

export interface OpenAICompatibleOptions {
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  /** 测试注入用；默认全局 fetch */
  fetchImpl?: typeof fetch;
}

function parseArguments(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string' || raw.length === 0) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function toOpenAIMessage(m: ChatMessage): unknown {
  if (m.role === 'tool') {
    return { role: 'tool', tool_call_id: m.toolCallId ?? '', content: m.content };
  }
  if (m.role === 'assistant' && m.toolCalls && m.toolCalls.length > 0) {
    return {
      role: 'assistant',
      content: m.content.length > 0 ? m.content : null,
      tool_calls: m.toolCalls.map((c) => ({
        id: c.id ?? '',
        type: 'function',
        function: { name: c.name, arguments: JSON.stringify(c.args ?? {}) },
      })),
    };
  }
  return { role: m.role, content: m.content };
}

/**
 * OpenAI 兼容 chat completions Provider。
 *
 * 配置只来自构造参数或环境变量 QDESK_API_BASE / QDESK_API_KEY / QDESK_MODEL；
 * 密钥绝不写入日志、错误消息或事件。
 *
 * 状态：真实网络路径在本仓库 CI/开发环境未配置 QDESK_* 环境变量，属未验证；
 * 请求/响应解析由注入 fetch 的单元测试覆盖。
 */
export class OpenAICompatibleProvider implements Provider {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly model: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: OpenAICompatibleOptions = {}) {
    this.baseUrl = (options.baseUrl ?? process.env.QDESK_API_BASE ?? '').replace(/\/+$/, '');
    this.apiKey = options.apiKey ?? process.env.QDESK_API_KEY ?? '';
    this.model = options.model ?? process.env.QDESK_MODEL ?? '';
    if (!this.baseUrl || !this.apiKey || !this.model) {
      throw new Error(
        'OpenAICompatibleProvider 需要 QDESK_API_BASE / QDESK_API_KEY / QDESK_MODEL（只经环境变量或构造参数传入，禁止提交到仓库）',
      );
    }
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async complete(req: ProviderRequest): Promise<ProviderResponse> {
    const body = {
      model: this.model,
      messages: req.messages.map(toOpenAIMessage),
      tools: req.tools.map((t) => ({
        type: 'function',
        function: { name: t.name, description: t.description, parameters: t.parameters },
      })),
    };

    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: req.signal,
      });
    } catch (e) {
      // 不透传任何配置/密钥，只保留底层错误文本
      throw new Error(`provider 请求失败：${e instanceof Error ? e.message : String(e)}`);
    }

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`provider 返回 HTTP ${res.status}：${text.slice(0, 300)}`);
    }

    const data = (await res.json()) as {
      choices?: Array<{
        message?: {
          content?: string | null;
          tool_calls?: Array<{
            id?: string;
            function?: { name?: string; arguments?: string };
          }>;
        };
      }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };

    const message = data.choices?.[0]?.message;
    const toolCalls: ToolCallRequest[] = (message?.tool_calls ?? []).map((tc) => ({
      id: tc.id,
      name: tc.function?.name ?? '',
      args: parseArguments(tc.function?.arguments),
    }));

    const response: ProviderResponse = {};
    if (message?.content) response.text = message.content;
    if (toolCalls.length > 0) response.toolCalls = toolCalls;
    if (data.usage) {
      response.usage = {
        promptTokens: data.usage.prompt_tokens ?? 0,
        completionTokens: data.usage.completion_tokens ?? 0,
      };
    }
    return response;
  }
}
