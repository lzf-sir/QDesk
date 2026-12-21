/**
 * 功能测试台的领域模型。
 *
 * 与另两台的区别：功能测试台的**执行者是人**。
 * 接口台自己发 HTTP，UI 台下发端侧，功能台产出的是**给人执行的用例**。
 * 于是它的核心对象不是「请求/响应」，而是「验收标准 → 测试点 → 用例 → 结果 → 缺陷」。
 *
 * 三条贯穿全包的约束（红线）：
 *   ① 不发明测试结果：没有回填结果就没有「通过」，未执行一律 not_run。
 *   ② 需求信息不足 → 澄清问题清单，**不编造用例**。
 *   ③ 只有 failed 才开缺陷单：blocked 是环境问题，不该变成缺陷。
 */

/** 验收标准的优先级（P0 最重） */
export type CriterionPriority = 'P0' | 'P1' | 'P2';

/**
 * 测试维度 = 测试技术。
 *
 * 注意「不可逆」不是维度而是一个**标记**（irreversible）：
 * 不可逆动作（删除/支付/退款）可以出现在任何维度里，
 * 它的意义是「执行前必须人工确认」，与测试手法无关。
 */
export type TestDimension =
  | 'positive'   // 正向：满足条件时系统应该做对
  | 'negative'   // 反向：不满足条件时系统应该拒绝
  | 'boundary'   // 边界：数量/长度/金额/上限
  | 'permission' // 权限：登录/角色/越权
  | 'concurrency'; // 并发：同时/重复提交

/** 验收标准 */
export interface AcceptanceCriterion {
  id: string;
  /** 标准原文（作为测试点的证据来源） */
  text: string;
  priority: CriterionPriority;
  /** 是否涉及不可逆动作（由关键词判定，见 requirements.ts） */
  irreversible: boolean;
}

/** 需求 */
export interface Requirement {
  id: string;
  title: string;
  body: string;
  criteria: AcceptanceCriterion[];
  /** 来源说明（文件名 / URL / 内联） */
  source?: string;
}

/** 澄清问题：需求信息不足时抛给人的问题清单 */
export interface ClarificationQuestion {
  /** 问题 id（稳定，便于看板引用） */
  id: string;
  /** 指向的验收标准（若能定位到） */
  criterionId?: string;
  question: string;
  /** 为什么需要这个信息 */
  reason: string;
}

/** 测试点：验收标准 → 可测条目的中间层 */
export interface TestPoint {
  id: string;
  criterionId: string;
  dimension: TestDimension;
  /**
   * 生成规则名——**可追溯**是硬要求：
   * 人在评审测试点时要能看出「这条是按哪条规则生成的」。
   */
  rule: string;
  title: string;
  priority: CriterionPriority;
  /** 依据的原文片段 */
  evidence: string;
  /** 该测试点是否涉及不可逆动作 */
  irreversible: boolean;
}

/** 功能用例：给人执行的清单 */
export interface FunctionalCase {
  id: string;
  pointId: string;
  criterionId: string;
  title: string;
  preconditions: string[];
  steps: string[];
  expected: string;
  priority: CriterionPriority;
  /** 是否涉及不可逆动作（执行前需人工确认） */
  irreversible: boolean;
}

/** 用例执行结果 */
export type CaseOutcome = 'passed' | 'failed' | 'blocked' | 'not_run';

/** 回填的执行结果（人执行后填；也可能来自外部执行器） */
export interface CaseResult {
  caseId: string;
  outcome: CaseOutcome;
  /** 实际结果（失败时必填，否则无法开缺陷单） */
  actual?: string;
  /** 证据引用（截图、日志、工单链接…） */
  artifacts?: { kind: string; name: string; uri?: string; summary?: string }[];
  /** 执行说明（环境、复现次数…） */
  note?: string;
  at?: string;
}

/** 缺陷严重级 */
export type DefectSeverity = 'blocker' | 'critical' | 'major' | 'minor';

/**
 * 缺陷单草稿。
 *
 * **只产草稿**：M4 不写任何外部缺陷系统（写入外部系统属于不可逆动作，
 * 留到 M5 接审批流）。草稿状态恒为 'draft'。
 */
export interface DefectDraft {
  id: string;
  title: string;
  severity: DefectSeverity;
  /** 严重级的推导依据（可审计） */
  severityReason: string;
  /** 复现步骤（来自用例） */
  steps: string[];
  expected: string;
  actual: string;
  sourceCaseId: string;
  sourcePointId: string;
  sourceCriterionId: string;
  /** 归因（只用证据，见 attribute.ts） */
  attribution?: FunctionalFailureKind;
  attributionReason?: string;
  status: 'draft';
}

/** 失败归因类别 */
export type FunctionalFailureKind =
  | 'product'      // 产品实现与验收标准不符
  | 'requirement'  // 需求/验收标准本身有歧义或缺失
  | 'environment'  // 环境不可用（被 blocked，不该开缺陷单）
  | 'execution'    // 执行过程问题（步骤过期、前置条件不具备）
  | 'unknown';     // 证据不足

/** 失败归因 */
export interface FunctionalAttribution {
  caseId: string;
  kind: FunctionalFailureKind;
  confidence: 'low' | 'medium' | 'high';
  reason: string;
  suggestion: string;
  /** 支撑判断的证据片段 */
  evidence: string[];
}