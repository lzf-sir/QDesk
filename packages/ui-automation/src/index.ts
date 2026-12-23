/**
 * @qdesk/ui-automation —— QDesk UI 自动化工作台。
 *
 * 结构化用例 → 端侧浏览器执行 → 证据引用 → 失败归因。
 *
 * 边界：**服务端不跑浏览器**。本包在服务端只提供 Worker（下发任务、等回报），
 * 在端侧提供执行器与驱动（真浏览器 / 模拟）。
 */
export {
  UiAssertionError,
  UiDriverError,
  classifyPlaywrightError,
  createMockDriver,
  createPlaywrightDriver,
  type BrowserDriver,
  type MockElement,
  type MockPageSpec,
  type PlaywrightDriverOptions,
  type UiPage,
} from './driver.js';
export {
  categorizeError,
  executeUiCase,
  executeUiCases,
  resolveUrl,
  runStep,
  type ExecuteUiCaseOptions,
} from './execute.js';
export {
  attributeUiFailure,
  attributeUiResults,
  summarizeUiAttribution,
  type UiAttribution,
  type UiFailureKind,
} from './attribute.js';
export {
  parseUiTaskInput,
  selectUiCases,
  validateUiCase,
  type UiCaseValidation,
  type UiEnvName,
  type UiTaskInput,
} from './cases.js';
export {
  createUiWorker,
  type UiWorkerDeps,
} from './worker.js';
export {
  createUiTools,
  type UiRunnerDevice,
  type UiRunnerTaskView,
  type UiSessionToolDeps,
} from './tools.js';
export type {
  UiApprovalRequester,
  UiArtifact,
  UiCase,
  UiCaseResult,
  UiFailureCategory,
  UiLiveFrame,
  UiOutcome,
  UiRunnerGateway,
  UiRunnerResult,
  UiRunnerTaskKind,
  UiStep,
  UiStepFailure,
  UiStepKind,
  UiTaskSpec,
} from './types.js';