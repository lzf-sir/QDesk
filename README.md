# QDesk

**AI 智能工作台** —— 把 LLM 与 Agent 能力集成到统一工作界面，面向个人与团队的日常任务处理。

> 状态：项目初始化。以下结构与技术栈为**规划**，尚未经实现验证。

## 定位

- 以 Agent 为核心：规划 → 调用工具 → 观察 → 反思 的循环完成真实任务
- 统一入口：对话、工具、文件与项目上下文集中在同一个工作台
- 可插拔：模型提供商、工具与技能按需扩展

## 技术栈（规划）

| 层 | 选型 | 负责 |
|---|---|---|
| 语言/仓库 | TypeScript monorepo（pnpm workspaces） | 全员 |
| 桌面客户端 | Electron + React | Aero |
| Web 界面 | React | Pixel |
| 服务端 | Node.js（Fastify）API | Forge |
| Agent 核心 | `packages/agent-core` | Loop |
| 模型接入 | `packages/providers`（统一适配多家 LLM 提供商） | Loop |
| 提示词与技能 | `packages/skills` | Lex |
| 评测与质量 | `packages/evals` | Probe |

备选：若 Agent 编排重度依赖 Python 生态（如 LangGraph），在 `services/agent` 增加 Python FastAPI 服务，与 TS 端通过 API 集成。

## 仓库结构（规划）

```
QDesk/
├── README.md
├── LICENSE
├── .gitignore
├── docs/                 # 架构与规划文档
├── apps/                 # 应用入口（desktop 桌面端等）
├── packages/
│   ├── agent-core/       # Agent 循环：规划-工具-观察-反思
│   ├── providers/        # LLM 提供商适配
│   ├── memory/           # 记忆与上下文管理
│   ├── skills/           # 提示词与技能
│   ├── evals/            # 评测与质量门禁
│   └── ui/               # 共享 UI 组件
├── services/             # 后端服务（API、任务队列）
└── tools/                # 构建与开发脚本
```

## 里程碑（规划）

1. **M0 初始化**：仓库骨架、架构文档 ← 当前
2. **M1 最小闭环**：单一模型接入 + 基础对话 + 1 个工具
3. **M2 Agent 循环**：规划-工具-观察-反思、记忆与上下文管理、失败兜底
4. **M3 桌面工作台**：Electron 客户端、多任务并行、技能插件
5. **M4 团队协作**：评测门禁、多用户与共享工作区

## 快速开始

> 待 M1 发布后补充。

## 许可证

MIT
