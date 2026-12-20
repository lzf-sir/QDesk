/**
 * 失败归因：把「红了」拆成**产品缺陷 / 脚本问题 / 环境问题**三类。
 *
 * 这是 QDesk 与 Super-agent 原型的核心差异——原型的任务都是编码，
 * 而测试任务的常态是「失败」，若不归因，Agent 会把 flaky 当成缺陷，
 * 批量产出噪声报告（这是设计稿里点名的风险）。
 *
 * 归因依据只用**证据**（状态码、断言消息、响应体、错误类型），不用模型猜。
 */
import type { CaseRunResult, RunReport } from '@qdesk/test-core';

export type FailureKind =
  | 'product'      // 产品缺陷的迹象：服务答了但语义不对
  | 'environment'  // 环境问题：5xx、网关错误、连接被拒、超时
  | 'script'       // 用例/断言问题：4xx 且是参数校验、响应结构不符
  | 'unknown';

export interface Attribution {
  caseId: string;
  endpointId: string;
  title: string;
  kind: FailureKind;
  confidence: 'low' | 'medium' | 'high';
  reason: string;
  /** 建议动作 */
  suggestion: string;
}

const ENV_ERROR_MARKERS = [
  'gateway',
  'bad gateway',
  'service unavailable',
  'connection refused',
  'econnrefused',
  'timeout',
  'timed out',
  'reset by peer',
  'enotfound',
];

const SCRIPT_ERROR_MARKERS = ['validation', 'invalid', 'required', 'malformed', 'bad request'];

/** 单条失败用例的归因 */
export function attributeCase(result: CaseRunResult): Attribution | undefined {
  if (result.outcome === 'passed') return undefined;

  if (result.outcome === 'errored') {
    const text = `${result.error ?? ''} ${result.responseSummary}`.toLowerCase();
    const envHit = ENV_ERROR_MARKERS.some((m) => text.includes(m));
    return {
      caseId: result.caseId,
      endpointId: result.endpointId,
      title: result.title,
      kind: 'environment',
      confidence: envHit ? 'high' : 'medium',
      reason: envHit
        ? '错误特征指向环境（网关/连接/超时），不是被测逻辑'
        : '请求没有拿到响应，无法判断是被测服务的问题还是环境的问题',
      suggestion: envHit
        ? '确认目标环境可用性与网络连通后再重跑；不要据此开缺陷单'
        : '补齐环境信息（地址、日志）后重跑',
    };
  }

  const status = result.status ?? 0;
  const body = result.responseSummary.toLowerCase();
  const failed = result.assertions.filter((a) => !a.passed);
  const failedLabels = failed.map((a) => a.assertion.label ?? a.assertion.path ?? '').join(' ').toLowerCase();

  if (status >= 500) {
    return {
      caseId: result.caseId,
      endpointId: result.endpointId,
      title: result.title,
      kind: 'environment',
      confidence: 'medium',
      reason: `服务端返回 ${status}，通常是服务侧或网关侧的问题`,
      suggestion: '查看服务端日志；若同一接口持续 5xx 再考虑开缺陷单',
    };
  }

  if (status === 404 || status === 405 || status === 501) {
    return {
      caseId: result.caseId,
      endpointId: result.endpointId,
      title: result.title,
      kind: 'script',
      confidence: 'high',
      reason: `接口返回 ${status}，与定义不一致（路径/方法/环境不对）`,
      suggestion: '核对接口定义与环境地址，先修用例再谈缺陷',
    };
  }

  if (status === 400 || status === 422) {
    const scriptish = SCRIPT_ERROR_MARKERS.some((m) => body.includes(m) || failedLabels.includes(m));
    return {
      caseId: result.caseId,
      endpointId: result.endpointId,
      title: result.title,
      kind: scriptish ? 'script' : 'unknown',
      confidence: scriptish ? 'medium' : 'low',
      reason: scriptish
        ? '响应看起来是参数校验失败，可能是用例数据不合法'
        : '返回 4xx，但仅凭现有证据无法判断是用例问题还是业务规则不符',
      suggestion: '核对用例数据与接口定义的必填/取值范围',
    };
  }

  if (status === 401 || status === 403) {
    return {
      caseId: result.caseId,
      endpointId: result.endpointId,
      title: result.title,
      kind: 'script',
      confidence: 'medium',
      reason: '鉴权失败：多半是用例没带凭据（或环境凭据失效），不是产品缺陷',
      suggestion: '检查环境凭据引用；确认后再判断是否为鉴权缺陷',
    };
  }

  return {
    caseId: result.caseId,
    endpointId: result.endpointId,
    title: result.title,
    kind: 'unknown',
    confidence: 'low',
    reason: `状态码 ${status}，断言不通过但证据不足以归因`,
    suggestion: '看响应体与断言明细，必要时人工确认',
  };
}

/** 整份报告的归因汇总 */
export function attributeReport(report: RunReport): {
  attributions: Attribution[];
  counts: Record<FailureKind, number>;
} {
  const attributions: Attribution[] = [];
  const counts: Record<FailureKind, number> = {
    product: 0,
    environment: 0,
    script: 0,
    unknown: 0,
  };
  for (const result of report.results) {
    const attribution = attributeCase(result);
    if (!attribution) continue;
    attributions.push(attribution);
    counts[attribution.kind] += 1;
  }
  return { attributions, counts };
}

/** 归因摘要（给人看的） */
export function summarizeAttribution(counts: Record<FailureKind, number>): string {
  const parts: string[] = [];
  if (counts.product > 0) parts.push(`${counts.product} 条疑似产品缺陷`);
  if (counts.environment > 0) parts.push(`${counts.environment} 条环境问题`);
  if (counts.script > 0) parts.push(`${counts.script} 条用例/脚本问题`);
  if (counts.unknown > 0) parts.push(`${counts.unknown} 条待人工确认`);
  return parts.length > 0 ? parts.join('，') : '无失败';
}