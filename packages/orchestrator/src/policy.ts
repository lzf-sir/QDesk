/**
 * 路由策略：Trigger 类型 → 该做什么（开票/忽略/挂靠）+ 开什么票 + 派给哪族 Worker。
 *
 * 这是 Slow Path 的**离线基线**。有 LLM 时它退居为兜底（LLM 失败/输出不可解析时回落），
 * 没有 LLM 时它就是研判器本身——于是整条闭环在离线环境也能跑通、也能被评测。
 *
 * 为什么策略要放在内核包里：它是「编排内核的默认行为」，被三处共用——
 * 服务层接线、评测集（路由质量）、文档。放服务层会让评测包反向依赖服务层。
 */

import { createRuleBasedAssessor, type Assessor, type AssessorRule } from './filters.js';
import type { Assessment, TicketKind, Trigger, TriggerType, Workbench } from './types.js';

/** 一条路由规则 */
export interface RouteRule extends AssessorRule {
  action: Assessment['action'];
  /** action=open_ticket 时开什么票 */
  kind?: TicketKind;
  /** action=open_ticket 时派给哪族 Worker；不指定则由 Thread 订阅关系决定 */
  workbench?: Workbench;
  reason: string;
  /**
   * 命中条件：只有满足才用这条规则。
   * 不指定 = 总是命中（于是「一条类型一条规则」的写法照常工作）。
   */
  match?: (trigger: Trigger) => boolean;
}

/**
 * 路由策略：一个 Trigger 类型可以配多条规则，按顺序取第一条命中的。
 *
 * 为什么需要多条：同一类事件（CI 失败）可能属于不同工作台——
 * UI 的失败要在浏览器里复现，接口的失败要打接口。
 * 用**数据**表达这个差异，而不是在代码里写 if/else。
 */
export type RoutePolicy = Partial<Record<TriggerType, RouteRule | RouteRule[]>>;

/**
 * 是不是一条 **UI** 失败。
 *
 * 判据是事件标签（labels.target / labels.suite）——
 * 标签是事件源给的**事实**，比从标题里猜字符串可靠。
 */
export function isUiFailureTrigger(trigger: Trigger): boolean {
  const target = trigger.labels?.target ?? trigger.labels?.suite;
  if (!target) return false;
  const value = target.toLowerCase();
  return value === 'ui' || value === 'ui-automation' || value === 'e2e';
}

/**
 * 默认路由策略。
 *
 * 工作台归属的取舍：接口相关的线索（CI 失败 / PR / 接口定义变更 / 回归 / 缺陷回流）
 * 归接口测试台；**UI 失败**（labels.target=ui）归 UI 自动化台——
 * 浏览器里的问题在接口台上查不出来，硬塞给它只会得到一个误导性的结论。
 * 需求文档变更归功能测试台——M4 落地后这个归属是**事实**
 * （功能台真的会解析需求、生成测试点与用例），不是假归属。
 */
export function defaultRoutePolicy(): RoutePolicy {
  return {
    test_failed: [
      {
        action: 'open_ticket',
        kind: 'execute',
        workbench: 'ui-automation',
        reason: 'UI 失败需在端侧真实浏览器复现并取证',
        match: isUiFailureTrigger,
      },
      {
        action: 'open_ticket',
        kind: 'execute',
        workbench: 'api',
        reason: 'CI 失败需复现并归因',
      },
    ],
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
      workbench: 'functional',
      reason: '需求变更需重估测试点',
    },
    test_result: {
      action: 'open_ticket',
      kind: 'execute',
      workbench: 'functional',
      reason: '人工执行结果回填，需归因并出缺陷草稿',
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
  return createRuleBasedAssessor(policy);
}