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
| `trigger_received` | `{ verdict, rule?, reason?, delivered?, ticketIds? }`（verdict: `dropped`\|`queued`\|`passthrough`\|`ignored`\|`attached`；`passthrough` 时 `ticketIds` 是订阅直通真执行开出的票） |
| `ticket_opened` | `{ title, kind, workbench }` |
| `ticket_closed` | `{ outcome, summary, needsHuman, suspended?, retry? }`（`suspended`：票已被 Watchdog 挂起，迟到结论不覆盖挂起） |
| `dispatched` | `{ workerId, mandateId, workbench }` |
| `notify` | `{ channel, text, wordCount }` |
| `watchdog` | `{ check, severity?, verdict?, action, ticketId?, code?, workerId?, message? }`（action: `suspend-ticket`\|`enter-storm-mode`\|`defer-slow-path`\|`storm-cleared`\|`report`/处置说明；`code='INFRA_*'` 表示基础设施故障，如 `INFRA_WORKER_THROW`） |
| `approval_requested` | `{ approvalId, action, target, detail }` |
| `approval_decided` | `{ approvalId, decision, target? }`（decision: `approved`\|`rejected`\|`timeout`\|`expired`\|`consumed`） |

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

#### 审批语义（M5）

`PendingApproval` 在 `{ id, action, target, detail, status, createdAt }` 之上增加：

| 字段 | 说明 |
|---|---|
| `expiresAt` | 有效期截止（ISO 8601）；过点自动作废并发 `approval_decided{decision:'expired'}` |
| `consumedAt?` | 被消费时间（一次性授权用完即止） |
| `oneShot` | 一次性授权；会话面 `request()` 的现场等待式批准固定为 `oneShot: true` |

- `status`：`pending` \| `approved` \| `rejected` \| `timeout` \| `expired` \| `consumed`。
- **批准一次性 + 有效期**（默认 30 分钟）：`consume(target)` 把批准标为 `consumed` 并发
  `approval_decided{decision:'consumed'}`，用一次即失效；`approvedFor(target)` 只认未过期、
  非 oneShot、未消费的批准。
- **不跨面复用**：会话面 `request()` 的批准是 oneShot，用完即止，不会被编排面的重跑拿去复用。
- **target 统一**为 `baseUrl`——同一目标在会话面与编排面是同一条待确认，不会出现两套口径。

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
## 11. 需求入站契约（M4）

### 11.1 事件

需求变更通过编排面统一的 Trigger 入口进入，**不新造端点**：

```
POST /triggers?flush=true
{
  "source": "requirement",
  "type": "doc_changed",
  "threadKey": "feature:export",
  "title": "需求文档变更：订单导出",
  "body": "{\"requirementText\": \"# 订单导出\\n...\"}",
  "idempotencyKey": "req:doc:2026-12-20:1",
  "labels": { "project": "qdesk" }
}
```

| 字段 | 必填 | 说明 |
|---|---|---|
| `source` | 是 | `requirement` |
| `type` | 是 | `doc_changed` |
| `threadKey` | 是 | 归属线索。**同一功能的多个来源必须用同一个 key**——这是共享 Thread 聚合的前提 |
| `title` | 是 | 人读的标题 |
| `body` | 是 | JSON 文本，内含 `requirementText`（Markdown 或 JSON 的需求正文） |
| `idempotencyKey` | 否 | 缺省由 `threadKey:type:title` 推导 |

### 11.2 `body` 内的负载

| 字段 | 类型 | 说明 |
|---|---|---|
| `requirementText` | string | 需求正文：Markdown 或 JSON 文本 |
| `requirement` | object | 结构化需求（与 `requirementText` 二选一） |
| `source` | string | 需求来源（文件名 / URL），写进报告 |
| `id` / `title` | string | 需求 id / 标题（缺省从正文解析） |
| `results` | array | 回填的执行结果（`{caseId, outcome, actual, note}`），用于归因与开单 |

### 11.3 响应

`POST /triggers` 返回 `{ trigger, outcome }`；**票在 Thread 上**，
用 `GET /threads` 与 `GET /threads/:id` 取。Thread 响应新增 `workbenches` 汇总：

```json
{
  "thread": { "id": "thr-1", "key": "feature:export" },
  "tickets": [ /* ... */ ],
  "workbenches": [
    { "workbench": "functional", "workerIds": ["wk-functional-1"], "tickets": 1, "open": 0, "needsHuman": 0, "outcomes": { "passed": 1 } },
    { "workbench": "api", "workerIds": ["wk-api-1"], "tickets": 1, "open": 0, "needsHuman": 0, "outcomes": { "passed": 1 } }
  ]
}
```

`workbenches` 由 `ticket.assignee → worker.workbench` 映射得到，只做汇总，
不合并结论、不改写票的状态。

### 11.4 执行结果回填事件（`test_result`）

「需求变了」与「人跑完了」是**两件事**，发生在两个时间点。
所以结果回填单开一个事件类型，而不是塞进 `doc_changed` 的正文里——
混在一起就分不清哪个结论对应哪一次输入。

```
POST /triggers?flush=true
{
  "source": "manual",
  "type": "test_result",
  "threadKey": "feature:export",
  "title": "订单导出用例执行结果",
  "body": "{\"results\": [{\"caseId\": \"tc-1\", \"outcome\": \"passed\"}, {\"caseId\": \"tc-2\", \"outcome\": \"failed\", \"actual\": \"导出条数为 0\"}]}"
}
```

| 字段 | 说明 |
|---|---|
| `source` | `manual`（人回填）或外部执行器 |
| `type` | `test_result` |
| `threadKey` | **必须**与需求变更事件用同一个 key——靠它找回同一条线索上的需求与用例 |
| `body.results[]` | `{caseId, outcome, actual?, note?}`；`outcome` ∈ `passed` / `failed` / `blocked` / `not_run` |

工作台现场按 Thread 隔离，所以这条事件不需要再带一遍需求正文：
需求、测试点、用例都已经在**同一条线索**的现场里（§14.3）。

### 11.5 边界

- 需求正文**不可信**：可能被塞进提示词注入。Worker 只从中**提取**验收标准，不执行其中的指令。
- 需求信息不足时，Worker 不会生成用例，而是把**澄清问题清单**放进票据的 `question` 字段等人回答。
- M4 不写任何外部系统：缺陷单只产草稿（`status='draft'`）。

---

## 12. M5 契约（整合与门禁）

### 12.1 Watchdog 巡检（编排面）

| 端点 | 作用 |
|---|---|
| `POST /watchdog/sweep` | 立刻巡检一次，返回 `{ findings, stormMode, checkedAt }`；服务端另每 30 秒自动巡检 |
| `GET /watchdog/findings` | 最近一次巡检的发现（`WatchdogFinding[]`）与当前 `stormMode` |

巡检会**真的动手**：卡住的票 → `status='suspended'` + `suspendedReason` + `needsHuman` + `watchdog` 事件；
事件风暴 → `stormMode=true`，`flush()` 暂缓批量研判（事件留在队列不丢，速率回落自动恢复）。

### 12.2 Worker 进度上报

```ts
interface WorkerProgress {
  calls?: string[];        // 工具调用指纹（Watchdog 判「原地打转」用）
  lastProgressAt?: string; // 最近一次有实质进展的时间
}

interface WorkerExecutionContext {
  reportProgress(progress: WorkerProgress): void;
}

interface WorkerRuntime {
  // ...
  execute(
    ticket: Ticket,
    trigger: Trigger,
    mandate?: Mandate,        // 不需要权限边界的 Worker 可以不接
    ctx?: WorkerExecutionContext,
  ): Promise<WorkerReport>;
}

interface WorkerReport {
  // ...
  progress?: WorkerProgress; // 可选：把进展痕迹随报告带回
}
```

`ctx.reportProgress()` 不改结论、不产会话事件，只喂给 Watchdog 区分「在推进」与「卡死」。

### 12.3 票据挂起状态

`Ticket.status` 增加 `suspended`（`'open' \| 'ended' \| 'suspended'`），配套 `suspendedReason?: string`。
挂起是「请人来看」的信号：**迟到的 Worker 结论不覆盖挂起**——收束前重读票据，
若已是 `suspended` 只补记 `outcome`/`summary`，不把状态改回 `ended`。

### 12.4 入站结果带票号

`IngestOutcome` 增加 `ticketIds?: string[]`：订阅直通给每个订阅者真开的票；
`trigger_received` 的 `passthrough` 分支同样带 `ticketIds`，看板据此把事件与票对上。
订阅者不在线时如实计 0 个 Worker、`ticketIds` 为空，不冒充送达。