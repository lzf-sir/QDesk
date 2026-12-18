import type { Workbench, WorkbenchId } from '../types'

interface Props {
  workbenches: Workbench[]
  activeId: WorkbenchId
  onSelect: (id: WorkbenchId) => void
}

/**
 * 左栏顶部：三工作台切换（功能测试 / 接口测试 / UI 自动化）。
 * 每个工作台是独立 Agent，切换后会话历史随之切换。
 */
export function WorkbenchSwitcher({ workbenches, activeId, onSelect }: Props) {
  return (
    <nav className="qd-switcher" aria-label="工作台切换">
      {workbenches.map((wb) => {
        const active = wb.id === activeId
        return (
          <button
            key={wb.id}
            type="button"
            className={active ? 'qd-wb is-active' : 'qd-wb'}
            aria-pressed={active}
            onClick={() => onSelect(wb.id)}
          >
            <span className="qd-wb-badge" aria-hidden="true">
              {wb.badge}
            </span>
            <span className="qd-wb-body">
              <span className="qd-wb-name">{wb.name}</span>
              <span className="qd-wb-desc">{wb.description}</span>
            </span>
          </button>
        )
      })}
    </nav>
  )
}
