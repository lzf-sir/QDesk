/**
 * 契约类型：docs/contracts/m1-event-contract.md（v1，规划）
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
  | 'error';

/** 有序事件流中的单条事件；seq 从 1 单调递增 */
export interface Event {
  sessionId: string;
  seq: number;
  ts: string; // ISO 8601
  type: EventType;
  payload: Record<string, unknown>;
}

export interface ToolDef {
  name: string;
  description: string;
  parameters: object; // JSON Schema
  risk: 'low' | 'high'; // high → 触发 approval_request
  handler: (args: object) => Promise<string>;
}

export interface Budget {
  maxSteps: number;
  stepTimeoutMs: number;
  totalTimeoutMs: number;
  maxTokens: number;
}
