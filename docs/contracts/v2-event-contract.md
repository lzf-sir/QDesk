# v2 事件契约（事件驱动 + 全双工）

> 在 [m1-event-contract.md](m1-event-contract.md) 之上扩展，**向后兼容**：v1 的事件类型与 payload 键集合不变，新增项只做加法。
> 设计依据：[docs/superagent-design.md](../superagent-design.md) §5。
> 参与方：Loop（`agent-core` 事件输出）、Forge（`services/api` 编排面）、Pixel（界面渲染）。

## 1. 两套信封，各司其职

v2 引入**两个事件信封**，不要混用：

| 信封 | 生产者 | 用途 | 形状 |
|---|---|---|---|
| **会话事件** `Event` | `agent-core` | 一次 Worker 会话内的有序事件流 | `{ sessionId, seq, ts, type, payload }`（**v1 不变**） |
| **编排事件** `OrchestratorEvent` | `packages/orchestrator` | 全局有序流，带 Thread/Ticket/Trigger 归属 | `{ seq, ts, type, threadId?, ticketId?, triggerId?, payload }` |

**为什么分开**：会话事件是「Worker 内部发生了什么」，编排事件是「系统层面发生了什么」。
把 threadId 塞进会话事件会破坏 v1 的信封形状（`isomorphism.test.ts` 对键集合做了强校验），
也会让 Worker 泄漏编排层的概念——**Worker 不该知道 Thread 的存在**。

## 2. 会话事件：新增类型

```ts
interface Event {
  sessionId: string;
  seq: number;      // 会话内单调递增（v1 语义不变）
  ts: string;
  type:
    | 'plan' | 'tool_call' | 'tool_result' | 'reflect'
    | 'message' | 'report' | 'approval_request' | 'error'
    // —— v2 新增：全双工长任务 ——
    | 'task_started' | 'task_result' | 'task_stopped';
  payload: Record<string, unknown>;
}
```

| type | payload | 说明 |
|---|---|---|
| `task_started` | `{ callId, tool, handle }` | 后台长任务已启动；`handle` 是终止它用的句柄 |
| `task_result` | `{ callId, tool, handle, status: 'ok'\|'error', resultSummary }` | 后台长任务完成，结果异步回流 |
| `task_stopped` | `{ callId, tool, handle, reason }` | 后台长任务被终止 |

## 3. 会话事件：新增 payload 字段（可选，向后兼容）

| type | 新增字段 | 说明 |
|---|---|---|
| `tool_call` | `mode: 'foreground' \| 'background'` | `background` 表示走 start/stop 异步路径，不阻塞对话 |
| `tool_call` / `tool_result` | `handle?: string` | 后台任务的句柄，用于把卡片与 `task_*` 事件关联起来 |
| `approval_request` | `mandateId?: string` | 本次授权票据（见 §5） |

> 前台工具的 `tool_call` payload 键集合保持 `{ callId, tool, args, status }` 不变；
> 只有后台工具才带 `mode`/`handle`。渲染方按字段存在与否兼容两种形态。

## 4. 编排事件（全局流）

```ts
interface OrchestratorEvent {
  seq: number;              // 全局单调递增
  ts: string;
  type:
    | 'trigger_received'    // 事件进入系统（payload.verdict = 过滤/研判结论）
    | 'ticket_opened'       // Router 开了新任务
    | 'ticket_closed'       // Ticket 收束（payload.outcome）
    | 'dispatched'          // 分派到 Worker
    | 'notify'              // 对外通知（payload.channel / text / wordCount）
    | 'watchdog';           // Watchdog 介入记录
  threadId?: string;
  ticketId?: string;
  triggerId?: string;
  payload: Record<string, unknown>;
}
```

| type | payload |
|---|---|
| `trigger_received` | `{ verdict, rule?, reason? }`（verdict: `dropped`\|`queued`\|`passthrough`\|`ignored`\|`attached`） |
| `ticket_opened` | `{ title, kind, workbench }` |
| `ticket_closed` | `{ outcome, summary, needsHuman }` |
| `dispatched` | `{ workerId, mandateId, workbench }` |
| `notify` | `{ channel, text, wordCount }` |
| `watchdog` | `{ check, severity, verdict, action? }` |
| `approval_requested` | `{ approvalId, action, target, detail }` |
| `approval_decided` | `{ approvalId, decision }`（decision: `approved`\|`rejected`\|`timeout`） |

## 5. 授权票据（Mandate）

```ts
interface Mandate {
  id: string;            // 'mdt-' 前缀
  scope: string[];       // 允许的范围
  intensity: 'read' | 'write' | 'execute' | 'external';
  policyVersion: string; // 策略版本；策略变更后旧票据失效，便于审计
}
```

**`external` 强度不存在自动执行路径**：向生产环境发请求、提交外部缺陷单、写被测数据
必须经人工确认（红线，见 superagent-design.md §6.2）。

## 6. 领域对象 ID 规范

链式召回的前提——四类对象都有稳定唯一 ID，构成引用图：

| 前缀 | 对象 | 示例 |
|---|---|---|
| `trg-` | Trigger | `trg-http-42` |
| `thr-` | Thread | `thr-login` |
| `tkt-` | Ticket | `tkt-9f2` |
| `wk-` | Worker | `wk-a1` |
| `run-` | 执行记录 | `run-2026-09-14` |
| `mdt-` | Mandate | `mdt-7c1` |

## 7. 渠道裁剪（硬约束）

IM 渠道单次回复 **≤ 100 词**，由 `packages/orchestrator` 的 `trimForChannel` 在代码层强制
（CJK 按 1 词计），不依赖提示词自觉。`notify` 事件带 `wordCount`，看板可据此显示超限告警。

## 8. 兼容性

| 变更 | 对 v1 的影响 |
|---|---|
| 新增 `task_*` 事件类型 | 无（旧渲染方按未知类型忽略即可） |
| `tool_call` 增加可选字段 | 无（v1 前台工具的 payload 键集合不变） |
| 新增编排事件信封 | 无（v1 客户端不消费） |
| `createAgent` 增加 `send`/`stopTask`/`isRunning` | 无（`run`/`abort` 语义不变，M1 调用方无需改动） |

---

## 9. CI 事件入站契约（M2.5）

### 9.1 负载形状

`POST /ci/failures` 接受三种形状，**顶层通用字段优先级最高**（中继负责补齐）：

```jsonc
// ① QDesk 通用
{
  "runId": "run-1",               // 必填：一次运行的标识（幂等键的来源）
  "caseName": "POST /api/login 断言失败",
  "threadKey": "feature:login",   // 省略则按 ci:<system>:<runId> 归线索
  "project": "qdesk",
  "env": "dev",                   // dev | staging | prod
  "baseUrl": "http://127.0.0.1:9000",
  "specText": "{ ...OpenAPI... }" // 或 spec（对象）/ specUrl（地址）
}

// ② GitHub 原生：{ action, workflow_run: { id, conclusion, head_branch, repository } }
//    check_run / workflow_job 同样识别
// ③ GitLab 原生：{ object_kind: "pipeline", object_attributes: { id, status, ref, project } }
```

**不构成失败事件**（GitHub `conclusion: success`、GitLab `status: success`）→ `400`，不猜。

### 9.2 归一后的 Trigger

| 字段 | 值 |
|---|---|
| `source` / `type` | `ci` / `test_failed` |
| `idempotencyKey` | `ci:<system>:<runId>`——**按运行聚合**：一次 CI 运行只闭环一次 |
| `threadKey` | 顶层 `threadKey` > 分支（`branch:<slug>`）> `ci:<system>:<runId>` |
| `title` | `CI 失败：<caseName>`（无 caseName 时用 runId） |
| `body` | **机器可读**的任务负载 JSON：`{ spec?, specText?, specUrl?, baseUrl?, env?, caseName?, runId?, project? }` |
| `labels` | `{ system, runId, project?, env?, caseName? }` |

`body` 用 JSON 承载，是为了让**事件驱动**与**会话流**跑同一套工具链：
Worker 用同一个 `parseTaskInput` 解析，两条入口的行为因此一致。

### 9.3 响应

```jsonc
// POST /ci/failures → 200
{
  "trigger": { ... },
  "outcome": { "triggerId", "verdict", "reason", "threadId", "ticketId", "notifications" },
  "ticket":  { "id", "kind", "status", "outcome", "summary", "needsHuman", "question" },
  "thread":  { "id", "key", "title", ... }
}
```

`verdict`：`dispatched`（已开票并执行）/ `attached` / `ignored` / `dropped`（Fast Path 滤除或幂等重复）。

### 9.4 人工确认（编排面）

| 端点 | 作用 |
|---|---|
| `GET /approvals` | 待确认列表（`{ id, action, target, detail, status, createdAt }`） |
| `POST /approvals/:id` | 决策 `{ decision: "approved" \| "rejected" }` |
| `POST /tickets/:id/retry` | 重跑那张票（批准之后） |

**编排面的审批只登记不等待**：一条 CI 失败不能把 webhook 挂住两分钟。
票据停在 `blocked` + `needsHuman`，摘要里带待确认 ID；
人批准后重跑那张票，才向生产环境发请求。

会话面的审批（`/sessions/:id/approvals`）仍然是**等待**语义：人在场，模型等着。

---

## 10. 端侧任务与证据契约（M3）

端侧执行是**计算↔环境分离**的那一半：服务端不下命令，只下**任务**；
端侧回报**结论 + 证据引用**，不回传证据内容。

### 10.1 任务（服务端 → 端侧）

任务类型白名单：`playwright` / `http` / `shell`（`shell` 默认拒绝执行）。

```jsonc
{
  "id": "runt-8f2c1a90",
  "kind": "playwright",
  "spec": {
    "cases": [
      {
        "id": "login-ok",
        "title": "登录成功",
        "steps": [
          { "kind": "goto", "url": "/login" },
          { "kind": "fill", "selector": "#user", "text": "alice" },
          { "kind": "click", "selector": "#submit" },
          { "kind": "expectText", "text": "欢迎回来" }
        ]
      }
    ],
    "baseUrl": "http://app.test",
    "evidenceDir": "/home/me/.qdesk-evidence"
  },
  "env": { "LOGIN_TOKEN": "{{env.LOGIN_TOKEN}}" },
  "timeoutMs": 300000,
  "ticketId": "tkt-7",
  "threadId": "thr-3"
}
```

| 字段 | 契约 |
|---|---|
| `spec.cases[]` | 结构化用例，步骤类型：`goto` / `click` / `fill` / `expectText` / `expectVisible` / `screenshot` / `waitFor` |
| `env` | **只有引用**（`{{env.X}}`），明文留在端侧本机，不进任务库、不回传 |
| `ticketId` / `threadId` | 关联票据与线索：设备离线时票据挂起、上线后自动续做 |
| `timeoutMs` | 任务时限；超时由端侧兜底并**如实上报** |

⚠️ **任务负载只说「跑什么」，不说「用什么跑」**：驱动（真实浏览器 / 模拟）与页面模型
来自端侧本地配置（`QDESK_RUNNER_DRIVER`、`QDESK_RUNNER_MOCK_PAGES`），
**不接受**来自任务负载的指定。否则外部负载就能把端侧的浏览器换成模拟器、伪造出「通过」。

### 10.2 回报（端侧 → 服务端）

```jsonc
{
  "status": "ok",                 // 命令跑完了
  "outcome": "passed",            // 结论：passed / failed / blocked / inconclusive
  "summary": "1 条 UI 用例全部通过",
  "artifacts": [
    { "kind": "trace", "name": "login-ok-steps.json", "uri": "file:///…/login-ok-steps.json", "bytes": 61 }
  ],
  "facts": [
    { "statement": "用例 login-ok：passed", "source": "ui-case:login-ok" }
  ],
  "meta": { "driver": "playwright", "real": true, "cases": 1 }
}
```

| 字段 | 契约 |
|---|---|
| `status` | `ok` = 命令跑完；`error` = 执行失败。**它不是结论** |
| `outcome` | 结论。缺省按 `status` 推导（`ok`→passed，`error`→blocked） |
| `artifacts[]` | 证据**引用**：`uri` + `bytes` + `summary`；**不含内容** |
| `facts[]` | 带来源的事实（可追溯到具体用例） |
| `meta.driver` | `playwright` / `mock` / … —— 服务端据此判断结论可不可信 |

### 10.3 结论可信度

| `meta.driver` | 服务端给出的结论 | 为什么 |
|---|---|---|
| `playwright` | 按 `outcome` 采纳 | 真实浏览器执行 |
| `mock`（或缺省但非真机） | 降级为 `inconclusive` | 「模拟跑过」不等于「真跑过」 |

### 10.4 端侧协议端点

| 端点 | 作用 |
|---|---|
| `POST /runner/heartbeat` | 登记/心跳（能力、并发槽位）；上线时自动续做此前挂起的任务 |
| `GET /runner/tasks/next?runnerId=` | 领一个任务（能力匹配 + 有空槽 + 最早的排队任务） |
| `POST /runner/tasks/:id/result` | 回报结果（§10.2 的形状） |
| `POST /runner/sweep` | 巡检：心跳超时 → 设备离线 → 其任务挂起 |
| `GET /runner/list` / `GET /runner/tasks` | 看板上显示「谁在线、队列里有什么」 |

**离线语义**：设备离线 → 任务**挂起**（不是失败）→ 设备重新上线 → 自动续做。
队列状态与票据状态一起流转（票据挂起 → 续做 → 收束）。