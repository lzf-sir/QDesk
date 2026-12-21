import { useEffect, useMemo, useState } from 'react'
import {
  AccountMenu,
  ArtifactPanel,
  Composer,
  DebugOverlay,
  EmptyState,
  ErrorBoundary,
  LoadingState,
  SessionList,
  SettingsProvider,
  StepChecklist,
  Timeline,
  TaskBoard,
  ApiStudio,
  FunctionalStudio,
  WorkbenchSwitcher,
  useSettings,
} from '@qdesk/ui'
import type { AccountUser, Session, TimelineItem, WorkbenchId } from '@qdesk/ui'
import { buildSessionFromFixture } from './data/fixtureSession'
import { MODELS, SESSIONS, WORKBENCHS } from './data/mock'
import { MOCK_EVENTS, MOCK_THREADS, MOCK_TICKETS } from './data/board'
import { API_BASE, useBoard } from './api/board'

let seq = 0
const uid = (prefix: string) =>
  `${prefix}-${Date.now().toString(36)}-${(seq++).toString(36)}`

const clockNow = () =>
  new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })

// 个人中心展示的账号信息（M1 阶段为 mock）
const MOCK_USER: AccountUser = {
  name: '演示用户',
  email: 'demo@qdesk.local',
  role: '测试工程师',
  plan: 'Pro',
  workspace: 'QDesk 默认空间',
  lastLogin: '2026-12-21 · 09:12',
}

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
 * 左栏三工作台切换 + 各台独立会话历史 + 左下角固定的个人中心；
 * 中栏对话时间线；右栏计划步骤与产物预览（可折叠）；底部输入区。
 * 接口台主会话来自契约 fixture，其余为 mock 示例。
 */
export default function App() {
  return (
    <ErrorBoundary>
      <SettingsProvider>
        <QDeskShell />
      </SettingsProvider>
    </ErrorBoundary>
  )
}

function QDeskShell() {
  const { settings, set } = useSettings()
  const [loading, setLoading] = useState(true)
  const [workbenchId, setWorkbenchId] = useState<WorkbenchId>('functional')
  const [sessions, setSessions] = useState<Session[]>(ALL_SESSIONS)
  const [activeByWb, setActiveByWb] = useState<Record<WorkbenchId, string>>(initialActive)
  const [drafts, setDrafts] = useState<Record<WorkbenchId, string>>({
    functional: '',
    api: '',
    'ui-auto': '',
  })
  const [model, setModel] = useState(MODELS[0]?.id ?? '')
  const [rightOpen, setRightOpen] = useState(true)
  // v2：看板 / 会话 两个视图。用户面对的是「调度官」，会话降级为实现细节。
  const [view, setView] = useState<'board' | 'session' | 'api-studio' | 'functional-studio'>('functional-studio')
  const board = useBoard(
    {
      threads: MOCK_THREADS,
      tickets: MOCK_TICKETS,
      events: MOCK_EVENTS,
      live: false,
    },
    // 隐藏功能「实时事件流」：关着就不碰后端，只吃 mock
    settings.liveFeed,
  )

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

  const focus = settings.focusMode
  const shellClass = focus
    ? 'qd-shell focus'
    : rightOpen
      ? 'qd-shell right-open'
      : 'qd-shell right-closed'

  // API Studio 只占主内容区：左侧工作台菜单、会话历史和平台外壳始终保留。
  const studioMode =
    (workbenchId === 'api' && view === 'api-studio') ||
    (workbenchId === 'functional' && view === 'functional-studio')
  const shellClassWithStudio = studioMode ? 'qd-shell right-closed' : shellClass

  const sessionPill = (
    <span className="qd-session-pill">
      {active ? active.title : '未选择会话'}
    </span>
  )

  const viewToggle = (
    <div className="qd-view-toggle" role="tablist" aria-label="视图切换">
      <button
        type="button"
        role="tab"
        aria-selected={view === 'board'}
        className={view === 'board' ? 'qd-view-btn is-active' : 'qd-view-btn'}
        onClick={() => setView('board')}
      >
        任务看板
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={view === 'session'}
        className={view === 'session' ? 'qd-view-btn is-active' : 'qd-view-btn'}
        onClick={() => setView('session')}
      >
        会话
      </button>
      {workbenchId === 'functional' && (
        <button
          type="button"
          role="tab"
          aria-selected={view === 'functional-studio'}
          className={view === 'functional-studio' ? 'qd-view-btn is-active' : 'qd-view-btn'}
          onClick={() => setView('functional-studio')}
        >
          功能工作台
        </button>
      )}
      {workbenchId === 'api' && (
        <button
          type="button"
          role="tab"
          aria-selected={view === 'api-studio'}
          className={view === 'api-studio' ? 'qd-view-btn is-active' : 'qd-view-btn'}
          onClick={() => setView('api-studio')}
        >
          接口调试
        </button>
      )}
    </div>
  )

  return (
    <div className={shellClassWithStudio}>
      <aside className="qd-left">
        <header className="qd-brand">
          <span className="qd-brand-mark">QDesk</span>
          <span className="qd-brand-sub">测试 Agent 工作台</span>
        </header>

        <WorkbenchSwitcher
          workbenches={WORKBENCHS}
          activeId={workbenchId}
          onSelect={(id) => {
            setWorkbenchId(id)
            if (id === 'api') setView('api-studio')
            else if (id === 'functional') setView('functional-studio')
            else if (view === 'api-studio' || view === 'functional-studio') setView('board')
          }}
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

        {/* 左下角固定：个人中心（点击展开设置与隐藏功能） */}
        <AccountMenu user={MOCK_USER} />
      </aside>

      <main className="qd-main">
        {!studioMode && (
          <header className="qd-main-head">
            <h1 className="qd-main-title">
              {view === 'board' ? '任务看板' : (workbench?.name ?? 'QDesk')}
            </h1>
            {sessionPill}
            <span className="qd-head-spacer" />
            {viewToggle}
            <button
              type="button"
              className="qd-icon-btn"
              aria-expanded={rightOpen && !focus}
              aria-controls="qd-right-panel"
              onClick={() => {
                if (focus) set('focusMode', false)
                else setRightOpen((v) => !v)
              }}
            >
              {focus ? '退出专注' : rightOpen ? '收起右栏' : '展开右栏'}
            </button>
          </header>
        )}

        <div className={studioMode ? 'qd-main-body qd-main-body-studio' : 'qd-main-body'}>
          {studioMode ? (
            <div className="qd-studio-embedded">
              {workbenchId === 'functional' ? (
                <FunctionalStudio
                  embedded
                  onExit={() => setView('board')}
                  headerContext={sessionPill}
                  headerControls={viewToggle}
                />
              ) : (
                <ApiStudio
                  embedded
                  onExit={() => setView('board')}
                  headerContext={sessionPill}
                  headerControls={viewToggle}
                />
              )}
            </div>
          ) : view === 'board' ? (
            <TaskBoard
              threads={board.threads}
              tickets={board.tickets}
              events={board.events}
            />
          ) : loading ? (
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

        {!studioMode && (
          <Composer
            value={draft}
            onChange={setDraft}
            onSend={send}
            model={model}
            onModelChange={setModel}
            disabled={!active}
          />
        )}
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
        {view === 'board' ? (
          <div className="qd-board-legend">
            <h3 className="qd-right-title">看板说明</h3>
            <p>
              <strong>待办</strong>：需要人拍板的 Ticket。系统只在必须有人行动时才发声。
            </p>
            <p>
              <strong>任务线索</strong>：一条 Thread（如 feature:login）。同一线索可同时挂着
              功能测试、接口测试、UI 自动化三族 Worker，由 Router 汇总成一份报告。
            </p>
            <p>
              <strong>订阅数</strong>：订阅该 Thread 的 Worker 数。已订阅的事件直接投递给
              Worker，不再经过 Router 推理（省下最贵的那部分算力）。
            </p>
            <p>
              <strong>事件流</strong>：Trigger → 两级过滤 → 开票 → 分派 → 收束 → 通知。
            </p>
          </div>
        ) : (
          <>
            <StepChecklist steps={active?.plan ?? []} />
            <ArtifactPanel artifacts={active?.artifacts ?? []} />
          </>
        )}
      </aside>

      {/* 隐藏功能：调试浮层 */}
      <DebugOverlay
        open={settings.debugOverlay}
        onClose={() => set('debugOverlay', false)}
        live={board.live}
        endpoint={API_BASE}
        rows={[
          { label: '工作台', value: workbench?.name ?? '-' },
          { label: '当前会话', value: active?.title ?? '未选择' },
          { label: '线索 / 任务', value: `${board.threads.length} / ${board.tickets.length}` },
          { label: '事件', value: String(board.events.length) },
          { label: '主题', value: settings.theme === 'dark' ? '深色' : '浅色' },
          { label: '密度', value: settings.density === 'compact' ? '紧凑' : '宽松' },
        ]}
      />
    </div>
  )
}
