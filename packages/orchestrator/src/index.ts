/**
 * QDesk 编排内核（v2）公共出口。
 *
 * 设计依据：docs/superagent-design.md
 */

export type {
  Assessment,
  AssessmentAction,
  AssessmentContext,
  ArtifactRef,
  Channel,
  EventSink,
  Fact,
  GateDecision,
  Mandate,
  MandateIntensity,
  OrchestratorEvent,
  OrchestratorEventType,
  SlowPathAssessor,
  Ticket,
  TicketKind,
  TicketStatus,
  Thread,
  ThreadStatus,
  Trigger,
  TriggerSource,
  TriggerType,
  WorkerOutcome,
  WorkerReport,
  WorkerRuntime,
  Workbench,
} from './types.js';
export { IM_WORD_LIMIT, WORKBENCHES } from './types.js';

export {
  buildPrompt,
  createLlmAssessor,
  normalizeVerdict,
  parseVerdicts,
  type JudgeFn,
  type JudgePrompt,
  type LlmAssessorOptions,
} from './llmAssessor.js';

export {
  DEFAULT_GATE_CONTEXT,
  Gate,
  createRuleBasedAssessor,
  defaultGateRules,
  looksAutomated,
  projectOf,
  type Assessor,
  type AssessorRule,
  type GateContext,
  type GateRule,
} from './filters.js';

export {
  EventLog,
  InMemoryOrchestratorStore,
  type OrchestratorStore,
} from './store.js';

export {
  Router,
  type IngestOutcome,
  type IngestVerdict,
  type RetryOutcome,
  type RouterDeps,
} from './router.js';

export {
  ContextAssembler,
  type ContextAssemblerOptions,
  type ContextItem,
  type ContextItemKind,
  type ContextPlan,
} from './context.js';

export {
  DEFAULT_THRESHOLDS,
  Watchdog,
  defaultWatchdogChecks,
  eventStormCheck,
  infraErrorCheck,
  noProgressCheck,
  repetitiveCallsCheck,
  type WatchdogCheck,
  type WatchdogContext,
  type WatchdogFinding,
  type WatchdogSeverity,
  type WatchdogThresholds,
  type WorkerHealth,
} from './watchdog.js';

export {
  countWords,
  notification,
  trimForChannel,
  type Notification,
} from './channels.js';

export {
  ciFailureToTrigger,
  parseCiFailure,
  slugify,
  type CiFailure,
  type CiSystem,
  type CiTaskPayload,
  type CiTriggerOptions,
  type TestEnvName,
} from './sources.js';

export {
  defaultRoutePolicy,
  isUiFailureTrigger,
  policyAssessor,
  type RoutePolicy,
  type RouteRule,
} from './policy.js';