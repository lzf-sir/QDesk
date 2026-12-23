import { useId, useState } from 'react'
import type {
  ApprovalItem,
  DiffItem,
  PlanItem,
  ReflectionItem,
  ReportItem,
  ToolCallItem,
  UserMessageItem,
} from '../types'

const STEP_MARK: Record<string, string> = {
  done: '✓',
  running: '◐',
  failed: '✗',
  pending: '○',
}

const STEP_TEXT: Record<string, string> = {
  done: '已完成',
  running: '执行中',
  failed: '失败',
  pending: '待开始',
}

const TOOL_STATUS_TEXT: Record<string, string> = {
  running: '执行中',
  success: '成功',
  error: '失败',
  warning: '部分失败',
}

const RISK_TEXT: Record<string, string> = {
  high: '高风险',
  medium: '中风险',
  low: '低风险',
}

/** 用户指令卡 */
export function UserCard({ item }: { item: UserMessageItem }) {
  return (
    <article className="qd-card qd-card--user" aria-label="用户指令">
      <div className="qd-card-head">
        <span className="qd-card-kind">用户指令</span>
        <span className="qd-at">{item.at}</span>
      </div>
      <p className="qd-user-text">{item.text}</p>
    </article>
  )
}

/** 计划（plan）卡：目标 + 步骤 */
export function PlanCard({ item }: { item: PlanItem }) {
  return (
    <article className="qd-card qd-card--plan" aria-label="计划">
      <div className="qd-card-head">
        <span className="qd-card-kind">计划</span>
        <span className="qd-at">{item.at}</span>
      </div>
      <p className="qd-plan-goal">{item.goal}</p>
      <ol className="qd-plan-steps">
        {item.steps.map((s, i) => (
          <li
            key={s.id}
            className="qd-plan-step"
            data-status={s.status}
          >
            <span className="qd-step-mark" aria-hidden="true">
              {STEP_MARK[s.status]}
            </span>
            <span>
              {i + 1}. {s.title}
              <span className="qd-sr-only">（{STEP_TEXT[s.status]}）</span>
              {s.note ? <span className="qd-step-note"> — {s.note}</span> : null}
            </span>
          </li>
        ))}
      </ol>
    </article>
  )
}

/**
 * 工具调用卡：头部可展开/收起，展开后查看参数、断言结果与原始输出。
 * aria-expanded + aria-controls 按 WAI-ARIA 折叠模式实现，可键盘操作。
 */
export function ToolCallCard({ item }: { item: ToolCallItem }) {
  const [open, setOpen] = useState(false)
  const panelId = useId()

  return (
    <article className="qd-card qd-card--tool" aria-label="工具调用">
      <div className="qd-card-head">
        <span className="qd-card-kind">工具调用</span>
        <span className="qd-at">{item.at}</span>
      </div>
      <button
        type="button"
        className="qd-tool-head"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="qd-tool-status" data-status={item.status}>
          {TOOL_STATUS_TEXT[item.status]}
        </span>
        <span className="qd-tool-name">{item.name}</span>
        <span className="qd-tool-summary" title={item.summary}>
          {item.summary}
        </span>
        <span className="qd-tool-dur">{item.duration}</span>
        <span className="qd-chev" aria-hidden="true">
          ▶
        </span>
        <span className="qd-sr-only">
          {open ? '收起参数与结果' : '展开参数与结果'}
        </span>
      </button>

      {open ? (
        <div className="qd-tool-body" id={panelId}>
          <dl className="qd-kv">
            {item.params.map((p) => (
              <div key={p.label} style={{ display: 'contents' }}>
                <dt>{p.label}</dt>
                <dd>{p.value}</dd>
              </div>
            ))}
          </dl>

          {item.assertions && item.assertions.length > 0 ? (
            <div>
              <div className="qd-sub-label" style={{ marginBottom: 4 }}>
                断言结果
              </div>
              <table className="qd-assert">
                <thead>
                  <tr>
                    <th scope="col">断言</th>
                    <th scope="col">期望</th>
                    <th scope="col">实际</th>
                    <th scope="col">结果</th>
                  </tr>
                </thead>
                <tbody>
                  {item.assertions.map((a) => (
                    <tr key={a.expression + a.actual}>
                      <td>{a.expression}</td>
                      <td>{a.expected}</td>
                      <td>{a.actual}</td>
                      <td className={a.passed ? 'pass' : 'fail'}>
                        {a.passed ? '✓ 通过' : '✗ 失败'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}

          <div className="qd-result-block">
            <span className="qd-sub-label">{item.resultLabel}</span>
            <pre className="qd-pre">{item.result}</pre>
          </div>
        </div>
      ) : null}
    </article>
  )
}

/** 反思卡：归因与后续动作 */
export function ReflectionCard({ item }: { item: ReflectionItem }) {
  return (
    <article className="qd-card qd-card--reflection" aria-label="反思">
      <div className="qd-card-head">
        <span className="qd-card-kind">反思</span>
        <span className="qd-at">{item.at}</span>
      </div>
      <p className="qd-reflection-text">{item.text}</p>
      <ul className="qd-points">
        {item.points.map((p) => (
          <li key={p}>{p}</li>
        ))}
      </ul>
    </article>
  )
}

/** 把报告卡渲染成 Markdown 文本（导出用；报告是给人看的，Markdown 通用） */
function reportToMarkdown(item: ReportItem): string {
  const lines = [`# ${item.title}`, '', `导出时间：${new Date().toLocaleString('zh-CN')}`, '']
  if (item.metrics.length > 0) {
    lines.push('## 指标', '', '| 指标 | 值 |', '| --- | --- |')
    for (const m of item.metrics) lines.push(`| ${m.label} | ${m.value} |`)
    lines.push('')
  }
  if (item.highlights.length > 0) {
    lines.push('## 要点', '')
    for (const h of item.highlights) lines.push(`- ${h}`)
    lines.push('')
  }
  if (item.artifacts.length > 0) {
    lines.push('## 产物', '')
    for (const a of item.artifacts) lines.push(`- ${a}`)
    lines.push('')
  }
  return lines.join('\n')
}

/** 触发浏览器下载（Blob + 临时 a 标签，无外部依赖） */
function downloadText(filename: string, text: string, mime: string): void {
  const blob = new Blob([text], { type: mime })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

/** 最终报告卡：指标 + 要点 + 产物；导出为 Markdown 文件 */
export function ReportCard({ item }: { item: ReportItem }) {
  const exportReport = () => {
    const safe = item.title.replace(/[^\p{L}\p{N}]+/gu, '-').slice(0, 40) || 'report'
    downloadText(`${safe}.md`, reportToMarkdown(item), 'text/markdown;charset=utf-8')
  }
  return (
    <article className="qd-card qd-card--report" aria-label="最终报告">
      <div className="qd-card-head">
        <span className="qd-card-kind">最终报告</span>
        <span className="qd-at">{item.at}</span>
      </div>
      <h3 className="qd-report-title">{item.title}</h3>

      <div className="qd-report-metrics">
        {item.metrics.map((m) => (
          <div className="qd-metric" key={m.label}>
            <span className="qd-metric-value" data-tone={m.tone ?? 'neutral'}>
              {m.value}
            </span>
            <span className="qd-metric-label">{m.label}</span>
          </div>
        ))}
      </div>

      <ul className="qd-report-list">
        {item.highlights.map((h) => (
          <li key={h}>{h}</li>
        ))}
      </ul>

      <div className="qd-chips">
        {item.artifacts.map((a) => (
          <span className="qd-chip" key={a}>
            {a}
          </span>
        ))}
      </div>

      <div className="qd-report-actions">
        <button type="button" className="qd-btn" onClick={exportReport}>
          导出报告
        </button>
      </div>
    </article>
  )
}

/** 审批确认卡：危险动作拦截（批准 / 拒绝会更新时间线状态） */
export function ApprovalCard({
  item,
  onDecide,
}: {
  item: ApprovalItem
  onDecide?: (itemId: string, decision: 'approved' | 'rejected') => void
}) {
  const status = item.status ?? 'pending'
  return (
    <article className="qd-card qd-card--approval" aria-label="审批确认">
      <div className="qd-card-head">
        <span className="qd-card-kind">审批确认</span>
        <span className="qd-risk" data-risk={item.risk}>
          {RISK_TEXT[item.risk]}
        </span>
        <span className="qd-at">{item.at}</span>
      </div>
      <h4 className="qd-approval-title">{item.title}</h4>
      <p className="qd-approval-reason">{item.reason}</p>
      <code className="qd-approval-target">{item.target}</code>

      {status === 'pending' ? (
        <div className="qd-approval-actions">
          <button
            type="button"
            className="qd-btn primary"
            onClick={() => onDecide?.(item.id, 'approved')}
          >
            批准执行
          </button>
          <button
            type="button"
            className="qd-btn danger"
            onClick={() => onDecide?.(item.id, 'rejected')}
          >
            拒绝
          </button>
        </div>
      ) : (
        <div className="qd-approval-actions">
          <span className="qd-status-badge" data-status={status}>
            {status === 'approved' ? '已批准 · 按计划执行' : '已拒绝 · 不会执行'}
          </span>
        </div>
      )}
    </article>
  )
}

/** 变更审查卡：diff 预览（落盘确认走会话内审批流，这里只展示变更内容） */
export function DiffCard({ item }: { item: DiffItem }) {
  return (
    <article className="qd-card qd-card--diff" aria-label="变更审查">
      <div className="qd-card-head">
        <span className="qd-card-kind">变更审查</span>
        <span className="qd-at">{item.at}</span>
      </div>
      <p className="qd-plan-goal">{item.title}</p>
      {item.files.map((f) => (
        <div className="qd-diff-file" key={f.path}>
          <div className="qd-diff-path">
            {f.path}
            <span className="qd-diff-stats">
              <span className="add">+{f.additions}</span>{' '}
              <span className="del">−{f.deletions}</span>
            </span>
          </div>
          <div className="qd-diff-lines">
            {f.lines.map((l, i) => (
              <span key={i} className={`qd-diff-line ${l.type}`}>
                {l.type === 'add' ? '+' : l.type === 'del' ? '-' : ' '}
                {l.text}
              </span>
            ))}
          </div>
        </div>
      ))}
      <div className="qd-report-actions">
        <span className="qd-state-hint">变更需在会话中确认后由 Agent 提交</span>
      </div>
    </article>
  )
}
