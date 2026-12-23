/**
 * 契约事件流 → 界面时间线 的可复用折叠层。
 *
 * 为什么单独成层：fixture 演示与真实后端会话吃的是同一份事件契约
 * （docs/contracts/m1-event-contract.md），渲染逻辑只应有一份——
 * 两套映射各自演化迟早漂移。fixtureSession 只负责喂 fixture 数据和
 * fixture 自己的状态口径，事件折叠全部走这里。
 */
import type {
  Artifact,
  PlanStep,
  Session,
  TimelineItem,
  ToolCallItem,
  ToolParam,
  WorkbenchId,
} from '@qdesk/ui'

/** 契约事件（agent-core Event 的结构等价物；前端不直接依赖 agent-core 包） */
export interface ContractEvent {
  sessionId: string
  seq: number
  ts: string
  type: string
  payload: Record<string, any>
}

export interface FoldOptions {
  /**
   * 卡片 id 前缀。每次向已有时间线追加事件时传入唯一前缀，
   * 否则不同批次的 `ev-<seq>` 会撞 React key（seq 每轮从 1 重新开始）。
   */
  idPrefix?: string
}

export interface FoldedTimeline {
  items: TimelineItem[]
  plan: PlanStep[]
  artifacts: Artifact[]
  /** 最后一张报告卡标题——会话预览文案的首选来源 */
  lastReportTitle: string | null
  /** 最后一条用户消息原文（无报告时的预览来源） */
  lastUserText: string | null
  /** 事件流里出现过 error 事件（会话状态据此标 attention） */
  hasError: boolean
}

const hhmm = (iso: string) => {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
}

const asParams = (args: unknown): ToolParam[] => {
  if (!args || typeof args !== 'object') return []
  return Object.entries(args as Record<string, unknown>).map(([k, v]) => ({
    label: k,
    value: typeof v === 'string' ? v : JSON.stringify(v),
  }))
}

/** 后端 workbench id（functional/api/ui-automation）→ 界面 WorkbenchId */
const WORKBENCH_MAP: Record<string, WorkbenchId> = {
  functional: 'functional',
  api: 'api',
  'ui-automation': 'ui-auto',
  'ui-auto': 'ui-auto',
}

export const mapWorkbenchId = (workbench: string): WorkbenchId =>
  WORKBENCH_MAP[workbench] ?? 'api'

/**
 * 审批状态归一：登记簿有 timeout/expired/consumed 等终态，
 * 界面审批卡只认三态——保守映射（过期/超时 = 没批准）。
 */
export function normalizeApprovalStatus(
  status: unknown,
): 'pending' | 'approved' | 'rejected' {
  if (status === 'approved' || status === 'consumed') return 'approved'
  if (status === 'rejected' || status === 'timeout' || status === 'expired') {
    return 'rejected'
  }
  return 'pending'
}

/** 把契约事件流折叠成时间线卡片 + 计划 + 产物（工具 call/result 合并为一张卡） */
export function foldEvents(
  events: readonly ContractEvent[],
  opts: FoldOptions = {},
): FoldedTimeline {
  const prefix = opts.idPrefix ?? ''
  const items: TimelineItem[] = []
  const pendingCalls = new Map<string, ToolCallItem>()
  let plan: PlanStep[] = []
  const artifacts: Artifact[] = []
  let lastReportTitle: string | null = null
  let lastUserText: string | null = null
  let hasError = false

  for (const ev of events) {
    const at = hhmm(ev.ts)
    const p = ev.payload ?? {}
    const cardId = `${prefix}ev-${ev.seq}`

    switch (ev.type) {
      case 'message':
        // assistant 的收束消息并入反思卡（用户能看到最终答复）；其余按用户指令展示
        if (p.role === 'assistant') {
          items.push({ kind: 'reflection', id: cardId, at, text: String(p.text ?? ''), points: [] })
        } else {
          lastUserText = String(p.text ?? '')
          items.push({ kind: 'user', id: cardId, at, text: String(p.text ?? '') })
        }
        break

      case 'plan':
        plan = (p.steps ?? []).map((s: any) => ({
          id: s.id,
          title: s.title,
          status: s.status,
          ...(s.note ? { note: s.note } : {}),
        }))
        items.push({
          kind: 'plan',
          id: cardId,
          at,
          goal: plan.map((s) => s.title).join(' → '),
          steps: plan,
        })
        break

      case 'tool_call': {
        const card: ToolCallItem = {
          kind: 'tool',
          id: cardId,
          at,
          name: p.tool ?? 'tool',
          status: 'running',
          summary: '执行中…',
          duration: '—',
          params: asParams(p.args),
          resultLabel: '结果',
          result: '',
        }
        pendingCalls.set(String(p.callId), card)
        items.push(card)
        break
      }

      case 'tool_result': {
        const card = pendingCalls.get(String(p.callId))
        if (card) {
          card.status = p.status === 'ok' ? 'success' : 'error'
          card.summary = String(p.resultSummary ?? '')
          card.result = String(p.resultSummary ?? '')
          card.duration = '—'
        }
        break
      }

      case 'reflect':
        items.push({
          kind: 'reflection',
          id: cardId,
          at,
          text: String(p.note ?? ''),
          points: [],
        })
        break

      case 'report': {
        const metrics = (p.metrics ?? []).map((m: any) => ({
          label: m.name,
          value: m.value,
          tone: 'neutral' as const,
        }))
        const arts = (p.artifacts ?? []).map((a: any) => a.name)
        lastReportTitle = String(p.summary ?? '执行报告')
        items.push({
          kind: 'report',
          id: cardId,
          at,
          title: lastReportTitle,
          metrics,
          highlights: [],
          artifacts: arts,
        })
        for (const a of p.artifacts ?? []) {
          artifacts.push({
            id: `art-${ev.seq}-${a.name}`,
            label: a.name,
            kind: 'json',
            body: `${a.kind}: ${a.uri ?? ''}`,
          })
        }
        break
      }

      case 'approval_request':
        // 登记簿 id（apr-…）只存在于 /approvals 接口，事件里没有；
        // 这张卡的决策走本地展示（M1 agent 发出 pending 后即自批），
        // 真正等人的审批由 sessions轮询 /approvals 插入（带 approvalId）。
        items.push({
          kind: 'approval',
          id: cardId,
          at,
          title: String(p.action ?? '需要人工确认'),
          reason: String(p.detail ?? p.reason ?? '高风险动作，需人工确认后执行'),
          risk: p.risk === 'low' ? 'low' : p.risk === 'medium' ? 'medium' : 'high',
          target: String(p.target ?? p.action ?? ''),
          status: normalizeApprovalStatus(p.status),
        })
        break

      case 'error':
        // 错误如实展示：反思卡最简单可靠，不需要等待配对事件
        hasError = true
        items.push({
          kind: 'reflection',
          id: cardId,
          at,
          text: `运行错误 ${String(p.code ?? '')}：${String(p.message ?? '')}`,
          points: [],
        })
        break

      case 'task_started': {
        const card: ToolCallItem = {
          kind: 'tool',
          id: cardId,
          at,
          name: String(p.tool ?? 'task'),
          status: 'running',
          summary: '后台任务执行中…',
          duration: '—',
          params: p.handle ? [{ label: 'handle', value: String(p.handle) }] : [],
          resultLabel: '结果',
          result: '',
        }
        pendingCalls.set(String(p.callId), card)
        items.push(card)
        break
      }

      case 'task_result': {
        const card = pendingCalls.get(String(p.callId))
        if (card) {
          const text = String(p.resultSummary ?? '')
          card.status = p.status === 'ok' ? 'success' : 'error'
          card.summary = text
          card.result = text
        }
        break
      }

      case 'task_stopped': {
        const card = pendingCalls.get(String(p.callId))
        if (card) {
          card.status = 'warning'
          card.summary = `任务已停止${p.reason ? `：${String(p.reason)}` : ''}`
        }
        break
      }

      default:
        // 未映射的事件类型跳过：宁可少一张卡，不编造语义
        break
    }
  }

  return { items, plan, artifacts, lastReportTitle, lastUserText, hasError }
}

/** 后端/fixture 的会话元信息（updatedAt、status 允许由调用方按各自口径给） */
export interface SessionLike {
  id: string
  /** 后端 workbench（functional/api/ui-automation）或界面 id 均可 */
  workbench: string
  title: string
  /** ISO 时间；未给 updatedAt 展示文案时按它生成 */
  createdAt: string
  /** 展示用的更新时间文案（调用方决定相对时间还是本地时刻） */
  updatedAt?: string
  /** 界面状态；缺省按事件流推导（error→attention / 有事件→done / 空→draft） */
  status?: Session['status']
  /** 既无报告也无用户消息时的预览兜底文案 */
  previewFallback?: string
}

/** 契约事件流 → 界面 Session（列表加载、发送后追加共用这一个入口） */
export function buildSessionFromEvents(
  sessionLike: SessionLike,
  events: readonly ContractEvent[],
  opts: FoldOptions = {},
): Session {
  const fold = foldEvents(events, opts)
  const status: Session['status'] =
    sessionLike.status ??
    (fold.hasError ? 'attention' : events.length > 0 ? 'done' : 'draft')
  const preview =
    fold.lastReportTitle ??
    sessionLike.previewFallback ??
    fold.lastUserText?.slice(0, 20) ??
    '尚无消息'
  return {
    id: sessionLike.id,
    workbenchId: mapWorkbenchId(sessionLike.workbench),
    title: sessionLike.title,
    updatedAt: sessionLike.updatedAt ?? hhmm(sessionLike.createdAt),
    status,
    preview,
    timeline: fold.items,
    plan: fold.plan,
    artifacts: fold.artifacts,
  }
}
