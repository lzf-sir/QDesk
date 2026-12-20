/**
 * 契约类型：docs/contracts/m1-event-contract.md（v1）+ v2 扩展（见 docs/contracts/v2-event-contract.md）
 * 本文件的形状以契约为准，任何变更需同步 Pixel（事件渲染方）。
 */

export type Workbench = 'functional' | 'api' | 'ui-automation';

export interface Session {
  id: string;
  workbench: Workbench;
  title: string;
  createdAt: string; // ISO 8601
  status: 'idle' | 'running' | 'awaiting_approval' | 'done' | 'error';
}

export type EventType =
  | 'plan'
  | 'tool_call'
  | 'tool_result'
  | 'reflect'
  | 'message'
  | 'report'
  | 'approval_request'
  | 'error'
  // v2：全双工长任务（后台执行，结果异步回流）
  | 'task_started'
  | 'task_result'
  | 'task_stopped';

/** 有序事件流中的单条事件；seq 从 1 单调递增 */
export interface Event {
  sessionId: string;
  seq: number;
  ts: string; // ISO 8601
  type: EventType;
  payload: Record<string, unknown>;
}

/**
 * 长任务后台模式（全双工）。
 *
 * `start` 立即返回 handle，循环不等待；`done` 兑现时结果作为
 * `task_result` 事件异步回流。`stop` 用于终止过长的后台任务。
 */
export interface BackgroundTool {
  start: (args: object) => Promise<{ handle: string; done: Promise<string> }>;
  stop: (args: { handle: string }) => Promise<string>;
}

export interface ToolDef {
  name: string;
  description: string;
  parameters: object; // JSON Schema
  risk: 'low' | 'high'; // high → 触发 approval_request
  handler: (args: object) => Promise<string>;
  /** 可选：长任务后台模式。存在时 Agent 走 start/stop 异步路径，不阻塞对话 */
  background?: BackgroundTool;
}

export interface Budget {
  maxSteps: number;
  stepTimeoutMs: number;
  totalTimeoutMs: number;
  maxTokens: number;
}