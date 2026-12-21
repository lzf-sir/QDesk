import { useCallback, useEffect, useId, useRef } from 'react'
import { createPortal } from 'react-dom'
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react'

interface Props {
  open: boolean
  title: string
  onClose: () => void
  children: ReactNode
  /** 底部操作区（可选） */
  footer?: ReactNode
  /** 面板宽度，默认 460 */
  width?: number
  /** 面板高度（不给则随内容自适应） */
  height?: number
  /** 内容区附加类名（如左右分栏） */
  bodyClassName?: string
}

/** 可聚焦元素 */
const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

function focusablesIn(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) => el.offsetWidth > 0 || el.offsetHeight > 0,
  )
}

/**
 * 通用弹窗：Esc / 点遮罩关闭，内容区可滚动。
 *
 * 焦点约定：打开时把焦点移进弹窗，Tab 在弹窗内循环，
 * 关闭时把焦点还给打开它的那个元素 —— 键盘用户不会掉回背景页面。
 */
export function Modal({
  open,
  title,
  onClose,
  children,
  footer,
  width = 460,
  height,
  bodyClassName,
}: Props) {
  const titleId = useId()
  const panelRef = useRef<HTMLDivElement>(null)
  const restoreRef = useRef<HTMLElement | null>(null)

  // 打开：记住来处并把焦点移进弹窗；关闭：焦点还给来处
  useEffect(() => {
    if (!open) return
    restoreRef.current = document.activeElement as HTMLElement | null
    const panel = panelRef.current
    const target = panel?.querySelector<HTMLElement>(FOCUSABLE) ?? panel
    target?.focus()
    return () => {
      const back = restoreRef.current
      if (back && document.contains(back)) back.focus()
    }
  }, [open])

  // Esc 关闭（Esc / 点遮罩 / 右上角 ✕ 三种收起方式）
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  // Tab 锁在弹窗内
  const onKeyDown = useCallback((e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Tab') return
    const panel = panelRef.current
    if (!panel) return
    const items = focusablesIn(panel)
    if (items.length === 0) {
      e.preventDefault()
      return
    }
    const first = items[0]
    const last = items[items.length - 1]
    const active = document.activeElement
    if (e.shiftKey) {
      if (active === first || !panel.contains(active)) {
        e.preventDefault()
        last.focus()
      }
    } else if (active === last || !panel.contains(active)) {
      e.preventDefault()
      first.focus()
    }
  }, [])

  if (!open || typeof document === 'undefined') return null

  return createPortal(
    <div className="qd-modal-scrim" onClick={onClose}>
      <div
        className="qd-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        ref={panelRef}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        style={{
          width: `min(${width}px, 100%)`,
          ...(height ? { height: `min(${height}px, 88vh)` } : null),
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="qd-modal-head">
          <h2 className="qd-modal-title" id={titleId}>
            {title}
          </h2>
          <button
            type="button"
            className="qd-icon-btn"
            onClick={onClose}
            aria-label="关闭"
          >
            ✕
          </button>
        </div>
        <div
          className={bodyClassName ? `qd-modal-body ${bodyClassName}` : 'qd-modal-body'}
        >
          {children}
        </div>
        {footer && <div className="qd-modal-foot">{footer}</div>}
      </div>
    </div>,
    document.body,
  )
}