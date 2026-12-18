# @qdesk/providers

QDesk 的模型 Provider 层：**Provider 接口** + 两个实现。

## 构成

| 模块 | 说明 |
| --- | --- |
| `Provider` 接口 | `complete({ messages, tools, signal }) → { text?, toolCalls?, usage? }`，agent-core 只依赖此接口 |
| `MockProvider` | 确定性、离线：按脚本（数组逐轮消费 / 函数每轮调用）返回，供单元测试与 demo |
| `OpenAICompatibleProvider` | OpenAI 兼容 `POST {base}/chat/completions`，原生 `fetch`，解析 `tool_calls` 与 `usage` |

## 环境变量（OpenAICompatibleProvider）

| 变量 | 含义 |
| --- | --- |
| `QDESK_API_BASE` | API 地址（不含 `/chat/completions`） |
| `QDESK_API_KEY` | 密钥——只经环境变量/构造参数传入，**绝不入库、不进日志与事件** |
| `QDESK_MODEL` | 模型名 |

缺失任一变量时构造即抛错（错误消息只含变量名，不含取值）。

## 运行说明

```bash
pnpm install
pnpm -r build          # 本包先于 agent-core 构建（workspace 拓扑序）
pnpm typecheck
```

## 验证状态

- ✅ `MockProvider`：由 agent-core 的单元测试与 demo 离线覆盖（本包无独立 test 脚本）。
- ⚠️ `OpenAICompatibleProvider` 真实网络路径**未验证**（开发机未配置 `QDESK_*`）；请求构造、响应解析、错误路径由注入 `fetch` 的单元测试覆盖（见 `packages/agent-core/tests/providers.test.ts`）。
