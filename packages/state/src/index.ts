/**
 * @qdesk/state —— QDesk 状态层（存算分离的「状态」那一半）。
 *
 * 包含：
 *   · SqliteOrchestratorStore：编排状态的持久化实现（零依赖，用 node:sqlite）
 *   · RunnerRegistry：端侧执行守护进程的登记与任务队列（离线挂起 / 上线续做）
 */
export { decode, encode, openDb, type Db } from './db.js';
export { SqliteOrchestratorStore } from './orchestratorStore.js';
export {
  RunnerDaemon,
  type DaemonOptions,
} from './daemon.js';
export {
  RunnerRegistry,
  type RunnerInfo,
  type RunnerRegistryOptions,
  type RunnerTask,
  type RunnerTaskKind,
  type RunnerTaskResult,
  type RunnerTaskState,
} from './runner.js';