# agent-core

QDesk 共享 Agent 运行时：**契约最小 API + 事件流**，严格遵循
[`docs/contracts/m1-event-contract.md`](../../docs/contracts/m1-event-contract.md)（v1）。
三大工作台（功能测试 / 接口测试 / UI 自动化）各自以本运行时驱动一个 Agent，
界面侧（Pixel）只按事件渲染。

## API

```ts
import { createAgent, echoTool } from 'agent-core';
import { MockProvider, OpenAICompatibleProvider } from '@qdesk/providers';

const agent = createAgent({
  workbench: 'api',                 // 'functional' | 'api' | 'ui-automation'
  systemPrompt: '你是测试 Agent……',
  tools: [echoTool],                // ToolDef[]：name/description/parameters(JSON Schema)/risk/handler
  provider: new MockProvider(script), // 或 new OpenAICompatibleProvider()（读 QDESK_* 环境变量）
  budget: { maxSteps: 20, stepTimeoutMs: 5_000, totalTimeoutMs: 60_000, maxTokens: 100_000 },
});

for await (const event of agent.run('对订单模块做接口回归')) {
  // event: { sessionId, seq, ts, type, payload }，seq 从 1 单调递增
}
agent.abort(); // 中止当前/将来的 run：安静结束迭代器，不发 error 事件
```

## 循环语义

```
message(user) → [规划 plan → 工具调用 tool_call → 观察 tool_result → 反思 reflect]… → report
```

- **内置工具** `plan` / `reflect` / `report` 只发各自的事件（不发 tool_call/tool_result）；
  `report` 收束本次运行。用户工具名不得与保留名冲突（createAgent 直接抛错）。
- **事件信封**：`{ sessionId, seq(从 1 递增), ts(ISO 8601), type, payload }`，
  各 `type` 的 `payload` 键集合见契约文档，单测逐项断言。

## 熔断（三层 + token 估算）

| 触发 | error code | 说明 |
| --- | --- | --- |
| `maxSteps` | `MAX_STEPS` | 一个「provider 轮次」计 1 步；超限后不再调用 provider |
| `stepTimeoutMs` | `STEP_TIMEOUT` | 单步（provider 调用 + 本轮工具执行）预算；入口先查预算，未超支才启动任务 |
| `totalTimeoutMs` | `TOTAL_TIMEOUT` | 整个 run 的墙钟预算 |
| `maxTokens` | `MAX_TOKENS` | 每轮响应按 `usage`（缺省按 JSON 长度/4）累计估算，超上限即熔断，且不再执行本轮工具 |

熔断一律 **发 `error` 事件后优雅结束**，`retryable:false`；迭代器从不向外抛异常。
`abort()` 是安静结束（契约无 aborted 事件类型），不发 error 事件。

## 工具失败与审批

- handler 抛错 → **有界重试 1 次**（共 2 次调用）；仍失败 →
  `tool_result(status:'error')` + `error(TOOL_FAILED)` 后结束；重试成功则正常 `tool_result(ok)`。
- 未知工具名 → `tool_result(error)` + `error(TOOL_NOT_FOUND)` 后结束。
- `risk:'high'` → 先发 `approval_request(pending)` 再发 `approval_request(approved)`（同一 approvalId），
  然后执行工具。**M1 简化：自动通过，代码标注 TODO M5**（真实审批交互属 M5）。
- provider 失败（网络/HTTP 非 2xx/脚本耗尽）→ `error(PROVIDER_ERROR)`；其余意外 → `error(INTERNAL)`。
  错误消息经截断与密钥脱敏，**绝不含 API key**。

## 命令

```bash
pnpm install
pnpm -r build                                  # 先构建 @qdesk/providers，再构建本包（拓扑序）
pnpm -r test                                   # vitest：事件顺序/seq、四类熔断、工具错误路径、审批、同构、provider 解析
pnpm --filter agent-core demo                  # MockProvider 离线跑完整循环，stdout 输出 { session, events }
```

`demo` 输出与 [`docs/contracts/fixtures/m1-demo-events.json`](../../docs/contracts/fixtures/m1-demo-events.json)
**同构**（相同顶层结构、session 键、12 条事件的类型序列与各 payload 键集合），
由 `tests/isomorphism.test.ts` 机器校验；demo 场景的 plan/reflect/report 文案与 fixture 对齐，
仅 `sessionId`/时间戳/`tool`/`args` 取值不同。

## 验证状态

- ✅ 已验证（Windows / node v22 / pnpm 11）：`pnpm install`、`pnpm -r build`、`pnpm -r test`、
  `pnpm --filter agent-core demo` 及 fixture 同构断言（见 PR 描述中的逐项 exit code）。
- ⚠️ 未验证：`OpenAICompatibleProvider` 的**真实网络路径**（本机未配置 `QDESK_API_BASE/QDESK_API_KEY/QDESK_MODEL`）；
  其请求构造与响应解析由注入 `fetch` 的单测覆盖。
- 后续里程碑：审批 UI（M5）、上下文摘要-裁剪、完整 JSON Schema 参数校验。
