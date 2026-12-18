/**
 * 消费 docs/contracts/fixtures/m1-demo-events.json（M1 事件契约），
 * 转成界面 Session 形状渲染。接真实事件流后，本文件即为事件 → 视图的适配层。
 */
import type {
  Artifact,
  PlanStep,
  Session,
  TimelineItem,
  ToolParam,
  WorkbenchId,
} from '@qdesk/ui'
import fixture from '../../../../docs/contracts/fixtures/m1-demo-events.json'

interface FixtureEvent {
  sessionId: string
  seq: number
  ts: string
  type: string
  payload: Record<string, any>
}

interface FixtureData {
  session: {
    id: string
    workbench: string
    title: string
    createdAt: string
    status: string
  }
  events: FixtureEvent[]
}

const data = fixture as unknown as FixtureData

const WORKBENCH_MAP: Record<string, WorkbenchId> = {
  functional: 'functional',
  api: 'api',
  'ui-automation': 'ui-auto',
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

/** 把契约事件流折叠成界面 Session（工具 call/result 合并为一张卡） */
export function buildSessionFromFixture(): Session {
  const items: TimelineItem[] = []
  const pendingCalls = new Map<string, TimelineItem>()
  let plan: PlanStep[] = []
  const artifacts: Artifact[] = []
  let lastReport: TimelineItem | null = null

  for (const ev of data.events) {
    const at = hhmm(ev.ts)
    const p = ev.payload ?? {}

    switch (ev.type) {
      case 'message':
        items.push({ kind: 'user', id: `ev-${ev.seq}`, at, text: p.text ?? '' })
        break

      case 'plan':
        plan = (p.steps ?? []).map((s: any) => ({
          id: s.id,
          title: s.title,
          status: s.status,
        }))
        items.push({
          kind: 'plan',
          id: `ev-${ev.seq}`,
          at,
          goal: plan.map((s) => s.title).join(' → '),
          steps: plan,
        })
        break

      case 'tool_call': {
        const card: TimelineItem = {
          kind: 'tool',
          id: `ev-${ev.seq}`,
          at,
          name: p.tool ?? 'tool',
          status: 'running',
          summary: '执行中…',
          duration: '—',
          params: asParams(p.args),
          resultLabel: '结果',
          result: '',
        }
        pendingCalls.set(p.callId, card)
        items.push(card)
        break
      }

      case 'tool_result': {
        const card = pendingCalls.get(p.callId)
        if (card && card.kind === 'tool') {
          card.status = p.status === 'ok' ? 'success' : 'error'
          card.summary = p.resultSummary ?? ''
          card.result = p.resultSummary ?? ''
          card.duration = '—'
        }
        break
      }

      case 'reflect':
        items.push({
          kind: 'reflection',
          id: `ev-${ev.seq}`,
          at,
          text: p.note ?? '',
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
        const item: TimelineItem = {
          kind: 'report',
          id: `ev-${ev.seq}`,
          at,
          title: p.summary ?? '执行报告',
          metrics,
          highlights: [],
          artifacts: arts,
        }
        lastReport = item
        items.push(item)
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

      default:
        // 未映射的事件类型（approval_request / error）M1 先跳过
        break
    }
  }

  const statusMap: Record<string, Session['status']> = {
    done: 'done',
    running: 'running',
    idle: 'draft',
    error: 'attention',
    awaiting_approval: 'attention',
  }

  return {
    id: data.session.id,
    workbenchId: WORKBENCH_MAP[data.session.workbench] ?? 'api',
    title: data.session.title,
    updatedAt: hhmm(data.session.createdAt),
    status: statusMap[data.session.status] ?? 'done',
    preview:
      lastReport && lastReport.kind === 'report'
        ? lastReport.title
        : '契约 fixture 事件流',
    timeline: items,
    plan,
    artifacts,
  }
}
