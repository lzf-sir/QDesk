import { Component, type ReactNode } from 'react'

/** 加载态：会话数据载入中（M1 为 mock 载入） */
export function LoadingState({ label = '正在加载会话…' }: { label?: string }) {
  return (
    <div className="qd-loading" role="status" aria-live="polite">
      <div className="qd-spinner" aria-hidden="true" />
      <p className="qd-state-hint">{label}</p>
    </div>
  )
}

/** 空态：无会话 / 会话尚无消息 */
export function EmptyState({
  title,
  hint,
  action,
}: {
  title: string
  hint?: string
  action?: ReactNode
}) {
  return (
    <div className="qd-empty-state">
      <p className="qd-state-title">{title}</p>
      {hint ? <p className="qd-state-hint">{hint}</p> : null}
      {action ? <div className="qd-state-actions">{action}</div> : null}
    </div>
  )
}

/** 错误态：渲染失败时给出重试出口（ErrorBoundary 的兜底 UI） */
export function ErrorState({
  message,
  onRetry,
}: {
  message: string
  onRetry?: () => void
}) {
  return (
    <div className="qd-error-state" role="alert">
      <p className="qd-state-title">界面渲染出错</p>
      <p className="qd-state-hint">{message}</p>
      {onRetry ? (
        <div className="qd-state-actions">
          <button type="button" className="qd-btn" onClick={onRetry}>
            重试
          </button>
        </div>
      ) : null}
    </div>
  )
}

interface BoundaryProps {
  children: ReactNode
}

interface BoundaryState {
  error: Error | null
}

/** 顶层错误边界：任何渲染异常都降级为错误态，避免整页白屏 */
export class ErrorBoundary extends Component<BoundaryProps, BoundaryState> {
  override state: BoundaryState = { error: null }

  static getDerivedStateFromError(error: Error): BoundaryState {
    return { error }
  }

  override componentDidCatch(error: Error) {
    console.error('[QDesk] 渲染异常：', error)
  }

  reset = () => {
    this.setState({ error: null })
  }

  override render() {
    if (this.state.error) {
      return (
        <ErrorState message={this.state.error.message} onRetry={this.reset} />
      )
    }
    return this.props.children
  }
}
