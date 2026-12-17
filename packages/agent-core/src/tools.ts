/**
 * 工具注册机制：name、description、JSON Schema 参数校验、权限级别标注。
 *
 * 对应 docs/architecture.md §5：
 * - 工具按工作台分组注册：名称、参数 schema、权限级别（低 / 需审批）、幂等性标注。
 * - 高风险工具（生产请求、外部单据写入、资产删除）标记为「需审批」。
 *
 * invoke 的失败路径（不抛异常，全部转成模型可读的观察文本）：
 * - unknown_tool        工具未注册
 * - invalid_arguments   参数 JSON Schema 校验失败（handler 不会被调用）
 * - approval_required   需审批且未获批准（handler 不会被调用）
 * - tool_error          handler 抛错
 */
import { validateSchema, type SchemaError } from "./schema.js";
import type { ToolSpec } from "./types.js";

/** 权限级别：低 = 可直接执行；approval = 执行前必须经用户审批。 */
export type PermissionLevel = "low" | "approval";

export interface ToolContext {
  signal?: AbortSignal;
}

export interface ToolDefinition {
  name: string;
  description: string;
  /** 参数 JSON Schema（对象根）。 */
  parameters: Record<string, unknown>;
  /** 默认 "low"。 */
  permission?: PermissionLevel;
  /** 执行体；返回字符串或可 JSON 序列化的值。 */
  handler: (args: Record<string, unknown>, ctx: ToolContext) => unknown | Promise<unknown>;
}

export type ToolErrorKind =
  | "unknown_tool"
  | "invalid_arguments"
  | "approval_required"
  | "tool_error";

export interface ToolInvocationResult {
  ok: boolean;
  /** 回注给模型的观察文本（成功 = 输出，失败 = 错误说明）。 */
  output: string;
  errorKind?: ToolErrorKind;
  validationErrors?: SchemaError[];
}

export interface InvokeOptions {
  /** 审批回调；缺省视为“当前无人可审批”。 */
  approve?: (toolName: string, args: Record<string, unknown>) => boolean | Promise<boolean>;
  signal?: AbortSignal;
}

function safeStringify(v: unknown): string {
  try {
    const s = JSON.stringify(v);
    return s === undefined ? String(v) : s;
  } catch {
    return String(v);
  }
}

function summarize(v: unknown, max = 4000): string {
  const s = typeof v === "string" ? v : safeStringify(v);
  return s.length > max ? `${s.slice(0, max)}…(${s.length} chars)` : s;
}

/** 工具注册表。每个工作台一套工具集，注册进同一个 registry。 */
export class ToolRegistry {
  private readonly tools = new Map<string, ToolDefinition>();

  register(def: ToolDefinition): this {
    if (!def.name || typeof def.name !== "string") {
      throw new Error("tool name must be a non-empty string");
    }
    if (this.tools.has(def.name)) {
      throw new Error(`tool "${def.name}" already registered`);
    }
    if (typeof def.handler !== "function") {
      throw new Error(`tool "${def.name}" must have a handler function`);
    }
    this.tools.set(def.name, def);
    return this;
  }

  has(name: string): boolean {
    return this.tools.has(name);
  }

  get(name: string): ToolDefinition | undefined {
    return this.tools.get(name);
  }

  /** 暴露给模型的工具清单。 */
  list(): ToolSpec[] {
    return [...this.tools.values()].map((t) => ({
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    }));
  }

  /** 已注册工具名（错误信息里用）。 */
  names(): string[] {
    return [...this.tools.keys()];
  }

  /**
   * 执行一次工具调用。任何失败都以 ToolInvocationResult 返回，
   * 不向上抛——由循环转成观察文本交给模型。
   */
  async invoke(
    name: string,
    rawArgs: unknown,
    opts: InvokeOptions = {},
  ): Promise<ToolInvocationResult> {
    const def = this.tools.get(name);
    if (!def) {
      return {
        ok: false,
        errorKind: "unknown_tool",
        output: `Error: unknown tool "${name}". Registered tools: ${this.names().join(", ") || "(none)"}.`,
      };
    }

    // 参数校验（失败路径：handler 不执行）
    const args = rawArgs ?? {};
    const errors = validateSchema(def.parameters, args);
    if (errors.length > 0) {
      const detail = errors.map((e) => `${e.path}: ${e.message}`).join("; ");
      return {
        ok: false,
        errorKind: "invalid_arguments",
        validationErrors: errors,
        output: `Error: invalid arguments for tool "${name}": ${detail}`,
      };
    }

    // 审批（失败路径：未批准则不执行）
    if ((def.permission ?? "low") === "approval") {
      let granted = false;
      if (opts.approve) {
        granted = await opts.approve(name, args as Record<string, unknown>);
      }
      if (!granted) {
        return {
          ok: false,
          errorKind: "approval_required",
          output: `Error: tool "${name}" requires user approval and was not approved. Do not retry until the user approves; report this to the user instead.`,
        };
      }
    }

    try {
      const out = await def.handler(args as Record<string, unknown>, { signal: opts.signal });
      return { ok: true, output: summarize(out) };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        errorKind: "tool_error",
        output: `Error: tool "${name}" failed: ${msg}`,
      };
    }
  }
}
