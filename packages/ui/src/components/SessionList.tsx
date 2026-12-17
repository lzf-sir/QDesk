import type { SessionSummary } from '../types'

interface Props {
  sessions: SessionSummary[]
  activeId: string | undefined
  onSelect: (sessionId: string) => void
}

/**
 * 左栏会话历史：只渲染当前工作台的会话（每台列表独立）。
 * status 圆点：running 蓝 / done 绿 / attention 黄 / draft 灰。
 */
export function SessionList({ sessions, activeId, onSelect }: Props) {
  if (sessions.length === 0) {
    return (
      <p className="qd-state-hint" style={{ padding: '4px 16px' }}>
        该工作台还没有会话，点击「新会话」开始。
      </p>
    )
  }

  return (
    <ul className="qd-session-list">
      {sessions.map((s) => {
        const active = s.id === activeId
        return (
          <li key={s.id}>
            <button
              type="button"
              className={active ? 'qd-session is-active' : 'qd-session'}
              aria-current={active ? 'true' : undefined}
              onClick={() => onSelect(s.id)}
            >
              <span className="qd-session-top">
                <span
                  className="qd-session-dot"
                  data-status={s.status}
                  aria-hidden="true"
                />
                <span className="qd-session-title">{s.title}</span>
              </span>
              <span className="qd-session-meta">
                {s.updatedAt} · {s.preview}
              </span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}
