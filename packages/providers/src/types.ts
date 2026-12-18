/** Provider 层公共类型（agent-core 依赖本接口，不感知具体实现） */

export interface ToolCallRequest {
  /** provider 可省略；agent-core 会补生成并保证会话内唯一 */
  id?: string;
  name: string;
  args: Record<string, unknown>;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  /** assistant 消息携带的工具调用（供 OpenAI 协议回传） */
  toolCalls?: ToolCallRequest[];
  /** tool 结果消息对应的 callId */
  toolCallId?: string;
}

export interface ToolSpec {
  name: string;
  description: string;
  parameters: object; // JSON Schema
}

export interface ProviderResponse {
  text?: string;
  toolCalls?: ToolCallRequest[];
  usage?: { promptTokens: number; completionTokens: number };
}

export interface ProviderRequest {
  messages: ChatMessage[];
  tools: ToolSpec[];
  /** agent-core 传入的中止信号（abort() 时触发） */
  signal?: AbortSignal;
}

export interface Provider {
  complete(req: ProviderRequest): Promise<ProviderResponse>;
}
