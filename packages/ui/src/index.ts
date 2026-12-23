/**
 * @qdesk/ui —— QDesk 共享 UI 组件（Codex 风格界面范式）。
 * 供 apps/web 与后续 Electron 壳复用；M1 阶段由 mock 数据驱动。
 * 导入本包即注入共享样式（styles.css）。
 */
import './styles.css'

export * from './types'
export * from './settings'
export * from './components/WorkbenchSwitcher'
export * from './components/SessionList'
export * from './components/Timeline'
export * from './components/StepChecklist'
export * from './components/ArtifactPanel'
export * from './components/Composer'
export * from './components/TaskBoard'
export * from './components/states'
export * from './components/AccountMenu'
export * from './components/Modal'
export * from './components/SettingsDialog'
export * from './components/DebugOverlay'
export * from './components/ApiStudio'
export * from './components/FunctionalStudio'
export * from './components/UiStudio'
