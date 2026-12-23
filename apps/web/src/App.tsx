import { useEffect, useMemo, useRef, useState } from 'react'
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
  UiStudio,
  WorkbenchSwitcher,
  useSettings,
} from '@qdesk/ui'
import type { AccountUser, Artifact, Session, TimelineItem, WorkbenchId } from '@qdesk/ui'
import { buildSessionFromFixture } from './data/fixtureSession'
import { foldEvents, normalizeApprovalStatus } from './data/eventsToTimeline'
import { MODELS, SESSIONS, WORKBENCHS } from './data/mock'
import { MOCK_EVENTS, MOCK_THREADS, MOCK_TICKETS } from './data/board'
import { API_BASE, decideBoardApproval, dispatchCommand, retryTicket, useBoard } from './api/board'
import {
  createSession,
  decideApproval,
  listApprovals,
  listSessions,
  sendMessage,
  toApprovalItem,
  toUiSession,
  withoutUserMessages,
} from './api/sessions'

let seq = 0
const uid = (prefix: string) =>
  `${prefix}-${Date.now().toString(36)}-${(seq++).toString(36)}`

const clockNow = () =>
  new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })

/** 发送返回后把新产物并进已有列表（按 id 去重，避免重复卡片） */
const mergeArtifacts = (base: Artifact[], extra: Artifact[]): Artifact[] => {
  const seen = new Set(base.map((a) => a.id))
  return [...base, ...extra.filter((a) => !seen.has(a.id))]
}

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
  /** 发送进行中：禁止并发发送（同会话两条 agent 跑会把时间线搅乱） */
  const [sending, setSending] = useState(false)
  /** 真实后端会话 id 登记：mock 会话发消息前要先升格成真实会话 */
  const realIds = useRef<Set<string>>(new Set())
  // v2：看板 / 会话 两个视图。用户面对的是「调度官」，会话降级为实现细节。
  const [view, setView] = useState<'board' | 'session' | 'api-studio' | 'functional-studio' | 'ui-studio'>('functional-studio')
  const board = useBoard(
    {
      threads: MOCK_THREADS,
      tickets: MOCK_TICKETS,
      events: MOCK_EVENTS,
      approvals: [],
      live: false,
    },
    // 「实时事件流」开着就连后端（缺省开：看板默认吃真数据；
    // 后端没起时 useBoard 自动回落 mock，不会白屏）。关掉则只看本地示例。
    settings.liveFeed,
  )

  /**
   * 启动时按三个工作台拉真实会话：哪个台拉成功就整组替换该台的 mock，
   * 拉失败的台保留 mock——后端不可用时整个会话面仍像现在一样可用。
   */
  useEffect(() => {
    let disposed = false
    const workbenches: WorkbenchId[] = ['functional', 'api', 'ui-auto']

    const load = (async () => {
      const results = await Promise.allSettled(workbenches.map((wb) => listSessions(wb)))
      if (disposed) return
      const real = new Map<WorkbenchId, Session[]>()
      results.forEach((r, i) => {
        if (r.status === 'fulfilled') real.set(workbenches[i], r.value)
      })
      if (real.size === 0) return // 一个都没拉到：保持 mock，不打扰用户
      for (const list of real.values()) {
        for (const s of list) realIds.current.add(s.id)
      }
      const replaced = new Set(real.keys())
      setSessions((prev) => [
        ...Array.from(real.values()).flat(),
        ...prev.filter((s) => !replaced.has(s.workbenchId)),
      ])
      setActiveByWb((prev) => {
        const next = { ...prev }
        for (const [wb, list] of real) {
          // 真实列表首位设为当前会话；该台为空则取消选中，露出空态引导
          next[wb] = list[0]?.id ?? ''
        }
        return next
      })
    })()

    // 保留短加载态：让 LoadingState 真实可见（沿用 M1 的 400ms 下限）
    Promise.all([load, new Promise((r) => setTimeout(r, 400))]).then(() => {
      if (!disposed) setLoading(false)
    })
    return () => {
      disposed = true
    }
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

  const patchSession = (id: string, fn: (s: Session) => Session) =>
    setSessions((prev) => prev.map((s) => (s.id === id ? fn(s) : s)))

  /** mock 会话升格成真实会话后，把本地 id 换成后端 id（时间线原样保留） */
  const replaceSessionId = (oldId: string, newId: string) => {
    setSessions((prev) => prev.map((s) => (s.id === oldId ? { ...s, id: newId } : s)))
    setActiveByWb((prev) => {
      const next = { ...prev }
      for (const [wb, id] of Object.entries(prev)) {
        if (id === oldId) next[wb as WorkbenchId] = newId
      }
      return next
    })
  }

  /**
   * 发消息期间轮询审批：POST /messages 是同步等 agent 跑完的，
   * 阻塞式审批只有靠轮询 /approvals 才能在等待期被看见。
   * 轮询失败静默（下一轮再试），不打断发送主流程；批完消息仍照常返回。
   */
  const startApprovalPolling = (sessionId: string) => {
    const seen = new Map<string, 'pending' | 'approved' | 'rejected'>()
    const timer = setInterval(() => {
      void listApprovals(sessionId)
        .then((approvals) => {
          for (const a of approvals) {
            const status = normalizeApprovalStatus(a.status)
            const known = seen.get(a.id)
            if (known === undefined) {
              // 只插入还没决策过的：历史审批与别处的登记不往时间线里刷
              if (status !== 'pending') continue
              seen.set(a.id, status)
              patchSession(sessionId, (s) =>
                s.timeline.some((it) => it.id === `apr-${a.id}`)
                  ? s
                  : { ...s, timeline: [...s.timeline, toApprovalItem(a, clockNow())] },
              )
            } else if (known !== status) {
              // 已插入的卡：状态漂移（超时 / 被别处决策）要跟上
              seen.set(a.id, status)
              patchSession(sessionId, (s) => ({
                ...s,
                timeline: s.timeline.map((it) =>
                  it.kind === 'approval' && it.approvalId === a.id ? { ...it, status } : it,
                ),
              }))
            }
          }
        })
        .catch(() => {
          /* 后端抖动：下一轮再试 */
        })
    }, 1000)
    return () => clearInterval(timer)
  }

  const send = async () => {
    const text = draft.trim()
    if (!text || !active || sending) return
    const sourceId = active.id
    const sourceTitle = active.title
    const wb = active.workbenchId
    setSending(true)
    // 乐观插入：等待期间用户要能看到自己发了什么
    const userCard: TimelineItem = { kind: 'user', id: uid('u'), text, at: clockNow() }
    patchSession(sourceId, (s) => ({
      ...s,
      timeline: [...s.timeline, userCard],
      updatedAt: '刚刚',
      preview: text.slice(0, 20),
      status: 'running' as const,
    }))
    setDraft('')

    let sessionId = sourceId
    try {
      if (!realIds.current.has(sessionId)) {
        // mock 会话没有真实 id：先升格成真实会话（保留已看到的时间线）再发
        const created = await createSession(wb, sourceTitle)
        realIds.current.add(created.id)
        replaceSessionId(sessionId, created.id)
        sessionId = created.id
      }
      const stopPoll = startApprovalPolling(sessionId)
      try {
        const { events } = await sendMessage(sessionId, text)
        // 乐观卡已展示原文，事件里的 user 回显要去掉；前缀保证新卡片 id 不撞旧的
        const fold = foldEvents(withoutUserMessages(events), { idPrefix: `${uid('b')}-` })
        patchSession(sessionId, (s) => ({
          ...s,
          timeline: [...s.timeline, ...fold.items],
          plan: fold.plan.length > 0 ? fold.plan : s.plan,
          artifacts: mergeArtifacts(s.artifacts, fold.artifacts),
          updatedAt: '刚刚',
          status: fold.hasError ? ('attention' as const) : ('done' as const),
          preview: fold.lastReportTitle ?? s.preview,
        }))
      } finally {
        stopPoll()
      }
    } catch (err) {
      // 失败不吞：保留原文卡片，追加一条错误说明，会话转「需关注」
      const msg = err instanceof Error ? err.message : String(err)
      patchSession(sessionId, (s) => ({
        ...s,
        timeline: [
          ...s.timeline,
          {
            kind: 'reflection' as const,
            id: uid('e'),
            at: clockNow(),
            text: `消息发送失败：${msg}（上方原文已保留，可重试）`,
            points: [],
          },
        ],
        status: 'attention' as const,
      }))
    } finally {
      setSending(false)
    }
  }

  const newSession = async () => {
    // 优先建真实会话；后端不可用时退回本地会话（发送时还会再尝试升格）
    try {
      const created = await createSession(workbenchId, '新会话')
      realIds.current.add(created.id)
      const ui = toUiSession(created)
      setSessions((prev) => [ui, ...prev])
      setActiveByWb((prev) => ({ ...prev, [workbenchId]: ui.id }))
    } catch {
      const local: Session = {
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
      setSessions((prev) => [local, ...prev])
      setActiveByWb((prev) => ({ ...prev, [workbenchId]: local.id }))
    }
  }

  /**
   * 审批决策：卡上有 approvalId（来自 /approvals 轮询）就提交后端；
   * mock 卡与事件流里的审批卡没有登记簿条目，只更新本地展示。
   * 提交失败要回滚——后端没认的「已批准」不能留在卡片上。
   */
  const decide = (itemId: string, decision: 'approved' | 'rejected') => {
    if (!active) return
    const sessionId = active.id
    const card = active.timeline.find((it) => it.id === itemId)
    const approvalId = card?.kind === 'approval' ? card.approvalId : undefined

    const applyStatus = (status: 'pending' | 'approved' | 'rejected') =>
      patchSession(sessionId, (s) => ({
        ...s,
        timeline: s.timeline.map((it) =>
          it.kind === 'approval' && it.id === itemId ? { ...it, status } : it,
        ),
      }))

    if (!approvalId) {
      applyStatus(decision)
      return
    }
    applyStatus(decision)
    void decideApproval(sessionId, approvalId, decision).catch((err) => {
      const msg = err instanceof Error ? err.message : String(err)
      patchSession(sessionId, (s) => ({
        ...s,
        timeline: [
          ...s.timeline.map((it) =>
            it.kind === 'approval' && it.id === itemId
              ? { ...it, status: 'pending' as const }
              : it,
          ),
          {
            kind: 'reflection' as const,
            id: uid('e'),
            at: clockNow(),
            text: `审批提交失败：${msg}`,
            points: [],
          },
        ],
        status: 'attention' as const,
      }))
    })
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
    (workbenchId === 'functional' && view === 'functional-studio') ||
    (workbenchId === 'ui-auto' && view === 'ui-studio')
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
      {workbenchId === 'ui-auto' && (
        <button
          type="button"
          role="tab"
          aria-selected={view === 'ui-studio'}
          className={view === 'ui-studio' ? 'qd-view-btn is-active' : 'qd-view-btn'}
          onClick={() => setView('ui-studio')}
        >
          UI 自动化台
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
            else if (id === 'ui-auto') setView('ui-studio')
            else if (view === 'api-studio' || view === 'functional-studio' || view === 'ui-studio') setView('board')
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
              {workbenchId === 'ui-auto' ? (
                <UiStudio
                  embedded
                  onExit={() => setView('board')}
                  headerContext={sessionPill}
                  headerControls={viewToggle}
                  apiBase={API_BASE}
                />
              ) : workbenchId === 'functional' ? (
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
              approvals={board.approvals}
              live={board.live}
              onDispatch={async (text) => {
                const outcome = await dispatchCommand(text)
                await board.refresh()
                if (outcome.verdict === 'dropped') {
                  throw new Error(`事件被过滤：${outcome.reason}`)
                }
              }}
              onDecideApproval={async (id, decision) => {
                await decideBoardApproval(id, decision)
                await board.refresh()
              }}
              onRetry={async (id) => {
                await retryTicket(id)
                await board.refresh()
              }}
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
            disabled={!active || sending}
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
