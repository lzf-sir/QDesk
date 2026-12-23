/**
 * 任务看板数据源：优先取真实 API（/threads + /approvals + /events SSE），失败则回落到 mock。
 *
 * 后端没起时看板仍可用——这是「少占用注意力」的一个小体现：
 * 看板不因为服务不可用就白屏。
 *
 * 看板上的三个动作也走这里：下达目标（POST /triggers）、
 * 审批决策（POST /approvals/:id）、重跑票据（POST /tickets/:id/retry）。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { BoardApproval, BoardEvent, BoardThread, BoardTicket } from '@qdesk/ui'

export const API_BASE =
  (import.meta.env.VITE_API_BASE as string | undefined) ?? 'http://localhost:3000'

export interface BoardState {
  threads: BoardThread[]
  tickets: BoardTicket[]
  events: BoardEvent[]
  /** 待人工确认（审批登记簿里仍 pending 的记录） */
  approvals: BoardApproval[]
  /** 是否连着后端 */
  live: boolean
}

interface ApiThread {
  id: string
  key: string
  title: string
  status: 'open' | 'ended'
  updatedAt: string
  subscriberWorkerIds?: string[]
  ticketIds?: string[]
}

interface ApiTicket {
  id: string
  threadId: string
  title: string
  kind: 'design' | 'execute' | 'attribute' | 'report'
  status: 'open' | 'ended' | 'suspended'
  assignee?: string
  summary?: string
  outcome?: BoardTicket['outcome']
  needsHuman?: boolean
  question?: string
}

function toThread(t: ApiThread): BoardThread {
  return {
    id: t.id,
    key: t.key,
    title: t.title,
    status: t.status,
    updatedAt: t.updatedAt,
    subscriberCount: (t.subscriberWorkerIds ?? []).length,
    ticketCount: (t.ticketIds ?? []).length,
  }
}

function toTicket(t: ApiTicket): BoardTicket {
  return {
    id: t.id,
    threadId: t.threadId,
    title: t.title,
    kind: t.kind,
    status: t.status,
    workbench: t.assignee,
    outcome: t.outcome,
    summary: t.summary,
    needsHuman: t.needsHuman,
    question: t.question,
  }
}

const EVENT_TEXT: Record<string, string> = {
  trigger_received: '事件进入系统',
  ticket_opened: '开票',
  dispatched: '分派给 Worker',
  ticket_closed: '任务收束',
  notify: '对外通知',
  watchdog: 'Watchdog 介入',
}

function toEvent(e: {
  seq: number
  ts: string
  type: string
  threadId?: string
  ticketId?: string
  payload?: Record<string, unknown>
}): BoardEvent {
  const extra = e.payload?.reason ?? e.payload?.summary ?? e.payload?.text
  return {
    id: `e-${e.seq}`,
    ts: new Date(e.ts).toLocaleTimeString('zh-CN', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }),
    type: e.type,
    payload: e.payload,
    threadId: e.threadId,
    ticketId: e.ticketId,
    text: `${EVENT_TEXT[e.type] ?? e.type}${extra ? ` · ${String(extra)}` : ''}`,
  }
}

interface ApiApproval {
  id: string
  action: string
  target: string
  detail: string
  status: BoardApproval['status']
  createdAt: string
  expiresAt: string
}

function toApproval(a: ApiApproval): BoardApproval {
  return {
    id: a.id,
    action: a.action,
    target: a.target,
    detail: a.detail,
    status: a.status,
    createdAt: a.createdAt,
    expiresAt: a.expiresAt,
  }
}

/** 提取后端错误体里的 message（Fastify 错误形状不固定，取不到就用状态码） */
async function fail(res: Response, what: string): Promise<never> {
  let detail = `${res.status}`
  try {
    const body = (await res.json()) as { error?: string; message?: string }
    detail = body.error ?? body.message ?? detail
  } catch {
    /* 非 JSON 错误体：用状态码 */
  }
  throw new Error(`${what}失败（${detail}）`)
}

/** 拉一次看板快照 */
async function fetchSnapshot(): Promise<{
  threads: BoardThread[]
  tickets: BoardTicket[]
  approvals: BoardApproval[]
}> {
  const listRes = await fetch(`${API_BASE}/threads`)
  if (!listRes.ok) throw new Error(`threads ${listRes.status}`)
  const { threads } = (await listRes.json()) as { threads: ApiThread[] }
  const tickets: BoardTicket[] = []
  for (const t of threads) {
    const res = await fetch(`${API_BASE}/threads/${t.id}`)
    if (!res.ok) continue
    const body = (await res.json()) as { tickets: ApiTicket[] }
    tickets.push(...body.tickets.map(toTicket))
  }
  const aprRes = await fetch(`${API_BASE}/approvals`)
  if (!aprRes.ok) throw new Error(`approvals ${aprRes.status}`)
  const { approvals } = (await aprRes.json()) as { approvals: ApiApproval[] }
  return {
    threads: threads.map(toThread),
    tickets,
    // 看板「待办」只关心还等人的记录；已决策的由事件流交代去向
    approvals: approvals.filter((a) => a.status === 'pending').map(toApproval),
  }
}

/**
 * 下达目标：一条自然语言指令 → Trigger（manual / user_command）→ 即时研判开票。
 *
 * threadKey 从指令文本派生（slug）：同一条指令反复下达会聚到同一条线索上，
 * 这正是 Thread「一条线索挂三台」的设计——而不是每次都开一条新线索。
 */
export async function dispatchCommand(text: string): Promise<{
  verdict: string
  reason: string
  ticketId?: string
  threadId?: string
}> {
  const title = text.trim().slice(0, 60)
  const slug =
    text
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'command'
  const res = await fetch(`${API_BASE}/triggers?flush=true`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      source: 'manual',
      type: 'user_command',
      threadKey: `user:${slug}`,
      title,
      body: text.trim(),
    }),
  })
  if (!res.ok) await fail(res, '下达目标')
  const body = (await res.json()) as {
    outcome: { verdict: string; reason: string; ticketId?: string; threadId?: string }
  }
  return body.outcome
}

/** 审批决策（全局审批簿：编排面与会话面同一条记录） */
export async function decideBoardApproval(
  approvalId: string,
  decision: 'approved' | 'rejected',
): Promise<void> {
  const res = await fetch(`${API_BASE}/approvals/${encodeURIComponent(approvalId)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ decision }),
  })
  if (!res.ok) await fail(res, '审批')
}

/** 重跑一张票（批准之后重跑生产任务，或补跑受阻的票） */
export async function retryTicket(ticketId: string): Promise<void> {
  const res = await fetch(`${API_BASE}/tickets/${encodeURIComponent(ticketId)}/retry`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  })
  if (!res.ok) await fail(res, '重跑')
}

/**
 * 拉看板数据。
 *
 * enabled=false 时完全不碰后端（隐藏功能「实时事件流」关着就是这个状态）：
 * 保持 mock 数据，live 恒为 false，不发请求也不开 SSE。
 *
 * 返回 `refresh`：看板上的动作（下达/审批/重跑）完成后手动拉一次快照，
 * 不必等 SSE 把每一步都推过来。
 */
export function useBoard(
  fallback: BoardState,
  enabled = true,
): BoardState & { refresh: () => Promise<void> } {
  const [state, setState] = useState<BoardState>(fallback)
  const liveRef = useRef(false)

  const refresh = useCallback(async () => {
    if (!liveRef.current) return
    try {
      const snap = await fetchSnapshot()
      setState((prev) => ({ ...prev, ...snap, live: true }))
    } catch {
      /* 后端抖动：保留现有数据 */
    }
  }, [])

  useEffect(() => {
    if (!enabled) {
      liveRef.current = false
      setState((prev) => ({ ...prev, live: false }))
      return
    }

    let disposed = false
    let source: EventSource | null = null

    fetchSnapshot()
      .then((snap) => {
        if (disposed) return
        liveRef.current = true
        setState((prev) => ({ ...prev, ...snap, live: true }))
      })
      .catch(() => {
        // 后端不可用：保持 mock 数据，不打扰用户
      })

    try {
      source = new EventSource(`${API_BASE}/events`)
      source.onmessage = (msg) => {
        try {
          const event = JSON.parse(msg.data) as Parameters<typeof toEvent>[0]
          setState((prev) => ({
            ...prev,
            events: [...prev.events, toEvent(event)].slice(-50),
          }))
          // 票据/审批状态可能被这条事件改变 → 快照跟上（事件追加本身不依赖它）
          if (
            ['ticket_opened', 'ticket_closed', 'approval_requested', 'approval_decided'].includes(
              event.type,
            )
          ) {
            void refresh()
          }
        } catch {
          /* 忽略无法解析的帧 */
        }
      }
      source.onerror = () => {
        source?.close()
        source = null
      }
    } catch {
      /* 没有 EventSource（SSR / 老浏览器）：静默降级 */
    }

    return () => {
      disposed = true
      source?.close()
    }
  }, [enabled, refresh])

  return { ...state, refresh }
}
