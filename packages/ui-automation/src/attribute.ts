/**
 * UI 失败归因：把「红了」拆成**产品缺陷 / 脚本问题 / 环境问题 / 待确认**。
 *
 * 与接口台同一条纪律：**归因只用证据**（失败分类 + 错误原文），不猜。
 * UI 场景里最容易犯的错是把「选择器过期」当成「产品崩了」——
 * 前者改脚本，后者开缺陷单，两边的成本差一个数量级。
 *
 * 证据到结论的映射：
 *   selector   → 脚本问题（选择器与当前界面脱节）
 *   assertion  → 疑似产品缺陷（界面呈现与预期不符）
 *   navigation → 地址/网络问题；404 归脚本（地址与定义不一致），其余归环境
 *   timeout    → 环境问题（等不到，不等于不存在）
 *   environment→ 环境问题（浏览器崩了，压根没判定）
 */
import type { UiCaseResult } from './types.js';

export type UiFailureKind = 'product' | 'script' | 'environment' | 'unknown';

export interface UiAttribution {
  kind: UiFailureKind;
  confidence: 'low' | 'medium' | 'high';
  reason: string;
  suggestion: string;
}

/** 归因单条用例结果；通过的不归因 */
export function attributeUiFailure(result: UiCaseResult): UiAttribution | undefined {
  if (result.outcome === 'passed') return undefined;

  // 执行层面就断了：连「红在哪」都不知道，不能下产品结论
  if (result.outcome === 'errored') {
    return {
      kind: 'environment',
      confidence: 'high',
      reason: `执行中断：${result.error ?? '未取到失败详情'}`,
      suggestion: '先修执行环境（浏览器/网络/凭据），再重跑；不要据此开缺陷单',
    };
  }

  const failed = result.failedStep;
  if (!failed) {
    return {
      kind: 'unknown',
      confidence: 'low',
      reason: '用例未通过，但没有失败步骤信息',
      suggestion: '人工确认后再决定是否开缺陷单',
    };
  }

  switch (failed.category) {
    case 'selector':
      return {
        kind: 'script',
        confidence: 'high',
        reason: `选择器找不到元素：${failed.selector ?? '(未指定)'}（${failed.message}）`,
        suggestion: '核对界面是否改版；先更新选择器，别直接当产品缺陷',
      };
    case 'assertion':
      return {
        kind: 'product',
        confidence: 'medium',
        reason: `界面呈现与预期不符：${failed.message}`,
        suggestion: '对照截图与 DOM 快照确认；若界面本就该如此，改断言而不是改产品',
      };
    case 'navigation': {
      const text = failed.message.toLowerCase();
      if (text.includes('404')) {
        return {
          kind: 'script',
          confidence: 'medium',
          reason: '页面 404：目标地址与用例定义不一致',
          suggestion: '核对 baseUrl 与路由，先修用例再谈缺陷',
        };
      }
      return {
        kind: 'environment',
        confidence: 'medium',
        reason: `页面打不开：${failed.message}`,
        suggestion: '确认目标环境可达（网络/服务/地址）后重跑',
      };
    }
    case 'timeout':
      return {
        kind: 'environment',
        confidence: 'medium',
        reason: `步骤超时：${failed.message}`,
        suggestion: '可能是环境慢或元素迟迟不出；先看环境与页面加载情况',
      };
    case 'environment':
    default:
      return {
        kind: 'environment',
        confidence: 'high',
        reason: `执行环境异常：${failed.message}`,
        suggestion: '修复执行环境后重跑；环境抖动不计入缺陷',
      };
  }
}

/** 批量归因 + 计数 */
export function attributeUiResults(results: UiCaseResult[]): {
  attributions: (UiAttribution & { caseId: string })[];
  counts: Record<UiFailureKind, number>;
} {
  const attributions: (UiAttribution & { caseId: string })[] = [];
  const counts: Record<UiFailureKind, number> = {
    product: 0,
    script: 0,
    environment: 0,
    unknown: 0,
  };
  for (const result of results) {
    const attribution = attributeUiFailure(result);
    if (!attribution) continue;
    attributions.push({ ...attribution, caseId: result.caseId });
    counts[attribution.kind] += 1;
  }
  return { attributions, counts };
}

/** 归因摘要（给人看的） */
export function summarizeUiAttribution(counts: Record<UiFailureKind, number>): string {
  const parts: string[] = [];
  if (counts.product > 0) parts.push(`${counts.product} 条疑似产品缺陷`);
  if (counts.script > 0) parts.push(`${counts.script} 条脚本/用例问题`);
  if (counts.environment > 0) parts.push(`${counts.environment} 条环境问题`);
  if (counts.unknown > 0) parts.push(`${counts.unknown} 条待人工确认`);
  return parts.length > 0 ? parts.join('，') : '无失败';
}