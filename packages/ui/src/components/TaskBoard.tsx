import type { BoardEvent, BoardThread, BoardTicket, TicketOutcome } from '../types'
import { useSettings } from '../settings'

interface Props {
  threads: BoardThread[]
  tickets: BoardTicket[]
  events?: BoardEvent[]
  onSelectThread?: (threadId: string) => void
  onDecide?: (ticketId: string, decision: 'approved' | 'rejected') => void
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
 * 三段结构：
 *   ① 待办：需人决策的 Ticket（少占用注意力原则的落点）
 *   ② Thread 列表：任务线索，跨工作台聚合
 *   ③ 事件流：Trigger → 研判 → 分派 → 汇报
 */
export function TaskBoard({
  threads,
  tickets,
  events = [],
  onSelectThread,
  onDecide,
}: Props) {
  const { settings } = useSettings()
  // 隐藏功能「原始事件载荷」：默认不显示，打开后展开原始 payload
  const rawPayloads = settings.rawPayloads

  // 待办 = 任何仍需人拍板的 Ticket（已收束但结论待确认的也算）
  const attention = tickets.filter((t) => t.needsHuman)
  const openThreads = threads.filter((t) => t.status === 'open')

  return (
    <div className="qd-board">
      <section className="qd-board-section" aria-labelledby="qd-board-attention">
        <h2 id="qd-board-attention" className="qd-board-head">
          待办
          <span className="qd-board-count">{attention.length}</span>
        </h2>
        {attention.length === 0 ? (
          <p className="qd-board-empty">暂无需要人决策的事。系统只在必须有人拍板时才发声。</p>
        ) : (
          <ul className="qd-attention-list">
            {attention.map((t) => (
              <li key={t.id} className="qd-attention">
                <div className="qd-attention-main">
                  <span className="qd-attention-title">{t.title}</span>
                  <span className="qd-attention-q">{t.question ?? '需要确认'}</span>
                </div>
                {onDecide && (
                  <div className="qd-attention-actions">
                    <button
                      type="button"
                      className="qd-btn qd-btn-ok"
                      onClick={() => onDecide(t.id, 'approved')}
                    >
                      确认
                    </button>
                    <button
                      type="button"
                      className="qd-btn"
                      onClick={() => onDecide(t.id, 'rejected')}
                    >
                      驳回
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
