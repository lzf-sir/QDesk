# QDesk

**测试工作台** —— 类 Codex 的测试 Agent 平台：下达测试任务（或环境事件自动触发）→ 规划 → 调用测试工具执行 → 观察 → 反思补全 → 产出报告，过程可观察、可中断、可回滚。

> 状态：**M0–M5 全部完成，三台会话面与编排面已打通**。v2 采用 Super-agent（DeepSeek Harness）的双层架构重写；设计主文档见 [docs/superagent-design.md](docs/superagent-design.md)，架构总纲见 [docs/architecture.md](docs/architecture.md)。
> 本文档中标注「已验证」的部分有测试覆盖，标注「规划」的部分尚未实现。

## 定位

- 类 Codex 的测试 Agent 平台
- **三大工作台，每台一族 Worker**（共享同一 `agent-core` 运行时与 `orchestrator` 编排内核，差异在提示词、技能与工具集）：
  1. **功能测试** — 需求导入、测试点提取、用例设计、探索式测试、缺陷报告
  2. **接口测试** — 定义导入、用例生成、自动执行、断言与编排
  3. **UI 自动化测试** — 自然语言生成 Playwright、选择器自愈、回归与证据链
- 界面完全参考 Codex：会话侧栏、对话时间线、计划步骤、工具调用卡片、变更/产物 diff 审查、审批确认

## v2 架构：Super-agent 双层架构

> 用户面对的不再是三个工作台会话列表，而是**一个测试调度官**。Session 降级为实现细节。

```
人类（目标设定 + 结果验收）
   ↕ 汇报（IM ≤100 词 / 看板完整 / 邮件高密度）
事件源 Trigger：CI │ PR/评论 │ 需求文档 │ OpenAPI │ 定时 │ IM │ 人工 │ 缺陷回流
   ↓ 两级过滤：Fast Path（程序层滤噪）→ Slow Path（LLM 研判）
Router 层（常驻 · 全局序点 · 只分派不执行 · 批处理 · 订阅直通）
   ↓ 分派（Ticket + Mandate 授权票据）
Worker 层（上下文隔离 · 完整工具 · 只向 Router 汇报）
   Worker-F 功能测试 │ Worker-A 接口测试 │ Worker-U UI 自动化
   ↓
横切：状态入库（存算分离）· 端侧执行守护进程 BYOM（计算↔环境）· Watchdog 自愈
      Inline & Spill 上下文 + 链式召回
```

| Super-agent 模块 | QDesk 落法 | 状态 |
|---|---|---|
| 双层架构 Router + Worker | `packages/orchestrator` 的 `Router`；三台 = Worker 族 | **已验证** |
| 事件驱动 | `POST /triggers` → Fast/Slow Path → 订阅直通 → 批处理 | **已验证** |
| 面向人的交互（全双工） | `agent-core` 的 `background` 工具 / `send()` / `stopTask()` | **已验证** |
| 多信道带宽匹配 | `trimForChannel`（IM ≤100 词，代码级强制） | **已验证** |
| 存算分离 | `packages/state`：SQLite 状态层（零依赖）+ 端侧守护进程（离线挂起/上线续做） | **已验证** |
| Watchdog | `Watchdog` 检查集（无进展 / 原地打转 / 事件风暴 / 基础设施） | **已验证**（内核） |
| 语义研判 | `createLlmAssessor`：LLM 判断是否值得开任务，输出不可解析则保守回落 | **已验证** |
| M2 接口测试台 | `packages/test-core` + `packages/api-workbench`：导入→生成→执行→报告→归因 | **已验证** |
| 收益度量 | `packages/evals`：批处理的单决定推理时间摊销基准 | **已验证** |
| Inline & Spill + 链式召回 | `ContextAssembler` | **已验证** |

## 三大工作台与配套功能

完整设计见 [docs/workbenches.md](docs/workbenches.md)，摘要：

| 工作台 | Worker 族 | 核心配套功能 |
|---|---|---|
| 功能测试 | `wk-functional-*` | 需求导入与测试点提取、用例生成/评审/版本、探索式章程、执行看板、缺陷报告 |
| 接口测试 | `wk-api-*` | OpenAPI/Postman/HAR 导入、参数与异常用例、断言引擎、环境变量、链式编排、Mock、CI |
| UI 自动化 | `wk-ui-*` | NL→Playwright、选择器自愈、Page Object、多浏览器矩阵、trace/截图、失败归因 |

## 技术栈

| 层 | 选型 | 负责 |
|---|---|---|
| 语言/仓库 | TypeScript monorepo（pnpm workspaces） | 全员 |
| 桌面客户端 | Electron + React | Aero |
| Web 界面 | React（Codex 风格布局 + 任务看板） | Pixel |
| 服务端 | Node.js（Fastify）API：会话面 + 编排面 | Forge |
| 编排内核 | `packages/orchestrator`（Router/Worker/事件驱动） | Loop + Forge |
| Agent 核心 | `packages/agent-core`（共享循环 + 全双工扩展） | Loop |
| 模型接入 | `packages/providers`（多 LLM 提供商适配） | Loop |
| 测试领域模型 | `packages/test-core`（用例、断言、报告） | Probe |
| UI 自动化引擎 | Playwright（`packages/ui-automation`） | Probe |
| 提示词与技能 | `services/api/src/types.ts` 的 `SYSTEM_PROMPTS`（每台一套）+ 各工作台包内的工具集 | Lex |
| 评测与质量门禁 | `packages/evals` | Probe |

## 仓库结构

```
QDesk/
├── docs/
│   ├── superagent-design.md   # ★ v2 设计主文档
│   ├── architecture.md        # 架构总纲
│   ├── workbenches.md         # 三大工作台设计
│   └── contracts/             # m1 / v2 事件契约
├── apps/
│   ├── web/                   # Codex 风格 Web 壳
│   └── desktop/               # Electron 桌面端（规划）
├── packages/
│   ├── agent-core/            # 共享 Agent 循环（含全双工扩展）
│   ├── orchestrator/          # 编排内核（双层 + 事件驱动 + 语义研判）
│   ├── state/                 # 状态层：SQLite 编排状态 + 守护进程任务队列
│   ├── evals/                 # 评测与质量门禁
│   ├── test-core/             # ★ 测试领域模型：接口清单、用例、断言、执行、报告
│   ├── api-workbench/         # ★ 接口测试工作台：工具集 + Worker（失败归因）
│   ├── functional-workbench/  # ★ 功能测试工作台：需求 → 测试点 → 用例 → 缺陷草稿
│   ├── ui-automation/         # ★ UI 自动化台：结构化用例 → 端侧执行 → 证据归因
│   ├── providers/             # LLM 提供商适配
│   └── ui/                    # 共享 UI 组件（三台 Studio + 看板 + 时间线）
├── tools/
│   ├── runner-daemon.ts       # 端侧执行守护进程入口（跑在用户机器上）
│   └── demo-*.ts              # 各里程碑可跑演示（闭环 / UI / 功能台 / M5）
└── services/
    └── api/                   # Fastify：会话面 + 编排面 + 守护进程协议
```

## 里程碑

| 阶段 | 目标 | 状态 |
|---|---|---|
| M0 | 仓库骨架、架构与工作台设计文档 | ✅ |
| M1 | Codex 风格界面骨架 + `agent-core` 最小循环 + provider + API 会话面 | ✅ |
| **M1.5** | **编排内核：双层架构、事件驱动、两级过滤、订阅直通、批处理、Inline&Spill、Watchdog** | ✅ |
| **M1.6** | **全双工运行时：background 工具、send/stopTask、v2 事件契约** | ✅ |
| **M1.7** | **存算分离：SQLite 状态层 + 端侧执行守护进程（离线挂起/上线续做）** | ✅ |
| **M1.8** | **评测门禁：批处理收益基准（单决定推理时间摊销）** | ✅ |
| **M2** | **接口测试台 MVP：导入 OpenAPI → 确定性用例生成 → 执行断言 → 报告 → 失败归因（跑在 Router/Worker 之上）** | ✅ |
| **M2.5** | **事件接入：CI Webhook → Trigger → 自动开回归 Ticket；任务看板 UI** | ✅ |
| **M3** | **UI 自动化台 MVP + 端侧 Runner Daemon（Playwright 留在本地）** | ✅ |
| **M4** | **功能测试台 MVP（三台共享 Thread 聚合）** | ✅ |
| **M5** | **整合与门禁：状态入库、Watchdog 完整版、评测回归、审批流** | ✅ |
| **M6** | **全功能打通：三台会话面真工具链、看板动作（下达/审批/重跑）、UI 台端侧视图、报告导出** | ✅ |

## 快速开始

```bash
pnpm install -r          # 安装依赖
pnpm build               # 构建 workspace 包（providers → agent-core → orchestrator）
pnpm test                # 跑全部测试
pnpm typecheck           # 全仓类型检查

# 只跑某个包
pnpm --filter orchestrator test
pnpm --filter agent-core test
```

服务启动：`pnpm --filter @qdesk/api dev`（默认走 mock provider，无需 key）。

```bash
# 启用持久化状态层（SQLite）与守护进程协议
QDESK_STATE_DB=./.qdesk-state.db pnpm --filter @qdesk/api dev

# 在另一台机器（你的开发机）上跑端侧执行守护进程
QDESK_RUNNER_ID=my-laptop QDESK_RUNNER_CAPABILITIES=playwright pnpm daemon

# 跑架构收益基准
pnpm --filter @qdesk/evals bench
```

## 许可证

MIT