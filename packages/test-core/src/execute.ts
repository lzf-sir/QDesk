/**
 * 执行：把用例跑起来，产出报告。
 *
 * 三条纪律：
 *   1. **执行失败 ≠ 断言失败**：网络/超时归 errored，答案不对归 failed；
 *   2. **凭据明文不进报告**：请求摘要只留形状，明文永远不落盘；
 *   3. **生产环境必须人工确认**：requiresApproval 的环境在未获确认时拒绝执行。
 */
import { evaluateAll, jsonPath } from './assert.js';
import type {
  AssertionResult,
  CaseRunResult,
  RunReport,
  TestCase,
  TestEnvironment,
} from './types.js';

export interface ExecuteOptions {
  baseUrl: string;
  /** 环境配置（含敏感值引用） */
  env?: TestEnvironment;
  /** 本机解析出的凭据（引用 → 真值），只在本机使用 */
  secrets?: Record<string, string>;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
  /** 目标环境是否已获人工确认 */
  approved?: boolean;
}

const AUTH_HEADERS = new Set(['authorization', 'cookie', 'x-api-key', 'x-auth-token']);

function truncate(text: string, max = 300): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/** 把 {{env.X}} 引用换成本机真值（只在本机，不回传） */
export function resolveSecret(value: string, secrets: Record<string, string>): string {
  const m = /^\{\{env\.([A-Za-z_][A-Za-z0-9_]*)\}\}$/.exec(value);
  if (!m) return value;
  return secrets[m[1]] ?? '';
}

/** 组装 URL：替换 {param}、拼 query */
export function buildUrl(
  baseUrl: string,
  path: string,
  params: Record<string, unknown>,
): { url: string; pathParams: string[]; query: Record<string, unknown> } {
  const used = new Set<string>();
  let filled = path;
  for (const [key, value] of Object.entries(params)) {
    const token = `{${key}}`;
    if (filled.includes(token)) {
      filled = filled.split(token).join(encodeURIComponent(String(value)));
      used.add(key);
    }
  }
  const query: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(params)) {
    if (!used.has(key)) query[key] = value;
  }
  const qs = Object.entries(query)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join('&');
  const url = `${baseUrl.replace(/\/+$/, '')}${filled}${qs ? `?${qs}` : ''}`;
  return { url, pathParams: [...used], query };
}

function headerMap(env: TestEnvironment | undefined, secrets: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env?.headers ?? {})) {
    out[key] = resolveSecret(value, secrets);
  }
  return out;
}

interface RawResponse {
  status: number;
  headers: Record<string, string>;
  body: unknown;
  rawText: string;
}

async function send(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  fetchImpl: typeof fetch,
): Promise<RawResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { ...init, signal: controller.signal });
    const rawText = await res.text();
    let body: unknown = rawText;
    try {
      body = rawText.length > 0 ? JSON.parse(rawText) : null;
    } catch {
      /* 非 JSON：保留原文 */
    }
    const headers: Record<string, string> = {};
    res.headers.forEach((value, key) => {
      headers[key.toLowerCase()] = value;
    });
    return { status: res.status, headers, body, rawText };
  } finally {
    clearTimeout(timer);
  }
}

/** 执行单条用例 */
export async function runCase(testCase: TestCase, opts: ExecuteOptions): Promise<CaseRunResult> {
  const now = opts.now ?? (() => Date.now());
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const envHeaders = headerMap(opts.env, opts.secrets ?? {});

  const { url } = buildUrl(opts.baseUrl, testCase.path, testCase.request.params);

  // 鉴权：不带凭据的用例要**真的不带**鉴权头
  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(envHeaders)) {
    if (!testCase.request.authenticated && AUTH_HEADERS.has(key.toLowerCase())) continue;
    headers[key] = value;
  }
  for (const [key, value] of Object.entries(testCase.request.headers)) {
    headers[key] = value;
  }

  const hasBody = testCase.request.body !== undefined && testCase.request.body !== null;
  if (hasBody) headers['content-type'] = headers['content-type'] ?? 'application/json';

  const init: RequestInit = {
    method: testCase.method,
    headers,
    ...(hasBody ? { body: JSON.stringify(testCase.request.body) } : {}),
  };

  const requestSummary = `${testCase.method} ${url}${
    hasBody ? ` · body=${truncate(JSON.stringify(testCase.request.body), 120)}` : ''
  }`;

  const started = now();
  let response: RawResponse;
  try {
    response = await send(url, init, timeoutMs, fetchImpl);
  } catch (err) {
    const durationMs = now() - started;
    const message = err instanceof Error ? err.message : String(err);
    return {
      caseId: testCase.id,
      endpointId: testCase.endpointId,
      method: testCase.method,
      path: testCase.path,
      title: testCase.title,
      category: testCase.category,
      outcome: 'errored',
      status: null,
      durationMs,
      requestSummary,
      responseSummary: '',
      assertions: [],
      error: /abort/i.test(message) ? `请求超时（${timeoutMs}ms）` : message,
    };
  }
  const durationMs = now() - started;

  const assertions: AssertionResult[] = evaluateAll(testCase.assertions, {
    status: response.status,
    headers: response.headers,
    body: response.body,
    durationMs,
  });

  // 幂等重放：连发两次，比较标识字段
  if (testCase.category === 'idempotency') {
    try {
      const second = await send(url, init, timeoutMs, fetchImpl);
      const first = jsonPath(response.body, '$.id');
      const other = jsonPath(second.body, '$.id');
      const same =
        first.found && other.found
          ? JSON.stringify(first.value) === JSON.stringify(other.value)
          : undefined;
      assertions.push({
        assertion: {
          kind: 'json_path',
          path: '$.id',
          operator: 'equals',
          label: '重复提交的 id 保持一致（幂等）',
        },
        passed: same === true,
        actual: { first: first.value, second: other.value },
        message:
          same === undefined
            ? '响应体没有 id 字段，无法判定幂等'
            : same
              ? '两次提交返回同一个 id'
              : `两次提交返回了不同的 id（${String(first.value)} vs ${String(other.value)}）`,
      });
    } catch (err) {
      assertions.push({
        assertion: {
          kind: 'json_path',
          path: '$.id',
          operator: 'equals',
          label: '重复提交的 id 保持一致（幂等）',
        },
        passed: false,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const failed = assertions.filter((a) => !a.passed);
  return {
    caseId: testCase.id,
    endpointId: testCase.endpointId,
    method: testCase.method,
    path: testCase.path,
    title: testCase.title,
    category: testCase.category,
    outcome: failed.length === 0 ? 'passed' : 'failed',
    status: response.status,
    durationMs,
    requestSummary,
    responseSummary: `HTTP ${response.status} · ${truncate(response.rawText, 200)}`,
    assertions,
  };
}

/** 执行一批用例并汇总成报告 */
export async function runCases(cases: TestCase[], opts: ExecuteOptions): Promise<RunReport> {
  const now = opts.now ?? (() => Date.now());
  const startedAt = new Date(now()).toISOString();
  const t0 = now();

  if (opts.env?.requiresApproval && opts.approved !== true) {
    throw new Error(
      `目标环境 ${opts.env.name} 需要人工确认后才能发请求（红线：生产环境请求必须经用户确认）`,
    );
  }

  const results: CaseRunResult[] = [];
  for (const testCase of cases) {
    results.push(await runCase(testCase, opts));
  }
  const durationMs = now() - t0;

  const byEndpointMap = new Map<string, { endpointId: string; total: number; passed: number }>();
  for (const r of results) {
    const entry = byEndpointMap.get(r.endpointId) ?? { endpointId: r.endpointId, total: 0, passed: 0 };
    entry.total += 1;
    if (r.outcome === 'passed') entry.passed += 1;
    byEndpointMap.set(r.endpointId, entry);
  }

  return {
    runId: `run-${startedAt.replace(/[:.]/g, '-')}`,
    endpointCount: byEndpointMap.size,
    caseCount: results.length,
    passed: results.filter((r) => r.outcome === 'passed').length,
    failed: results.filter((r) => r.outcome === 'failed').length,
    errored: results.filter((r) => r.outcome === 'errored').length,
    durationMs,
    startedAt,
    finishedAt: new Date(now()).toISOString(),
    results,
    byEndpoint: [...byEndpointMap.values()],
  };
}

/** 报告的简短摘要（看板 / IM 通知用） */
export function summarizeReport(report: RunReport): string {
  const total = report.caseCount || 1;
  const rate = Math.round((report.passed / total) * 100);
  const parts = [`${report.passed}/${report.caseCount} 通过（${rate}%）`];
  if (report.failed > 0) parts.push(`${report.failed} 条断言失败`);
  if (report.errored > 0) parts.push(`${report.errored} 条执行失败`);
  return parts.join('，');
}