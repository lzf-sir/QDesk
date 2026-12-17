# @qdesk/agent-core

QDesk 三大工作台（功能测试 / 接口测试 / UI 自动化）共享的 Agent 运行时。
设计依据：`docs/architecture.md` §3、`docs/workbenches.md` §0.1（规划草案，本包为 M1 最小实现）。

## 能力

- **统一循环**：`runAgent()` 执行 规划(Plan) → 工具调用(Act) → 观察(Observe) → 反思(Reflect)，模型停止调用工具时结束，产出结构化 `RunReport`。
- **Provider 适配**：
  - `OpenAIChatProvider` — OpenAI 兼容 chat completions，原生 `fetch`；API key 只从环境变量读（默认 `OPENAI_API_KEY`，可用 `envVar` 覆盖），不进日志与轨迹。
  - `MockProvider` — 脚本化应答，无 key 跑通完整循环（测试与 demo）。
- **工具注册**：`ToolRegistry.register({ name, description, parameters, permission, handler })`；
  参数按 JSON Schema 子集校验（`src/schema.ts`），权限级别 `low` / `approval`（需审批，经 `approve` 回调放行）。
- **三层熔断**：单步超时（默认 30s）、循环上限（默认 20 步）、总预算（token 默认 200k + 时间默认 10min）。
  任何一层触发都优雅收束：停止循环、`status: "aborted"`、`breakers` 标记触发层、`reason` 写明原因。
- **Trace**：每步记录 `seq/step/type/at/durationMs/toolName/toolArgs/resultSummary/ok/error/tokens`，可直接 `JSON.stringify(report.trace)` 导出。

## 运行

```bash
# 仓库根目录
pnpm install
pnpm typecheck     # 递归跑每个包的 tsc --noEmit
pnpm test          # 递归跑每个包的测试
pnpm build         # 递归构建

# 本包
pnpm --filter @qdesk/agent-core test
pnpm --filter @qdesk/agent-core demo   # mock provider 完整循环，无需 API key
```

## 状态（M1）

- 已在本机验证：typecheck / 单测 / demo 见提交记录与验收报告。
- 未实现（后续里程碑）：完整 JSON Schema 规范（$ref 等）、流式响应、上下文摘要-裁剪管线、
  真实审批 UI 接入。这些在设计文档中标注为规划项。
