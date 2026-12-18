# M1 事件与会话契约（v1，规划）

> 供 Loop（`agent-core` 事件输出）与 Pixel（界面 mock/渲染）共同遵守。任何变更需同步双方。

## Session

```ts
type Workbench = 'functional' | 'api' | 'ui-automation';

interface Session {
  id: string;
  workbench: Workbench;
  title: string;
  createdAt: string; // ISO 8601
  status: 'idle' | 'running' | 'awaiting_approval' | 'done' | 'error';
}
```

## Event（有序事件流，`seq` 从 1 单调递增）

```ts
interface Event {
  sessionId: string;
  seq: number;
  ts: string; // ISO 8601
  type:
    | 'plan' | 'tool_call' | 'tool_result' | 'reflect'
    | 'message' | 'report' | 'approval_request' | 'error';
  payload: Record<string, unknown>;
}
```

各 `type` 的 payload：

| type | payload |
|---|---|
| `message` | `{ role: 'user' \\| 'assistant', text: string }` |
| `plan` | `{ steps: [{ id, title, status: 'pending' \\| 'running' \\| 'done' \\| 'failed' }] }` |
| `tool_call` | `{ callId, tool, args, status: 'running' }` |
| `tool_result` | `{ callId, tool, status: 'ok' \\| 'error', resultSummary: string }` |
| `reflect` | `{ note: string }` |
| `report` | `{ summary: string, metrics: [{ name, value }], artifacts: [{ kind, name, uri? }] }` |
| `approval_request` | `{ approvalId, action, risk: 'high', status: 'pending' \\| 'approved' \\| 'rejected' }` |
| `error` | `{ code, message, retryable: boolean }` |

## agent-core 最小 API（Loop 实现；Pixel 只按事件渲染）

```ts
interface ToolDef {
  name: string;
  description: string;
  parameters: object;           // JSON Schema
  risk: 'low' | 'high';         // high → 触发 approval_request
  handler: (args: object) => Promise<string>;
}

interface Budget {
  maxSteps: number;
  stepTimeoutMs: number;
  totalTimeoutMs: number;
  maxTokens: number;
}

createAgent(deps: {
  workbench: Workbench;
  systemPrompt: string;
  tools: ToolDef[];
  provider: Provider;
  budget: Budget;
}): { run(task: string): AsyncIterable<Event>; abort(): void };
```

M1 简化：`approval_request` 发出后默认记为 `approved` 继续（真实审批交互属 M5，标注 TODO）。

## 示例 fixture

同目录 `fixtures/m1-demo-events.json`：一个完整的 `api` 工作台会话事件流。
Pixel 直接消费该文件渲染；Loop 的 demo 脚本输出必须与其同构。
