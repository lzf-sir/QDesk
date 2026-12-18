import { useEffect, useMemo, useState } from 'react'
import {
  ArtifactPanel,
  Composer,
  EmptyState,
  ErrorBoundary,
  LoadingState,
  SessionList,
  StepChecklist,
  Timeline,
  WorkbenchSwitcher,
} from '@qdesk/ui'
import type { Session, TimelineItem, WorkbenchId } from '@qdesk/ui'
import { buildSessionFromFixture } from './data/fixtureSession'
import { MODELS, SESSIONS, WORKBENCHS } from './data/mock'

let seq = 0
const uid = (prefix: string) =>
  `${prefix}-${Date.now().toString(36)}-${(seq++).toString(36)}`

const clockNow = () =>
  new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })

// 契约 fixture（docs/contracts/fixtures/m1-demo-events.json）渲染的主会话，置于接口台首位
const fixtureSession = buildSessionFromFixture()
const ALL_SESSIONS: Session[] = [fixtureSession, ...SESSIONS]

const initialActive = (): Record<WorkbenchId, string> => {
  const pick = (id: WorkbenchId) => {
    const found = ALL_SESSIONS.find((s) => s.workbenchId === id)
    if (!found) throw new Error(`mock 缺少工作台 ${id} 的会话`)
    return found.id
  }
  return { functional: pick('functional'), api: pick('api'), 'ui-auto': pick('ui-auto') }
}

/**
 * QDesk Web 开发壳（M1）：
 * 左栏三工作台切换 + 各台独立会话历史；中栏对话时间线；
 * 右栏计划步骤与产物预览（可折叠）；底部输入区。
 * 接口台主会话来自契约 fixture，其余为 mock 示例。
 */
export default function App() {
  const [loading, setLoading] = useState(true)
  const [workbenchId, setWorkbenchId] = useState<WorkbenchId>('api')
  const [sessions, setSessions] = useState<Session[]>(ALL_SESSIONS)
  const [activeByWb, setActiveByWb] = useState<Record<WorkbenchId, string>>(initialActive)
  const [drafts, setDrafts] = useState<Record<WorkbenchId, string>>({
    functional: '',
    api: '',
    'ui-auto': '',
  })
  const [model, setModel] = useState(MODELS[0]?.id ?? '')
  const [rightOpen, setRightOpen] = useState(true)

  // 首次挂载模拟一次短加载，让加载态真实可见（M1 mock 数据）
  useEffect(() => {
    const timer = setTimeout(() => setLoading(false), 400)
    return () => clearTimeout(timer)
  }, [])

  const workbench = WORKBENCHS.find((w) => w.id === workbenchId)
  const visible = useMemo(
    () => sessions.filter((s) => s.workbenchId === workbenchId),
    [sessions, workbenchId],
  )
  const activeId = activeByWb[workbenchId]
  const active = visible.find((s) => s.id === activeId)
  const draft = drafts[workbenchId] ?? ''

  const selectSession = (id: string) =>
    setActiveByWb((prev) => ({ ...prev, [workbenchId]: id }))

  const setDraft = (value: string) =>
    setDrafts((prev) => ({ ...prev, [workbenchId]: value }))

  const send = () => {
    const text = draft.trim()
    if (!text || !active) return
    const item: TimelineItem = { kind: 'user', id: uid('u'), text, at: clockNow() }
    setSessions((prev) =>
      prev.map((s) =>
        s.id === active.id
          ? {
              ...s,
              timeline: [...s.timeline, item],
              updatedAt: '刚刚',
              preview: text.slice(0, 20),
              status: 'running' as const,
            }
          : s,
      ),
    )
    setDraft('')
  }

  const newSession = () => {
    const created: Session = {
      id: uid('s'),
      workbenchId,
      title: '新会话',
      updatedAt: '刚刚',
      status: 'draft',
      preview: '尚无消息',
      timeline: [],
      plan: [],
      artifacts: [],
    }
    setSessions((prev) => [created, ...prev])
    setActiveByWb((prev) => ({ ...prev, [workbenchId]: created.id }))
  }

  const decide = (itemId: string, decision: 'approved' | 'rejected') => {
    if (!active) return
    setSessions((prev) =>
      prev.map((s) =>
        s.id === active.id
          ? {
              ...s,
              timeline: s.timeline.map((it) =>
                it.kind === 'approval' && it.id === itemId
                  ? { ...it, status: decision }
                  : it,
              ),
            }
          : s,
      ),
    )
  }

  return (
    <ErrorBoundary>
      <div
        className={
          rightOpen ? 'qd-shell right-open' : 'qd-shell right-closed'
        }
      >
        <aside className="qd-left">
          <header className="qd-brand">
            <span className="qd-brand-mark">QDesk</span>
            <span className="qd-brand-sub">测试 Agent 工作台</span>
          </header>

          <WorkbenchSwitcher
            workbenches={WORKBENCHS}
            activeId={workbenchId}
            onSelect={setWorkbenchId}
          />

          <div className="qd-side-head">
            会话历史
            <button type="button" className="qd-icon-btn" onClick={newSession}>
              ＋ 新会话
            </button>
          </div>

          <SessionList
            sessions={visible}
            activeId={activeId}
            onSelect={selectSession}
          />

          <footer className="qd-side-foot">M1 示例数据 · 未接入后端</footer>
        </aside>

        <main className="qd-main">
          <header className="qd-main-head">
            <h1 className="qd-main-title">{workbench?.name ?? 'QDesk'}</h1>
            <span className="qd-session-pill">
              {active ? active.title : '未选择会话'}
            </span>
            <span className="qd-head-spacer" />
            <button
              type="button"
              className="qd-icon-btn"
              aria-expanded={rightOpen}
              aria-controls="qd-right-panel"
              onClick={() => setRightOpen((v) => !v)}
            >
              {rightOpen ? '收起右栏' : '展开右栏'}
            </button>
          </header>

          <div className="qd-main-body">
            {loading ? (
              <LoadingState />
            ) : active ? (
              <Timeline session={active} onApproval={decide} />
            ) : (
              <EmptyState
                title="未选择会话"
                hint="从左侧选择一个会话，或点击「新会话」开始。"
              />
            )}
          </div>

          <Composer
            value={draft}
            onChange={setDraft}
            onSend={send}
            model={model}
            onModelChange={setModel}
            disabled={!active}
          />
        </main>

        <aside className="qd-right" id="qd-right-panel" aria-label="计划与产物">
          <div className="qd-right-head">
            <h2 className="qd-right-title">计划 / 产物</h2>
            <button
              type="button"
              className="qd-icon-btn"
              onClick={() => setRightOpen(false)}
              aria-label="收起右侧面板"
            >
              ✕
            </button>
          </div>
          <StepChecklist steps={active?.plan ?? []} />
          <ArtifactPanel artifacts={active?.artifacts ?? []} />
        </aside>
      </div>
    </ErrorBoundary>
  )
}
