export interface DebugRow {
  label: string
  value: string
}

interface Props {
  open: boolean
  onClose: () => void
  /** 是否连着后端 */
  live: boolean
  endpoint: string
  rows: DebugRow[]
}

/**
 * 调试浮层（隐藏功能之一）：右下角常驻一块运行时信息。
 * 默认关闭，从个人中心 → 隐藏功能 → 调试浮层 打开。
 */
export function DebugOverlay({ open, onClose, live, endpoint, rows }: Props) {
  if (!open) return null

  return (
    <aside className="qd-debug" aria-label="运行时调试信息">
      <div className="qd-debug-head">
        <span className="qd-debug-title">
          <span
            className="qd-debug-dot"
            data-live={live ? 'true' : 'false'}
            aria-hidden="true"
          />
          运行时调试
        </span>
        <button
          type="button"
          className="qd-icon-btn qd-icon-btn-sm"
          onClick={onClose}
          aria-label="关闭调试浮层"
        >
          ✕
        </button>
      </div>
      <dl className="qd-debug-body">
        <div className="qd-debug-row">
          <dt>数据源</dt>
          <dd>{live ? '实时（后端已连接）' : '本地 mock'}</dd>
        </div>
        <div className="qd-debug-row">
          <dt>接口地址</dt>
          <dd title={endpoint}>{endpoint}</dd>
        </div>
        {rows.map((r) => (
          <div className="qd-debug-row" key={r.label}>
            <dt>{r.label}</dt>
            <dd title={r.value}>{r.value}</dd>
          </div>
        ))}
      </dl>
    </aside>
  )
}
