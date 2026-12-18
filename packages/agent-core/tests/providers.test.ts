import { afterEach, describe, expect, it } from 'vitest';
import { OpenAICompatibleProvider } from '@qdesk/providers';
import type { ChatMessage, ToolSpec } from '@qdesk/providers';

const ENV_KEYS = ['QDESK_API_BASE', 'QDESK_API_KEY', 'QDESK_MODEL'] as const;
const saved: Record<string, string | undefined> = {};

function clearEnv(): void {
  for (const k of ENV_KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
}

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

const messages: ChatMessage[] = [
  { role: 'system', content: 'sys' },
  { role: 'user', content: 'hi' },
];
const tools: ToolSpec[] = [
  { name: 'echo', description: '回显', parameters: { type: 'object', properties: { text: { type: 'string' } } } },
];

describe('OpenAICompatibleProvider', () => {
  it('缺少 QDESK_* 环境变量时构造即抛错（消息只含变量名）', () => {
    clearEnv();
    expect(() => new OpenAICompatibleProvider()).toThrow(/QDESK_API_BASE/);
    expect(() => new OpenAICompatibleProvider()).not.toThrow(/sk-/);
  });

  it('环境变量提供配置：构造成功', () => {
    clearEnv();
    process.env.QDESK_API_BASE = 'http://127.0.0.1:9/v1';
    process.env.QDESK_API_KEY = 'sk-env-test';
    process.env.QDESK_MODEL = 'test-model';
    expect(() => new OpenAICompatibleProvider()).not.toThrow();
  });

  it('注入 fetch：请求构造正确，tool_calls/usage 解析正确', async () => {
    const seen: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl: typeof fetch = async (url, init) => {
      seen.push({ url: String(url), init: init as RequestInit });
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: null,
                tool_calls: [
                  { id: 'call_1', function: { name: 'echo', arguments: '{"text":"hi"}' } },
                ],
              },
            },
          ],
          usage: { prompt_tokens: 7, completion_tokens: 3 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };

    const p = new OpenAICompatibleProvider({
      baseUrl: 'http://127.0.0.1:9/v1/',
      apiKey: 'sk-injected',
      model: 'test-model',
      fetchImpl,
    });
    const resp = await p.complete({ messages, tools });

    expect(seen).toHaveLength(1);
    expect(seen[0].url).toBe('http://127.0.0.1:9/v1/chat/completions'); // 尾斜杠被清理
    expect(seen[0].init.headers).toMatchObject({ authorization: 'Bearer sk-injected' });

    expect(resp.toolCalls).toEqual([{ id: 'call_1', name: 'echo', args: { text: 'hi' } }]);
    expect(resp.usage).toEqual({ promptTokens: 7, completionTokens: 3 });
    expect(resp.text).toBeUndefined();
  });

  it('网络失败：错误消息不泄露密钥', async () => {
    const fetchImpl: typeof fetch = async () => {
      throw new Error('connect ECONNREFUSED');
    };
    const p = new OpenAICompatibleProvider({
      baseUrl: 'http://127.0.0.1:9/v1',
      apiKey: 'sk-super-secret',
      model: 'test-model',
      fetchImpl,
    });

    await expect(p.complete({ messages, tools })).rejects.toThrow('provider 请求失败');
    await expect(p.complete({ messages, tools })).rejects.not.toThrow(/sk-super-secret/);
  });

  it('HTTP 非 2xx：抛出带状态码的错误且不泄露密钥', async () => {
    const fetchImpl: typeof fetch = async () =>
      new Response('{"error":"unauthorized"}', { status: 401 });
    const p = new OpenAICompatibleProvider({
      baseUrl: 'http://127.0.0.1:9/v1',
      apiKey: 'sk-super-secret',
      model: 'test-model',
      fetchImpl,
    });

    await expect(p.complete({ messages, tools })).rejects.toThrow('HTTP 401');
    await expect(p.complete({ messages, tools })).rejects.not.toThrow(/sk-super-secret/);
  });
});
