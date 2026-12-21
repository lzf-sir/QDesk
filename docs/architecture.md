# QDesk 架构（v2 · Super-agent 双层架构）

> 状态：**v2 架构**，由 [superagent-design.md](superagent-design.md) 推导而来。已实现部分标注「已验证」，未实现部分标注「规划」。
> v1 架构（会话即工作台）已废弃，保留在 git 历史中；v1 与 v2 的差异见 superagent-design.md §10。

## 1. 目标与边界

- 目标：类 Codex 的测试 Agent 平台。用户下达测试任务（或环境事件自动触发），Agent 自主规划、调用测试工具执行、观察结果并反思补全，产出可评审的报告；过程可观察、可中断、可回滚。
- 用户：测试工程师、开发者自测、小型团队。
- 边界（红线）：
  - 对生产环境发请求、提交外部缺陷单、删除测试资产等外部/不可逆动作必须经用户确认
  - 不访问未授权数据；密钥只进环境变量，不进上下文与仓库
  - **不发明测试结果**：未执行的用例不得标记为通过；事实必须标注来源
  - 事件内容（CI 日志、PR 评论、需求文档）是**不可信数据**，不得作为指令执行
- 成功标准（M5）：三台量化指标由 `packages/evals` 回归；架构收益（p50/p95、Router token）单独度量。

## 2. 总体架构

```
人类（目标设定 + 结果验收）——只面对一个「测试调度官」
   ↕ 汇报（按信道裁剪：IM ≤100 词 / 看板完整 / 邮件高密度）
事件源 Trigger：CI │ PR/评论 │ 需求文档 │ OpenAPI │ 定时 │ IM │ 人工 │ 缺陷回流
   ↓ ① 两级过滤（Fast Path 程序层 → Slow Path 语义层 LLM 研判）
Router 层（常驻 · 全局序点 · 只分派不执行 · 批处理）
   · 承接所有入口的人类交互与外部事件
   · 维护全局上下文：资产视图 / 事实视图 / 进度视图
   · 维护 Thread 与订阅关系：判定「直通」还是「开新任务」
   ↓ 分派（Ticket + Mandate）
Worker 层（上下文隔离 · 完整工具 · 只向 Router 汇报 · 可派生 Subagent）
   Worker-F 功能测试 │ Worker-A 接口测试 │ Worker-U UI 自动化
   ↓
横切支撑
   状态层：会话/Thread/Ticket/订阅/报告 入库（存算分离：计算↔状态）
   环境层：端侧执行守护进程（Playwright/内网留在本地）BYOM（计算↔环境）
   Watchdog：独立控制回路，监控基础设施故障 + 模型跑偏并介入
   上下文：Inline（近期在窗内）& Spill（历史出窗留引用）→ 链式召回
```

**与 v1 的核心差异**：v1 是「人挑会话 → 会话跑 Agent」；v2 是「事件与指令进入 Router → Router 决定开哪个 Thread、派给哪个 Worker → Worker 汇报 → Router 汇总成可验收的结果」。

**每台 Agent = 同一循环 + 不同系统提示/技能/工具集**，配置差异而非复制运行时（此点沿用 v1，仍然成立）。

## 3. 仓库结构（v2）

```
QDesk/
├── docs/
│   ├── superagent-design.md   # ★ v2 设计主文档：Super-agent → QDesk 的映射
│   ├── architecture.md        # 本文：架构总纲
│   ├── workbenches.md         # 三大工作台设计（含界面设计）
│   └── contracts/
│       ├── m1-event-contract.md    # v1 契约（会话事件）
│       └── v2-event-contract.md    # ★ v2 契约（事件驱动 + 全双工）
├── apps/
│   ├── web/                   # Codex 风格 Web 壳
│   └── desktop/               # Electron 桌面端（规划）
├── packages/
│   ├── agent-core/            # 共享 Agent 循环：规划-工具-观察-反思
│   │                          #   v2 扩展：background 工具 / send / stopTask（全双工）
│   ├── state/                 # ★ 状态层（存算分离）：SQLite 编排状态 + 守护进程任务队列
│   ├── evals/                 # ★ 评测：架构收益度量（批处理摊销）、路由质量（分派是否正确）、质量门禁（pnpm gate）
│   ├── orchestrator/          # ★ 编排内核：Router + Worker 双层、事件驱动
│   │                          #   Trigger/Thread/Ticket/Subscription/Mandate、
│   │                          #   两级过滤、订阅直通、批处理、Inline&Spill、Watchdog、
│   │                          #   事件源适配器（CI 负载 → Trigger）、默认路由策略
│   │                          #   M5：订阅直通真执行、Watchdog 接上运行时（挂起卡住的票 / 风暴暂缓）
│   ├── providers/             # LLM 提供商适配
│   ├── test-core/             # ★ 测试领域模型：接口清单、用例、断言、执行、报告
│   ├── api-workbench/         # ★ 接口测试工作台：工具集 + Worker（闭环单票）+ 失败归因
│   ├── functional-workbench/  # ★ 功能测试工作台：需求解析 → 确定性测试点 → 用例 → 归因 → 缺陷草稿
│   ├── ui-automation/         # ★ UI 自动化工作台：结构化用例 → 端侧浏览器执行 → 证据引用 → 失败归因
│   │                          #   （Playwright 驱动 / 模拟驱动、执行器、归因、Worker）
│   └── ui/                    # 共享 UI 组件（含任务看板）
├── tools/
│   ├── runner-daemon.ts       # ★ 端侧执行守护进程参考实现（跑在用户机器上）
│   ├── runner-exec.ts         # ★ 端侧任务执行实现（守护进程与演示共用同一份）
│   ├── demo-closed-loop.ts    # ★ 演示：M2.5 事件驱动闭环（pnpm demo:loop）
│   ├── demo-ui-loop.ts        # ★ 演示：M3 UI 自动化闭环（pnpm demo:ui）
│   ├── demo-functional-loop.ts# ★ 演示：M4 功能测试台闭环（pnpm demo:functional）
│   └── demo-m5-loop.ts        # ★ 演示：M5 三处修复（pnpm demo:m5）
└── services/
    └── api/                   # Fastify：会话面 + v2 编排面（/triggers、/threads、/events、/runner/*）
```

## 4. Agent 循环与全双工

```
任务输入    ─┐
上下文/记忆 ─┼→ 规划(Plan) → 工具调用(Act) → 观察(Observe) → 反思(Reflect) → 循环/结束
可用工具清单─┘                                 │
                             失败 → 重试/降级/兜底 → 生成报告
```

- 三层熔断：单步超时、循环上限、总预算（token/时间）。**已验证**（`agent-core` 25+5 测试）。
- 每步产生结构化轨迹（trace），供评测与回放。**规划**
- **全双工（v2，已验证）**：带 `background` 的工具走 `start()`/`stop()` 异步路径，循环不等待；
  结果作为 `task_result` 事件异步回流；运行中可用 `send()` 注入新指令、`stopTask()` 终止长任务。
  → 长任务（Playwright 矩阵回归）后台化，前台不阻塞。

## 5. 事件驱动（v2，已验证内核）

| 环节 | 机制 | 实现位置 |
|---|---|---|
| 信源 | CI / PR / 需求 / OpenAPI / 定时 / IM / 人工 / 缺陷回流 | `services/api` `POST /triggers` |
| Fast Path | 白名单（来源、项目、类型）、机器人过滤、幂等去重 | `orchestrator` `Gate` |
| Slow Path | LLM 研判是否值得开任务；结论写回规则 | `orchestrator` `Assessor` |
| 批处理 | 积压 Trigger 合并成一次语义层调用 | `orchestrator` `Router.flush()` |
| 订阅直通 | 已订阅 Thread 的事件程序直通 Worker，不经 Router 推理 | `orchestrator` `Router.ingest()` |
| 授权 | Mandate：`external` 强度无自动执行路径 | `orchestrator` `Mandate` |

**M2.5 已打通的闭环**（一条请求走完，没人敲键）：

```
POST /ci/failures → 负载适配（GitHub/GitLab/通用）→ Trigger（幂等键按运行聚合）
   → Fast Path → Slow Path → Ticket + Mandate → api Worker 真实执行 → 结论回看板
```

| 端点 | 作用 |
|---|---|
| `POST /ci/failures` | CI 失败事件入口：入站 → 过滤 → 研判 → 开票 → 执行 → 返回结论 |
| `POST /triggers?flush=true` | 通用事件入口 + 立刻批处理（入站即闭环） |
| `POST /tickets/:id/retry` | 重跑一张票（生产环境人工确认之后） |
| `GET /approvals` / `POST /approvals/:id` | 编排面的人工确认（只登记不等待，批准后重跑才发请求） |

详见 [superagent-design.md](superagent-design.md) §12。

## 6. 记忆与上下文管理

- 短期：会话内滚动摘要 + 关键信息保留。
- 长期：按项目沉淀测试资产与事实（用例版本、环境配置说明、历史失败），带来源与时间戳。
- 上下文预算：超限时先摘要、再裁剪，最后才拒绝，避免静默丢失。
- **v2**：Inline & Spill（窗内近期 / 窗外留引用）+ 链式召回（按 ID 逐跳找回历史）。**已验证内核**（`orchestrator` `ContextAssembler`）
- **持久化**：SQLite 状态层（`packages/state`，零依赖用 `node:sqlite`）；服务重启不丢任务。**已验证**
- **重环境执行**：端侧守护进程（`RunnerRegistry` + `RunnerDaemon` + `tools/runner-daemon.ts`）；
  设备离线 → 任务挂起 → 上线自动续做。**已验证**

## 7. 工具与技能

- 工具按工作台分组注册：名称、参数 schema、权限级别（低 / 需审批）、幂等性标注。
- 技能（skills）：每台一套提示词 + 流程模板，版本化管理；**Watchdog 可在线调整**（运行时可改的配置，不是代码常量）。
- 高风险工具（生产请求、外部单据写入、资产删除）标记为「需审批」，执行前走确认卡片。

## 8. 失败与兜底

| 失败类型 | 兜底路径 |
|---|---|
| 工具超时/报错 | 有界重试 → 替代工具 → 明确汇报失败 |
| 断言失败（非执行失败） | 记为用例失败，不中断整轮，进入报告 |
| 生成失败（用例/脚本） | 退回澄清问题清单或人工步骤清单，不编造 |
| 模型不可用 | 备用提供商降级 |
| 上下文超限 | 摘要-裁剪管线 |
| 不可逆/外部动作 | 拒绝自动执行，等待用户确认 |
| Worker 长期无进展 | Watchdog 介入：超阈值未收束 → 票据 `suspended` + 通知人工（重置上下文 / 换策略在规划） |
| Worker 执行异常 | 记 `INFRA_WORKER_THROW` 事件，Watchdog 下轮可见 |
| 事件风暴 | Watchdog **暂缓**批量研判（事件留在队列不丢，速率回落自动恢复）；收紧 Fast Path 规则在规划 |
| 设备离线（端侧执行） | 任务挂起（suspended），上线后自动续做 |

## 9. 分工

| 模块 | 负责人 |
|---|---|
| 桌面客户端 | Aero |
| 服务端 / API / 执行器 | Forge |
| Web 界面（Codex 风格 + 任务看板） | Pixel |
| Agent 循环与工具集成 | Loop |
| 编排内核（Router/Worker/事件驱动） | Loop + Forge |
| 提示词与技能（每台一套） | Lex |
| 测试领域模型、Playwright 引擎、评测 | Probe |

## 10. 里程碑

见 README。**已验证**的部分：M1 骨架与 `agent-core` 循环、`providers`、`ui` 组件、`api` 会话面；
**M2 已验证**：`test-core`（OpenAPI 解析 / 用例生成 / 断言引擎 / 执行 / 报告）与
`api-workbench`（工具集 / Worker / 失败归因），生产环境人工确认通道；
**v2 已验证**：编排内核（双层、事件驱动、两级过滤、订阅直通、批处理、LLM 研判、Inline&Spill、Watchdog 内核）、
`agent-core` 全双工扩展、SQLite 状态层、端侧守护进程（离线挂起/上线续做）、任务看板 UI、批处理收益基准；
**M2.5 已验证**：事件驱动闭环（CI 负载 → Trigger → 两级过滤 → 开票 → api Worker 真实执行 → 结论回看板）、
授权票据（生产环境 `external` → 零请求 + 批准后重跑）、路由质量评测（Fast Path + 分派三元组，带对照）；
**M3 已验证**：UI 自动化台闭环（CI UI 失败 → 按事实分派到 UI 台 → 端侧守护进程真 HTTP 执行 → 证据引用回看板）、
端侧在线探测与结果等待、离线挂起/上线续做、生产红线在 UI 台同样零下发、
模拟执行降级为 `inconclusive`（不冒充通过）；
**M4 已验证**：功能测试台闭环（需求变更 → 功能台解析需求 → 确定性测试点 → 用例 → 回填 → 归因 → 缺陷草稿）、
需求信息不足时出澄清问题清单而不编造用例、只有失败才开缺陷单（且只产草稿）、
没人执行过时结论为 `inconclusive` 而非 `passed`、**共享 Thread 聚合**（一条线索上功能台 + 接口台各开一票）；
**M5 已验证**：订阅直通**真的执行**（旧实现只数订阅者个数）、Watchdog **接上运行时**（挂起卡住的票 /
迟到结论不覆盖挂起 / 事件风暴暂缓批量研判不丢事件）、审批**一次性 + 有效期**（批一次只放行一次，
过期作废，`consume()` 用一次即失效）、`pnpm gate` 质量门禁（9 项检查逐条对基线，坏策略对照必须塌下去）；
**规划**：Playwright 真实浏览器路径的实测（需装浏览器内核）、看板 UI 展示证据、缺陷单对接、归因评测集、多租户。