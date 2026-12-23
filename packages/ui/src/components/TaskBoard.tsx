import { useState } from 'react'
import type { BoardApproval, BoardEvent, BoardThread, BoardTicket, TicketOutcome } from '../types'
import { useSettings } from '../settings'

interface Props {
  threads: BoardThread[]
  tickets: BoardTicket[]
  events?: BoardEvent[]
  /** 待人工确认的审批（审批登记簿里仍 pending 的记录） */
  approvals?: BoardApproval[]
  /** 是否连着后端：断开时隐藏需要后端的动作（下达/审批/重跑） */
  live?: boolean
  onSelectThread?: (threadId: string) => void
  /** 下达目标：自然语言指令 → Trigger → 研判开票 */
  onDispatch?: (text: string) => Promise<void>
  /** 审批决策（对应 POST /approvals/:id） */
  onDecideApproval?: (approvalId: string, decision: 'approved' | 'rejected') => Promise<void>
  /** 重跑票据（对应 POST /tickets/:id/retry）：批准生产任务后重跑、补跑受阻的票 */
  onRetry?: (ticketId: string) => Promise<void>
}

const OUTCOME_LABEL: Record<TicketOutcome, string> = {
  passed: '通过',
  failed: '失败',
  blocked: '受阻',
  inconclusive: '未执行',
}

const KIND_LABEL: Record<BoardTicket['kind'], string> = {
  design: '设计',
  execute: '执行',
  attribute: '归因',
  report: '报告',
}

/**
 * 任务看板（v2）：Super-agent 原型面板的等价物——
 * 「哪些事需要人来处理」与「系统在忙什么」同屏可见。
 *
 * 四段结构：
 *   ① 下达目标：给 Router 的自然语言指令（= 达成目标，不再区分工作台）
 *   ② 待办：待批的审批 + 需人跟进的 Ticket（少占用注意力原则的落点）
 *   ③ Thread 列表：任务线索，跨工作台聚合
 *   ④ 事件流：Trigger → 研判 → 分派 → 汇报
 */
export function TaskBoard({
  threads,
  tickets,
  events = [],
  approvals = [],
  live = false,
  onSelectThread,
  onDispatch,
  onDecideApproval,
  onRetry,
}: Props) {
  const { settings } = useSettings()
  // 隐藏功能「原始事件载荷」：默认不显示，打开后展开原始 payload
  const rawPayloads = settings.rawPayloads

  const [command, setCommand] = useState('')
  const [busy, setBusy] = useState(false)
  /** 动作结果提示（成功/失败都走这里，失败不吞） */
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)

  const run = async (fn: () => Promise<void>, done: string) => {
    if (busy) return
    setBusy(true)
    setNotice(null)
    try {
      await fn()
      setNotice({ ok: true, text: done })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setNotice({ ok: false, text: msg })
    } finally {
      setBusy(false)
    }
  }

  const submitCommand = () => {
    const text = command.trim()
    if (!text || !onDispatch) return
    void run(async () => {
      await onDispatch(text)
      setCommand('')
    }, '已下达，等研判开票（结果见下方线索与事件流）')
  }

  // 待办 = 待批审批 + 仍需人拍板的 Ticket（已收束但结论待确认的也算）
  const attention = tickets.filter((t) => t.needsHuman)
  const openThreads = threads.filter((t) => t.status === 'open')
  const showActions = live

  return (
    <div className="qd-board">
      {onDispatch && (
        <section className="qd-board-section" aria-labelledby="qd-board-dispatch">
          <h2 id="qd-board-dispatch" className="qd-board-head">
            下达目标
          </h2>
          <div className="qd-dispatch">
            <input
              type="text"
              className="qd-dispatch-input"
              placeholder="给调度官一条指令，例如：登录模块跑一遍回归"
              value={command}
              onChange={(e) => setCommand(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') submitCommand()
              }}
              disabled={!showActions || busy}
            />
            <button
              type="button"
              className="qd-btn primary"
              onClick={submitCommand}
              disabled={!showActions || busy || !command.trim()}
            >
              {busy ? '执行中…' : '下达'}
            </button>
          </div>
          {!showActions && (
            <p className="qd-board-empty">后端未连接：下达目标需要连上调度服务。</p>
          )}
          {notice && (
            <p className={notice.ok ? 'qd-dispatch-notice ok' : 'qd-dispatch-notice err'}>
              {notice.text}
            </p>
          )}
        </section>
      )}

      <section className="qd-board-section" aria-labelledby="qd-board-attention">
        <h2 id="qd-board-attention" className="qd-board-head">
          待办
          <span className="qd-board-count">{approvals.length + attention.length}</span>
        </h2>
        {approvals.length === 0 && attention.length === 0 ? (
          <p className="qd-board-empty">暂无需要人决策的事。系统只在必须有人行动时才发声。</p>
        ) : (
          <ul className="qd-attention-list">
            {approvals.map((a) => (
              <li key={a.id} className="qd-attention">
                <div className="qd-attention-main">
                  <span className="qd-attention-title">{a.action}</span>
                  <span className="qd-attention-q">{a.detail}</span>
                  <span className="qd-attention-target">目标：{a.target}</span>
                </div>
                {showActions && onDecideApproval && (
                  <div className="qd-attention-actions">
                    <button
                      type="button"
                      className="qd-btn qd-btn-ok"
                      disabled={busy}
                      onClick={() =>
                        void run(() => onDecideApproval(a.id, 'approved'), '已批准')
                      }
                    >
                      批准
                    </button>
                    <button
                      type="button"
                      className="qd-btn"
                      disabled={busy}
                      onClick={() =>
                        void run(() => onDecideApproval(a.id, 'rejected'), '已拒绝')
                      }
                    >
                      拒绝
                    </button>
                  </div>
                )}
              </li>
            ))}
            {attention.map((t) => (
              <li key={t.id} className="qd-attention">
                <div className="qd-attention-main">
                  <span className="qd-attention-title">{t.title}</span>
                  <span className="qd-attention-q">{t.question ?? '需要确认'}</span>
                </div>
                {showActions && onRetry && (
                  <div className="qd-attention-actions">
                    <button
                      type="button"
                      className="qd-btn qd-btn-ok"
                      disabled={busy}
                      onClick={() =>
                        void run(() => onRetry(t.id), `已重跑：${t.title}`)
                      }
                    >
                      重跑
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="qd-board-section" aria-labelledby="qd-board-threads">
        <h2 id="qd-board-threads" className="qd-board-head">
          任务线索
          <span className="qd-board-count">{openThreads.length}</span>
        </h2>
        {threads.length === 0 ? (
          <p className="qd-board-empty">还没有任务线索。等一个事件（CI、PR、需求变更）或一条指令。</p>
        ) : (
          <ul className="qd-thread-list">
            {threads.map((th) => {
              const own = tickets.filter((t) => t.threadId === th.id)
              return (
                <li key={th.id} className="qd-thread">
                  <button
                    type="button"
                    className="qd-thread-head"
                    onClick={() => onSelectThread?.(th.id)}
                  >
                    <span className="qd-thread-key">{th.key}</span>
                    <span className="qd-thread-title">{th.title}</span>
                    <span className="qd-thread-meta">
                      {own.length} 任务 · {th.subscriberCount} 订阅 · {th.updatedAt}
                    </span>
                  </button>
                  {own.length > 0 && (
                    <ul className="qd-ticket-list">
                      {own.map((t) => (
                        <li key={t.id} className="qd-ticket">
                          <span className="qd-ticket-kind">{KIND_LABEL[t.kind]}</span>
                          <span className="qd-ticket-title">{t.title}</span>
                          <span
                            className="qd-ticket-state"
                            data-outcome={t.outcome ?? 'none'}
                          >
                            {t.outcome ? OUTCOME_LABEL[t.outcome] : t.status}
                          </span>
                          {showActions && onRetry && t.status === 'suspended' && (
                            <button
                              type="button"
                              className="qd-btn qd-btn-sm"
                              disabled={busy}
                              title="设备上线后重跑这张票"
                              onClick={() => void run(() => onRetry(t.id), `已重跑：${t.title}`)}
                            >
                              重跑
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </section>

      <section className="qd-board-section" aria-labelledby="qd-board-events">
        <h2 id="qd-board-events" className="qd-board-head">
          事件流
          <span className="qd-board-count">{events.length}</span>
        </h2>
        {events.length === 0 ? (
          <p className="qd-board-empty">暂无事件。</p>
        ) : (
          <ol className="qd-board-events">
            {events.map((e) => (
              <li key={e.id} className="qd-board-event">
                <span className="qd-board-event-type">{e.type}</span>
                <span className="qd-board-event-text">{e.text}</span>
                <span className="qd-board-event-ts">{e.ts}</span>
              {rawPayloads && e.payload && (
                <pre className="qd-board-raw">
                  {JSON.stringify(e.payload, null, 2)}
                </pre>
              )}
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  )
}
