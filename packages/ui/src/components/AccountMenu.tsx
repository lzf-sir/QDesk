import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import type { AccountUser } from '../types'
import { SettingsDialog } from './SettingsDialog'

const DEFAULT_USER: AccountUser = {
  name: '演示用户',
  email: 'demo@qdesk.local',
  role: '测试工程师',
  plan: 'Pro',
  workspace: 'QDesk 默认空间',
  lastLogin: '2026-12-21 · 09:12',
}

interface Props {
  user?: AccountUser
  /** 退出登录回调（由「个人资料」页触发） */
  onSignOut?: () => void
}

/** 下拉里的图标，16px 描边风 */
const IconSettings = () => (
  <svg className="qd-am-icon" viewBox="0 0 16 16" aria-hidden="true">
    <path d="M2.6 5h10.8M2.6 11h10.8" />
    <path d="M6 3.1v3.8M10.4 9.1v3.8" />
  </svg>
)

/**
 * 个人中心（左下角固定位）。
 *
 * 下拉只做两件事：展示个人信息、给出「设置」这一个入口。
 * 设置弹窗内左右分栏 —— 左菜单分类、右内容区，个人资料与各类设置合并在一处。
 *
 * 键盘：⌘K 唤起，↑↓ 在菜单项间移动，Esc 收起并把焦点还给按钮。
 */
export function AccountMenu({ user = DEFAULT_USER, onSignOut }: Props) {
  const [open, setOpen] = useState(false)
  const [panel, setPanel] = useState<'settings' | null>(null)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const btnRef = useRef<HTMLButtonElement | null>(null)

  const initials = user.name.trim().slice(0, 2) || 'QD'

  // 点别处收起；Esc 收起并把焦点还给按钮
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      setOpen(false)
      btnRef.current?.focus()
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  // 展开后焦点进入菜单第一项（menu 的常规行为）
  useEffect(() => {
    if (!open) return
    const first = rootRef.current?.querySelector<HTMLElement>('[role="menuitem"]')
    first?.focus()
  }, [open])

  // ⌘K / Ctrl+K 唤起个人中心
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setOpen((v) => !v)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  /** 菜单内 ↑↓ / Home / End 移动焦点 */
  const onMenuKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(
      e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    )
    if (items.length === 0) return
    const idx = items.indexOf(document.activeElement as HTMLElement)
    let next = -1
    if (e.key === 'ArrowDown') next = idx < 0 ? 0 : (idx + 1) % items.length
    else if (e.key === 'ArrowUp')
      next = idx < 0 ? items.length - 1 : (idx - 1 + items.length) % items.length
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = items.length - 1
    else return
    e.preventDefault()
    items[next]?.focus()
  }

  const openPanel = () => {
    setOpen(false)
    setPanel('settings')
  }

  const closePanel = () => {
    setPanel(null)
    btnRef.current?.focus()
  }

  return (
    <div className="qd-account" ref={rootRef}>
      <button
        type="button"
        className="qd-account-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        ref={btnRef}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="qd-account-avatar" aria-hidden="true">
          {initials}
        </span>
        <span className="qd-account-id">
          <span className="qd-account-name">{user.name}</span>
          <span className="qd-account-sub">{user.role}</span>
        </span>
        <span
          className="qd-account-caret"
          data-open={open ? 'true' : 'false'}
          aria-hidden="true"
        >
          ▾
        </span>
      </button>

      {open && (
        <div className="qd-account-menu" aria-label="个人中心">
          {/* 个人信息 */}
          <div className="qd-account-head">
            <span className="qd-account-avatar qd-account-avatar-lg" aria-hidden="true">
              {initials}
            </span>
            <span className="qd-account-head-text">
              <span className="qd-account-name">{user.name}</span>
              <span className="qd-account-mail">{user.email}</span>
            </span>
            <span className="qd-account-badge">{user.plan}</span>
          </div>

          <div
            className="qd-account-items"
            role="menu"
            aria-label="个人中心菜单"
            onKeyDown={onMenuKeyDown}
          >
            <button
              type="button"
              role="menuitem"
              className="qd-am-row"
              onClick={openPanel}
            >
              <IconSettings />
              <span className="qd-am-row-label">设置</span>
              <span className="qd-am-row-arrow" aria-hidden="true">
                ›
              </span>
            </button>
          </div>

          <p className="qd-account-foot">QDesk v0.1.0 · M1 示例数据</p>
        </div>
      )}

      <SettingsDialog
        open={panel === 'settings'}
        onClose={closePanel}
        user={user}
        onSignOut={onSignOut}
      />
    </div>
  )
}