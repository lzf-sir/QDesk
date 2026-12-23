# @qdesk/web — QDesk Web 壳

类 Codex 的测试 Agent 工作台 Web 界面，Vite + React + TypeScript。
已接后端（`services/api`）：会话链路（列表/创建/发消息/审批轮询）、
任务看板（真数据 + 下达目标/审批/重跑）、三台 Studio；
后端不可用时自动回落 mock 数据，不白屏。

## 运行

```bash
cd apps/web
pnpm install
pnpm dev        # http://localhost:5173
```

- `pnpm typecheck` — TypeScript 检查（含 `packages/ui` 源码）
- `pnpm build` — 生产构建

## 结构

- 布局按 `docs/workbenches.md` §4：左栏三工作台切换 + 各台独立会话历史；
  中栏对话时间线（用户指令 / 计划 / 工具调用可展开 / 反思 / 最终报告，
  另含审批确认与变更 diff 卡片）；右栏计划步骤 + 产物预览（可折叠）；
  底部输入区（自然语言、斜杠命令提示、模型选择占位）。
- 全部共享组件位于 `packages/ui`，经 Vite alias 直引源码，
  后续 Electron 壳复用同一套组件；并入根 pnpm workspace 后
  可把 `@qdesk/ui` 改为 `workspace:*` 依赖。
- 验收：`pnpm install && pnpm dev` 可起、页面无白屏报错；
  三工作台切换后会话历史独立；五类时间线卡片齐全、工具卡片可展开。
