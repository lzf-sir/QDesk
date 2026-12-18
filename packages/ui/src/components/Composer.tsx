import type { KeyboardEvent } from 'react'
import { useId } from 'react'

export interface SlashCommand {
  cmd: string
  desc: string
}

export interface ModelOption {
  id: string
  label: string
}

interface Props {
  value: string
  onChange: (value: string) => void
  onSend: () => void
  model: string
  onModelChange: (model: string) => void
  models?: ModelOption[]
  commands?: SlashCommand[]
  disabled?: boolean
}

/** M1 示例斜杠命令（占位，后端接入后替换为真实技能列表） */
const DEFAULT_COMMANDS: SlashCommand[] = [
  { cmd: '/plan', desc: '只生成计划，不执行（示例）' },
  { cmd: '/run', desc: '执行当前计划（示例）' },
  { cmd: '/import', desc: '导入 OpenAPI / PRD 定义（示例）' },
  { cmd: '/report', desc: '生成执行报告（示例）' },
]

/** M1 示例模型列表（占位） */
const DEFAULT_MODELS: ModelOption[] = [
  { id: 'gpt-5-codex', label: 'gpt-5-codex（示例）' },
  { id: 'claude-sonnet', label: 'claude-sonnet（示例）' },
  { id: 'mock-local', label: '本地 mock 模型' },
]

/**
 * 底部输入区：自然语言输入 + 斜杠命令提示 + 模型选择占位。
 * Enter 发送、Shift+Enter 换行；输入以 / 开头时弹出命令提示。
 */
export function Composer({
  value,
  onChange,
  onSend,
  model,
  onModelChange,
  models = DEFAULT_MODELS,
  commands = DEFAULT_COMMANDS,
  disabled = false,
}: Props) {
  const menuId = useId()
  const firstToken = value.split(/\s/)[0] ?? ''
  const showMenu = value.startsWith('/')
  const matches = showMenu
    ? commands.filter((c) => c.cmd.startsWith(firstToken))
    : []

  const pick = (cmd: string) => {
    onChange(cmd + ' ')
  }

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      if (value.trim() && !disabled) onSend()
    }
  }

  return (
    <div className="qd-composer">
      <div className="qd-composer-inner">
        {showMenu && matches.length > 0 ? (
          <div
            className="qd-slash-menu"
            id={menuId}
            role="listbox"
            aria-label="斜杠命令提示"
          >
            <div className="qd-slash-label">斜杠命令（示例占位）</div>
            {matches.map((c) => (
              <button
                key={c.cmd}
                type="button"
                className="qd-slash-item"
                role="option"
                aria-selected={false}
                onClick={() => pick(c.cmd)}
              >
                <span className="qd-slash-cmd">{c.cmd}</span>
                <span>{c.desc}</span>
              </button>
            ))}
          </div>
        ) : null}

        <div className="qd-composer-box">
          <label className="qd-sr-only" htmlFor="qd-composer-input">
            消息输入框
          </label>
          <textarea
            id="qd-composer-input"
            className="qd-input"
            rows={2}
            value={value}
            placeholder="描述你的测试任务，例如：用导入的 orders OpenAPI 跑一遍 staging 回归…（输入 / 呼出命令）"
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={handleKeyDown}
            aria-describedby="qd-composer-hint"
            disabled={disabled}
          />
          <div className="qd-composer-bar">
            <span className="qd-composer-hint" id="qd-composer-hint">
              Enter 发送 · Shift+Enter 换行 · / 命令提示
            </span>
            <div className="qd-composer-actions">
              <label className="qd-sr-only" htmlFor="qd-model-select">
                模型选择（占位）
              </label>
              <select
                id="qd-model-select"
                className="qd-model-select"
                value={model}
                onChange={(e) => onModelChange(e.target.value)}
              >
                {models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="qd-send"
                onClick={onSend}
                disabled={disabled || !value.trim()}
              >
                发送
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
