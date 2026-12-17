/**
 * agent-core 共享类型。
 *
 * 对应 docs/architecture.md §3（Agent 循环）与 workbenches.md §0.1（统一循环）：
 * 规划(Plan) → 工具调用(Act) → 观察(Observe) → 反思(Reflect) → 循环/结束。
 */

/** 循环中的一步类型。 */
export type StepType = "plan" | "act" | "observe" | "reflect";

/** token 用量。 */
export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export function emptyUsage(): TokenUsage {
  return { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
}

export function addUsage(into: TokenUsage, add: TokenUsage): TokenUsage {
  into.promptTokens += add.promptTokens;
  into.completionTokens += add.completionTokens;
  into.totalTokens += add.totalTokens;
  return into;
}

/** 一条结构化轨迹记录（每步一条，可 JSON 导出回放）。 */
export interface TraceStep {
  /** 全局序号（从 1 开始）。 */
  seq: number;
  /** 所属循环步（从 1 开始；同一步内 act/observe 共享）。 */
  step: number;
  type: StepType;
  /** ISO 时间戳。 */
  at: string;
  durationMs: number;
  /** act 步：工具名。 */
  toolName?: string;
  /** act 步：工具参数（已通过校验的原始参数）。 */
  toolArgs?: unknown;
  /** 结果摘要（截断）。 */
  resultSummary?: string;
  /** 该动作是否成功。 */
  ok?: boolean;
  /** 失败原因。 */
  error?: string;
  /** plan 步：本次 provider 调用的 token 用量。 */
  tokens?: TokenUsage;
}

/** 结束原因。 */
export type StopReason =
  | "completed"
  | "max_steps"
  | "step_timeout"
  | "budget_exceeded"
  | "provider_error"
  | "internal_error";

/** 三层熔断触发标记（写进报告）。 */
export interface CircuitBreakers {
  /** 单步超时。 */
  stepTimeout: boolean;
  /** 循环上限。 */
  maxSteps: boolean;
  /** 总预算（token + 时间）。 */
  budget: boolean;
}

/** 循环最终报告（结构化，结束产出）。 */
export interface RunReport {
  /** completed = 正常结束；aborted = 被熔断或错误收束。 */
  status: "completed" | "aborted";
  stopReason: StopReason;
  /** 模型最后的反思文本（未产生则为空串）。 */
  finalText: string;
  /** 实际执行的循环步数。 */
  steps: number;
  /** 累计 token 用量。 */
  usage: TokenUsage;
  /** 总耗时（ms）。 */
  elapsedMs: number;
  /** 人类可读的收束原因。 */
  reason: string;
  /** 三层熔断触发情况。 */
  breakers: CircuitBreakers;
  /** 完整结构化轨迹。 */
  trace: TraceStep[];
}

// ---- provider 消息模型 ----

export type ChatRole = "system" | "user" | "assistant" | "tool";

/** 模型发起的一次工具调用。 */
export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface ChatMessage {
  role: ChatRole;
  /** assistant 带 toolCalls 时可为空串。 */
  content: string;
  /** role=tool 时：对应的 tool_call id。 */
  toolCallId?: string;
  /** role=assistant 时：本次发起的工具调用。 */
  toolCalls?: ToolCall[];
}

/** 暴露给模型的工具描述（OpenAI function calling 格式）。 */
export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema（子集，见 schema.ts）。 */
  parameters: Record<string, unknown>;
}

export interface ProviderRequest {
  messages: ChatMessage[];
  tools: ToolSpec[];
  signal?: AbortSignal;
}

export interface ProviderResponse {
  content: string;
  toolCalls: ToolCall[];
  usage: TokenUsage;
}

/** LLM provider 适配接口。 */
export interface ChatProvider {
  readonly name: string;
  complete(req: ProviderRequest): Promise<ProviderResponse>;
}
