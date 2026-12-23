# @qdesk/api — QDesk 服务层（会话面 + 编排面）

> 状态：M0–M6 已实现（会话面三台真工具链、编排面 Router/Worker、守护进程协议、审批与 Watchdog）。
> Fastify REST；设计依据 `docs/architecture.md`（服务层）与 `docs/workbenches.md`。

## 接口

### 会话面

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/health` | 健康检查 |
| POST | `/sessions` | 创建会话，body：`{ "workbench": "functional" \| "api" \| "ui-automation", "title"?: string }` |
| GET | `/sessions?workbench=<id>` | 按工作台列会话（每台列表独立） |
| GET | `/sessions/:id` | 取单个会话（含消息历史） |
| POST | `/sessions/:id/messages` | 发送消息：`createAgent(...).run(content)` 收集 `Event[]`，返回 `{ message, events }`；`message.content` 为最终文本（`report.summary` > assistant `message.text` > `error` 描述），`message.events` 与顶层 `events` 同一份 |
| GET | `/sessions/:id/approvals` | 该会话可见的待确认（本会话发起的 + 编排面全局的） |
| POST | `/sessions/:id/approvals/:approvalId` | 会话面审批决策 `{ "decision": "approved" \| "rejected" }` |

三台会话各注册**真工具集**：接口台 `import_openapi → … → get_report`、
功能台 `import_requirement → … → get_report`、UI 台 `list_runners / run_ui_cases / list_tasks`。
无 `QDESK_API_KEY` 时各台走自己的 mock 剧本驱动这些真工具（见 Provider 一节）。

### 编排面（v2）

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/triggers` | 事件入站（CI/PR/需求/OpenAPI/定时/人工）→ 两级过滤 → 研判开票；`?flush=true` 即时批处理 |
| POST | `/ci/failures` | CI 失败一键闭环：入站 → 过滤 → 研判 → 开票 → 执行 → 结论 |
| POST | `/tickets/:id/retry` | 重跑票据（批准生产任务后重跑） |
| GET | `/approvals` · POST `/approvals/:id` | 全局审批簿（编排面与会话面同一条记录） |
| GET | `/threads` · GET `/threads/:id` · POST `/threads/:id/subscribe` | 任务看板：线索列表 / 详情 / 订阅直通 |
| GET | `/events` | 编排事件流（SSE，看板实时刷新） |
| POST | `/watchdog/sweep` · GET `/watchdog/findings` | Watchdog 手动巡检 / 最近发现 |
| GET\|POST | `/orchestrator/flush` | 批处理：积压 Trigger 合并一次研判 |
| POST | `/runner/heartbeat` · GET `/runner/tasks/next` · POST `/runner/tasks/:id/result` | 端侧守护进程协议（心跳 → 领 → 跑 → 回报） |
| GET | `/runner/list` · GET `/runner/tasks` · POST `/runner/sweep` | 端侧设备与任务队列（UI 台视图用） |

事件信封与各 `type` 的 payload 键集合遵循 [`docs/contracts/m1-event-contract.md`](../../docs/contracts/m1-event-contract.md)（v1）与 v2 扩展。

## Provider 选择（@qdesk/providers）

- 注入 `providerFactory` 优先（测试用）；否则有 `QDESK_API_KEY` 走 `OpenAICompatibleProvider`；
  配置只读环境变量 `QDESK_API_BASE` / `QDESK_API_KEY` / `QDESK_MODEL`，key 不进日志、错误与响应。
  任一变量缺失时构造即抛错，错误消息只含变量名（服务端映射为 500，不含 key）。
- 无 key 时**三台各走自己的 mock 剧本**，驱动的是真工具（不是空转）：
  接口台 `import_openapi → generate_cases → run_cases → get_report`、
  功能台 `import_requirement → … → get_report`（信息不足则以澄清清单收束）、
  UI 台 `list_runners / run_ui_cases`（端侧离线时如实报「未执行」）。
- 每条消息新建一个 provider 实例（`providerFactory` 注入点）。

## 运行预算

`createAgent` 的 `budget` 固定为：`maxSteps 20`、`stepTimeoutMs 30s`、
`totalTimeoutMs 10min`、`maxTokens 200k`（对齐 M1 默认熔断）。熔断/工具失败/
provider 失败都以 `error` 事件收束在 `events` 里（HTTP 仍为 200）；
仅 agent 构建或 provider 配置错误返回 500。

## 存储缝

路由只依赖 `SessionStore` 接口（`src/store.ts`），M1 默认 `InMemorySessionStore`；
换 SQLite/外部存储或接入任务队列时实现同一接口并注入 `buildServer({ store })`，路由与测试不改。

## 运行与测试

```bash
pnpm --filter @qdesk/api typecheck   # 或根目录 pnpm typecheck
pnpm --filter @qdesk/api test        # 或根目录 pnpm test
pnpm --filter @qdesk/api build
PORT=3000 pnpm --filter @qdesk/api start
```

## 端到端示例（mock provider）

```bash
curl -s http://127.0.0.1:3000/health
curl -s -X POST http://127.0.0.1:3000/sessions \
  -H 'content-type: application/json' \
  -d '{"workbench":"api","title":"e2e"}'
curl -s 'http://127.0.0.1:3000/sessions?workbench=api'
curl -s -X POST http://127.0.0.1:3000/sessions/<sessionId>/messages \
  -H 'content-type: application/json' \
  -d '{"content":"为登录接口设计用例"}'
# → { "message": {...,"events":[...]}, "events": [ {sessionId,seq,ts,type,payload}, ... ] }
```
