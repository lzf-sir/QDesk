/**
 * 两级过滤（Eval）。
 *
 * Fast Path = 程序层确定性规则：白名单 / 来源 / 项目 / 类型 / 机器人账号。
 *   目的是在调用模型之前把大部分噪音滤掉——每条事件都调大模型成本不可承受。
 * Slow Path = 语义层：由 LLM 结合提示词与上下文判断是否值得行动。
 *   结论要写回规则（可被 Watchdog 审计），避免每次都靠模型重新判断同一件事。
 */

import type {
  Assessment,
  AssessmentContext,
  GateDecision,
  SlowPathAssessor,
  TicketKind,
  Trigger,
  TriggerSource,
  TriggerType,
  Workbench,
} from './types.js';

/** Fast Path 的判定上下文（全部可配置，Watchdog 可在线调整） */
export interface GateContext {
  /** 允许的信源白名单 */
  allowedSources: TriggerSource[];
  /** 允许的项目/仓库键；空数组表示不限制 */
  allowedProjects: string[];
  /** 只有这些类型会被自动开任务，其余仅记录 */
  actionableTypes: TriggerType[];
  /** 机器人账号前缀（其发言不触发） */
  botPrefixes: string[];
}

export const DEFAULT_GATE_CONTEXT: GateContext = {
  allowedSources: ['ci', 'git', 'pr', 'requirement', 'openapi', 'schedule', 'manual', 'defect'],
  allowedProjects: [],
  actionableTypes: [
    'test_failed',
    'pr_opened',
    'doc_changed',
    'spec_changed',
    'regression_due',
    'user_command',
    'defect_returned',
    'test_result',
  ],
  botPrefixes: ['[bot]', '[ci-bot]'],
};

export interface GateRule {
  name: string;
  match(trigger: Trigger, ctx: GateContext): boolean;
  verdict: 'accept' | 'drop';
  reason?: string;
}

/** 提取项目键：约定 labels.project */
export function projectOf(trigger: Trigger): string | undefined {
  return trigger.labels?.project;
}

/** 是否像机器人账号发的 */
export function looksAutomated(trigger: Trigger, botPrefixes: string[]): boolean {
  const head = `${trigger.title}\n${trigger.body}`.trimStart();
  return botPrefixes.some((p) => head.startsWith(p));
}

/** 默认规则集：顺序敏感，首个命中者生效 */
export function defaultGateRules(): GateRule[] {
  return [
    {
      name: 'source-not-allowed',
      match: (t, c) => !c.allowedSources.includes(t.source),
      verdict: 'drop',
      reason: '信源不在白名单内',
    },
    {
      name: 'project-not-allowed',
      match: (t, c) => {
        const project = projectOf(t);
        return project !== undefined && c.allowedProjects.length > 0 && !c.allowedProjects.includes(project);
      },
      verdict: 'drop',
      reason: '项目不在白名单内',
    },
    {
      name: 'bot-authored',
      match: (t, c) => looksAutomated(t, c.botPrefixes),
      verdict: 'drop',
      reason: '机器人账号发言不触发',
    },
    {
      name: 'not-actionable',
      match: (t, c) => !c.actionableTypes.includes(t.type),
      verdict: 'drop',
      reason: '事件类型不自动开任务，仅记录',
    },
    {
      name: 'accept',
      match: () => true,
      verdict: 'accept',
      reason: '通过 Fast Path',
    },
  ];
}

/** Fast Path 门禁 */
export class Gate {
  constructor(private readonly rules: GateRule[] = defaultGateRules()) {}

  evaluate(trigger: Trigger, ctx: GateContext = DEFAULT_GATE_CONTEXT): GateDecision {
    for (const rule of this.rules) {
      if (rule.match(trigger, ctx)) {
        return { verdict: rule.verdict, rule: rule.name, reason: rule.reason };
      }
    }
    return { verdict: 'accept', rule: 'default', reason: '通过 Fast Path' };
  }
}

// ---------------------------------------------------------------------------
// Slow Path
// ---------------------------------------------------------------------------

/**
 * 语义层研判器。LLM 实现应遵循本接口；
 * `assessBatch` 存在时，Router 会把积压 Trigger 合并成一次调用（批处理）。
 */
export interface Assessor extends SlowPathAssessor {
  assess(trigger: Trigger, context: AssessmentContext): Promise<Assessment>;
  assessBatch?(triggers: Trigger[], context: AssessmentContext): Promise<Assessment[]>;
}

/** 一条研判规则 */
export interface AssessorRule {
  action: Assessment['action'];
  kind?: TicketKind;
  workbench?: Workbench;
  threadKey?: string;
  reason?: string;
  /**
   * 命中条件：只有满足才用这条规则。
   * 不指定 = 总是命中（于是「一条类型一条规则」的旧写法照常工作）。
   */
  match?: (trigger: Trigger) => boolean;
}

/**
 * 离线可用的确定性研判器（默认实现 / 测试替身）。
 * 规则表按 Trigger 类型映射动作，命中不了则保守默认 ignore——
 * 「不确定就不开任务」，避免投机执行批量产生噪声报告。
 *
 * 一个类型可以配**多条**规则，按顺序取第一条命中的：
 * 于是「同样是 CI 失败，UI 的走 UI 台、接口的走接口台」能用数据表达，
 * 不必在代码里写 if/else。
 */
export function createRuleBasedAssessor(
  rules: Partial<Record<TriggerType, AssessorRule | AssessorRule[]>>,
): Assessor {
  const fallback: Assessment = { action: 'ignore', reason: '无匹配规则，保守默认不开任务' };
  const assess = async (trigger: Trigger): Promise<Assessment> => {
    const entry = rules[trigger.type];
    if (!entry) return { ...fallback };
    const list = Array.isArray(entry) ? entry : [entry];
    for (const rule of list) {
      if (rule.match) {
        let hit = false;
        try {
          hit = rule.match(trigger) === true;
        } catch {
          // 条件求值出错 = 没命中（保守）
          hit = false;
        }
        if (!hit) continue;
      }
      const { action, match: _match, ...rest } = rule;
      return { action, reason: rest.reason ?? `规则命中 ${trigger.type}`, ...rest };
    }
    return { ...fallback };
  };
  return {
    assess,
    assessBatch: async (triggers: Trigger[]) => Promise.all(triggers.map(assess)),
  };
}