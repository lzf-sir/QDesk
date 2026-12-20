/**
 * @qdesk/test-core —— QDesk 测试领域模型。
 *
 * 接口清单（OpenAPI）→ 用例（确定性生成）→ 执行 → 断言判定 → 报告。
 */
export type {
  ApiEndpoint,
  ApiParameter,
  Assertion,
  AssertionKind,
  AssertionOperator,
  AssertionResult,
  CaseCategory,
  CaseRunResult,
  HttpMethod,
  JsonSchema,
  ParamIn,
  RunOutcome,
  RunReport,
  TestCase,
  TestCaseRequest,
  TestEnvironment,
} from './types.js';
export { ENV_PRESETS } from './types.js';
export { parseOpenApi, primarySuccessCode, resolveRef } from './openapi.js';
export { generateCases, generateCasesForEndpoint, slug, type GenerateOptions } from './generate.js';
export { checkSchema, evaluate, evaluateAll, jsonPath, type EvalContext } from './assert.js';
export {
  buildUrl,
  resolveSecret,
  runCase,
  runCases,
  summarizeReport,
  type ExecuteOptions,
} from './execute.js';