# QDesk

**测试工作台** —— 类 Codex 的测试 Agent 平台：三大工作台各自是一个独立 Agent，界面设计完全参考 Codex。

> 状态：M0 已完成骨架，当前处于设计阶段。本文档中的结构、技术栈与功能均为**规划**，尚未经实现验证。

## 定位

- 类 Codex 的测试 Agent：下达测试任务 → 规划 → 调用测试工具执行 → 观察 → 反思补全 → 产出报告，过程可观察、可中断、可回滚
- **三大工作台，每台一个 Agent**（共享同一 agent-core 运行时，差异在提示词、技能与工具集）：
  1. **功能测试** — 需求导入、测试点提取、用例设计、探索式测试、缺陷报告
  2. **接口测试** — 定义导入、用例生成、自动执行、断言与编排
  3. **UI 自动化测试** — 自然语言生成 Playwright、选择器自愈、回归与证据链
- 界面完全参考 Codex：会话侧栏、对话时间线、计划步骤、工具调用卡片、变更/产物 diff 审查、审批确认（产品范式已对照 openai.com/codex 官方页面核对）

## 三大工作台与配套功能

完整设计见 [docs/workbenches.md](docs/workbenches.md)，摘要：

| 工作台 | Agent 目标 | 核心配套功能 |
|---|---|---|
| 功能测试 | 需求 → 用例 → 缺陷 | 需求导入与测试点提取、用例生成/评审/版本、探索式章程、执行看板、缺陷报告 |
| 接口测试 | 定义 → 用例 → 执行报告 | OpenAPI/Postman/HAR 导入、参数与异常用例、断言引擎、环境变量、链式编排、Mock、CI |
| UI 自动化 | 页面流 → 可维护脚本 | NL→Playwright、选择器自愈、Page Object、多浏览器矩阵、trace/截图、失败归因 |

## 技术栈（规划）

| 层 | 选型 | 负责 |
|---|---|---|
| 语言/仓库 | TypeScript monorepo（pnpm workspaces） | 全员 |
| 桌面客户端 | Electron + React | Aero |
| Web 界面 | React（Codex 风格布局） | Pixel |
| 服务端 | Node.js（Fastify）API | Forge |
| Agent 核心 | `packages/agent-core`（三台共享循环） | Loop |
| 模型接入 | `packages/providers`（多 LLM 提供商适配） | Loop |
| 测试领域模型 | `packages/test-core`（用例、断言、报告） | Probe |
| UI 自动化引擎 | Playwright（`packages/ui-automation`） | Probe |
| 提示词与技能 | `packages/skills`（每台一套） | Lex |
| 评测与质量门禁 | `packages/evals` | Probe |

备选：若需要复用 Python 测试生态（如 pytest 插件），在 `services/agent` 增加 Python 服务，与 TS 端 API 集成。

## 仓库结构（规划）

```
QDesk/
├── README.md
├── LICENSE
├── .gitignore
├── docs/
│   ├── architecture.md      # 架构草案
│   └── workbenches.md       # 三大工作台设计（含界面设计）
├── apps/
│   └── desktop/             # Electron 桌面端（Codex 风格界面）
├── packages/
│   ├── agent-core/          # 共享 Agent 循环：规划-工具-观察-反思
│   ├── providers/           # LLM 提供商适配
│   ├── memory/              # 记忆与上下文管理
│   ├── skills/              # 每个工作台的提示词与技能
│   ├── test-core/           # 测试领域模型：用例、断言、报告
│   ├── ui-automation/       # Playwright 引擎封装
│   └── ui/                  # 共享 UI 组件
├── services/                # 后端服务（API、任务队列、测试执行器）
└── tools/                   # 构建与开发脚本
```

## 里程碑（规划）

1. **M0 初始化**：仓库骨架、架构与工作台设计文档 ← 当前
2. **M1 壳与循环**：Codex 风格界面骨架 + 共享 agent-core 最小循环（单模型、单工具）
3. **M2 接口测试台 MVP**：导入 OpenAPI → 生成用例 → 执行断言 → 报告（最易先闭环）
4. **M3 UI 自动化台 MVP**：NL → Playwright 生成与执行 → trace 报告
5. **M4 功能测试台 MVP**：需求导入 → 测试点/用例生成 → 缺陷报告
6. **M5 整合与门禁**：三台整合、评测回归（Probe）、审批流与多会话

## 快速开始

> 待 M1 发布后补充。

## 许可证

MIT
