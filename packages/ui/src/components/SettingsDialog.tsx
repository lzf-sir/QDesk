import { useState } from 'react'
import { useSettings } from '../settings'
import type { AccountUser } from '../types'
import { Modal } from './Modal'

interface Props {
  open: boolean
  onClose: () => void
  user: AccountUser
  /** 退出登录回调 */
  onSignOut?: () => void
}

type TabId = 'profile' | 'display' | 'hidden' | 'keys'

const TABS: { id: TabId; label: string }[] = [
  { id: 'profile', label: '个人资料' },
  { id: 'display', label: '显示与布局' },
  { id: 'hidden', label: '隐藏功能' },
  { id: 'keys', label: '快捷键' },
]

const SHORTCUTS: { keys: string[]; desc: string }[] = [
  { keys: ['⌘', 'K'], desc: '唤起 / 收起个人中心' },
  { keys: ['⌘', '`'], desc: '切换专注模式' },
  { keys: ['⌘', '⇧', 'L'], desc: '切换深色 / 浅色主题' },
  { keys: ['⌘', '⇧', 'D'], desc: '切换调试浮层' },
  { keys: ['Esc'], desc: '关闭弹窗 / 下拉菜单' },
]

/** 设置行：整行可点，左标题 + 说明，右开关 */
function ToggleRow({
  label,
  desc,
  checked,
  onChange,
}: {
  label: string
  desc: string
  checked: boolean
  onChange: () => void
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      className="qd-settings-row"
      onClick={onChange}
    >
      <span className="qd-settings-row-text">
        <span className="qd-settings-row-label">{label}</span>
        <span className="qd-settings-row-desc">{desc}</span>
      </span>
      <span
        className="qd-am-switch"
        data-on={checked ? 'true' : 'false'}
        aria-hidden="true"
      >
        <span className="qd-am-switch-knob" />
      </span>
    </button>
  )
}

/** 信息行 */
function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="qd-profile-row">
      <span className="qd-profile-label">{label}</span>
      <span className="qd-profile-value">{value}</span>
    </div>
  )
}

/**
 * 设置弹窗 —— 个人中心唯一的入口。
 *
 * 左右分栏：左边是分类菜单，右边是当前分类的内容。
 * 个人资料与各类设置合并在这里，后续加功能只需在 TABS 与右栏各加一处。
 */
export function SettingsDialog({ open, onClose, user, onSignOut }: Props) {
  const { settings, set, toggle, reset } = useSettings()
  const [tab, setTab] = useState<TabId>('profile')
  const [confirmSignOut, setConfirmSignOut] = useState(false)

  const initials = user.name.trim().slice(0, 2) || 'QD'

  return (
    <Modal
      open={open}
      title="设置"
      onClose={onClose}
      width={760}
      height={560}
      bodyClassName="qd-modal-body-split"
      footer={
        <button type="button" className="qd-btn qd-btn-ok" onClick={onClose}>
          完成
        </button>
      }
    >
      <div className="qd-settings-layout">
        <nav className="qd-settings-nav" aria-label="设置分类">
          <div className="qd-settings-nav-list">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                className={
                  tab === t.id
                    ? 'qd-settings-nav-item is-active'
                    : 'qd-settings-nav-item'
                }
                aria-current={tab === t.id ? 'true' : undefined}
                onClick={() => setTab(t.id)}
              >
                {t.label}
              </button>
            ))}
          </div>
          <button type="button" className="qd-settings-reset" onClick={reset}>
            恢复默认
          </button>
        </nav>

        <div className="qd-settings-panel">
          {tab === 'profile' && (
            <div className="qd-profile">
              <div className="qd-profile-head">
                <span
                  className="qd-account-avatar qd-account-avatar-lg"
                  aria-hidden="true"
                >
                  {initials}
                </span>
                <span className="qd-profile-head-text">
                  <span className="qd-profile-name">{user.name}</span>
                  <span className="qd-profile-mail">{user.email}</span>
                </span>
                <span className="qd-account-badge">{user.plan}</span>
              </div>
              <div className="qd-profile-rows">
                <InfoRow label="姓名" value={user.name} />
                <InfoRow label="邮箱" value={user.email} />
                <InfoRow label="角色" value={user.role} />
                <InfoRow label="套餐" value={user.plan} />
                <InfoRow label="工作空间" value={user.workspace} />
                <InfoRow label="最近登录" value={user.lastLogin} />
              </div>
              <div className="qd-profile-actions">
                {confirmSignOut ? (
                  <span className="qd-profile-actions-confirm">
                    <span>退出当前账号？</span>
                    <button
                      type="button"
                      className="qd-btn qd-btn-danger"
                      onClick={() => {
                        setConfirmSignOut(false)
                        onSignOut?.()
                        onClose()
                      }}
                    >
                      退出
                    </button>
                    <button
                      type="button"
                      className="qd-btn"
                      onClick={() => setConfirmSignOut(false)}
                    >
                      取消
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    className="qd-btn qd-btn-danger"
                    onClick={() => setConfirmSignOut(true)}
                  >
                    退出登录
                  </button>
                )}
                <span className="qd-profile-actions-note">未接入鉴权，仅演示</span>
              </div>
            </div>
          )}

          {tab === 'display' && (
            <section className="qd-settings-section">
              <h3 className="qd-settings-title">显示与布局</h3>
              <ToggleRow
                label="浅色主题"
                desc="深色 ↔ 浅色配色"
                checked={settings.theme === 'light'}
                onChange={() =>
                  set('theme', settings.theme === 'light' ? 'dark' : 'light')
                }
              />
              <ToggleRow
                label="紧凑布局"
                desc="压缩留白，一屏多看几条"
                checked={settings.density === 'compact'}
                onChange={() =>
                  set(
                    'density',
                    settings.density === 'compact' ? 'comfortable' : 'compact',
                  )
                }
              />
              <ToggleRow
                label="专注模式"
                desc="收掉右栏与会话历史，只留主链路"
                checked={settings.focusMode}
                onChange={() => toggle('focusMode')}
              />
              <ToggleRow
                label="实时事件流"
                desc="看板连后端（SSE 实时收事件）；关掉只看本地示例"
                checked={settings.liveFeed}
                onChange={() => toggle('liveFeed')}
              />
            </section>
          )}

          {tab === 'hidden' && (
            <section className="qd-settings-section">
              <h3 className="qd-settings-title">隐藏功能</h3>
              <ToggleRow
                label="原始事件载荷"
                desc="事件流里展开原始 payload"
                checked={settings.rawPayloads}
                onChange={() => toggle('rawPayloads')}
              />
              <ToggleRow
                label="调试浮层"
                desc="右下角显示运行时信息"
                checked={settings.debugOverlay}
                onChange={() => toggle('debugOverlay')}
              />
            </section>
          )}

          {tab === 'keys' && (
            <section className="qd-settings-section">
              <h3 className="qd-settings-title">快捷键</h3>
              <ul className="qd-shortcuts">
                {SHORTCUTS.map((s) => (
                  <li key={s.desc} className="qd-shortcut">
                    <span className="qd-shortcut-desc">{s.desc}</span>
                    <span className="qd-shortcut-keys">
                      {s.keys.map((k) => (
                        <kbd key={k} className="qd-kbd">
                          {k}
                        </kbd>
                      ))}
                    </span>
                  </li>
                ))}
              </ul>
              <p className="qd-settings-note">Windows / Linux 下用 Ctrl 代替 ⌘。</p>
            </section>
          )}
        </div>
      </div>
    </Modal>
  )
}