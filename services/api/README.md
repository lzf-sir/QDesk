# @qdesk/api — QDesk 服务层（会话服务）

> 状态：M1 实现（已适配新 `agent-core` 运行时，PR #5 后旧 `runAgent` API 移除）。
> Fastify REST + 内存存储；设计依据 `docs/architecture.md`（服务层）与 `docs/workbenches.md`。

## 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/health` | 健康检查 |
| POST | `/sessions` | 创建会话，body：`{ "workbench": "functional" \| "api" \| "ui-automation", "title"?: string }` |
| GET | `/sessions?workbench=<id>` | 按工作台列会话（每台列表独立） |
| GET | `/sessions/:id` | 取单个会话（含消息历史） |
| POST | `/sessions/:id/messages` | 发送消息：`createAgent(...).run(content)` 收集 `Event[]`，返回 `{ message, events }`；`message.content` 为最终文本（`report.summary` > assistant `message.text` > `error` 描述），`message.events` 与顶层 `events` 同一份 |

事件信封与各 `type` 的 payload 键集合遵循 [`docs/contracts/m1-event-contract.md`](../../docs/contracts/m1-event-contract.md)（v1）。

**M1 简单方案**：事件一次性收集后随响应返回，不做 SSE/流式（流式属后续里程碑）。

## Provider 选择（@qdesk/providers）

- 默认 `MockProvider`（无 key 跑通完整事件流：`message(user) → plan → reflect → report`）。
- 设置 `QDESK_API_KEY` 后使用 `OpenAICompatibleProvider`；配置只读环境变量
  `QDESK_API_BASE` / `QDESK_API_KEY` / `QDESK_MODEL`，key 不进日志、错误与响应。
  任一变量缺失时构造即抛错，错误消息只含变量名（服务端映射为 500，不含 key）。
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
