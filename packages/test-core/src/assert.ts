/**
 * 断言引擎：状态码 / JSON 路径 / Schema / 响应时间 / 响应头。
 *
 * 关键区分：**断言失败 ≠ 执行失败**。断言失败说明「服务答了但答案不对」，
 * 执行失败说明「根本没答上来」（网络/超时）。两者在报告里分开归因。
 */
import type { Assertion, AssertionResult, JsonSchema } from './types.js';

export interface EvalContext {
  status: number | null;
  headers: Record<string, string>;
  body: unknown;
  durationMs: number;
}

/** JSON 路径取值（支持的子集）：$.a.b[0].c、$.a.length */
export function jsonPath(root: unknown, path: string): { found: boolean; value?: unknown } {
  if (!path.startsWith('$')) return { found: false };
  const segments = path
    .slice(1)
    .split('.')
    .filter((s) => s.length > 0);

  let current: unknown = root;
  for (const rawSegment of segments) {
    const match = /^([^[\]]*)((?:\[\d+\])*)$/.exec(rawSegment);
    if (!match) return { found: false };
    const name = match[1];
    const indexes = match[2].match(/\d+/g) ?? [];

    if (name.length > 0) {
      if (Array.isArray(current)) {
        // 数组上按属性名取：取每一项的该属性（简化）
        const values = current
          .map((item) => (typeof item === 'object' && item !== null ? (item as Record<string, unknown>)[name] : undefined))
          .filter((v) => v !== undefined);
        if (values.length === 0) return { found: false };
        current = values.length === 1 ? values[0] : values;
      } else if (typeof current === 'object' && current !== null) {
        if (!(name in (current as Record<string, unknown>))) return { found: false };
        current = (current as Record<string, unknown>)[name];
      } else {
        return { found: false };
      }
    }

    for (const idx of indexes) {
      if (!Array.isArray(current)) return { found: false };
      const i = Number(idx);
      if (i < 0 || i >= current.length) return { found: false };
      current = current[i];
    }
  }
  return { found: true, value: current };
}

function typeOf(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  return typeof value;
}

/** 简化的 Schema 校验：类型、必填属性、枚举、上下界 */
export function checkSchema(value: unknown, schema: JsonSchema): string[] {
  const problems: string[] = [];
  if (!schema) return problems;

  if (schema.type) {
    const actual = typeOf(value);
    const expected = schema.type;
    const ok =
      expected === actual ||
      (expected === 'number' && actual === 'integer') ||
      (expected === 'integer' && actual === 'number');
    if (!ok) problems.push(`期望类型 ${expected}，实际 ${actual}`);
  }
  if (schema.enum && schema.enum.length > 0) {
    if (!schema.enum.some((e) => JSON.stringify(e) === JSON.stringify(value))) {
      problems.push(`值不在枚举范围内：${JSON.stringify(schema.enum)}`);
    }
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) {
      problems.push(`小于下界 ${schema.minimum}`);
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      problems.push(`大于上界 ${schema.maximum}`);
    }
  }
  if (typeof value === 'object' && value !== null && !Array.isArray(value) && schema.properties) {
    const obj = value as Record<string, unknown>;
    for (const required of schema.required ?? []) {
      if (!(required in obj)) {
        problems.push(`缺少必填属性 ${required}`);
      }
    }
    // 递归校验已出现属性的类型（属性类型错也是 schema 不符）
    for (const [key, childSchema] of Object.entries(schema.properties)) {
      if (!(key in obj)) continue;
      const childProblems = checkSchema(obj[key], childSchema);
      for (const p of childProblems) problems.push(`${key}.${p}`);
    }
  }
  const itemSchema = schema.items;
  if (Array.isArray(value) && itemSchema) {
    value.forEach((item, i) => {
      for (const p of checkSchema(item, itemSchema)) problems.push(`[${i}].${p}`);
    });
  }
  return problems;
}

function compare(
  operator: Assertion['operator'],
  actual: unknown,
  expected: unknown,
): { passed: boolean; message?: string } {
  switch (operator) {
    case 'equals':
      return {
        passed: JSON.stringify(actual) === JSON.stringify(expected),
        message: `期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`,
      };
    case 'not_equals':
      return {
        passed: JSON.stringify(actual) !== JSON.stringify(expected),
        message: `不应等于 ${JSON.stringify(expected)}`,
      };
    case 'gt':
      return {
        passed: Number(actual) > Number(expected),
        message: `期望 > ${String(expected)}，实际 ${String(actual)}`,
      };
    case 'gte':
      return {
        passed: Number(actual) >= Number(expected),
        message: `期望 >= ${String(expected)}，实际 ${String(actual)}`,
      };
    case 'lt':
      return {
        passed: Number(actual) < Number(expected),
        message: `期望 < ${String(expected)}，实际 ${String(actual)}`,
      };
    case 'lte':
      return {
        passed: Number(actual) <= Number(expected),
        message: `期望 <= ${String(expected)}，实际 ${String(actual)}`,
      };
    case 'type':
      return {
        passed: typeOf(actual) === expected,
        message: `期望类型 ${String(expected)}，实际 ${typeOf(actual)}`,
      };
    case 'in':
      return {
        passed: Array.isArray(expected)
          ? expected.some((e) => JSON.stringify(e) === JSON.stringify(actual))
          : false,
        message: `期望属于 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`,
      };
    case 'matches':
      return {
        passed:
          typeof actual === 'string' &&
          typeof expected === 'string' &&
          new RegExp(expected).test(actual),
        message: `期望匹配 ${String(expected)}`,
      };
    case 'exists':
      return { passed: actual !== undefined, message: '期望存在' };
    case 'not_exists':
      return { passed: actual === undefined, message: '期望不存在' };
    default:
      return { passed: false, message: `未知运算符 ${String(operator)}` };
  }
}

/** 评估单条断言 */
export function evaluate(assertion: Assertion, ctx: EvalContext): AssertionResult {
  switch (assertion.kind) {
    case 'status': {
      const { passed, message } = compare(assertion.operator, ctx.status, assertion.expected);
      return { assertion, passed, actual: ctx.status, message };
    }
    case 'response_time': {
      const { passed, message } = compare(assertion.operator, ctx.durationMs, assertion.expected);
      return { assertion, passed, actual: ctx.durationMs, message };
    }
    case 'header': {
      const key = (assertion.path ?? '').toLowerCase();
      const value = ctx.headers[key];
      const { passed, message } = compare(assertion.operator, value, assertion.expected);
      return { assertion, passed, actual: value, message };
    }
    case 'json_path': {
      const found = jsonPath(ctx.body, assertion.path ?? '$');
      if (assertion.operator === 'exists' || assertion.operator === 'not_exists') {
        const { passed, message } = compare(assertion.operator, found.found ? found.value : undefined, undefined);
        return { assertion, passed, actual: found.value, message };
      }
      const { passed, message } = compare(assertion.operator, found.value, assertion.expected);
      return { assertion, passed, actual: found.value, message };
    }
    case 'schema': {
      const problems = checkSchema(ctx.body, (assertion.expected ?? {}) as JsonSchema);
      return {
        assertion,
        passed: problems.length === 0,
        actual: ctx.body,
        message: problems.length > 0 ? problems.join('；') : '符合 schema',
      };
    }
    default:
      return { assertion, passed: false, message: `未知断言类型 ${String(assertion.kind)}` };
  }
}

/** 评估一组断言 */
export function evaluateAll(assertions: Assertion[], ctx: EvalContext): AssertionResult[] {
  return assertions.map((a) => evaluate(a, ctx));
}