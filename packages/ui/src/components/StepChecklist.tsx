import type { PlanStep } from '../types'

const STATUS_TEXT: Record<string, string> = {
  done: '已完成',
  running: '执行中',
  pending: '待开始',
  failed: '失败',
}

/** 右栏：计划步骤清单与进度（取自当前会话的 plan） */
export function StepChecklist({ steps }: { steps: PlanStep[] }) {
  const done = steps.filter((s) => s.status === 'done').length

  return (
    <section className="qd-section" aria-label="计划步骤清单">
      <h3 className="qd-section-title">
        计划步骤
        <span className="qd-progress">
          {steps.length > 0 ? `${done}/${steps.length}` : '—'}
        </span>
      </h3>

      {steps.length === 0 ? (
        <p className="qd-state-hint">暂无计划，发送任务后生成步骤清单。</p>
      ) : (
        <ol className="qd-steps">
          {steps.map((s) => (
            <li key={s.id} className="qd-step" data-status={s.status}>
              <span className="qd-step-dot" aria-hidden="true" />
              <span>
                {s.title}
                <span className="qd-sr-only">（{STATUS_TEXT[s.status]}）</span>
                {s.note ? (
                  <small className="qd-step-note">{s.note}</small>
                ) : null}
              </span>
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}
