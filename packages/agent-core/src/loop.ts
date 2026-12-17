/**
 * 统一 Agent 循环：规划(Plan) → 工具调用(Act) → 观察(Observe) → 反思(Reflect) → 循环/结束。
 *
 * 对应 docs/architecture.md §3 与 workbenches.md §0.1：
 * - 三层熔断：单步超时、循环上限（默认 20 步）、总预算（token + 时间）；
 *   任何一层触发都优雅收束，产出结构化报告并写明触发的熔断层。
 * - 每步产生结构化 trace（步骤类型、工具与参数、结果摘要、耗时、token 用量）。
 * - 失败不中断整轮：工具/参数错误转成观察文本交给模型，由模型反思补救。
 *
 * 注：stopReason/reason 直接在各分支赋值（不封装成闭包），
 * 以便 TypeScript 控制流分析在报告产出处完成收窄。
 */
import {
  addUsage,
  emptyUsage,
  type ChatMessage,
  type ChatProvider,
  type CircuitBreakers,
  type RunReport,
  type StopReason,
  type TokenUsage,
  type TraceStep,
} from "./types.js";
import type { ToolRegistry } from "./tools.js";

export interface LoopLimits {
  /** 循环上限，默认 20 步。 */
  maxSteps?: number;
  /** 单步超时（provider 调用或单次工具执行），默认 30_000 ms。 */
  stepTimeoutMs?: number;
  /** 总 token 预算，默认 200_000。 */
  maxTokens?: number;
  /** 总时间预算（ms），默认 600_000。 */
  maxElapsedMs?: number;
}

export interface RunAgentOptions {
  task: string;
  provider: ChatProvider;
  tools: ToolRegistry;
  systemPrompt?: string;
  limits?: LoopLimits;
  /** 审批回调：permission="approval" 的工具执行前询问（M1 无 UI，由调用方接入）。 */
  approve?: (toolName: string, args: Record<string, unknown>) => boolean | Promise<boolean>;
  /** 每条 trace 实时回调（驱动界面时间线）。 */
  onTrace?: (step: TraceStep) => void;
}

const DEFAULT_LIMITS: Required<LoopLimits> = {
  maxSteps: 20,
  stepTimeoutMs: 30_000,
  maxTokens: 200_000,
  maxElapsedMs: 600_000,
};

const DEFAULT_SYSTEM_PROMPT =
  "你是 QDesk 测试 Agent。按计划逐步调用工具完成任务，观察每次结果并反思修正；" +
  "无法完成时明确说明原因，不编造结果。";

export class StepTimeoutError extends Error {
  constructor(what: string, ms: number) {
    super(`${what} timed out after ${ms}ms`);
    this.name = "StepTimeoutError";
  }
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new StepTimeoutError(what, ms)), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

function summarize(text: string, max = 500): string {
  return text.length > max ? `${text.slice(0, max)}…(${text.length} chars)` : text;
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * 跑一次完整循环。永不抛出：一切以 RunReport 返回。
 */
export async function runAgent(opts: RunAgentOptions): Promise<RunReport> {
  const limits: Required<LoopLimits> = { ...DEFAULT_LIMITS, ...opts.limits };
  const startedAt = Date.now();
  const trace: TraceStep[] = [];
  const usage: TokenUsage = emptyUsage();
  const breakers: CircuitBreakers = { stepTimeout: false, maxSteps: false, budget: false };

  let seq = 0;
  const record = (partial: Omit<TraceStep, "seq" | "at">): TraceStep => {
    const step: TraceStep = { seq: ++seq, at: new Date().toISOString(), ...partial };
    trace.push(step);
    opts.onTrace?.(step);
    return step;
  };

  const messages: ChatMessage[] = [
    { role: "system", content: opts.systemPrompt ?? DEFAULT_SYSTEM_PROMPT },
    { role: "user", content: opts.task },
  ];

  let stopReason: StopReason | null = null;
  let finalText = "";
  let stepsRun = 0;
  let reason = "";

  const budgetExceeded = (): boolean =>
    usage.totalTokens >= limits.maxTokens || Date.now() - startedAt >= limits.maxElapsedMs;

  for (let step = 1; step <= limits.maxSteps; step++) {
    // ---- 熔断层 3：总预算（进入新一步前检查） ----
    if (budgetExceeded()) {
      breakers.budget = true;
      stopReason = "budget_exceeded";
      reason = `total budget exceeded before step ${step}: tokens ${usage.totalTokens}/${limits.maxTokens}, elapsed ${Date.now() - startedAt}ms/${limits.maxElapsedMs}ms`;
      break;
    }
    stepsRun = step;

    // ---- Plan：provider 调用（熔断层 1：单步超时） ----
    const planStart = Date.now();
    try {
      const resp = await withTimeout(
        opts.provider.complete({ messages, tools: opts.tools.list() }),
        limits.stepTimeoutMs,
        `provider call at step ${step}`,
      );
      addUsage(usage, resp.usage);
      const planSummary = resp.toolCalls.length
        ? `tool_calls: ${resp.toolCalls.map((c) => c.name).join(", ")}`
        : summarize(resp.content);
      record({
        step,
        type: "plan",
        durationMs: Date.now() - planStart,
        tokens: resp.usage,
        ok: true,
        resultSummary: planSummary,
      });

      // ---- Reflect（结束）：模型不再调用工具 = 反思完成 ----
      if (resp.toolCalls.length === 0) {
        finalText = resp.content;
        record({
          step,
          type: "reflect",
          durationMs: 0,
          ok: true,
          resultSummary: summarize(resp.content),
        });
        stopReason = "completed";
        reason = `model finished at step ${step}`;
        break;
      }

      messages.push({
        role: "assistant",
        content: resp.content,
        toolCalls: resp.toolCalls,
      });

      // ---- 熔断层 3：预算（执行工具前检查） ----
      if (budgetExceeded()) {
        breakers.budget = true;
        stopReason = "budget_exceeded";
        reason = `total budget exceeded before act at step ${step}: tokens ${usage.totalTokens}/${limits.maxTokens}`;
        break;
      }

      // ---- Act + Observe：逐个执行工具调用 ----
      let toolTimedOut = false;
      for (const call of resp.toolCalls) {
        const actStart = Date.now();
        let result;
        try {
          result = await withTimeout(
            opts.tools.invoke(call.name, call.arguments, {
              approve: opts.approve,
            }),
            limits.stepTimeoutMs,
            `tool "${call.name}" at step ${step}`,
          );
        } catch (e) {
          if (e instanceof StepTimeoutError) {
            breakers.stepTimeout = true;
            record({
              step,
              type: "act",
              durationMs: Date.now() - actStart,
              toolName: call.name,
              toolArgs: call.arguments,
              ok: false,
              error: e.message,
            });
            stopReason = "step_timeout";
            reason = e.message;
            toolTimedOut = true;
            break;
          }
          // 非超时的意外错误：转成观察文本，不中断整轮
          const msg = errorMessage(e);
          result = {
            ok: false,
            output: `Error: unexpected failure invoking tool "${call.name}": ${msg}`,
            errorKind: "tool_error" as const,
          };
        }

        record({
          step,
          type: "act",
          durationMs: Date.now() - actStart,
          toolName: call.name,
          toolArgs: call.arguments,
          ok: result.ok,
          error: result.ok ? undefined : result.errorKind,
        });
        record({
          step,
          type: "observe",
          durationMs: 0,
          toolName: call.name,
          ok: result.ok,
          resultSummary: summarize(result.output),
          error: result.ok ? undefined : result.errorKind,
        });
        messages.push({
          role: "tool",
          toolCallId: call.id,
          content: result.output,
        });
      }
      if (toolTimedOut) break;
    } catch (e) {
      if (e instanceof StepTimeoutError) {
        breakers.stepTimeout = true;
        record({
          step,
          type: "plan",
          durationMs: Date.now() - planStart,
          ok: false,
          error: e.message,
        });
        stopReason = "step_timeout";
        reason = e.message;
        break;
      }
      // 模型不可用（网络/HTTP 错误等）：优雅收束，写进报告
      const msg = errorMessage(e);
      record({
        step,
        type: "plan",
        durationMs: Date.now() - planStart,
        ok: false,
        error: msg,
      });
      stopReason = "provider_error";
      reason = `provider failed at step ${step}: ${msg}`;
      break;
    }
  }

  // ---- 熔断层 2：循环上限 ----
  if (stopReason === null) {
    breakers.maxSteps = true;
    stopReason = "max_steps";
    reason = `reached max steps (${limits.maxSteps}); the task is unfinished and the report reflects partial progress`;
  }

  if (stopReason !== "completed" && finalText === "") {
    finalText = `（任务未完成：${reason}）`;
  }

  const report: RunReport = {
    status: stopReason === "completed" ? "completed" : "aborted",
    stopReason,
    finalText,
    steps: stepsRun,
    usage: { ...usage },
    elapsedMs: Date.now() - startedAt,
    reason,
    breakers,
    trace,
  };
  return report;
}
