/**
 * 任务看板数据源：优先取真实 API（/threads + /events SSE），失败则回落到 mock。
 *
 * 后端没起时看板仍可用——这是「少占用注意力」的一个小体现：
 * 看板不因为服务不可用就白屏。
 */
import { useEffect, useState } from 'react'
import type { BoardEvent, BoardThread, BoardTicket } from '@qdesk/ui'

export const API_BASE =
  (import.meta.env.VITE_API_BASE as string | undefined) ?? 'http://localhost:3000'

export interface BoardState {
  threads: BoardThread[]
  tickets: BoardTicket[]
  events: BoardEvent[]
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

/** 拉一次看板快照 */
async function fetchSnapshot(): Promise<{
  threads: BoardThread[]
  tickets: BoardTicket[]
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
  return { threads: threads.map(toThread), tickets }
}

/**
 * 拉看板数据。
 *
 * enabled=false 时完全不碰后端（隐藏功能「实时事件流」关着就是这个状态）：
 * 保持 mock 数据，live 恒为 false，不发请求也不开 SSE。
 */
export function useBoard(fallback: BoardState, enabled = true): BoardState {
  const [state, setState] = useState<BoardState>(fallback)

  useEffect(() => {
    if (!enabled) {
      setState((prev) => ({ ...prev, live: false }))
      return
    }

    let disposed = false
    let source: EventSource | null = null

    fetchSnapshot()
      .then((snap) => {
        if (disposed) return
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
  }, [enabled])

  return state
}
