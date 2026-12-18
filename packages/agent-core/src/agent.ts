import { randomUUID } from 'node:crypto';
import type {
  ChatMessage,
  Provider,
  ProviderRequest,
  ProviderResponse,
  ToolSpec,
} from '@qdesk/providers';
import type { Budget, Event, EventType, ToolDef, Workbench } from './types.js';

/** 内置保留工具名（对 provider 暴露，但不产生 tool_call/tool_result 事件） */
const RESERVED_TOOLS = ['plan', 'reflect', 'report'] as const;

const INTERNAL_TOOL_SPECS: ToolSpec[] = [
  {
    name: 'plan',
    description: '更新执行计划（内置）',
    parameters: {
      type: 'object',
      properties: {
        steps: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              title: { type: 'string' },
              status: { type: 'string', enum: ['pending', 'running', 'done', 'failed'] },
            },
            required: ['id', 'title', 'status'],
          },
        },
      },
      required: ['steps'],
    },
  },
  {
    name: 'reflect',
    description: '记录一步反思（内置）',
    parameters: {
      type: 'object',
      properties: { note: { type: 'string' } },
      required: ['note'],
    },
  },
  {
    name: 'report',
    description: '产出最终报告并结束本次运行（内置）',
    parameters: {
      type: 'object',
      properties: {
        summary: { type: 'string' },
        metrics: { type: 'array' },
        artifacts: { type: 'array' },
      },
      required: ['summary'],
    },
  },
];

// ---------------------------------------------------------------------------
// 内部控制流错误（均不越过 run() 的迭代器边界）
// ---------------------------------------------------------------------------

/** 用户调用 abort() 触发：安静结束迭代器，不发 error 事件 */
class AbortError extends Error {
  constructor() {
    super('run aborted');
  }
}

/** 三层熔断或载荷校验失败：以 error 事件收束 */
class BreakerError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** provider.complete 抛出/拒绝（网络、HTTP 非 2xx、脚本耗尽等） */
class ProviderCallError extends Error {}

/** 工具 handler 有界重试 1 次后仍失败 / 未知工具名 */
class ToolFailedError extends Error {
  constructor(
    readonly code: 'TOOL_FAILED' | 'TOOL_NOT_FOUND',
    message: string,
  ) {
    super(message);
  }
}

interface Guards {
  stepDeadline: number;
  totalDeadline: number;
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function truncate(s: string, max = 500): string {
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

/** 事件里绝不出现密钥：对已知环境变量做兜底脱敏 */
function sanitizeMessage(message: string): string {
  let out = truncate(message);
  const key = process.env.QDESK_API_KEY;
  if (key && key.length > 0) out = out.split(key).join('[redacted]');
  return out;
}

/**
 * 把一次异步操作置于单步/总时长/abort 三重守卫之下。
 * - 入口先检查预算：预算已尽则不启动 work；
 * - 启动后任一守卫触发即以对应错误拒绝，且清理全部定时器；
 * - work 已在后台运行时无法取消（M1：handler 不接收 signal），其结果被忽略。
 */
function guard<T>(g: Guards, abortPromise: Promise<never>, work: () => Promise<T>): Promise<T> {
  const now = Date.now();
  if (now >= g.stepDeadline) {
    return Promise.reject(new BreakerError('STEP_TIMEOUT', '单步已超出 stepTimeoutMs 预算'));
  }
  if (now >= g.totalDeadline) {
    return Promise.reject(new BreakerError('TOTAL_TIMEOUT', '已超出 totalTimeoutMs 总时长预算'));
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(tStep);
      clearTimeout(tTotal);
      fn();
    };
    const tStep = setTimeout(() => {
      finish(() => reject(new BreakerError('STEP_TIMEOUT', '单步超过 stepTimeoutMs 预算')));
    }, Math.max(0, g.stepDeadline - now));
    const tTotal = setTimeout(() => {
      finish(() => reject(new BreakerError('TOTAL_TIMEOUT', '超过 totalTimeoutMs 总时长预算')));
    }, Math.max(0, g.totalDeadline - now));
    abortPromise.then(
      () => finish(() => reject(new AbortError())),
      () => finish(() => reject(new AbortError())),
    );
    let p: Promise<T>;
    try {
      p = work();
    } catch (e) {
      finish(() => reject(e));
      return;
    }
    p.then(
      (v) => finish(() => resolve(v)),
      (e) => finish(() => reject(e)),
    );
  });
}

export interface CreateAgentDeps {
  workbench: Workbench;
  systemPrompt: string;
  tools: ToolDef[];
  provider: Provider;
  budget: Budget;
}

/**
 * 契约最小 API（docs/contracts/m1-event-contract.md）：
 * createAgent(deps) → { run(task): AsyncIterable<Event>, abort(): void }
 *
 * 循环：规划(plan) → 工具调用(tool_call) → 观察(tool_result) → 反思(reflect)，
 * 以 report 事件或熔断 error 事件收束。事件 seq 从 1 单调递增。
 */
export function createAgent(deps: CreateAgentDeps): {
  run(task: string): AsyncIterable<Event>;
  abort(): void;
} {
  const { systemPrompt, tools, provider, budget } = deps;

  // 保留名校验与去重（fail fast，避免与内置 plan/reflect/report 冲突）
  const seen = new Set<string>();
  for (const t of tools) {
    if ((RESERVED_TOOLS as readonly string[]).includes(t.name)) {
      throw new Error(`工具名 ${t.name} 为内置保留名（plan/reflect/report），请换名`);
    }
    if (seen.has(t.name)) throw new Error(`工具名重复：${t.name}`);
    seen.add(t.name);
  }

  let aborted = false;
  let activeAbort: (() => void) | null = null;

  const abort = (): void => {
    aborted = true;
    activeAbort?.();
  };

  async function* run(task: string): AsyncIterable<Event> {
    if (aborted) return;

    const sessionId = `s-${randomUUID()}`;
    let seq = 0;
    const makeEvent = (type: EventType, payload: Record<string, unknown>): Event => ({
      sessionId,
      seq: ++seq,
      ts: new Date().toISOString(),
      type,
      payload,
    });

    const runStart = Date.now();
    const guards: Guards = {
      stepDeadline: runStart + budget.stepTimeoutMs,
      totalDeadline: runStart + budget.totalTimeoutMs,
    };

    let abortReject: () => void = () => {};
    const abortPromise = new Promise<never>((_, rej) => {
      abortReject = () => rej(new AbortError());
    });
    void abortPromise.catch(() => {}); // 防止未处理拒绝
    const controller = new AbortController();
    activeAbort = () => {
      controller.abort();
      abortReject();
    };

    let steps = 0;
    let usedTokens = 0;
    let callCounter = 0;
    let approvalSeq = 0;
    const usedCallIds = new Set<string>();
    const nextCallId = (): string => {
      let id: string;
      do {
        id = `c${++callCounter}`;
      } while (usedCallIds.has(id));
      usedCallIds.add(id);
      return id;
    };

    const messages: ChatMessage[] = [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: task },
    ];
    const toolSpecs: ToolSpec[] = [
      ...INTERNAL_TOOL_SPECS,
      ...tools.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters })),
    ];

    /** 工具执行：有界重试 1 次；仍失败抛 ToolFailedError（调用方转 error 事件） */
    const executeHandler = async (tool: ToolDef, args: object): Promise<string> => {
      let lastErr: unknown;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const out = await guard(guards, abortPromise, () =>
            Promise.resolve().then(() => tool.handler(args)),
          );
          return String(out);
        } catch (e) {
          if (e instanceof BreakerError || e instanceof AbortError) throw e;
          lastErr = e;
        }
      }
      throw new ToolFailedError('TOOL_FAILED', errMsg(lastErr));
    };

    try {
      yield makeEvent('message', { role: 'user', text: task });

      while (true) {
        if (aborted) return;
        if (steps >= budget.maxSteps) {
          throw new BreakerError('MAX_STEPS', `超过步数上限 maxSteps=${budget.maxSteps}`);
        }
        guards.stepDeadline = Date.now() + budget.stepTimeoutMs;

        // ① 规划/决策：provider 一轮响应
        let resp: ProviderResponse;
        try {
          const request: ProviderRequest = { messages, tools: toolSpecs, signal: controller.signal };
          resp = await guard(guards, abortPromise, () => provider.complete(request));
        } catch (e) {
          if (e instanceof BreakerError || e instanceof AbortError) throw e;
          throw new ProviderCallError(errMsg(e));
        }

        // token 估算熔断：有 usage 用 usage，否则按响应 JSON 长度 /4 估算
        const est = resp.usage
          ? resp.usage.promptTokens + resp.usage.completionTokens
          : Math.ceil(JSON.stringify(resp ?? {}).length / 4);
        usedTokens += est;
        if (usedTokens > budget.maxTokens) {
          throw new BreakerError(
            'MAX_TOKENS',
            `token 估算 ${usedTokens} 超过上限 maxTokens=${budget.maxTokens}`,
          );
        }
        if (aborted) return;

        const calls = resp.toolCalls ?? [];
        if (calls.length === 0) {
          // provider 未再请求工具：以 assistant message 收束（自然结束）
          if (resp.text && resp.text.length > 0) {
            yield makeEvent('message', { role: 'assistant', text: resp.text });
          }
          return;
        }
        messages.push({ role: 'assistant', content: resp.text ?? '', toolCalls: calls });

        let reported = false;
        for (const call of calls) {
          if (aborted) return;
          const callId = call.id && call.id.length > 0 ? call.id : nextCallId();
          usedCallIds.add(callId);
          const args = (call.args ?? {}) as object;

          // —— 内置工具：只发各自的事件，不发 tool_call/tool_result ——
          if (call.name === 'plan') {
            const stepsArg = (args as { steps?: unknown }).steps;
            if (!Array.isArray(stepsArg)) {
              yield makeEvent('error', { code: 'BAD_PAYLOAD', message: 'plan 缺少 steps 数组', retryable: false });
              return;
            }
            yield makeEvent('plan', { steps: stepsArg });
            messages.push({ role: 'tool', content: 'plan recorded', toolCallId: callId });
            continue;
          }
          if (call.name === 'reflect') {
            const note = (args as { note?: unknown }).note;
            if (typeof note !== 'string') {
              yield makeEvent('error', { code: 'BAD_PAYLOAD', message: 'reflect 缺少 note 字符串', retryable: false });
              return;
            }
            yield makeEvent('reflect', { note });
            messages.push({ role: 'tool', content: 'reflect recorded', toolCallId: callId });
            continue;
          }
          if (call.name === 'report') {
            const summary = (args as { summary?: unknown }).summary;
            if (typeof summary !== 'string') {
              yield makeEvent('error', { code: 'BAD_PAYLOAD', message: 'report 缺少 summary 字符串', retryable: false });
              return;
            }
            const metrics = (args as { metrics?: unknown }).metrics;
            const artifacts = (args as { artifacts?: unknown }).artifacts;
            yield makeEvent('report', {
              summary,
              metrics: Array.isArray(metrics) ? metrics : [],
              artifacts: Array.isArray(artifacts) ? artifacts : [],
            });
            reported = true;
            break;
          }

          // —— 用户工具 ——
          const tool = tools.find((t) => t.name === call.name);
          if (tool && tool.risk === 'high') {
            const approvalId = `a${++approvalSeq}`;
            yield makeEvent('approval_request', { approvalId, action: tool.name, risk: 'high', status: 'pending' });
            // TODO M5：真实审批交互（等待用户批准/拒绝；拒绝时发 status:'rejected' 并中止）。
            // M1 简化：发出 pending 后默认记为 approved 继续执行。
            yield makeEvent('approval_request', { approvalId, action: tool.name, risk: 'high', status: 'approved' });
          }

          yield makeEvent('tool_call', { callId, tool: call.name, args, status: 'running' });

          if (!tool) {
            const m = `未知工具：${call.name}`;
            yield makeEvent('tool_result', { callId, tool: call.name, status: 'error', resultSummary: m });
            yield makeEvent('error', { code: 'TOOL_NOT_FOUND', message: m, retryable: false });
            return;
          }

          let result: string;
          try {
            result = await executeHandler(tool, args);
          } catch (e) {
            if (e instanceof BreakerError || e instanceof AbortError) throw e;
            const m = sanitizeMessage(errMsg(e));
            const code = e instanceof ToolFailedError ? e.code : 'TOOL_FAILED';
            yield makeEvent('tool_result', { callId, tool: call.name, status: 'error', resultSummary: m });
            yield makeEvent('error', { code, message: m, retryable: false });
            return;
          }

          yield makeEvent('tool_result', { callId, tool: call.name, status: 'ok', resultSummary: result });
          messages.push({ role: 'tool', content: result, toolCallId: callId });
        }

        if (reported) return;
        steps += 1;
      }
    } catch (err) {
      // 任何异常都不允许崩掉迭代器：一律转为 error 事件后结束
      if (err instanceof AbortError) return;
      if (err instanceof BreakerError) {
        yield makeEvent('error', { code: err.code, message: sanitizeMessage(err.message), retryable: false });
        return;
      }
      if (err instanceof ProviderCallError) {
        yield makeEvent('error', { code: 'PROVIDER_ERROR', message: sanitizeMessage(err.message), retryable: false });
        return;
      }
      yield makeEvent('error', { code: 'INTERNAL', message: sanitizeMessage(errMsg(err)), retryable: false });
    } finally {
      if (activeAbort === abortReject) activeAbort = null;
    }
  }

  return { run, abort };
}
