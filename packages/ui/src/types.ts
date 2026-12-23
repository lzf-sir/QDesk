/**
 * QDesk 共享类型定义。
 * 界面共享类型：会话面（Session/TimelineItem）+ 编排面（Board* 看板）。
 */

export type WorkbenchId = 'functional' | 'api' | 'ui-auto'

/** 个人中心展示的账号信息（M1 阶段为 mock） */
export interface AccountUser {
  name: string
  email: string
  /** 角色，如「测试工程师」 */
  role: string
  /** 套餐，如「Pro」 */
  plan: string
  /** 工作空间 */
  workspace: string
  /** 最近登录时间 */
  lastLogin: string
}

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
  /**
   * 后端审批登记簿里的 id（POST /sessions/:id/approvals/:approvalId 用）。
   * mock 会话与事件流里的审批卡没有登记簿条目，缺省——此时决策只更新本地展示。
   */
  approvalId?: string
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

// ---------------------------------------------------------------------------
// 任务看板（v2 · Super-agent 面板）
// ---------------------------------------------------------------------------

/** Thread = 一条测试线索（业务键唯一），跨工作台聚合的锚点 */
export interface BoardThread {
  id: string
  /** 业务键，如 feature:login */
  key: string
  title: string
  status: 'open' | 'ended'
  updatedAt: string
  /** 订阅该 Thread 的 Worker 数（订阅直通的依据） */
  subscriberCount: number
  ticketCount: number
}

export type TicketOutcome = 'passed' | 'failed' | 'blocked' | 'inconclusive'

/** Ticket = 一次具体测试工作 */
export interface BoardTicket {
  id: string
  threadId: string
  title: string
  kind: 'design' | 'execute' | 'attribute' | 'report'
  status: 'open' | 'ended' | 'suspended'
  /** Worker 族（执行角色） */
  workbench?: string
  outcome?: TicketOutcome
  summary?: string
  /** 需要人决策 */
  needsHuman?: boolean
  question?: string
}

/** 编排事件（全局流） */
export interface BoardEvent {
  id: string
  ts: string
  type: string
  threadId?: string
  ticketId?: string
  text: string
  /** 原始载荷（隐藏功能「原始事件载荷」用） */
  payload?: Record<string, unknown>
}

/** 待人工确认（审批登记簿的一条记录，看板「待办」区展示） */
export interface BoardApproval {
  id: string
  action: string
  target: string
  detail: string
  status: 'pending' | 'approved' | 'rejected' | 'timeout' | 'expired' | 'consumed'
  createdAt: string
  /** 批准有效期截止（ISO 8601） */
  expiresAt: string
}
