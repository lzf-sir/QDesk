/**
 * 路由策略：Trigger 类型 → 该做什么（开票/忽略/挂靠）+ 开什么票 + 派给哪族 Worker。
 *
 * 这是 Slow Path 的**离线基线**。有 LLM 时它退居为兜底（LLM 失败/输出不可解析时回落），
 * 没有 LLM 时它就是研判器本身——于是整条闭环在离线环境也能跑通、也能被评测。
 *
 * 为什么策略要放在内核包里：它是「编排内核的默认行为」，被三处共用——
 * 服务层接线、评测集（路由质量）、文档。放服务层会让评测包反向依赖服务层。
 */

import { createRuleBasedAssessor, type Assessor } from './filters.js';
import type { Assessment, TicketKind, TriggerType, Workbench } from './types.js';

/** 一条路由规则 */
export interface RouteRule {
  action: Assessment['action'];
  /** action=open_ticket 时开什么票 */
  kind?: TicketKind;
  /** action=open_ticket 时派给哪族 Worker；不指定则由 Thread 订阅关系决定 */
  workbench?: Workbench;
  reason: string;
}

export type RoutePolicy = Partial<Record<TriggerType, RouteRule>>;

/**
 * 默认路由策略。
 *
 * 工作台归属的取舍：接口相关的线索（CI 失败 / PR / 接口定义变更 / 回归 / 缺陷回流）
 * 归接口测试台；需求文档变更属于功能测试台的领地（M4 才落地），
 * 这里**不指定**工作台，避免现在就做出一个假归属。
 */
export function defaultRoutePolicy(): RoutePolicy {
  return {
    test_failed: {
      action: 'open_ticket',
      kind: 'execute',
      workbench: 'api',
      reason: 'CI 失败需复现并归因',
    },
    pr_opened: {
      action: 'open_ticket',
      kind: 'execute',
      workbench: 'api',
      reason: 'PR 打开需跑受影响回归',
    },
    spec_changed: {
      action: 'open_ticket',
      kind: 'design',
      workbench: 'api',
      reason: '接口定义变更需重新生成用例',
    },
    doc_changed: {
      action: 'open_ticket',
      kind: 'design',
      reason: '需求变更需重估测试点',
    },
    regression_due: {
      action: 'open_ticket',
      kind: 'execute',
      workbench: 'api',
      reason: '回归到期',
    },
    defect_returned: {
      action: 'open_ticket',
      kind: 'attribute',
      workbench: 'api',
      reason: '缺陷回流需复核',
    },
    user_command: {
      action: 'open_ticket',
      kind: 'execute',
      reason: '人工指令直接执行',
    },
  };
}

/**
 * 用策略构造研判器。
 *
 * 保守默认：策略里没有的类型一律 `ignore`——「不确定就不开任务」，
 * 免得投机执行批量产生噪声报告。
 */
export function policyAssessor(policy: RoutePolicy = defaultRoutePolicy()): Assessor {
  return createRuleBasedAssessor(
    policy as Partial<
      Record<TriggerType, Partial<Assessment> & { action: Assessment['action'] }>
    >,
  );
}