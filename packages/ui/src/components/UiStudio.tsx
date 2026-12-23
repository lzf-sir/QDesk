import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'

// ---------------------------------------------------------------------------
// 数据形状（与服务端 /runner/* 对齐）
// ---------------------------------------------------------------------------

interface RunnerDevice {
  id: string
  capabilities: string[]
  capacity: number
  labels: Record<string, string>
  lastSeenAt: string
  online: boolean
}

interface RunnerTaskResult {
  status: string
  summary: string
  outcome?: string
  artifacts?: { kind: string; name: string; uri?: string; summary?: string }[]
}

interface RunnerTask {
  id: string
  kind: string
  state: 'queued' | 'leased' | 'done' | 'error' | 'suspended'
  createdAt: string
  runnerId?: string
  spec?: { cases?: { id: string; title: string; steps?: { kind: string }[]; tags?: string[] }[]; baseUrl?: string }
  result?: RunnerTaskResult
}

/** 实时帧（与 services/api 的 LiveFrameEvent 对齐） */
interface LiveFrame {
  taskId: string
  caseId: string
  seq: number
  stepIndex: number
  stepKind: string
  phase: 'init' | 'running' | 'done' | 'failed'
  ts: number
  url?: string
  contentType: string
  data: string
}

interface Props {
  onExit: () => void
  /** 嵌入平台主内容区：保留外层工作台菜单，不使用全屏外壳 */
  embedded?: boolean
  /** 合并顶栏：品牌右侧的平台上下文（如当前会话） */
  headerContext?: ReactNode
  /** 合并顶栏：导航右侧的平台控件（如视图切换） */
  headerControls?: ReactNode
  /** 后端地址（Web 壳传 VITE_API_BASE，缺省本地 3000） */
  apiBase?: string
}

type Section = 'live' | 'cases' | 'tasks' | 'devices'

const NAV_ITEMS: { id: Section; label: string; icon: string }[] = [
  { id: 'live', label: '实时视窗', icon: '◉' },
  { id: 'cases', label: '用例', icon: '▤' },
  { id: 'tasks', label: '任务与证据', icon: '≡' },
  { id: 'devices', label: '设备', icon: '⚡' },
]

const STATE_LABEL: Record<RunnerTask['state'], string> = {
  queued: '排队中',
  leased: '执行中',
  done: '已完成',
  error: '失败',
  suspended: '已挂起',
}

const STATE_TONE: Record<RunnerTask['state'], string> = {
  queued: 'inconclusive',
  leased: 'inconclusive',
  done: 'passed',
  error: 'failed',
  suspended: 'blocked',
}

const OUTCOME_LABEL: Record<string, string> = {
  passed: '通过',
  failed: '失败',
  blocked: '受阻',
  inconclusive: '未执行',
}

const KIND_LABEL: Record<string, string> = {
  playwright: '浏览器',
  http: 'HTTP',
  shell: 'Shell',
}

const PHASE_LABEL: Record<LiveFrame['phase'], string> = {
  init: '初始化',
  running: '执行中',
  done: '完成',
  failed: '失败',
}

const hhmmss = (ts: number): string => {
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return '--:--:--'
  return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

const hhmm = (iso: string) => {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
}

/** 每任务保留的帧数（与服务端 ring 上限一致） */
const MAX_FRAMES = 30

const frameKey = (f: LiveFrame): string => `${f.caseId}:${f.seq}`

/**
 * QDesk UI 自动化台：**内置浏览器视窗**实时观看端侧操作过程。
 *
 * 页面规格对齐 Api/Functional 两台：顶栏（品牌 + 分区导航 + 合并插槽 + 操作区）、
 * 三列 frame（任务树 | 主区 | 检查器）、分区双态（实时工作台 / 资产网格）、
 * embedded 走 topbar-merged。
 *
 * 实时画面的边界（与后端一致）：
 *   · 服务端不跑浏览器——画面是端侧 Playwright 推上来的帧（内存 ring + SSE）；
 *   · 帧是瞬时预览不是证据：证据仍只存端侧引用，重启即失；
 *   · 断线时 EventSource 自动重连，视窗保留最后一帧并显示状态。
 */
export function UiStudio({
  onExit,
  embedded = false,
  headerContext,
  headerControls,
  apiBase,
}: Props) {
  const base = apiBase ?? 'http://localhost:3000'

  const [section, setSection] = useState<Section>('live')
  const [tasks, setTasks] = useState<RunnerTask[]>([])
  const [runners, setRunners] = useState<RunnerDevice[]>([])
  /** 帧历史：taskId → 帧数组（截断到 MAX_FRAMES） */
  const [history, setHistory] = useState<Record<string, LiveFrame[]>>({})
  /** null = 跟随最新推帧的任务；点选后锁定 */
  const [pinnedTask, setPinnedTask] = useState<string | null>(null)
  const [live, setLive] = useState<boolean | null>(null) // null = 还没探过后端
  const [streaming, setStreaming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)
  const historyRef = useRef(history)
  historyRef.current = history

  // ---- 任务/设备轮询 ----
  const refresh = useCallback(async () => {
    try {
      const [tt, rr] = await Promise.all([
        fetch(`${base}/runner/tasks`),
        fetch(`${base}/runner/list`),
      ])
      if (!tt.ok || !rr.ok) throw new Error(`runner ${tt.status}/${rr.status}`)
      const tbody = (await tt.json()) as { tasks: RunnerTask[] }
      const rbody = (await rr.json()) as { runners: RunnerDevice[] }
      setTasks(tbody.tasks ?? [])
      setRunners(rbody.runners ?? [])
      setLive(true)
    } catch {
      setLive(false)
    }
  }, [base])

  useEffect(() => {
    void refresh()
    const timer = setInterval(() => void refresh(), 5000)
    return () => clearInterval(timer)
  }, [refresh])

  // ---- 实时帧：SSE /runner/live ----
  const mergeFrames = useCallback((incoming: LiveFrame[]) => {
    if (incoming.length === 0) return
    setHistory((prev) => {
      const next = { ...prev }
      for (const f of incoming) {
        const byKey = new Map((next[f.taskId] ?? []).map((x) => [frameKey(x), x]))
        byKey.set(frameKey(f), f)
        const merged = [...byKey.values()]
          .sort((a, b) => a.ts - b.ts || a.seq - b.seq)
          .slice(-MAX_FRAMES)
        next[f.taskId] = merged
      }
      return next
    })
  }, [])

  useEffect(() => {
    let source: EventSource
    try {
      source = new EventSource(`${base}/runner/live`)
    } catch {
      setStreaming(false)
      return
    }
    source.onopen = () => setStreaming(true)
    source.onerror = () => setStreaming(false) // EventSource 自动重连，onopen 会再触发
    source.onmessage = (msg) => {
      try {
        const data = JSON.parse(msg.data) as { type: string; frames?: LiveFrame[]; frame?: LiveFrame }
        if (data.type === 'snapshot' && Array.isArray(data.frames)) {
          mergeFrames(data.frames)
          setStreaming(true)
        } else if (data.type === 'frame' && data.frame) {
          mergeFrames([data.frame])
        }
      } catch {
        /* 忽略无法解析的帧 */
      }
    }
    return () => source.close()
  }, [base, mergeFrames])

  // ---- 选中任务：锁定时拉一次历史帧（补 SSE 接入前的空档） ----
  const activeTaskId = useMemo(() => {
    if (pinnedTask) return pinnedTask
    // 跟随最新：取最后一帧时间最新的任务
    let best: string | null = null
    let bestTs = -1
    for (const [taskId, frames] of Object.entries(history)) {
      const last = frames[frames.length - 1]
      if (last && last.ts > bestTs) {
        bestTs = last.ts
        best = taskId
      }
    }
    return best
  }, [pinnedTask, history])

  const backlogFetched = useRef<Set<string>>(new Set())
  useEffect(() => {
    if (!activeTaskId || backlogFetched.current.has(activeTaskId)) return
    backlogFetched.current.add(activeTaskId)
    void (async () => {
      try {
        const res = await fetch(
          `${base}/runner/tasks/${encodeURIComponent(activeTaskId)}/frames`,
        )
        if (!res.ok) return
        const body = (await res.json()) as { frames: LiveFrame[] }
        mergeFrames(body.frames ?? [])
      } catch {
        /* 历史补拉失败不影响直播 */
      }
    })()
  }, [activeTaskId, base, mergeFrames])

  const activeFrames = activeTaskId ? (history[activeTaskId] ?? []) : []
  const latestFrame = activeFrames[activeFrames.length - 1]
  const activeTask = tasks.find((t) => t.id === activeTaskId)

  // ---- 步骤脊柱：当前用例各步骤的最后阶段 ----
  const spine = useMemo(() => {
    if (activeFrames.length === 0) return []
    const caseId = activeFrames[activeFrames.length - 1].caseId
    const byStep = new Map<number, { kind: string; phase: LiveFrame['phase'] }>()
    for (const f of activeFrames) {
      if (f.caseId !== caseId || f.stepIndex < 0) continue
      byStep.set(f.stepIndex, { kind: f.stepKind, phase: f.phase })
    }
    return [...byStep.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([index, v]) => ({ index, ...v }))
  }, [activeFrames])

  // ---- 动作 ----
  const run = async (fn: () => Promise<void>, done: string) => {
    if (busy) return
    setBusy(true)
    setNotice(null)
    try {
      await fn()
      setNotice({ ok: true, text: done })
    } catch (err) {
      setNotice({ ok: false, text: err instanceof Error ? err.message : String(err) })
    } finally {
      setBusy(false)
    }
  }

  const sweep = () =>
    run(async () => {
      const res = await fetch(`${base}/runner/sweep`, { method: 'POST' })
      if (!res.ok) throw new Error(`sweep ${res.status}`)
      const body = (await res.json()) as { suspended: number; requeued: number }
      setNotice({
        ok: true,
        text: `巡检完成：挂起 ${body.suspended} 个任务，重新入队 ${body.requeued} 个`,
      })
      await refresh()
    }, '巡检完成')

  const online = runners.filter((r) => r.online).length
  const activeCases = activeTask?.spec?.cases ?? []

  // ---- 顶栏 ----
  const topbar = (
    <header className={embedded ? 'qus-topbar qus-topbar-merged' : 'qus-topbar'}>
      {!embedded && (
        <div className="qus-brand">
          <span className="qus-brand-mark">Q</span>
          <span className="qus-brand-name">UI Studio</span>
        </div>
      )}
      {headerContext && <div className="qus-merged-context">{headerContext}</div>}
      <nav className="qus-topnav" aria-label="UI 自动化工作台导航">
        {NAV_ITEMS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={section === item.id ? 'qus-topnav-item is-active' : 'qus-topnav-item'}
            onClick={() => setSection(item.id)}
          >
            <span className="qus-nav-icon">{item.icon}</span>
            {item.label}
          </button>
        ))}
      </nav>
      {headerControls && <div className="qus-merged-controls">{headerControls}</div>}
      <div className="qus-top-actions">
        <span className={streaming ? 'qus-live-state is-live' : 'qus-live-state'}>
          <i />
          {streaming ? '直播中' : live === false ? '未连接' : '连接中'}
        </span>
        <span className="qus-agent-state">
          端侧 {online}/{runners.length} 在线
        </span>
        <button
          type="button"
          className="qus-top-icon"
          title="巡检（离线设备的任务挂起、过期租约重新入队）"
          onClick={() => void sweep()}
          disabled={busy}
        >
          ⟳
        </button>
        {!embedded && (
          <button type="button" className="qus-exit-btn" onClick={onExit}>
            返回平台
          </button>
        )}
      </div>
    </header>
  )

  // ---- 主区分区 ----
  const renderLive = () => (
    <div className="qus-live">
      {/* 任务选择条 */}
      <div className="qus-task-strip">
        <span className="qus-eyebrow">正在观看</span>
        {tasks.length === 0 ? (
          <span className="qus-inline-empty">暂无任务</span>
        ) : (
          <select
            className="qus-task-select"
            value={activeTaskId ?? ''}
            onChange={(e) => setPinnedTask(e.target.value || null)}
          >
            <option value="">{pinnedTask === null ? '（自动跟随最新）' : '选择任务…'}</option>
            {tasks
              .slice()
              .reverse()
              .map((t) => (
                <option key={t.id} value={t.id}>
                  {t.id} · {STATE_LABEL[t.state]}
                </option>
              ))}
          </select>
        )}
        {pinnedTask !== null && (
          <button
            type="button"
            className="qus-follow-btn"
            onClick={() => setPinnedTask(null)}
          >
            恢复自动跟随
          </button>
        )}
      </div>

      {/* 内置浏览器视窗 */}
      <div className="qus-browser" aria-label="浏览器实时视窗">
        <div className="qus-browser-chrome">
          <span className="qus-browser-dots" aria-hidden>
            <i />
            <i />
            <i />
          </span>
          <div className="qus-browser-url">
            {latestFrame?.url ?? 'about:blank'}
          </div>
          {latestFrame && (
            <span
              className="qus-browser-badge"
              data-phase={latestFrame.phase}
            >
              {PHASE_LABEL[latestFrame.phase]}
            </span>
          )}
          <span className="qus-browser-meta">
            {latestFrame ? `${hhmmss(latestFrame.ts)} · 帧 #${latestFrame.seq}` : '等待画面'}
          </span>
        </div>
        <div className="qus-browser-viewport">
          {latestFrame ? (
            <img
              key={frameKey(latestFrame)}
              className="qus-browser-img"
              src={`data:${latestFrame.contentType};base64,${latestFrame.data}`}
              alt={`第 ${latestFrame.stepIndex + 1} 步 ${latestFrame.stepKind}（${PHASE_LABEL[latestFrame.phase]}）`}
            />
          ) : (
            <div className="qus-browser-empty">
              {live === false ? (
                <>
                  <strong>后端未连接</strong>
                  <span>实时画面需要连上调度服务（默认 http://localhost:3000）</span>
                </>
              ) : tasks.length === 0 ? (
                <>
                  <strong>任务队列为空</strong>
                  <span>CI 失败或看板下达目标后，UI 用例下发到端侧时这里会出现实时画面</span>
                </>
              ) : (
                <>
                  <strong>等待端侧推帧</strong>
                  <span>任务 {activeTaskId ?? '（自动跟随）'} 开始执行后，画面会实时出现</span>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {/* 步骤脊柱（对齐 FunctionalStudio 的证据脊柱，改造为步骤链） */}
      <div className="qus-spine" aria-label="步骤链">
        <span className="qus-eyebrow">步骤链</span>
        {spine.length === 0 ? (
          <span className="qus-inline-empty">执行开始后这里会亮起每一步</span>
        ) : (
          <ol className="qus-spine-list">
            {spine.map((s) => (
              <li
                key={s.index}
                className="qus-spine-step"
                data-phase={s.phase}
                title={`第 ${s.index + 1} 步 ${s.kind} · ${PHASE_LABEL[s.phase]}`}
              >
                <span className="qus-spine-index">{s.index + 1}</span>
                <span className="qus-spine-kind">{s.kind}</span>
                <span className="qus-spine-phase">{PHASE_LABEL[s.phase]}</span>
              </li>
            ))}
          </ol>
        )}
      </div>

      {notice && (
        <p className={notice.ok ? 'qus-notice ok' : 'qus-notice err'}>{notice.text}</p>
      )}

      <div className="qus-legend">
        <p>
          <strong>服务端不跑浏览器</strong>：画面是端侧 Playwright 推上来的帧（内存 ring +
          SSE），重启即失——它是直播，不是证据。
        </p>
        <p>
          <strong>证据仍落端侧</strong>：截图 / DOM / trace 只存本机引用，任务收束后在「任务与证据」里查看。
        </p>
        <p>
          <strong>断线不丢执行</strong>：直播断开只影响观看；端侧照常执行并回报结论。
        </p>
      </div>
    </div>
  )

  const renderCases = () => (
    <div className="qus-section-view">
      <div className="qus-section-head">
        <span className="qus-eyebrow">用例</span>
        <h2>{activeTask ? `任务 ${activeTask.id} 的结构化用例` : '结构化用例'}</h2>
        <p className="qus-section-hint">
          用例是结构化数据（确定性），生成与执行分离；这里展示已下发任务携带的用例。
        </p>
      </div>
      {activeCases.length === 0 ? (
        <div className="qus-empty-block">
          {activeTask
            ? '该任务没有携带结构化用例（可能是 npx playwright test 或 HTTP 任务）。'
            : '暂无任务。选择一个任务查看它携带的用例。'}
        </div>
      ) : (
        <div className="qus-section-grid">
          {activeCases.map((c) => (
            <article key={c.id} className="qus-asset-card">
              <div className="qus-asset-title">{c.title}</div>
              <div className="qus-asset-meta">
                {c.id} · {c.steps?.length ?? 0} 步
                {c.tags && c.tags.length > 0 ? ` · ${c.tags.join('/')}` : ''}
              </div>
              <ol className="qus-case-steps">
                {(c.steps ?? []).map((s, i) => (
                  <li key={i}>
                    <span className="qus-case-step-index">{i + 1}</span>
                    {s.kind}
                  </li>
                ))}
              </ol>
            </article>
          ))}
        </div>
      )}
    </div>
  )

  const renderTasks = () => (
    <div className="qus-section-view">
      <div className="qus-section-head">
        <span className="qus-eyebrow">任务与证据</span>
        <h2>端侧任务队列</h2>
        <p className="qus-section-hint">
          证据（截图 / DOM / trace）落端侧本机，这里只存引用与摘要。
        </p>
      </div>
      {tasks.length === 0 ? (
        <div className="qus-empty-block">
          {live === null ? '正在连接后端…' : '任务队列为空。CI 失败或看板下达目标后，UI 用例会在这里下发。'}
        </div>
      ) : (
        <ul className="qd-ticket-list">
          {tasks
            .slice()
            .reverse()
            .map((t) => (
              <li
                key={t.id}
                className={
                  t.id === activeTaskId ? 'qd-ticket qus-task-card is-active' : 'qd-ticket qus-task-card'
                }
              >
                <button
                  type="button"
                  className="qus-task-card-main"
                  onClick={() => {
                    setPinnedTask(t.id)
                    setSection('live')
                  }}
                  title="在实时视窗中观看这个任务"
                >
                  <span className="qd-ticket-kind">{KIND_LABEL[t.kind] ?? t.kind}</span>
                  <span className="qd-ticket-title">{t.id}</span>
                  <span className="qd-ticket-state" data-outcome={STATE_TONE[t.state]}>
                    {STATE_LABEL[t.state]}
                  </span>
                  {t.runnerId && <span className="qus-meta">执行者 {t.runnerId}</span>}
                  <span className="qus-meta">建于 {hhmm(t.createdAt)}</span>
                </button>
                {t.result && (
                  <div className="qus-task-result">
                    <span
                      className="qd-ticket-state"
                      data-outcome={
                        t.result.outcome === 'passed'
                          ? 'passed'
                          : t.result.outcome === 'failed'
                            ? 'failed'
                            : t.result.outcome === 'blocked'
                              ? 'blocked'
                              : 'inconclusive'
                      }
                    >
                      {t.result.outcome
                        ? (OUTCOME_LABEL[t.result.outcome] ?? t.result.outcome)
                        : t.result.status}
                    </span>
                    <span className="qus-task-summary">{t.result.summary}</span>
                    {t.result.artifacts && t.result.artifacts.length > 0 && (
                      <ul className="qus-artifacts">
                        {t.result.artifacts.map((a) => (
                          <li key={`${a.kind}-${a.name}`}>
                            证据：{a.kind} {a.name}
                            {a.uri ? ` → ${a.uri}` : ''}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </li>
            ))}
        </ul>
      )}
    </div>
  )

  const renderDevices = () => (
    <div className="qus-section-view">
      <div className="qus-section-head">
        <span className="qus-eyebrow">设备</span>
        <h2>
          端侧执行器
          <span className="qd-board-count">
            {runners.length > 0 ? `${online}/${runners.length} 在线` : 0}
          </span>
        </h2>
        <p className="qus-section-hint">
          浏览器、内网、凭据都留在用户机器上——服务端只调度，不执行。
        </p>
      </div>
      {runners.length === 0 ? (
        <div className="qus-empty-block">
          {live === null
            ? '正在连接后端…'
            : '没有已登记的端侧执行器。启动方式：QDESK_RUNNER_ID=<id> pnpm daemon'}
        </div>
      ) : (
        <div className="qus-section-grid">
          {runners.map((r) => (
            <article key={r.id} className="qus-asset-card">
              <div className="qus-asset-title">
                {r.id}
                <span
                  className="qd-ticket-state"
                  data-outcome={r.online ? 'passed' : 'blocked'}
                >
                  {r.online ? '在线' : '离线'}
                </span>
              </div>
              <div className="qus-asset-meta">
                能力 [{r.capabilities.map((c) => KIND_LABEL[c] ?? c).join('、') || '无'}] · 容量{' '}
                {r.capacity}
              </div>
              <div className="qus-asset-meta">最近心跳 {hhmm(r.lastSeenAt)}</div>
            </article>
          ))}
        </div>
      )}
    </div>
  )

  // ---- 检查器（右栏） ----
  const inspector = (
    <aside className="qus-inspector" aria-label="帧与任务详情">
      <div className="qus-insp-card">
        <h3 className="qus-insp-title">当前帧</h3>
        {latestFrame ? (
          <dl className="qus-kv">
            <dt>任务</dt>
            <dd>{latestFrame.taskId}</dd>
            <dt>用例</dt>
            <dd>{latestFrame.caseId}</dd>
            <dt>步骤</dt>
            <dd>
              {latestFrame.stepIndex < 0 ? '—' : `#${latestFrame.stepIndex + 1} ${latestFrame.stepKind}`}
            </dd>
            <dt>阶段</dt>
            <dd data-phase={latestFrame.phase}>{PHASE_LABEL[latestFrame.phase]}</dd>
            <dt>时间</dt>
            <dd>{hhmmss(latestFrame.ts)}</dd>
            <dt>画面</dt>
            <dd>
              {latestFrame.contentType.replace('image/', '')} ·{' '}
              {Math.round((latestFrame.data.length * 3) / 4 / 1024)} KB
            </dd>
            <dt>地址</dt>
            <dd className="qus-kv-mono">{latestFrame.url ?? '—'}</dd>
          </dl>
        ) : (
          <p className="qus-inline-empty">还没有帧</p>
        )}
      </div>

      <div className="qus-insp-card">
        <h3 className="qus-insp-title">任务</h3>
        {activeTask ? (
          <dl className="qus-kv">
            <dt>状态</dt>
            <dd>{STATE_LABEL[activeTask.state]}</dd>
            <dt>类型</dt>
            <dd>{KIND_LABEL[activeTask.kind] ?? activeTask.kind}</dd>
            <dt>执行者</dt>
            <dd>{activeTask.runnerId ?? '未领取'}</dd>
            <dt>用例</dt>
            <dd>{activeCases.length} 条</dd>
            <dt>帧</dt>
            <dd>
              {activeFrames.length}/{MAX_FRAMES}
            </dd>
          </dl>
        ) : (
          <p className="qus-inline-empty">未选择任务</p>
        )}
      </div>

      <div className="qus-insp-card">
        <h3 className="qus-insp-title">说明</h3>
        <ul className="qus-insp-list">
          <li>帧是直播预览，服务重启即失；证据仍只存端侧引用。</li>
          <li>离线是挂起不是失败：设备上线后任务自动续做。</li>
          <li>
            <code>outcome</code> 才是结论；模拟驱动的结果只能算「未执行」。
          </li>
        </ul>
      </div>
    </aside>
  )

  return (
    <div className={embedded ? 'qus-root qus-embedded' : 'qus-root'}>
      {topbar}
      <div className="qus-frame">
        {/* 左栏：任务树（对齐 qfs-sidebar 的单层结构） */}
        <nav className="qus-sidebar" aria-label="任务列表">
          <div className="qus-side-head">
            任务
            <button
              type="button"
              className="qd-icon-btn"
              onClick={() => void refresh()}
              title="刷新"
              disabled={busy}
            >
              ⟳
            </button>
          </div>
          {tasks.length === 0 ? (
            <p className="qus-inline-empty">暂无任务</p>
          ) : (
            <ul className="qus-task-list">
              {tasks
                .slice()
                .reverse()
                .map((t) => (
                  <li key={t.id}>
                    <button
                      type="button"
                      className={
                        t.id === activeTaskId
                          ? 'qus-task-item is-active'
                          : 'qus-task-item'
                      }
                      onClick={() => {
                        setPinnedTask(t.id)
                        setSection('live')
                      }}
                    >
                      <span className="qus-task-item-id">{t.id}</span>
                      <span className="qus-task-item-state" data-outcome={STATE_TONE[t.state]}>
                        {STATE_LABEL[t.state]}
                      </span>
                    </button>
                  </li>
                ))}
            </ul>
          )}
        </nav>

        {/* 主区 */}
        <main className="qus-main">
          {section === 'live' && renderLive()}
          {section === 'cases' && renderCases()}
          {section === 'tasks' && renderTasks()}
          {section === 'devices' && renderDevices()}
        </main>

        {inspector}
      </div>
    </div>
  )
}
