/**
 * QDesk 全局设置 —— 「个人中心」下拉菜单的开关集合。
 *
 * 分工原则：
 *   ① 外观类设置（主题 / 密度 / 专注模式）落到 <html> 的 data-* 上，
 *      由样式表接管，避免把 props 一路透传到每个组件；
 *   ② 行为类设置（实时事件流 / 原始载荷 / 调试浮层）走 React 上下文，
 *      需要真实数据面的组件自行消费。
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import type { Dispatch, ReactNode, SetStateAction } from 'react'

export type QdTheme = 'dark' | 'light'
export type QdDensity = 'comfortable' | 'compact'

export interface QDeskSettings {
  /** 主题配色：深色 / 浅色 */
  theme: QdTheme
  /** 信息密度：宽松 / 紧凑 */
  density: QdDensity
  /** 专注模式：收掉右栏与会话历史，只留主链路 */
  focusMode: boolean
  /** 实时事件流：连后端 SSE 实时收事件 */
  liveFeed: boolean
  /** 原始事件载荷：事件流里展开原始 payload */
  rawPayloads: boolean
  /** 调试浮层：右下角显示运行时信息 */
  debugOverlay: boolean
}

export const DEFAULT_SETTINGS: QDeskSettings = {
  theme: 'dark',
  density: 'comfortable',
  focusMode: false,
  // 看板默认连后端吃真数据；后端没起时 useBoard 自动回落 mock（不白屏）
  liveFeed: true,
  rawPayloads: false,
  debugOverlay: false,
}

/** 只有布尔型设置项可以「开关」。 */
export type BooleanSettingKey = {
  [K in keyof QDeskSettings]: QDeskSettings[K] extends boolean ? K : never
}[keyof QDeskSettings]

export interface SettingsContextValue {
  settings: QDeskSettings
  set: <K extends keyof QDeskSettings>(key: K, value: QDeskSettings[K]) => void
  toggle: (key: BooleanSettingKey) => void
  reset: () => void
}

const SettingsContext = createContext<SettingsContextValue | null>(null)

const noop = () => {}

/** 没有 Provider 时的兜底：组件照常渲染，只是开关无效。 */
const FALLBACK: SettingsContextValue = {
  settings: DEFAULT_SETTINGS,
  set: noop,
  toggle: noop,
  reset: noop,
}

/** 把设置写进 <html> 的 data 属性，样式表据此切换外观。 */
export function applySettingsToDocument(settings: QDeskSettings) {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  root.dataset.qdTheme = settings.theme
  root.dataset.qdDensity = settings.density
  root.dataset.qdFocus = settings.focusMode ? 'on' : 'off'
}

function patchSetting<K extends keyof QDeskSettings>(
  setter: Dispatch<SetStateAction<QDeskSettings>>,
  key: K,
  value: QDeskSettings[K],
) {
  setter((prev) => {
    const next = { ...prev }
    next[key] = value
    return next
  })
}

export function SettingsProvider({
  children,
  initial,
}: {
  children: ReactNode
  initial?: Partial<QDeskSettings>
}) {
  const initialRef = useRef(initial)
  const [settings, setSettings] = useState<QDeskSettings>(() => ({
    ...DEFAULT_SETTINGS,
    ...(initialRef.current ?? {}),
  }))

  const set = useCallback(
    <K extends keyof QDeskSettings>(key: K, value: QDeskSettings[K]) =>
      patchSetting(setSettings, key, value),
    [],
  )

  const toggle = useCallback(
    (key: BooleanSettingKey) => patchSetting(setSettings, key, !settings[key]),
    [settings],
  )

  const reset = useCallback(
    () => setSettings({ ...DEFAULT_SETTINGS, ...(initialRef.current ?? {}) }),
    [],
  )

  useEffect(() => {
    applySettingsToDocument(settings)
  }, [settings])

  // 全局快捷键：专注模式 / 调试浮层 / 明暗主题
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return
      const key = e.key.toLowerCase()
      if (key === '`') {
        e.preventDefault()
        toggle('focusMode')
      } else if (e.shiftKey && key === 'd') {
        e.preventDefault()
        toggle('debugOverlay')
      } else if (e.shiftKey && key === 'l') {
        e.preventDefault()
        set('theme', settings.theme === 'dark' ? 'light' : 'dark')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [set, settings.theme, toggle])

  const value = useMemo<SettingsContextValue>(
    () => ({ settings, set, toggle, reset }),
    [settings, set, toggle, reset],
  )

  return (
    <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>
  )
}

export function useSettings(): SettingsContextValue {
  return useContext(SettingsContext) ?? FALLBACK
}
