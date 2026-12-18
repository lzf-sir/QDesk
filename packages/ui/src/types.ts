/**
 * QDesk 共享类型定义。
 * M1 界面骨架阶段：全部由示例 mock 数据驱动，未接入后端。
 */

export type WorkbenchId = 'functional' | 'api' | 'ui-auto'

export interface Workbench {
  id: WorkbenchId
  name: string
  badge: string
  description: string
}

export type SessionStatus = 'running' | 'done' | 'attention' | 'draft'

export interface SessionSummary {
  id: string
  workbenchId: WorkbenchId
  title: string
  /** 展示用的相对时间文案（mock） */
  updatedAt: string
  status: SessionStatus
  preview: string
}

export interface PlanStep {
  id: string
  title: string
  status: 'pending' | 'running' | 'done' | 'failed'
  note?: string
}

export interface ToolParam {
  label: string
  value: string
}

/** 工具卡片内的断言行（如 HTTP 断言：期望 / 实际 / 是否通过） */
export interface ToolAssertion {
  expression: string
  expected: string
  actual: string
  passed: boolean
}

export interface TimelineItemBase {
  id: string
  at: string
}

export interface UserMessageItem extends TimelineItemBase {
  kind: 'user'
  text: string
}

export interface PlanItem extends TimelineItemBase {
  kind: 'plan'
  goal: string
  steps: PlanStep[]
}

export interface ToolCallItem extends TimelineItemBase {
  kind: 'tool'
  name: string
  status: 'running' | 'success' | 'error' | 'warning'
  summary: string
  duration: string
  params: ToolParam[]
  resultLabel: string
  result: string
  /** 可选：结构化断言结果（接口测试等场景） */
  assertions?: ToolAssertion[]
}

export interface ReflectionItem extends TimelineItemBase {
  kind: 'reflection'
  text: string
  points: string[]
}

export interface ReportMetric {
  label: string
  value: string
  tone?: 'good' | 'bad' | 'warn' | 'neutral'
}

export interface ReportItem extends TimelineItemBase {
  kind: 'report'
  title: string
  metrics: ReportMetric[]
  highlights: string[]
  artifacts: string[]
}

export interface ApprovalItem extends TimelineItemBase {
  kind: 'approval'
  title: string
  reason: string
  risk: 'low' | 'medium' | 'high'
  target: string
  /** 审批状态；缺省视为待审批 */
  status?: 'pending' | 'approved' | 'rejected'
}

export interface DiffLine {
  type: 'add' | 'del' | 'ctx'
  text: string
}

export interface DiffFile {
  path: string
  additions: number
  deletions: number
  lines: DiffLine[]
}

export interface DiffItem extends TimelineItemBase {
  kind: 'diff'
  title: string
  files: DiffFile[]
}

export type TimelineItem =
  | UserMessageItem
  | PlanItem
  | ToolCallItem
  | ReflectionItem
  | ReportItem
  | ApprovalItem
  | DiffItem

export type ArtifactKind = 'table' | 'json' | 'diff' | 'trace'

export interface Artifact {
  id: string
  label: string
  kind: ArtifactKind
  /** kind === 'table' 时使用 */
  columns?: string[]
  rows?: string[][]
  /** kind === 'json' | 'diff' | 'trace' 时使用 */
  body?: string
}

export interface Session extends SessionSummary {
  timeline: TimelineItem[]
  plan: PlanStep[]
  artifacts: Artifact[]
}
