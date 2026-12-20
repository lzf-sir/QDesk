/**
 * 用例生成：**从接口定义确定性生成**（不靠模型猜）。
 *
 * 每个接口生成五类用例：
 *   happy       正常参数组合
 *   boundary    边界值（min/max/min-1/max+1、空串、超长）
 *   error       缺必填 / 类型错误
 *   auth        鉴权失败（仅对 secured 接口）
 *   idempotency 幂等重放（仅对非幂等写操作）
 *
 * 断言期望来自定义本身：定义里写了什么成功码就断言什么；
 * 定义里没写的信息**不猜**（宁可断言一个宽松集合，也不臆造具体语义）。
 */
import { primarySuccessCode } from './openapi.js';
import type {
  ApiEndpoint,
  ApiParameter,
  Assertion,
  CaseCategory,
  JsonSchema,
  TestCase,
  TestCaseRequest,
} from './types.js';

export interface GenerateOptions {
  /** 响应时间阈值（毫秒），默认 3000 */
  responseTimeBudgetMs?: number;
  /** 每个接口最多生成多少条用例（防止大接口爆炸） */
  maxCasesPerEndpoint?: number;
}

/** 用例 ID 的可读 slug */
export function slug(text: string): string {
  return text.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}

function sampleValue(schema: JsonSchema | undefined): unknown {
  if (!schema) return undefined;
  if (schema.example !== undefined) return schema.example;
  if (schema.default !== undefined) return schema.default;
  if (schema.enum && schema.enum.length > 0) return schema.enum[0];
  switch (schema.type) {
    case 'integer':
    case 'number':
      return schema.minimum ?? 1;
    case 'boolean':
      return true;
    case 'array':
      return [];
    case 'object':
      return {};
    case 'string':
    default:
      if (schema.format === 'date-time') return '2026-01-01T00:00:00.000Z';
      if (schema.format === 'date') return '2026-01-01';
      if (schema.format === 'uuid') return '00000000-0000-4000-8000-000000000000';
      if (schema.format === 'email') return 'tester@example.invalid';
      return 'test-value';
  }
}

function bodySample(schema: JsonSchema | undefined): unknown {
  if (!schema) return undefined;
  if (schema.example !== undefined) return schema.example;
  if (schema.type === 'array') return [];
  const props = schema.properties ?? {};
  const required = new Set(schema.required ?? Object.keys(props));
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(props)) {
    if (!required.has(key)) continue;
    out[key] = sampleValue(child);
  }
  return out;
}

function pathValues(params: ApiParameter[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const p of params.filter((x) => x.in === 'path')) {
    out[p.name] = sampleValue(p.schema);
  }
  return out;
}

function queryValues(params: ApiParameter[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const p of params.filter((x) => x.in === 'query')) {
    if (!p.required && p.schema.example === undefined && p.schema.default === undefined) continue;
    out[p.name] = sampleValue(p.schema);
  }
  return out;
}

function statusAssertion(
  endpoint: ApiEndpoint,
  operator: Assertion['operator'],
  expected?: unknown,
): Assertion {
  return {
    kind: 'status',
    operator,
    expected,
    label: `HTTP 状态码 ${operator} ${Array.isArray(expected) ? expected.join('/') : String(expected)}`,
  };
}

/** 成功码断言（用定义里的主成功码） */
function successAssertion(endpoint: ApiEndpoint): Assertion {
  const code = primarySuccessCode(endpoint.responses);
  return statusAssertion(endpoint, 'equals', code);
}

/** 响应体必填字段存在性断言 */
function bodyAssertions(endpoint: ApiEndpoint): Assertion[] {
  const code = String(primarySuccessCode(endpoint.responses));
  const schema = endpoint.responses[code];
  const out: Assertion[] = [];
  const props = schema?.properties ?? {};
  const requiredKeys = new Set(schema?.required ?? []);
  for (const [key] of Object.entries(props)) {
    if (!requiredKeys.has(key)) continue;
    out.push({
      kind: 'json_path',
      path: `$.${key}`,
      operator: 'exists',
      label: `响应体必含字段 $.${key}`,
    });
  }
  return out;
}

function timeAssertion(budgetMs: number): Assertion {
  return {
    kind: 'response_time',
    operator: 'lt',
    expected: budgetMs,
    label: `响应时间 < ${budgetMs}ms`,
  };
}

let caseSeq = 0;

function makeCase(
  endpoint: ApiEndpoint,
  category: CaseCategory,
  title: string,
  request: TestCaseRequest,
  assertions: Assertion[],
): TestCase {
  caseSeq += 1;
  return {
    id: `${slug(endpoint.id)}-${category}-${caseSeq}`,
    endpointId: endpoint.id,
    method: endpoint.method,
    path: endpoint.path,
    title,
    category,
    request,
    assertions,
  };
}

/** 为一个接口生成用例 */
export function generateCasesForEndpoint(
  endpoint: ApiEndpoint,
  options: GenerateOptions = {},
): TestCase[] {
  const budget = options.responseTimeBudgetMs ?? 3000;
  const cases: TestCase[] = [];

  const requiredParams = endpoint.parameters.filter((p) => p.required);
  const optionalParams = endpoint.parameters.filter((p) => !p.required);

  // ① 正常
  cases.push(
    makeCase(
      endpoint,
      'happy',
      `${endpoint.method} ${endpoint.path} 正常请求`,
      {
        params: { ...pathValues(requiredParams), ...queryValues(endpoint.parameters) },
        headers: {},
        body: bodySample(endpoint.requestBody),
        authenticated: true,
      },
      [successAssertion(endpoint), timeAssertion(budget), ...bodyAssertions(endpoint)],
    ),
  );

  // ② 边界：数值来源的上下界与越界
  //    数值来源有两处：路径/查询参数，以及**请求体字段**（quantity 这类字段最常出问题）
  const isNumeric = (s: JsonSchema | undefined): boolean =>
    s !== undefined &&
    (s.type === 'integer' || s.type === 'number' || s.minimum !== undefined || s.maximum !== undefined);

  const numericParams = endpoint.parameters.filter((p) => isNumeric(p.schema));
  const numericBodyFields = Object.entries(endpoint.requestBody?.properties ?? {}).filter(([, s]) =>
    isNumeric(s),
  );

  const edgesOf = (s: JsonSchema | undefined): number[] => {
    const edges: number[] = [];
    if (!s) return edges;
    if (s.minimum !== undefined) edges.push(s.minimum);
    if (s.maximum !== undefined) edges.push(s.maximum);
    if (s.minimum !== undefined) edges.push(s.minimum - 1);
    if (s.maximum !== undefined) edges.push(s.maximum + 1);
    return edges;
  };

  for (const p of numericParams.slice(0, 2)) {
    for (const value of edgesOf(p.schema)) {
      cases.push(
        makeCase(
          endpoint,
          'boundary',
          `${endpoint.method} ${endpoint.path} 参数 ${p.name} 边界值 ${value}`,
          {
            params: {
              ...pathValues(requiredParams),
              [p.name]: value,
              ...queryValues(endpoint.parameters),
            },
            headers: {},
            body: bodySample(endpoint.requestBody),
            authenticated: true,
          },
          [
            statusAssertion(endpoint, 'in', [primarySuccessCode(endpoint.responses), 400, 422]),
            timeAssertion(budget),
          ],
        ),
      );
    }
  }

  for (const [field, schema] of numericBodyFields.slice(0, 2)) {
    for (const value of edgesOf(schema)) {
      const sampled = bodySample(endpoint.requestBody);
      const bodyObject =
        typeof sampled === 'object' && sampled !== null
          ? { ...(sampled as Record<string, unknown>) }
          : {};
      bodyObject[field] = value;
      cases.push(
        makeCase(
          endpoint,
          'boundary',
          `${endpoint.method} ${endpoint.path} 请求体字段 ${field} 边界值 ${value}`,
          {
            params: { ...pathValues(requiredParams), ...queryValues(endpoint.parameters) },
            headers: {},
            body: bodyObject,
            authenticated: true,
          },
          [
            statusAssertion(endpoint, 'in', [primarySuccessCode(endpoint.responses), 400, 422]),
            timeAssertion(budget),
          ],
        ),
      );
    }
  }

  // ③ 错误：缺必填参数 / 类型错误
  if (requiredParams.length > 0) {
    const missing = requiredParams[0];
    const params = { ...pathValues(requiredParams), ...queryValues(endpoint.parameters) };
    delete params[missing.name];
    cases.push(
      makeCase(
        endpoint,
        'error',
        `${endpoint.method} ${endpoint.path} 缺少必填参数 ${missing.name}`,
        { params, headers: {}, body: bodySample(endpoint.requestBody), authenticated: true },
        [statusAssertion(endpoint, 'in', [400, 422]), timeAssertion(budget)],
      ),
    );
  }
  const typed = endpoint.parameters.find(
    (p) => p.schema.type === 'integer' || p.schema.type === 'number' || p.schema.type === 'boolean',
  );
  if (typed) {
    cases.push(
      makeCase(
        endpoint,
        'error',
        `${endpoint.method} ${endpoint.path} 参数 ${typed.name} 类型错误`,
        {
          params: {
            ...pathValues(requiredParams),
            [typed.name]: 'not-a-number',
            ...queryValues(endpoint.parameters),
          },
          headers: {},
          body: bodySample(endpoint.requestBody),
          authenticated: true,
        },
        [statusAssertion(endpoint, 'in', [400, 422]), timeAssertion(budget)],
      ),
    );
  }

  // ④ 鉴权失败
  if (endpoint.secured) {
    cases.push(
      makeCase(
        endpoint,
        'auth',
        `${endpoint.method} ${endpoint.path} 未携带凭据`,
        {
          params: { ...pathValues(requiredParams), ...queryValues(endpoint.parameters) },
          headers: {},
          body: bodySample(endpoint.requestBody),
          authenticated: false,
        },
        [statusAssertion(endpoint, 'in', [401, 403]), timeAssertion(budget)],
      ),
    );
  }

  // ⑤ 幂等重放：只在「创建资源」的接口上才有意义
  //    （成功响应里带 id 才说明真的创建了东西；登录这类接口不做幂等断言）
  const successSchema = endpoint.responses[String(primarySuccessCode(endpoint.responses))];
  const createsResource = successSchema?.properties?.id !== undefined;
  if (!endpoint.idempotent && endpoint.method === 'POST' && createsResource) {
    cases.push(
      makeCase(
        endpoint,
        'idempotency',
        `${endpoint.method} ${endpoint.path} 重复提交`,
        {
          params: { ...pathValues(requiredParams), ...queryValues(endpoint.parameters) },
          headers: {},
          body: bodySample(endpoint.requestBody),
          authenticated: true,
        },
        [
          statusAssertion(endpoint, 'in', [primarySuccessCode(endpoint.responses), 409]),
          timeAssertion(budget),
        ],
      ),
    );
  }

  const max = options.maxCasesPerEndpoint ?? 12;
  return cases.slice(0, max);
}

/** 为整个接口清单生成用例 */
export function generateCases(
  endpoints: ApiEndpoint[],
  options: GenerateOptions = {},
): TestCase[] {
  const out: TestCase[] = [];
  for (const endpoint of endpoints) {
    out.push(...generateCasesForEndpoint(endpoint, options));
  }
  return out;
}