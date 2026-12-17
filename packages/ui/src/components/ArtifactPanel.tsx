import type { Artifact } from '../types'

const KIND_TEXT: Record<string, string> = {
  table: '用例表',
  json: '响应',
  diff: 'diff',
  trace: 'trace',
}

/** 右栏：产物预览（用例表 / 接口响应 / diff / trace，M1 为占位 mock） */
export function ArtifactPanel({ artifacts }: { artifacts: Artifact[] }) {
  return (
    <section className="qd-section" aria-label="产物预览">
      <h3 className="qd-section-title">产物预览</h3>

      {artifacts.length === 0 ? (
        <p className="qd-state-hint">暂无产物，执行完成后在此预览。</p>
      ) : (
        artifacts.map((a) => (
          <div className="qd-artifact" key={a.id}>
            <div className="qd-artifact-head">
              <span className="qd-artifact-label">{a.label}</span>
              <span className="qd-artifact-kind">{KIND_TEXT[a.kind]}</span>
            </div>

            {a.kind === 'table' && a.columns && a.columns.length > 0 ? (
              <div className="qd-table-wrap">
                <table className="qd-table">
                  <thead>
                    <tr>
                      {a.columns.map((c) => (
                        <th scope="col" key={c}>
                          {c}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {(a.rows ?? []).map((r, i) => (
                      <tr key={i}>
                        {r.map((cell, j) => (
                          <td key={j}>{cell}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <pre className="qd-artifact-body">
                {a.body ?? '（占位：接入后端后展示真实内容）'}
              </pre>
            )}
          </div>
        ))
      )}
    </section>
  )
}
