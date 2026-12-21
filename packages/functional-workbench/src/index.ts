/**
 * @qdesk/functional-workbench —— QDesk 功能测试工作台。
 *
 * 需求导入 → 测试点/用例 → 执行回填 → 归因 → 缺陷草稿。
 */
export {
  createFunctionalTools,
  type FunctionalWorkbenchDeps,
} from './tools.js';
export {
  createFunctionalStateRegistry,
  createFunctionalWorkbenchState,
  setCases,
  setDefects,
  setPoints,
  setRequirement,
  setResults,
  type FunctionalStateRegistry,
  type FunctionalWorkbenchState,
} from './state.js';
export {
  attributeResult,
  attributeResults,
  summarizeAttribution,
} from './attribute.js';
export {
  buildDefectDrafts,
  deriveSeverity,
  type DefectBuildInput,
  type DefectBuildResult,
  type SkippedDefect,
} from './defects.js';
export {
  generateTestPoints,
  POINT_RULES,
  type PointRule,
} from './points.js';
export { buildCases } from './cases.js';
export {
  detectCriterionId,
  detectIrreversible,
  detectPriority,
  parseRequirement,
  type RequirementInput,
  type RequirementParseResult,
} from './requirements.js';
export {
  renderChecklist,
  renderClarifications,
  renderCoverage,
  renderDefects,
  type CoverageInput,
} from './render.js';
export {
  createFunctionalWorker,
  parseTaskInput,
  type FunctionalTaskInput,
  type FunctionalWorkerDeps,
} from './worker.js';
export type {
  AcceptanceCriterion,
  CaseOutcome,
  CaseResult,
  ClarificationQuestion,
  CriterionPriority,
  DefectDraft,
  DefectSeverity,
  FunctionalAttribution,
  FunctionalCase,
  FunctionalFailureKind,
  Requirement,
  TestDimension,
  TestPoint,
} from './types.js';