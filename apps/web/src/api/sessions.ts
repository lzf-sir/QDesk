/**
 * 会话面数据源：/sessions 的 CRUD、发消息、审批查询与决策。
 *
 * 与 board.ts 共用 API_BASE 和同一套心态：后端不可用由调用方回落 mock，
 * 这里只负责把错误如实抛出去（HTTP 状态、超时都带可读信息），
 * 绝不静默吞——调用方要能区分「没发出去」和「发出去了但失败」。
 */
import type { ApprovalItem, Session, WorkbenchId } from '@qdesk/ui'
import { API_BASE } from './board'
import {
  buildSessionFromEvents,
  normalizeApprovalStatus,
  type ContractEvent,
} from '../data/eventsToTimeline'

/**
 * 后端 workbench id 与界面 WorkbenchId 不同名：ui-auto ↔ ui-automation。
 * 映射只在这一个文件里做——散落各处迟早漏一个。
 */
const TO_BACKEND: Record<WorkbenchId, string> = {
  functional: 'functional',
  api: 'api',
  'ui-auto': 'ui-automation',
}

export const toBackendWorkbench = (id: WorkbenchId): string => TO_BACKEND[id]

interface ApiMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  /** ISO 时间戳 */
  at: string
  /** assistant 消息：本轮完整事件流 */
  events?: ContractEvent[]
}

export interface ApiSession {
  id: string
  workbench: string
  title: string
  createdAt: string
  updatedAt: string
  messages: ApiMessage[]
}

export interface ApiApproval {
  id: string
  action: string
  target: string
  detail: string
  /** pending / approved / rejected / timeout / expired / consumed */
  status: string
  createdAt: string
  expiresAt: string
}

const DEFAULT_TIMEOUT_MS = 15_000
/** 发消息要同步等 agent 跑完（服务端总预算 10 分钟），超时给足 */
const MESSAGE_TIMEOUT_MS = 10 * 60_000

async function request<T>(
  path: string,
  init: { method?: string; body?: unknown; timeoutMs?: number } = {},
): Promise<T> {
  const timeoutMs = init.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetch(`${API_BASE}${path}`, {
      method: init.method ?? 'GET',
      headers: init.body !== undefined ? { 'content-type': 'application/json' } : undefined,
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: ctrl.signal,
    })
    if (!res.ok) {
      let detail = ''
      try {
        detail = ((await res.json()) as { error?: string }).error ?? ''
      } catch {
        /* 错误体不是 JSON（如代理层的纯文本 502）：退回状态码 */
      }
      throw new Error(detail || `HTTP ${res.status}`)
    }
    return (await res.json()) as T
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error(`请求超时（${Math.round(timeoutMs / 1000)}s）`)
    }
    // 网络层错误（后端没起、DNS 失败等）message 已可读，直接透传
    throw err
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 把消息历史摊平成一条契约事件流。
 *
 * assistant 事件流的首事件固定是 `message{role:'user'}`（agent.run 的入参回显），
 * 与 store 里的 user 消息记录重复——去掉事件里的那份，卡片才不会画两遍。
 */
export function flattenMessages(messages: ApiMessage[]): ContractEvent[] {
  const out: ContractEvent[] = []
  let seq = 0
  for (const m of messages) {
    if (m.role === 'user') {
      out.push({
        sessionId: '',
        seq: ++seq,
        ts: m.at,
        type: 'message',
        payload: { role: 'user', text: m.content },
      })
      continue
    }
    for (const e of m.events ?? []) {
      if (e.type === 'message' && e.payload?.role === 'user') continue
      // seq 重新编号：assistant 事件流每轮都从 1 开始，不重排会撞卡片 id
      out.push({ ...e, seq: ++seq })
    }
  }
  return out
}

/** 发送后追加时间线用：乐观插入的 user 卡已展示原文，去掉重复的 user 事件 */
export function withoutUserMessages(events: readonly ContractEvent[]): ContractEvent[] {
  return events.filter((e) => !(e.type === 'message' && e.payload?.role === 'user'))
}

/** 相对时间文案（列表里的「3 分钟前」观感） */
export function relativeTime(iso: string): string {
  const t = Date.parse(iso)
  if (Number.isNaN(t)) return '刚刚'
  const diff = Date.now() - t
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
  if (diff < 2 * 86_400_000) return '昨天'
  return new Date(t).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' })
}

/** 后端会话 → 界面 Session（时间线由消息里的事件流重建） */
export function toUiSession(s: ApiSession): Session {
  return buildSessionFromEvents(
    {
      id: s.id,
      workbench: s.workbench,
      title: s.title,
      createdAt: s.createdAt,
      updatedAt: relativeTime(s.updatedAt),
    },
    flattenMessages(s.messages),
  )
}

/** 后端审批记录 → 审批卡（登记簿没有 risk 字段：走登记簿的都是不可逆动作，按高风险展示） */
export function toApprovalItem(a: ApiApproval, at: string): ApprovalItem {
  return {
    kind: 'approval',
    id: `apr-${a.id}`,
    approvalId: a.id,
    at,
    title: a.action,
    reason: a.detail,
    risk: 'high',
    target: a.target,
    status: normalizeApprovalStatus(a.status),
  }
}

export async function listSessions(workbench: WorkbenchId): Promise<Session[]> {
  const { sessions } = await request<{ sessions: ApiSession[] }>(
    `/sessions?workbench=${toBackendWorkbench(workbench)}`,
  )
  return sessions.map(toUiSession)
}

export async function getSession(id: string): Promise<Session> {
  const { session } = await request<{ session: ApiSession }>(
    `/sessions/${encodeURIComponent(id)}`,
  )
  return toUiSession(session)
}

export async function createSession(workbench: WorkbenchId, title?: string): Promise<ApiSession> {
  const { session } = await request<{ session: ApiSession }>('/sessions', {
    method: 'POST',
    body: { workbench: toBackendWorkbench(workbench), ...(title ? { title } : {}) },
  })
  return session
}

/** 发消息：同步等 agent 跑完，返回本轮完整事件流 */
export async function sendMessage(
  sessionId: string,
  content: string,
): Promise<{ events: ContractEvent[] }> {
  const { events } = await request<{ events: ContractEvent[] }>(
    `/sessions/${encodeURIComponent(sessionId)}/messages`,
    { method: 'POST', body: { content }, timeoutMs: MESSAGE_TIMEOUT_MS },
  )
  return { events }
}

export async function listApprovals(sessionId: string): Promise<ApiApproval[]> {
  const { approvals } = await request<{ approvals: ApiApproval[] }>(
    `/sessions/${encodeURIComponent(sessionId)}/approvals`,
  )
  return approvals
}

export async function decideApproval(
  sessionId: string,
  approvalId: string,
  decision: 'approved' | 'rejected',
): Promise<void> {
  await request(`/sessions/${encodeURIComponent(sessionId)}/approvals/${encodeURIComponent(approvalId)}`, {
    method: 'POST',
    body: { decision },
  })
}
