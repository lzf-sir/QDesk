/**
 * 测试领域模型：接口清单 → 用例 → 断言 → 执行结果 → 报告。
 *
 * 全部确定性：不依赖 LLM，也不依赖具体测试框架。
 * 断言与生成规则分开，是为了让「用例生成」和「断言判定」各自可单测。
 */

// ---------------------------------------------------------------------------
// 接口清单（从 OpenAPI 解析而来）
// ---------------------------------------------------------------------------

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS';

export type ParamIn = 'path' | 'query' | 'header' | 'cookie';

export interface JsonSchema {
  type?: string;
  format?: string;
  /** 简化的子属性表（够用即可，不做完整 JSON Schema） */
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  enum?: unknown[];
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  example?: unknown;
  default?: unknown;
  nullable?: boolean;
}

export interface ApiParameter {
  name: string;
  in: ParamIn;
  required: boolean;
  schema: JsonSchema;
}

export interface ApiEndpoint {
  /** 稳定 ID，如 'GET /api/login' */
  id: string;
  method: HttpMethod;
  path: string;
  summary?: string;
  description?: string;
  operationId?: string;
  tags: string[];
  parameters: ApiParameter[];
  requestBody?: JsonSchema;
  /** 状态码 → 响应 schema */
  responses: Record<string, JsonSchema>;
  /** 是否需要鉴权（有 security 要求，或声明了 Authorization 头） */
  secured: boolean;
  /** 是否幂等（GET/HEAD/PUT/DELETE 视为幂等） */
  idempotent: boolean;
}

// ---------------------------------------------------------------------------
// 用例
// ---------------------------------------------------------------------------

export type CaseCategory = 'happy' | 'boundary' | 'error' | 'auth' | 'idempotency';

export interface TestCaseRequest {
  /** path / query 参数 */
  params: Record<string, unknown>;
  headers: Record<string, string>;
  body?: unknown;
  /** 是否带鉴权头 */
  authenticated: boolean;
}

export interface TestCase {
  id: string;
  endpointId: string;
  method: HttpMethod;
  path: string;
  title: string;
  category: CaseCategory;
  request: TestCaseRequest;
  assertions: Assertion[];
  /** 该用例的目标环境（prod 需要人工确认） */
  targetEnv?: 'dev' | 'staging' | 'prod';
}

// ---------------------------------------------------------------------------
// 断言
// ---------------------------------------------------------------------------

export type AssertionKind = 'status' | 'json_path' | 'schema' | 'response_time' | 'header';

export type AssertionOperator =
  | 'equals'
  | 'not_equals'
  | 'exists'
  | 'not_exists'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'type'
  | 'in'
  | 'matches';

export interface Assertion {
  kind: AssertionKind;
  /** json_path 的取值路径，如 '$.data.token'；header 用头名 */
  path?: string;
  operator: AssertionOperator;
  expected?: unknown;
  /** 断言说明（报告里给人看） */
  label?: string;
}

export interface AssertionResult {
  assertion: Assertion;
  passed: boolean;
  actual?: unknown;
  message?: string;
}

// ---------------------------------------------------------------------------
// 执行与报告
// ---------------------------------------------------------------------------

/** 执行失败（网络/超时/连接被拒）≠ 断言失败——这是 QDesk 的归因红线 */
export type RunOutcome = 'passed' | 'failed' | 'errored';

export interface CaseRunResult {
  caseId: string;
  endpointId: string;
  method: HttpMethod;
  path: string;
  title: string;
  category: CaseCategory;
  outcome: RunOutcome;
  status: number | null;
  durationMs: number;
  /** 脱敏后的请求摘要 */
  requestSummary: string;
  /** 截断后的响应摘要 */
  responseSummary: string;
  assertions: AssertionResult[];
  error?: string;
}

export interface RunReport {
  runId: string;
  endpointCount: number;
  caseCount: number;
  passed: number;
  failed: number;
  errored: number;
  durationMs: number;
  startedAt: string;
  finishedAt: string;
  results: CaseRunResult[];
  /** 按接口聚合的通过率 */
  byEndpoint: { endpointId: string; total: number; passed: number }[];
}

// ---------------------------------------------------------------------------
// 环境
// ---------------------------------------------------------------------------

export interface TestEnvironment {
  name: string;
  baseUrl: string;
  /** 敏感值引用（如 '{{env.LOGIN_TOKEN}}'），明文不进资产 */
  headers: Record<string, string>;
  /** 该环境是否需要人工确认才能发请求 */
  requiresApproval: boolean;
}

export const ENV_PRESETS: Record<'dev' | 'staging' | 'prod', { requiresApproval: boolean }> = {
  dev: { requiresApproval: false },
  staging: { requiresApproval: false },
  prod: { requiresApproval: true },
};